/**
 * 自由铅笔 & 压感变宽矢量笔刷引擎（Pencil & Variable-Width Vector Brush）：
 * - 铅笔工具：手绘采样 → RDP 简化 → 平滑三次贝塞尔拟合 → 自动端点闭合判断 → PathNode
 * - 压感矢量画笔：手绘压感采样 → 按笔刷预设（圆头/斜平书法/马克笔/干笔）计算法向变宽左右包络线 → 闭合平滑外轮廓 BrushPathNode
 * - 宽度曲线重算：支持宽度工具或面板修改 widthProfile 后无损重建 outlineD
 */
import type { BrushPathNode, PathNode, WidthSample } from '../shared/design-schema.ts';
import { newId } from '../shared/design-schema.ts';
import { beziersToPath, type Point2D } from '../editor/path.ts';
import { pointsToSmoothBeziers, simplifyPointsRDP } from '../editor/vector-engine.ts';
import { normalizeStrokePressures, type StrokeSample } from './stroke-stabilizer.ts';

const r2 = (v: number) => Math.round(v * 100) / 100;

export interface PencilOptions {
  color: string;
  strokeWidth: number;
  tolerance?: number;
  autoCloseDist?: number;
}

/** 将手绘采样点列转化为干净、可继续锚点编辑的三次贝塞尔 PathNode */
export function samplesToPencilPathNode(rawSamples: StrokeSample[], opts: PencilOptions): PathNode | null {
  if (rawSamples.length < 2) return null;
  const pts: Point2D[] = rawSamples.map((s) => ({ x: s.x, y: s.y }));
  const simplified = simplifyPointsRDP(pts, opts.tolerance ?? 1.8);
  if (simplified.length < 2) return null;

  const first = simplified[0];
  const last = simplified[simplified.length - 1];
  const autoCloseDist = opts.autoCloseDist ?? 14;
  const closed = simplified.length >= 4 && Math.hypot(last.x - first.x, last.y - first.y) <= autoCloseDist;
  const finalPts = closed ? simplified.slice(0, -1) : simplified;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of finalPts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const localPts = finalPts.map((p) => ({ x: r2(p.x - minX), y: r2(p.y - minY) }));
  const anchors = pointsToSmoothBeziers(localPts, closed, 0.24);
  const d = beziersToPath(anchors, closed);

  return {
    id: newId('path'),
    type: 'path',
    name: '手绘路径',
    x: r2(minX),
    y: r2(minY),
    width: Math.max(0.5, r2(maxX - minX)),
    height: Math.max(0.5, r2(maxY - minY)),
    d,
    fill: { kind: 'none' },
    stroke: {
      color: opts.color,
      width: Math.max(0.5, r2(opts.strokeWidth)),
      cap: 'round',
      join: 'round',
    },
    closed,
  };
}

export interface VectorBrushOptions {
  color: string;
  baseWidth: number;
  preset: 'round' | 'calligraphy' | 'dry' | 'marker';
  pressureMode?: 'auto' | 'velocity' | 'pen';
}

/** 计算一条带压感采样的变宽闭合外轮廓包络线（世界坐标） */
export function buildVariableWidthOutline(
  samples: StrokeSample[],
  baseWidth: number,
  preset: 'round' | 'calligraphy' | 'dry' | 'marker',
): { left: Point2D[]; right: Point2D[]; widthProfile: WidthSample[] } {
  const n = samples.length;
  const left: Point2D[] = [];
  const right: Point2D[] = [];
  const widthProfile: WidthSample[] = [];
  const nibAngle = -Math.PI / 4; // 45° 书法平头笔尖角度

  for (let i = 0; i < n; i++) {
    const prev = samples[Math.max(0, i - 1)];
    const curr = samples[i];
    const next = samples[Math.min(n - 1, i + 1)];
    let tx = next.x - prev.x;
    let ty = next.y - prev.y;
    const len = Math.hypot(tx, ty);
    if (len < 1e-4) {
      tx = 1;
      ty = 0;
    } else {
      tx /= len;
      ty /= len;
    }

    // 法向量
    let nx = -ty;
    let ny = tx;
    let halfW = (baseWidth * Math.max(0.12, curr.pressure)) / 2;

    if (preset === 'calligraphy') {
      // 书法平头：固定笔尖朝向 45°，横细竖粗
      nx = Math.cos(nibAngle);
      ny = Math.sin(nibAngle);
      halfW = (baseWidth * (0.45 + 0.55 * curr.pressure)) / 2;
    } else if (preset === 'marker') {
      // 马克笔：宽度更均匀饱满
      halfW = (baseWidth * (0.78 + 0.22 * curr.pressure)) / 2;
    } else if (preset === 'dry') {
      // 干笔飞白：沿笔画加入确定性有机宽度波动
      const jitter = 0.72 + 0.36 * Math.abs(Math.sin(i * 1.73 + curr.x * 0.11));
      halfW = (baseWidth * curr.pressure * jitter) / 2;
    }

    halfW = Math.max(0.35, halfW);
    left.push({ x: curr.x + nx * halfW, y: curr.y + ny * halfW });
    right.push({ x: curr.x - nx * halfW, y: curr.y - ny * halfW });

    if (i === 0 || i === n - 1 || i % Math.max(1, Math.floor(n / 8)) === 0) {
      widthProfile.push({ t: r2(i / Math.max(1, n - 1)), width: r2(halfW * 2) });
    }
  }
  return { left, right, widthProfile };
}

/** 将手绘采样点列转化为压感变宽矢量画笔节点 BrushPathNode */
export function samplesToBrushPathNode(rawSamples: StrokeSample[], opts: VectorBrushOptions): BrushPathNode | null {
  if (rawSamples.length === 0) return null;
  const baseWidth = Math.max(1, opts.baseWidth);

  // 单点轻点 → 生成一个圆润墨点
  if (rawSamples.length === 1) {
    const p = rawSamples[0];
    const r = baseWidth / 2;
    const d = `M 0 ${r2(r)} A ${r2(r)} ${r2(r)} 0 1 1 ${r2(r * 2)} ${r2(r)} A ${r2(r)} ${r2(r)} 0 1 1 0 ${r2(r)} Z`;
    return {
      id: newId('brush'),
      type: 'brushPath',
      name: '压感笔触',
      x: r2(p.x - r),
      y: r2(p.y - r),
      width: Math.max(1, r2(r * 2)),
      height: Math.max(1, r2(r * 2)),
      d: `M ${r2(r)} ${r2(r)} L ${r2(r + 0.1)} ${r2(r)}`,
      outlineD: d,
      brushPreset: opts.preset,
      baseWidth,
      widthProfile: [{ t: 0, width: baseWidth }],
      fill: { kind: 'solid', color: opts.color },
      closed: true,
    };
  }

  // 过滤过近重复点，防止法向量抖动
  const filtered: StrokeSample[] = [rawSamples[0]];
  for (let i = 1; i < rawSamples.length; i++) {
    const last = filtered[filtered.length - 1];
    if (Math.hypot(rawSamples[i].x - last.x, rawSamples[i].y - last.y) >= 1.2 || i === rawSamples.length - 1) {
      filtered.push(rawSamples[i]);
    }
  }
  const normalized = normalizeStrokePressures(filtered, opts.pressureMode ?? 'auto');
  const { left, right, widthProfile } = buildVariableWidthOutline(normalized, baseWidth, opts.preset);

  const ringWorld: Point2D[] = [...left, ...right.reverse()];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of ringWorld) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const localOutline = ringWorld.map((p) => ({ x: r2(p.x - minX), y: r2(p.y - minY) }));
  const outlineSimplified = simplifyPointsRDP(localOutline, Math.max(0.4, baseWidth * 0.05));
  const outlineD = beziersToPath(pointsToSmoothBeziers(outlineSimplified, true, 0.2), true);

  const spineSimplified = simplifyPointsRDP(
    normalized.map((p) => ({ x: r2(p.x - minX), y: r2(p.y - minY) })),
    1.5,
  );
  const spineD = beziersToPath(pointsToSmoothBeziers(spineSimplified, false, 0.24), false);

  return {
    id: newId('brush'),
    type: 'brushPath',
    name: opts.preset === 'calligraphy' ? '书法笔触' : opts.preset === 'dry' ? '干笔笔触' : '压感笔触',
    x: r2(minX),
    y: r2(minY),
    width: Math.max(0.5, r2(maxX - minX)),
    height: Math.max(0.5, r2(maxY - minY)),
    d: spineD,
    outlineD,
    brushPreset: opts.preset,
    baseWidth,
    widthProfile,
    fill: { kind: 'solid', color: opts.color },
    closed: false,
  };
}
