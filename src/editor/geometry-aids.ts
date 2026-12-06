/**
 * 画布辅助纯计算引擎：
 * - 标尺主/次刻度自适应生成（支持自定义原点零点）
 * - 智能吸附（画板/对象边缘与中心、参考线、等距吸附、网格吸附）
 * - Alt 悬停实时测距（Smart Measure）
 * - 专业参考线预设生成器（中心十字、三分九宫格、安全区/边距、行列网格）
 */
import type { Guide, Page, Rect } from '../shared/design-schema.ts';

export interface RulerTick {
  /** 世界坐标（用于定位：pos * zoom + viewOffset） */
  world: number;
  /** 相对当前标尺原点的显示值 */
  value: number;
  major: boolean;
}

export interface RulerTicksResult {
  step: number;
  subDivisions: number;
  ticks: RulerTick[];
}

const RULER_STEPS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000];

const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * 计算单轴标尺的主刻度与次刻度。
 * @param viewOffset 视口平移（view.x 或 view.y）
 * @param zoom 缩放倍率
 * @param viewportSize 视口像素尺寸（宽或高）
 * @param originWorld 当前标尺 0 点对应的世界坐标（默认画板左上角 + 用户自定义偏移）
 */
export function computeRulerTicks(
  viewOffset: number,
  zoom: number,
  viewportSize: number,
  originWorld = 0,
): RulerTicksResult {
  if (zoom <= 0 || viewportSize <= 0) return { step: 50, subDivisions: 5, ticks: [] };
  const step = RULER_STEPS.find((c) => c * zoom >= 64) ?? 10000;
  const subDivisions = step * zoom >= 90 ? 10 : step * zoom >= 45 ? 5 : 2;
  const subStep = step / subDivisions;

  const startWorld = -viewOffset / zoom;
  const endWorld = startWorld + viewportSize / zoom;
  const startRel = startWorld - originWorld;
  const endRel = endWorld - originWorld;

  const firstIdx = Math.floor(startRel / subStep);
  const lastIdx = Math.ceil(endRel / subStep);
  const ticks: RulerTick[] = [];
  // 防止极端参数产生过多 DOM
  const maxCount = 600;
  if (lastIdx - firstIdx > maxCount) {
    const firstMajor = Math.floor(startRel / step);
    const lastMajor = Math.ceil(endRel / step);
    for (let i = firstMajor; i <= lastMajor; i++) {
      const value = round2(i * step);
      ticks.push({ world: round2(originWorld + value), value, major: true });
    }
    return { step, subDivisions: 1, ticks };
  }

  for (let i = firstIdx; i <= lastIdx; i++) {
    const major = ((i % subDivisions) + subDivisions) % subDivisions === 0;
    const value = round2(i * subStep);
    ticks.push({
      world: round2(originWorld + value),
      value: Object.is(value, -0) ? 0 : value,
      major,
    });
  }
  return { step, subDivisions, ticks };
}

/* ------------------------------------------------------------------ 吸附引擎 */

export interface SnapResult {
  dx: number;
  dy: number;
  gv: number[];
  gh: number[];
}

export interface SnapOptions {
  moving: Rect;
  targets: Rect[];
  guideLines: { v: number[]; h: number[] };
  frame: Rect;
  threshold: number;
  enableGuides?: boolean;
}

/** 边缘/中心智能吸附（对齐对象、画板与可见参考线） */
export function computeSnap(opts: SnapOptions): SnapResult {
  const { moving, targets, guideLines, frame, threshold, enableGuides = true } = opts;
  const mv = [moving.x, moving.x + moving.width / 2, moving.x + moving.width];
  const mh = [moving.y, moving.y + moving.height / 2, moving.y + moving.height];

  const candV = [frame.x, frame.x + frame.width / 2, frame.x + frame.width];
  const candH = [frame.y, frame.y + frame.height / 2, frame.y + frame.height];
  if (enableGuides) {
    candV.push(...guideLines.v);
    candH.push(...guideLines.h);
  }
  for (const t of targets) {
    candV.push(t.x, t.x + t.width / 2, t.x + t.width);
    candH.push(t.y, t.y + t.height / 2, t.y + t.height);
  }

  let bv: { d: number; line: number } | null = null;
  for (const m of mv) {
    for (const c of candV) {
      const d = c - m;
      if (Math.abs(d) <= threshold && (!bv || Math.abs(d) < Math.abs(bv.d))) bv = { d, line: c };
    }
  }
  let bh: { d: number; line: number } | null = null;
  for (const m of mh) {
    for (const c of candH) {
      const d = c - m;
      if (Math.abs(d) <= threshold && (!bh || Math.abs(d) < Math.abs(bh.d))) bh = { d, line: c };
    }
  }
  return { dx: bv?.d ?? 0, dy: bh?.d ?? 0, gv: bv ? [bv.line] : [], gh: bh ? [bh.line] : [] };
}

/**
 * 等距吸附：当移动对象位于左右（或上下）两个相邻对象之间且间距接近相等时吸附。
 * 返回增量修正值 delta（调用方应累加 `dx += eq.delta`，切勿直接覆写）。
 */
export function computeEqualSpacingSnap(
  moving: Rect,
  others: Rect[],
  axis: 'h' | 'v',
  tol: number,
): { delta: number; lines: number[]; gap: number } | null {
  if (axis === 'h') {
    // 优先考虑在垂直方向上有投影重叠的相邻对象
    const overlapping = others.filter((r) => r.y < moving.y + moving.height && r.y + r.height > moving.y);
    const pool = overlapping.length >= 2 ? overlapping : others;
    const left = pool
      .filter((r) => r.x + r.width <= moving.x + 0.01)
      .sort((a, b) => b.x + b.width - (a.x + a.width))[0];
    const right = pool
      .filter((r) => r.x >= moving.x + moving.width - 0.01)
      .sort((a, b) => a.x - b.x)[0];
    if (!left || !right) return null;
    const targetX = (left.x + left.width + right.x - moving.width) / 2;
    const delta = targetX - moving.x;
    if (Math.abs(delta) > tol) return null;
    const gap = round2(targetX - (left.x + left.width));
    return { delta, lines: [left.x + left.width, targetX, targetX + moving.width, right.x], gap };
  }
  const overlapping = others.filter((r) => r.x < moving.x + moving.width && r.x + r.width > moving.x);
  const pool = overlapping.length >= 2 ? overlapping : others;
  const top = pool
    .filter((r) => r.y + r.height <= moving.y + 0.01)
    .sort((a, b) => b.y + b.height - (a.y + a.height))[0];
  const bottom = pool
    .filter((r) => r.y >= moving.y + moving.height - 0.01)
    .sort((a, b) => a.y - b.y)[0];
  if (!top || !bottom) return null;
  const targetY = (top.y + top.height + bottom.y - moving.height) / 2;
  const delta = targetY - moving.y;
  if (Math.abs(delta) > tol) return null;
  const gap = round2(targetY - (top.y + top.height));
  return { delta, lines: [top.y + top.height, targetY, targetY + moving.height, bottom.y], gap };
}

/** 吸附单个坐标值（用于缩放手柄、参考线拖拽） */
export function snapScalar(value: number, candidates: number[], threshold: number): { value: number; snapped: number | null } {
  let best: { d: number; line: number } | null = null;
  for (const c of candidates) {
    const d = c - value;
    if (Math.abs(d) <= threshold && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, line: c };
  }
  return best ? { value: best.line, snapped: best.line } : { value, snapped: null };
}

/** Shift 拖拽轴向约束（0° / 45° / 90°） */
export function constrainAxisDelta(dx: number, dy: number): { dx: number; dy: number } {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax === 0 && ay === 0) return { dx: 0, dy: 0 };
  const angle = Math.atan2(ay, ax) * (180 / Math.PI);
  if (angle < 22.5) return { dx, dy: 0 };
  if (angle > 67.5) return { dx: 0, dy };
  const d = Math.max(ax, ay);
  return { dx: Math.sign(dx) * d, dy: Math.sign(dy) * d };
}

/* ------------------------------------------------------------------ Alt 实时测距 */

export interface MeasureLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  distance: number;
  axis: 'h' | 'v';
}

/**
 * 计算源矩形（选区）到目标矩形（另一对象或画板）的精确测距线。
 * - 若 source 完全在 target 内部（例如对象相对画板）：返回上/下/左/右 4 条内边距线。
 * - 若分离或部分重叠：返回水平与垂直方向最近间距线。
 */
export function computeMeasureGuides(source: Rect, target: Rect): MeasureLine[] {
  const lines: MeasureLine[] = [];
  const sCx = source.x + source.width / 2;
  const sCy = source.y + source.height / 2;
  const sR = source.x + source.width;
  const sB = source.y + source.height;
  const tR = target.x + target.width;
  const tB = target.y + target.height;

  const inside = source.x >= target.x && sR <= tR && source.y >= target.y && sB <= tB;
  if (inside) {
    const left = round2(source.x - target.x);
    const right = round2(tR - sR);
    const top = round2(source.y - target.y);
    const bottom = round2(tB - sB);
    if (left > 0.05) lines.push({ x1: target.x, y1: sCy, x2: source.x, y2: sCy, distance: left, axis: 'h' });
    if (right > 0.05) lines.push({ x1: sR, y1: sCy, x2: tR, y2: sCy, distance: right, axis: 'h' });
    if (top > 0.05) lines.push({ x1: sCx, y1: target.y, x2: sCx, y2: source.y, distance: top, axis: 'v' });
    if (bottom > 0.05) lines.push({ x1: sCx, y1: sB, x2: sCx, y2: tB, distance: bottom, axis: 'v' });
    return lines;
  }

  // 水平间距
  if (sR < target.x) {
    lines.push({ x1: sR, y1: sCy, x2: target.x, y2: sCy, distance: round2(target.x - sR), axis: 'h' });
  } else if (tR < source.x) {
    lines.push({ x1: tR, y1: sCy, x2: source.x, y2: sCy, distance: round2(source.x - tR), axis: 'h' });
  }
  // 垂直间距
  if (sB < target.y) {
    lines.push({ x1: sCx, y1: sB, x2: sCx, y2: target.y, distance: round2(target.y - sB), axis: 'v' });
  } else if (tB < source.y) {
    lines.push({ x1: sCx, y1: tB, x2: sCx, y2: source.y, distance: round2(source.y - tB), axis: 'v' });
  }
  return lines;
}

/* ------------------------------------------------------------------ 参考线预设生成 */

export type GuidePresetKind = 'center' | 'thirds' | 'margins' | 'grid';

export function generateGuidePresets(
  page: Pick<Page, 'id' | 'x' | 'y' | 'width' | 'height'>,
  preset: GuidePresetKind,
  opts?: { margin?: number; cols?: number; rows?: number },
): Omit<Guide, 'id'>[] {
  const pageId = page.id;
  switch (preset) {
    case 'center':
      return [
        { axis: 'x', position: round2(page.x + page.width / 2), pageId },
        { axis: 'y', position: round2(page.y + page.height / 2), pageId },
      ];
    case 'thirds':
      return [
        { axis: 'x', position: round2(page.x + page.width / 3), pageId },
        { axis: 'x', position: round2(page.x + (page.width * 2) / 3), pageId },
        { axis: 'y', position: round2(page.y + page.height / 3), pageId },
        { axis: 'y', position: round2(page.y + (page.height * 2) / 3), pageId },
      ];
    case 'margins': {
      const m = Math.max(0, Math.min(opts?.margin ?? Math.round(Math.min(page.width, page.height) * 0.06), Math.min(page.width, page.height) / 2 - 0.5));
      if (m <= 0) return [];
      return [
        { axis: 'x', position: round2(page.x + m), pageId },
        { axis: 'x', position: round2(page.x + page.width - m), pageId },
        { axis: 'y', position: round2(page.y + m), pageId },
        { axis: 'y', position: round2(page.y + page.height - m), pageId },
      ];
    }
    case 'grid': {
      const cols = Math.max(1, Math.min(24, Math.round(opts?.cols ?? 4)));
      const rows = Math.max(1, Math.min(24, Math.round(opts?.rows ?? 4)));
      const out: Omit<Guide, 'id'>[] = [];
      for (let i = 1; i < cols; i++) {
        out.push({ axis: 'x', position: round2(page.x + (page.width * i) / cols), pageId });
      }
      for (let j = 1; j < rows; j++) {
        out.push({ axis: 'y', position: round2(page.y + (page.height * j) / rows), pageId });
      }
      return out;
    }
  }
}

/* ------------------------------------------------------------------ 9 点基准锚点计算 */

export type RefAnchor = 'tl' | 'tc' | 'tr' | 'ml' | 'mc' | 'mr' | 'bl' | 'bc' | 'br';

export function anchorFactors(anchor: RefAnchor): { fx: number; fy: number } {
  const fx = anchor[1] === 'l' ? 0 : anchor[1] === 'c' ? 0.5 : 1;
  const fy = anchor[0] === 't' ? 0 : anchor[0] === 'm' ? 0.5 : 1;
  return { fx, fy };
}

/** 按 9 点锚点读取包围盒参考坐标 */
export function rectAnchorPoint(rect: Rect, anchor: RefAnchor): { x: number; y: number } {
  const { fx, fy } = anchorFactors(anchor);
  return { x: rect.x + rect.width * fx, y: rect.y + rect.height * fy };
}

/** 按 9 点锚点调整尺寸，保持锚点在世界坐标中固定不动 */
export function resizeRectByAnchor(rect: Rect, nextWidth: number, nextHeight: number, anchor: RefAnchor): Rect {
  const { fx, fy } = anchorFactors(anchor);
  const w = Math.max(0.5, nextWidth);
  const h = Math.max(0.5, nextHeight);
  return {
    x: round2(rect.x + (rect.width - w) * fx),
    y: round2(rect.y + (rect.height - h) * fy),
    width: round2(w),
    height: round2(h),
  };
}
