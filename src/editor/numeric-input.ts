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
  const { tool, start, cursor, shiftKey, altKey, lockedFirst, lockedSecond } = input;
  const rawDx = cursor.x - start.x;
  const rawDy = cursor.y - start.y;

  if (tool === 'line') {
    const rawDist = Math.hypot(rawDx, rawDy);
    let angleDeg = rawDist > 1e-4 ? (Math.atan2(rawDy, rawDx) * 180) / Math.PI : 0;
    if (lockedSecond !== undefined && lockedSecond !== null && Number.isFinite(lockedSecond)) {
      angleDeg = lockedSecond;
    } else if (shiftKey) {
      angleDeg = Math.round(angleDeg / 15) * 15;
    }
    angleDeg = normalizeDeg(angleDeg);
    const rad = (angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    let totalLen: number;
    if (lockedFirst !== undefined && lockedFirst !== null && Number.isFinite(lockedFirst) && lockedFirst > 0) {
      totalLen = lockedFirst;
    } else {
      totalLen = altKey ? rawDist * 2 : rawDist;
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
    };
  }

  // 矩形 / 椭圆 / 多边形 / 文字 / 图片框
  const signX = rawDx < 0 ? -1 : 1;
  const signY = rawDy < 0 ? -1 : 1;
  const hasLockW = lockedFirst !== undefined && lockedFirst !== null && Number.isFinite(lockedFirst) && lockedFirst > 0;
  const hasLockH = lockedSecond !== undefined && lockedSecond !== null && Number.isFinite(lockedSecond) && lockedSecond > 0;

  let w = hasLockW ? lockedFirst! : altKey ? Math.abs(rawDx) * 2 : Math.abs(rawDx);
  let h = hasLockH ? lockedSecond! : altKey ? Math.abs(rawDy) * 2 : Math.abs(rawDy);

  if (shiftKey && !(hasLockW && hasLockH)) {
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
  };
}
