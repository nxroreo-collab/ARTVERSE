/**
 * 编辑器数值处理与 CAD 几何纯计算引擎：
 * - 数字智能格式化（去除无意义尾零与 -0，最多保留指定小数位）
 * - 安全四则算术表达式解析器（支持 + - * / × ÷ () %，不依赖 eval）
 * - CAD 风格两步自由绘制 + 单/双维度锁定几何计算（含直线四向 tlbr/trbl 与极轴吸附）
 */
import type { Rect } from '../shared/design-schema.ts';
import type { ShapeTool } from './types.ts';

const round2 = (v: number) => {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) || Math.abs(r) < 1e-9 ? 0 : r;
};

/** 格式化数字显示：最多保留 maxDecimals 位小数并自动去除尾零 */
export function formatCleanNumber(value: number, maxDecimals = 2): string {
  if (!Number.isFinite(value)) return '0';
  const factor = 10 ** Math.max(0, Math.min(6, Math.round(maxDecimals)));
  const rounded = Math.round(value * factor) / factor;
  if (Object.is(rounded, -0) || Math.abs(rounded) < 1e-9) return '0';
  return String(rounded);
}

/* ------------------------------------------------------------------ 安全算术表达式解析 */

type Token =
  | { type: 'num'; value: number }
  | { type: 'op'; value: '+' | '-' | '*' | '/' | '%' }
  | { type: 'lparen' }
  | { type: 'rparen' };

function tokenizeExpr(raw: string): Token[] | null {
  const src = raw
    .trim()
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/－/g, '-')
    .replace(/＋/g, '+');
  if (!src) return null;

  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t') {
      i++;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      let j = i;
      let dots = 0;
      while (j < src.length && ((src[j] >= '0' && src[j] <= '9') || src[j] === '.')) {
        if (src[j] === '.') dots++;
        j++;
      }
      if (dots > 1) return null;
      const slice = src.slice(i, j);
      if (slice === '.') return null;
      const num = Number(slice);
      if (!Number.isFinite(num)) return null;
      tokens.push({ type: 'num', value: num });
      i = j;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%') {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i++;
      continue;
    }
    return null;
  }
  return tokens.length > 0 ? tokens : null;
}

/**
 * 安全解析并计算四则算术表达式，如 "261.63/2"、"100+50*2"、"(800-40)/3"。
 * 无效表达式或除零返回 null。
 */
export function evaluateNumericExpr(input: string): number | null {
  const tokens = tokenizeExpr(input);
  if (!tokens) return null;

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseExpr(): number | null {
    let left = parseTerm();
    if (left === null) return null;
    while (true) {
      const t = peek();
      if (t && t.type === 'op' && (t.value === '+' || t.value === '-')) {
        consume();
        const right = parseTerm();
        if (right === null) return null;
        left = t.value === '+' ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  }

  function parseTerm(): number | null {
    let left = parseUnary();
    if (left === null) return null;
    while (true) {
      const t = peek();
      if (t && t.type === 'op' && (t.value === '*' || t.value === '/')) {
        consume();
        const right = parseUnary();
        if (right === null) return null;
        if (t.value === '/') {
          if (Math.abs(right) < 1e-12) return null;
          left = left / right;
        } else {
          left = left * right;
        }
      } else {
        break;
      }
    }
    return left;
  }

  function parseUnary(): number | null {
    const t = peek();
    if (t && t.type === 'op' && (t.value === '+' || t.value === '-')) {
      consume();
      const val = parseUnary();
      if (val === null) return null;
      return t.value === '-' ? -val : val;
    }
    return parsePostfix();
  }

  function parsePostfix(): number | null {
    let val = parsePrimary();
    if (val === null) return null;
    while (true) {
      const t = peek();
      if (t && t.type === 'op' && t.value === '%') {
        consume();
        val = val / 100;
      } else {
        break;
      }
    }
    return val;
  }

  function parsePrimary(): number | null {
    const t = peek();
    if (!t) return null;
    if (t.type === 'num') {
      consume();
      return t.value;
    }
    if (t.type === 'lparen') {
      consume();
      const inner = parseExpr();
      if (inner === null) return null;
      const close = peek();
      if (!close || close.type !== 'rparen') return null;
      consume();
      return inner;
    }
    return null;
  }

  const result = parseExpr();
  if (result === null || pos !== tokens.length || !Number.isFinite(result)) return null;
  return Object.is(result, -0) ? 0 : result;
}

/* ------------------------------------------------------------------ CAD 几何计算 */

export interface CadShapeGeometryInput {
  tool: ShapeTool;
  start: { x: number; y: number };
  cursor: { x: number; y: number };
  shiftKey: boolean;
  altKey: boolean;
  /** CAD 正交模式（F8）：强制约束水平/垂直 0°/90°/180°/-90° */
  ortho?: boolean;
  /** CAD 极轴追踪（F10）：在容差范围内自动吸附步进角 */
  polar?: boolean;
  /** 极轴步进角（默认 15°） */
  polarStepDeg?: number;
  /** 矩形/椭圆等为宽；直线为长度 */
  lockedFirst?: number | null;
  /** 矩形/椭圆等为高；直线为角度（度） */
  lockedSecond?: number | null;
}

export interface CadGeometryResult {
  rect: Rect;
  p1: { x: number; y: number };
  p2: { x: number; y: number };
  lineDir: 'tlbr' | 'trbl';
  length: number;
  angleDeg: number;
  guideKind?: 'none' | 'ortho' | 'polar' | 'locked-angle';
  guideAngleDeg?: number | null;
}

/** 根据锚点与目标点，按正交（F8 / Shift）或极轴（F10）约束输出目标点坐标（供钢笔/自由绘图共用） */
export function constrainPointWithOrtho(
  anchor: { x: number; y: number },
  target: { x: number; y: number },
  opts: { ortho?: boolean; shiftKey?: boolean; polar?: boolean; polarStepDeg?: number; polarToleranceDeg?: number },
): { point: { x: number; y: number }; guideKind: 'none' | 'ortho' | 'polar'; guideAngleDeg: number | null } {
  const dx = target.x - anchor.x;
  const dy = target.y - anchor.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-4) return { point: { x: round2(target.x), y: round2(target.y) }, guideKind: 'none', guideAngleDeg: null };

  if (opts.ortho || opts.shiftKey) {
    if (Math.abs(dx) >= Math.abs(dy)) {
      const angle = dx < 0 ? 180 : 0;
      return { point: { x: round2(target.x), y: round2(anchor.y) }, guideKind: 'ortho', guideAngleDeg: angle };
    }
    const angle = dy < 0 ? -90 : 90;
    return { point: { x: round2(anchor.x), y: round2(target.y) }, guideKind: 'ortho', guideAngleDeg: angle };
  }

  if (opts.polar) {
    const step = opts.polarStepDeg && opts.polarStepDeg > 0 ? opts.polarStepDeg : 15;
    const tol = opts.polarToleranceDeg ?? 4;
    const rawAngle = (Math.atan2(dy, dx) * 180) / Math.PI;
    const snapped = Math.round(rawAngle / step) * step;
    if (Math.abs(rawAngle - snapped) <= tol) {
      const a = normalizeDeg(snapped);
      const rad = (a * Math.PI) / 180;
      const proj = Math.max(0, dx * Math.cos(rad) + dy * Math.sin(rad));
      return {
        point: { x: round2(anchor.x + Math.cos(rad) * proj), y: round2(anchor.y + Math.sin(rad) * proj) },
        guideKind: 'polar',
        guideAngleDeg: a,
      };
    }
  }

  return { point: { x: round2(target.x), y: round2(target.y) }, guideKind: 'none', guideAngleDeg: null };
}

/** 缩放自适应网格主步长：无论缩放到 5% 还是 2000%，网格屏幕像素间距始终保持清晰可读 */
export function computeAdaptiveGridStep(baseGrid: number, zoom: number, minScreenPx = 22): number {
  let step = Math.max(1, baseGrid);
  if (!Number.isFinite(zoom) || zoom <= 0) return step;
  const factors = [2, 2.5, 2]; // 1 -> 2 -> 5 -> 10 -> 20 -> 50 -> 100 ...
  let guard = 0;
  while (step * zoom < minScreenPx && guard < 18) {
    step *= factors[guard % 3];
    guard += 1;
  }
  return round2(step);
}

function normalizeDeg(deg: number): number {
  let d = ((deg % 360) + 360) % 360;
  if (d > 180) d -= 360;
  return round2(d);
}

/**
 * 计算 CAD 风格绘制的实时预览与落图几何：
 * - 直线：支持长度与角度单独/联合锁定、Shift 15° 极轴吸附、Alt 中心对称延伸、四向 tlbr/trbl 自动判定
 * - 矩形/椭圆/多边形/文字/图片：支持宽与高单独/联合锁定、Shift 1:1 正比、Alt 中心向外绘制
 */
export function computeCadShapeGeometry(input: CadShapeGeometryInput): CadGeometryResult {
  const { tool, start, cursor, shiftKey, altKey, ortho = false, polar = false, polarStepDeg = 15, lockedFirst, lockedSecond } = input;
  const rawDx = cursor.x - start.x;
  const rawDy = cursor.y - start.y;

  if (tool === 'line') {
    const rawDist = Math.hypot(rawDx, rawDy);
    let angleDeg = rawDist > 1e-4 ? (Math.atan2(rawDy, rawDx) * 180) / Math.PI : 0;
    let guideKind: 'none' | 'ortho' | 'polar' | 'locked-angle' = 'none';
    let guideAngleDeg: number | null = null;
    let projectedDist = rawDist;

    if (lockedSecond !== undefined && lockedSecond !== null && Number.isFinite(lockedSecond)) {
      angleDeg = lockedSecond;
      guideKind = 'locked-angle';
      guideAngleDeg = normalizeDeg(angleDeg);
    } else if (ortho) {
      if (Math.abs(rawDx) >= Math.abs(rawDy)) {
        angleDeg = rawDx < -1e-6 ? 180 : 0;
        projectedDist = Math.abs(rawDx);
      } else {
        angleDeg = rawDy < -1e-6 ? -90 : 90;
        projectedDist = Math.abs(rawDy);
      }
      guideKind = 'ortho';
      guideAngleDeg = normalizeDeg(angleDeg);
    } else if (shiftKey) {
      angleDeg = Math.round(angleDeg / 15) * 15;
      guideKind = 'polar';
      guideAngleDeg = normalizeDeg(angleDeg);
    } else if (polar && rawDist > 1e-4 && polarStepDeg > 0) {
      const snapped = Math.round(angleDeg / polarStepDeg) * polarStepDeg;
      if (Math.abs(angleDeg - snapped) <= 4) {
        angleDeg = snapped;
        const radSnap = (angleDeg * Math.PI) / 180;
        projectedDist = Math.max(0, rawDx * Math.cos(radSnap) + rawDy * Math.sin(radSnap));
        guideKind = 'polar';
        guideAngleDeg = normalizeDeg(angleDeg);
      }
    }
    angleDeg = normalizeDeg(angleDeg);
    const rad = (angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    let totalLen: number;
    if (lockedFirst !== undefined && lockedFirst !== null && Number.isFinite(lockedFirst) && lockedFirst > 0) {
      totalLen = lockedFirst;
    } else {
      totalLen = altKey ? projectedDist * 2 : projectedDist;
    }

    let p1: { x: number; y: number };
    let p2: { x: number; y: number };
    if (altKey) {
      const half = totalLen / 2;
      p1 = { x: round2(start.x - cos * half), y: round2(start.y - sin * half) };
      p2 = { x: round2(start.x + cos * half), y: round2(start.y + sin * half) };
    } else {
      p1 = { x: round2(start.x), y: round2(start.y) };
      p2 = { x: round2(start.x + cos * totalLen), y: round2(start.y + sin * totalLen) };
    }

    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const lineDir: 'tlbr' | 'trbl' = dx * dy < -1e-6 ? 'trbl' : 'tlbr';
    const rect: Rect = {
      x: round2(Math.min(p1.x, p2.x)),
      y: round2(Math.min(p1.y, p2.y)),
      width: round2(Math.abs(dx)),
      height: round2(Math.abs(dy)),
    };
    return {
      rect,
      p1,
      p2,
      lineDir,
      length: round2(totalLen),
      angleDeg,
      guideKind,
      guideAngleDeg,
    };
  }

  // 矩形 / 椭圆 / 多边形 / 文字 / 图片框 / 表格
  const signX = rawDx < 0 ? -1 : 1;
  const signY = rawDy < 0 ? -1 : 1;
  const hasLockW = lockedFirst !== undefined && lockedFirst !== null && Number.isFinite(lockedFirst) && lockedFirst > 0;
  const hasLockH = lockedSecond !== undefined && lockedSecond !== null && Number.isFinite(lockedSecond) && lockedSecond > 0;

  let w = hasLockW ? lockedFirst! : altKey ? Math.abs(rawDx) * 2 : Math.abs(rawDx);
  let h = hasLockH ? lockedSecond! : altKey ? Math.abs(rawDy) * 2 : Math.abs(rawDy);

  // 正交模式或按住 Shift 时，矩形/椭圆/多边形可保持 1:1 规整正方/正圆（仅在未锁定双边时生效；文字与表格自由比例）
  const forceSquare = (shiftKey || (ortho && (tool === 'rect' || tool === 'ellipse' || tool === 'polygon'))) && !(hasLockW && hasLockH);
  if (forceSquare) {
    if (hasLockW) {
      h = w;
    } else if (hasLockH) {
      w = h;
    } else {
      const m = Math.max(w, h);
      w = m;
      h = m;
    }
  }

  const rw = round2(w);
  const rh = round2(h);
  let x: number;
  let y: number;
  if (altKey) {
    x = round2(start.x - rw / 2);
    y = round2(start.y - rh / 2);
  } else {
    x = round2(signX < 0 ? start.x - rw : start.x);
    y = round2(signY < 0 ? start.y - rh : start.y);
  }

  const p1 = { x: round2(start.x), y: round2(start.y) };
  const p2 = { x: round2(altKey ? x + rw : start.x + signX * rw), y: round2(altKey ? y + rh : start.y + signY * rh) };
  return {
    rect: { x, y, width: rw, height: rh },
    p1,
    p2,
    lineDir: 'tlbr',
    length: round2(Math.hypot(rw, rh)),
    angleDeg: normalizeDeg((Math.atan2(p2.y - p1.y, p2.x - p1.x) * 180) / Math.PI),
    guideKind: ortho ? 'ortho' : 'none',
    guideAngleDeg: null,
  };
}
