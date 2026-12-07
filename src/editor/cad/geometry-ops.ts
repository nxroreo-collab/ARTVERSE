/**
 * Phase 2 CAD 精密几何修改与构图纯函数内核（零 React 依赖）：
 * - mirrorNodesAcrossLine：任意两点直线镜像（支持 rect/ellipse/line/polygon/path/group/bool）
 * - filletOrChamferNodes：高精度路径与图形倒圆角（三次贝塞尔圆弧拟合）与倒斜角
 * - determineOffsetDirection & offsetNodesInteractive：交互式内外侧判定 + Clipper 偏移预览
 * - buildPolylinePathNode & buildCircleEllipseNode：多段线（直线/圆弧混合）与精准画圆生成
 */
import type {
  EllipseNode,
  LineNode,
  Paint,
  PathNode,
  RectNode,
  SceneNode,
  Stroke,
  Unit,
} from '../../shared/design-schema.ts';
import {
  cloneNodeWithNewIds,
  createNode,
  findNode,
  newId,
  unionBounds,
} from '../../shared/design-schema.ts';
import { hasChildren, normalizeSelection, patchTree } from '../ops.ts';
import { beziersToPath, pathToBeziers, type BezierAnchor } from '../path.ts';
import {
  offsetNodeToPath,
  pointInClipperPaths,
  sampleNodeContours,
  shapeToLocalPathD,
} from '../vector-engine.ts';
import type { Point2D } from './modal-math.ts';

const r2 = (v: number) => {
  const n = Math.round(v * 100) / 100;
  return Object.is(n, -0) || Math.abs(n) < 1e-9 ? 0 : n;
};

function normRot(deg: number): number {
  let d = ((deg % 360) + 360) % 360;
  if (d > 180) d -= 360;
  return r2(d);
}

/* ------------------------------------------------------------------ 1. 任意轴镜像（MI） */

/** 将单个点关于过 p1→p2 的直线做刚体镜像反射 */
export function reflectPointAcrossLine(pt: Point2D, p1: Point2D, p2: Point2D): Point2D {
  const vx = p2.x - p1.x;
  const vy = p2.y - p1.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-8) return { x: r2(pt.x), y: r2(pt.y) };
  const ux = vx / Math.sqrt(lenSq);
  const uy = vy / Math.sqrt(lenSq);
  const dx = pt.x - p1.x;
  const dy = pt.y - p1.y;
  const proj = dx * ux + dy * uy;
  return {
    x: r2(p1.x + 2 * proj * ux - dx),
    y: r2(p1.y + 2 * proj * uy - dy),
  };
}

function localToWorld(
  node: Pick<SceneNode, 'x' | 'y' | 'width' | 'height' | 'rotation'>,
  lx: number,
  ly: number,
): Point2D {
  const cx = node.x + node.width / 2;
  const cy = node.y + node.height / 2;
  const deg = node.rotation ?? 0;
  if (!deg || Math.abs(deg) < 1e-6) {
    return { x: node.x + lx, y: node.y + ly };
  }
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = node.x + lx - cx;
  const dy = node.y + ly - cy;
  return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
}

function normalizeAnchorsToPath(
  anchors: BezierAnchor[],
  closed: boolean,
): { x: number; y: number; width: number; height: number; d: string } {
  const pts: Point2D[] = [];
  for (const a of anchors) {
    pts.push({ x: a.x, y: a.y });
    if (a.inHandle) pts.push(a.inHandle);
    if (a.outHandle) pts.push(a.outHandle);
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) {
    return { x: 0, y: 0, width: 1, height: 1, d: 'M 0 0' };
  }
  const width = Math.max(0.5, r2(maxX - minX));
  const height = Math.max(0.5, r2(maxY - minY));
  const local: BezierAnchor[] = anchors.map((a) => ({
    x: r2(a.x - minX),
    y: r2(a.y - minY),
    ...(a.inHandle ? { inHandle: { x: r2(a.inHandle.x - minX), y: r2(a.inHandle.y - minY) } } : {}),
    ...(a.outHandle ? { outHandle: { x: r2(a.outHandle.x - minX), y: r2(a.outHandle.y - minY) } } : {}),
    smooth: a.smooth,
  }));
  return { x: r2(minX), y: r2(minY), width, height, d: beziersToPath(local, closed) };
}

/** 对单个节点按任意两点镜像轴做镜像变换 */
export function mirrorNodeAcrossLine(node: SceneNode, p1: Point2D, p2: Point2D): SceneNode {
  const vx = p2.x - p1.x;
  const vy = p2.y - p1.y;
  if (Math.hypot(vx, vy) < 1e-4) return node;

  if (hasChildren(node)) {
    const children = node.children.map((c) => mirrorNodeAcrossLine(c, p1, p2));
    const b = unionBounds(children);
    return {
      ...node,
      x: b ? r2(b.x) : node.x,
      y: b ? r2(b.y) : node.y,
      width: b ? Math.max(0.5, r2(b.width)) : node.width,
      height: b ? Math.max(0.5, r2(b.height)) : node.height,
      children,
    } as SceneNode;
  }

  if (node.type === 'line') {
    const a = node.dir === 'trbl' ? localToWorld(node, 0, node.height) : localToWorld(node, 0, 0);
    const b = node.dir === 'trbl' ? localToWorld(node, node.width, 0) : localToWorld(node, node.width, node.height);
    const ma = reflectPointAcrossLine(a, p1, p2);
    const mb = reflectPointAcrossLine(b, p1, p2);
    const dx = mb.x - ma.x;
    const dy = mb.y - ma.y;
    const dir: LineNode['dir'] = dx * dy < -1e-6 ? 'trbl' : 'tlbr';
    return {
      ...node,
      x: r2(Math.min(ma.x, mb.x)),
      y: r2(Math.min(ma.y, mb.y)),
      width: r2(Math.abs(dx)),
      height: r2(Math.abs(dy)),
      dir,
      rotation: 0,
    };
  }

  if (node.type === 'path') {
    const parsed = pathToBeziers(node.d);
    if (parsed.anchors.length > 0) {
      const mirrored: BezierAnchor[] = parsed.anchors.map((a) => {
        const wAnchor = reflectPointAcrossLine(localToWorld(node, a.x, a.y), p1, p2);
        const wIn = a.inHandle ? reflectPointAcrossLine(localToWorld(node, a.inHandle.x, a.inHandle.y), p1, p2) : undefined;
        const wOut = a.outHandle ? reflectPointAcrossLine(localToWorld(node, a.outHandle.x, a.outHandle.y), p1, p2) : undefined;
        return {
          x: wAnchor.x,
          y: wAnchor.y,
          ...(wIn ? { inHandle: wIn } : {}),
          ...(wOut ? { outHandle: wOut } : {}),
          smooth: a.smooth,
        };
      });
      const norm = normalizeAnchorsToPath(mirrored, parsed.closed);
      return {
        ...node,
        x: norm.x,
        y: norm.y,
        width: norm.width,
        height: norm.height,
        d: norm.d,
        rotation: 0,
      };
    }
  }

  // 对称基本图形 / 文本 / 图片：镜像中心点 + 反射旋转角（2*axisAngle - rot）
  const axisDeg = (Math.atan2(vy, vx) * 180) / Math.PI;
  const cx = node.x + node.width / 2;
  const cy = node.y + node.height / 2;
  const mc = reflectPointAcrossLine({ x: cx, y: cy }, p1, p2);
  const nextRot = normRot(2 * axisDeg - (node.rotation ?? 0));
  return {
    ...node,
    x: r2(mc.x - node.width / 2),
    y: r2(mc.y - node.height / 2),
    rotation: nextRot,
  } as SceneNode;
}

/** 批量镜像选中节点：keepSource=true 保留原件（复制镜像），false 替换原件 */
export function mirrorNodesAcrossLine(
  nodes: SceneNode[],
  ids: readonly string[],
  p1: Point2D,
  p2: Point2D,
  keepSource = true,
): { nodes: SceneNode[]; newIds: string[] } {
  if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 1e-4) return { nodes, newIds: [] };
  const picked = normalizeSelection(nodes, ids);
  if (picked.length === 0) return { nodes, newIds: [] };

  if (!keepSource) {
    const set = new Set(picked);
    return {
      nodes: patchTree(nodes, set, (n) => (n.locked ? n : mirrorNodeAcrossLine(n, p1, p2))),
      newIds: [],
    };
  }

  const clones: SceneNode[] = [];
  for (const id of picked) {
    const src = findNode(nodes, id);
    if (!src || src.locked) continue;
    const cloned = cloneNodeWithNewIds(src, () => newId(src.type === 'group' || src.type === 'bool' ? 'g' : 'n'));
    clones.push(mirrorNodeAcrossLine(cloned, p1, p2));
  }
  return {
    nodes: [...nodes, ...clones],
    newIds: clones.map((c) => c.id),
  };
}

/* ------------------------------------------------------------------ 2. 倒圆角（F）与倒斜角（CHA） */

/**
 * 对折线顶点序列施加精确倒圆角（fillet）或倒斜角（chamfer），返回结构化 BezierAnchor 列表：
 * - fillet：在每个尖角处按圆弧半径 r 计算两切点 T1/T2，用三次贝塞尔系数 k = 4/3 * tan(sweep/4) 精准拟合圆弧
 * - chamfer：在每个尖角处沿两条邻边退距 d 得到 T1/T2，以直线相连
 */
export function buildFilletOrChamferAnchors(
  points: Point2D[],
  closed: boolean,
  mode: 'fillet' | 'chamfer',
  radiusOrDist: number,
): BezierAnchor[] {
  const n = points.length;
  if (n < 3 || radiusOrDist <= 0.05) {
    return points.map((p) => ({ x: r2(p.x), y: r2(p.y) }));
  }

  const out: BezierAnchor[] = [];
  for (let i = 0; i < n; i++) {
    const isCorner = closed || (i > 0 && i < n - 1);
    const curr = points[i];
    if (!isCorner) {
      out.push({ x: r2(curr.x), y: r2(curr.y) });
      continue;
    }

    const prev = points[(i - 1 + n) % n];
    const next = points[(i + 1) % n];
    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 < 0.2 || len2 < 0.2) {
      out.push({ x: r2(curr.x), y: r2(curr.y) });
      continue;
    }

    const u1x = v1x / len1;
    const u1y = v1y / len1;
    const u2x = v2x / len2;
    const u2y = v2y / len2;
    const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
    const cornerAngle = Math.acos(dot); // 0 ~ pi
    // 共线或几乎 180° 平角无需倒角
    if (cornerAngle < 0.03 || Math.PI - cornerAngle < 0.03) {
      out.push({ x: r2(curr.x), y: r2(curr.y) });
      continue;
    }

    // 限制每条边最多消费 48% 长度，避免相邻倒角重叠交叉
    const maxTrim = Math.min(len1, len2) * 0.48;

    if (mode === 'chamfer') {
      const trim = Math.min(radiusOrDist, maxTrim);
      if (trim < 0.05) {
        out.push({ x: r2(curr.x), y: r2(curr.y) });
        continue;
      }
      const t1 = { x: r2(curr.x + u1x * trim), y: r2(curr.y + u1y * trim) };
      const t2 = { x: r2(curr.x + u2x * trim), y: r2(curr.y + u2y * trim) };
      out.push({ x: t1.x, y: t1.y });
      out.push({ x: t2.x, y: t2.y });
      continue;
    }

    // fillet 圆角：tan(cornerAngle / 2) = r / trim => trim = r / tan(cornerAngle / 2)
    const halfAngle = cornerAngle / 2;
    const tanHalf = Math.tan(halfAngle);
    const idealTrim = radiusOrDist / tanHalf;
    const trim = Math.min(idealTrim, maxTrim);
    const actualR = trim * tanHalf;
    if (trim < 0.05 || actualR < 0.05) {
      out.push({ x: r2(curr.x), y: r2(curr.y) });
      continue;
    }

    const t1 = { x: curr.x + u1x * trim, y: curr.y + u1y * trim };
    const t2 = { x: curr.x + u2x * trim, y: curr.y + u2y * trim };
    // 圆弧扫过角 sweep = pi - cornerAngle，标准三次贝塞尔柄长 h = R * (4/3) * tan(sweep/4)
    const sweep = Math.PI - cornerAngle;
    const handleLen = actualR * (4 / 3) * Math.tan(sweep / 4);
    // T1 离开切方向为 -u1（朝向顶点 curr），T2 进入切方向为 -u2（来自顶点 curr）
    const h1 = { x: r2(t1.x - u1x * handleLen), y: r2(t1.y - u1y * handleLen) };
    const h2 = { x: r2(t2.x - u2x * handleLen), y: r2(t2.y - u2y * handleLen) };
    out.push({ x: r2(t1.x), y: r2(t1.y), outHandle: h1 });
    out.push({ x: r2(t2.x), y: r2(t2.y), inHandle: h2 });
  }

  return out;
}

/** 对单个图形节点（rect / polygon / path）应用倒圆角或倒斜角 */
export function filletOrChamferNode(
  node: SceneNode,
  mode: 'fillet' | 'chamfer',
  value: number,
): SceneNode {
  if (value <= 0.05 || node.locked) return node;

  // 矩形倒圆角可直接保留为原生 RectNode（保持可编辑性）
  if (node.type === 'rect' && mode === 'fillet') {
    const maxR = Math.min(node.width, node.height) / 2;
    const r = r2(Math.min(value, maxR));
    const next: RectNode = { ...node, cornerRadius: r };
    delete next.cornerRadii;
    return next;
  }

  // 矩形倒斜角 → 转为精准斜角 PathNode
  if (node.type === 'rect' && mode === 'chamfer') {
    const corners: Point2D[] = [
      { x: 0, y: 0 },
      { x: node.width, y: 0 },
      { x: node.width, y: node.height },
      { x: 0, y: node.height },
    ];
    const anchors = buildFilletOrChamferAnchors(corners, true, 'chamfer', value);
    const pathNode: PathNode = {
      id: node.id,
      type: 'path',
      name: node.name ? `${node.name} 倒斜角` : '倒斜角路径',
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
      rotation: node.rotation,
      opacity: node.opacity,
      fill: node.fill,
      ...(node.stroke ? { stroke: node.stroke } : {}),
      d: beziersToPath(anchors, true),
      closed: true,
    };
    return pathNode;
  }

  if (node.type === 'polygon') {
    const localD = shapeToLocalPathD(node);
    if (!localD) return node;
    const parsed = pathToBeziers(localD);
    const pts = parsed.anchors.map((a) => ({ x: a.x, y: a.y }));
    const anchors = buildFilletOrChamferAnchors(pts, true, mode, value);
    const pathNode: PathNode = {
      id: node.id,
      type: 'path',
      name: node.name ? `${node.name} ${mode === 'fillet' ? '倒圆角' : '倒斜角'}` : '倒角路径',
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
      rotation: node.rotation,
      opacity: node.opacity,
      fill: node.fill,
      ...(node.stroke ? { stroke: node.stroke } : {}),
      d: beziersToPath(anchors, true),
      closed: true,
    };
    return pathNode;
  }

  if (node.type === 'path') {
    const parsed = pathToBeziers(node.d);
    if (parsed.anchors.length < 3) return node;
    const pts = parsed.anchors.map((a) => ({ x: a.x, y: a.y }));
    const anchors = buildFilletOrChamferAnchors(pts, parsed.closed, mode, value);
    return {
      ...node,
      d: beziersToPath(anchors, parsed.closed),
    };
  }

  return node;
}

/** 批量对选中节点应用倒圆角或倒斜角 */
export function filletOrChamferNodes(
  nodes: SceneNode[],
  ids: readonly string[],
  mode: 'fillet' | 'chamfer',
  value: number,
): SceneNode[] {
  if (value <= 0.05) return nodes;
  const set = new Set(normalizeSelection(nodes, ids));
  return patchTree(nodes, set, (n) => filletOrChamferNode(n, mode, value));
}

/* ------------------------------------------------------------------ 3. 交互式偏移（O） */

/**
 * 判定光标相对目标图形位于外侧（+1）还是内侧（-1）：
 * - 闭合轮廓：点在多边形内返回 -1（内缩），点在外部返回 +1（外扩）
 * - 开放路径/直线：按默认正值外扩（距离由用户输入正负控制）
 */
export function determineOffsetSide(node: SceneNode, cursor: Point2D): 1 | -1 {
  const { paths, closed } = sampleNodeContours(node);
  if (paths.length === 0) return 1;
  if (closed) {
    return pointInClipperPaths(paths, cursor.x, cursor.y) ? -1 : 1;
  }
  return 1;
}

/** 批量生成交互式偏移结果节点（附加到现有节点列表中） */
export function offsetNodesInteractive(
  nodes: SceneNode[],
  ids: readonly string[],
  distance: number,
  cursor: Point2D,
  join: 'round' | 'miter' | 'square' = 'round',
  explicitSigned = false,
): { nodes: SceneNode[]; newIds: string[] } {
  if (!Number.isFinite(distance) || Math.abs(distance) < 0.05) return { nodes, newIds: [] };
  const picked = normalizeSelection(nodes, ids);
  const created: PathNode[] = [];
  for (const id of picked) {
    const src = findNode(nodes, id);
    if (!src || src.locked) continue;
    const signedDelta = explicitSigned ? distance : Math.abs(distance) * determineOffsetSide(src, cursor);
    const out = offsetNodeToPath(src, signedDelta, join);
    if (out) {
      // 偏移结果默认保留原图形描边或给清晰轮廓线，避免白底填充遮盖原件
      const srcStroke = 'stroke' in src ? (src as { stroke?: Stroke }).stroke : undefined;
      created.push({
        ...out,
        fill: { kind: 'none' },
        stroke: srcStroke ?? { color: '#ef4444', width: 1.5 },
      });
    }
  }
  if (created.length === 0) return { nodes, newIds: [] };
  return {
    nodes: [...nodes, ...created],
    newIds: created.map((c) => c.id),
  };
}

/* ------------------------------------------------------------------ 4. 精准画圆（C）与多段线（PL） */

/** 按圆心与半径创建标准正圆 EllipseNode */
export function buildCircleEllipseNode(
  center: Point2D,
  radius: number,
  unit: Unit,
  opts?: { fill?: Paint; stroke?: Stroke },
): EllipseNode {
  const r = Math.max(0.5, r2(radius));
  const d = r2(r * 2);
  const base = createNode('ellipse', {
    x: r2(center.x - r),
    y: r2(center.y - r),
    width: d,
    height: d,
    unit,
  }) as EllipseNode;
  return {
    ...base,
    name: `圆 R${r}`,
    ...(opts?.fill ? { fill: opts.fill } : {}),
    ...(opts?.stroke ? { stroke: opts.stroke } : {}),
  };
}

export interface PolylineSegment {
  end: Point2D;
  kind: 'line' | 'arc';
  /** 圆弧鼓起方向：1 为顺时针侧，-1 为逆时针侧 */
  arcBulge?: number;
}

/**
 * 将一段圆弧（起点 p1、终点 p2、凸度 bulge，bulge = tan(sweep/4)）转为单个三次贝塞尔控制点对。
 * 当 bulge=0.5 时对应约 106° 优美圆弧，bulge=1 为标准半圆（180°）。
 */
export function arcSegmentToCubicHandles(
  p1: Point2D,
  p2: Point2D,
  bulge = 0.5,
): { c1: Point2D; c2: Point2D } {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-4 || Math.abs(bulge) < 1e-4) {
    return {
      c1: { x: r2(p1.x + dx / 3), y: r2(p1.y + dy / 3) },
      c2: { x: r2(p1.x + (dx * 2) / 3), y: r2(p1.y + (dy * 2) / 3) },
    };
  }
  // 半圆弧精确贝塞尔控制柄：垂直于弦方向偏移 h = (2/3) * bulge * chord
  const nx = -dy / chord;
  const ny = dx / chord;
  const sag = bulge * (chord / 2);
  // 用等腰对称三次贝塞尔精确拟合圆弧中点高度 sag：中点高度 = 0.75 * h => h = sag * 4/3
  const h = (sag * 4) / 3;
  // 控制点沿弦向内缩 1/6 以拟合更圆润的圆弧曲率
  const t = 0.16;
  return {
    c1: { x: r2(p1.x + dx * t + nx * h), y: r2(p1.y + dy * t + ny * h) },
    c2: { x: r2(p2.x - dx * t + nx * h), y: r2(p2.y - dy * t + ny * h) },
  };
}

/** 将多段线起点 + 线段/圆弧段列表转为世界坐标 SVG path d（供实时预览） */
export function buildPolylineWorldSvgD(
  start: Point2D,
  segments: PolylineSegment[],
  closed = false,
): string {
  if (segments.length === 0) return `M ${r2(start.x)} ${r2(start.y)}`;
  const parts: string[] = [`M ${r2(start.x)} ${r2(start.y)}`];
  let prev = start;
  for (const seg of segments) {
    if (seg.kind === 'arc') {
      const { c1, c2 } = arcSegmentToCubicHandles(prev, seg.end, seg.arcBulge ?? 0.5);
      parts.push(`C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${r2(seg.end.x)} ${r2(seg.end.y)}`);
    } else {
      parts.push(`L ${r2(seg.end.x)} ${r2(seg.end.y)}`);
    }
    prev = seg.end;
  }
  if (closed) parts.push('Z');
  return parts.join(' ');
}

/** 将多段线转为归一化局部坐标的 PathNode */
export function buildPolylinePathNode(
  start: Point2D,
  segments: PolylineSegment[],
  closed: boolean,
  unit: Unit,
  opts?: { strokeColor?: string; strokeWidth?: number },
): PathNode | null {
  if (segments.length === 0) return null;
  const allPts: Point2D[] = [start];
  let prev = start;
  const resolved: { seg: PolylineSegment; c1?: Point2D; c2?: Point2D }[] = [];
  for (const seg of segments) {
    if (seg.kind === 'arc') {
      const { c1, c2 } = arcSegmentToCubicHandles(prev, seg.end, seg.arcBulge ?? 0.5);
      allPts.push(c1, c2, seg.end);
      resolved.push({ seg, c1, c2 });
    } else {
      allPts.push(seg.end);
      resolved.push({ seg });
    }
    prev = seg.end;
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of allPts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const width = Math.max(0.5, r2(maxX - minX));
  const height = Math.max(0.5, r2(maxY - minY));
  const parts: string[] = [`M ${r2(start.x - minX)} ${r2(start.y - minY)}`];
  for (const item of resolved) {
    const e = item.seg.end;
    if (item.seg.kind === 'arc' && item.c1 && item.c2) {
      parts.push(
        `C ${r2(item.c1.x - minX)} ${r2(item.c1.y - minY)} ${r2(item.c2.x - minX)} ${r2(item.c2.y - minY)} ${r2(e.x - minX)} ${r2(e.y - minY)}`,
      );
    } else {
      parts.push(`L ${r2(e.x - minX)} ${r2(e.y - minY)}`);
    }
  }
  if (closed) parts.push('Z');

  const base = createNode('path', { x: r2(minX), y: r2(minY), width, height, unit }) as PathNode;
  return {
    ...base,
    name: closed ? '闭合多段线' : '多段线',
    d: parts.join(' '),
    closed,
    fill: closed ? { kind: 'solid', color: '#e0e7ff', opacity: 0.35 } : { kind: 'none' },
    stroke: {
      color: opts?.strokeColor ?? '#1e293b',
      width: opts?.strokeWidth ?? (unit === 'mm' ? 1 : 2),
      join: 'round',
      cap: 'round',
    },
  };
}
