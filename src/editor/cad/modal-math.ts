/**
 * CAD 模态命令纯数学与输入解析引擎：
 * - 方向锁定优先级：显式角度 > 单轴锁定(X/Y) > 正交(F8/Shift) > 极轴追踪(F10) > 自由方向
 * - 直接距离输入（DDE）：支持 "150"、"-50"、"240/2"、"80+12.5"
 * - 相对/绝对坐标与极坐标语法："100,50"、"@100,-50"、"#200,100"、"150<45"
 * - 精确位移 / 旋转角度 / 等比缩放倍率 / 两点测距计算
 */
import { evaluateNumericExpr } from '../numeric-input.ts';

export type AxisLock = 'none' | 'x' | 'y';
export type MoveInputMode = 'polar' | 'cartesian';
export type CadGuideKind = 'none' | 'axis-x' | 'axis-y' | 'ortho' | 'polar' | 'locked-angle';

export interface Point2D {
  x: number;
  y: number;
}

const r2 = (v: number) => {
  const n = Math.round(v * 100) / 100;
  return Object.is(n, -0) || Math.abs(n) < 1e-9 ? 0 : n;
};

const r4 = (v: number) => {
  const n = Math.round(v * 10000) / 10000;
  return Object.is(n, -0) || Math.abs(n) < 1e-9 ? 0 : n;
};

export function normalizeAngleDeg(deg: number): number {
  let d = ((deg % 360) + 360) % 360;
  if (d > 180) d -= 360;
  return r2(d);
}

/* ------------------------------------------------------------------ 语法解析 */

export type ParsedCadInput =
  | { kind: 'scalar'; value: number }
  | { kind: 'polar'; distance: number; angleDeg: number }
  | { kind: 'relative'; dx: number; dy: number }
  | { kind: 'absolute'; x: number; y: number };

/**
 * 解析 CAD 动态输入字符串：
 * - "#200,100" 或 "#200，100" → 绝对坐标（相对当前标尺原点）
 * - "@100,-50" 或 "100,-50"  → 相对位移 (dx, dy)
 * - "150<45"                 → 极坐标（距离 150，角度 45°）
 * - "150" / "-50" / "240/2"  → 标量数值（距离 / 角度 / 缩放倍率）
 */
export function parseCadCoordinateInput(raw: string): ParsedCadInput | null {
  const src = raw.trim().replace(/，/g, ',').replace(/＜/g, '<');
  if (!src) return null;

  // 绝对坐标 #x,y
  if (src.startsWith('#')) {
    const rest = src.slice(1);
    const parts = rest.split(',');
    if (parts.length !== 2) return null;
    const x = evaluateNumericExpr(parts[0]);
    const y = evaluateNumericExpr(parts[1]);
    if (x === null || y === null) return null;
    return { kind: 'absolute', x, y };
  }

  // 极坐标 dist<angle（允许可选前缀 @）
  const polarSrc = src.startsWith('@') ? src.slice(1) : src;
  if (polarSrc.includes('<')) {
    const parts = polarSrc.split('<');
    if (parts.length !== 2) return null;
    const distance = evaluateNumericExpr(parts[0]);
    const angleDeg = evaluateNumericExpr(parts[1]);
    if (distance === null || angleDeg === null) return null;
    return { kind: 'polar', distance, angleDeg };
  }

  // 相对直角坐标 @dx,dy 或 dx,dy
  if (polarSrc.includes(',')) {
    const parts = polarSrc.split(',');
    if (parts.length !== 2) return null;
    const dx = evaluateNumericExpr(parts[0]);
    const dy = evaluateNumericExpr(parts[1]);
    if (dx === null || dy === null) return null;
    return { kind: 'relative', dx, dy };
  }

  // 普通标量或算术表达式
  const val = evaluateNumericExpr(polarSrc);
  if (val === null) return null;
  return { kind: 'scalar', value: val };
}

/* ------------------------------------------------------------------ 方向约束与位移计算 */

export interface CadMoveComputeInput {
  base: Point2D;
  cursor: Point2D;
  axisLock: AxisLock;
  ortho: boolean;
  polar: boolean;
  polarStepDeg?: number;
  polarToleranceDeg?: number;
  inputMode: MoveInputMode;
  /** polar: 锁定距离；cartesian: 锁定 ΔX */
  lockedFirst: number | null;
  /** polar: 锁定角度（度）；cartesian: 锁定 ΔY */
  lockedSecond: number | null;
  /** 绝对目标坐标（标尺零点坐标系） */
  absoluteTarget?: Point2D | null;
  /** 当前标尺零点在世界坐标中的位置 */
  originWorld?: Point2D;
  /** 用户正在输入的草稿字符串（实时预览解析） */
  typingBuf?: string;
  activeField?: 0 | 1;
}

export interface CadMoveComputeResult {
  dx: number;
  dy: number;
  target: Point2D;
  distance: number;
  angleDeg: number;
  guideKind: CadGuideKind;
  guideAngleDeg: number | null;
}

/** 根据鼠标方向和正交/极轴/轴锁规则计算受约束的方向角与投影长度 */
export function resolveConstrainedDirection(opts: {
  rawDx: number;
  rawDy: number;
  axisLock: AxisLock;
  ortho: boolean;
  polar: boolean;
  polarStepDeg: number;
  polarToleranceDeg: number;
  lockedAngleDeg: number | null;
}): {
  angleDeg: number;
  projectedDist: number;
  guideKind: CadGuideKind;
  guideAngleDeg: number | null;
} {
  const { rawDx, rawDy, axisLock, ortho, polar, polarStepDeg, polarToleranceDeg, lockedAngleDeg } = opts;
  const rawDist = Math.hypot(rawDx, rawDy);

  // 1. 显式角度锁定（最高优先级）
  if (lockedAngleDeg !== null && Number.isFinite(lockedAngleDeg)) {
    const a = normalizeAngleDeg(lockedAngleDeg);
    const rad = (a * Math.PI) / 180;
    const proj = rawDx * Math.cos(rad) + rawDy * Math.sin(rad);
    return {
      angleDeg: a,
      projectedDist: Math.max(0, proj),
      guideKind: 'locked-angle',
      guideAngleDeg: a,
    };
  }

  // 2. 显式单轴锁定（X / Y）
  if (axisLock === 'x') {
    const neg = rawDx < -1e-6;
    const a = neg ? 180 : 0;
    return {
      angleDeg: a,
      projectedDist: Math.abs(rawDx),
      guideKind: 'axis-x',
      guideAngleDeg: a,
    };
  }
  if (axisLock === 'y') {
    const neg = rawDy < -1e-6;
    const a = neg ? -90 : 90;
    return {
      angleDeg: a,
      projectedDist: Math.abs(rawDy),
      guideKind: 'axis-y',
      guideAngleDeg: a,
    };
  }

  // 3. 正交模式（F8 / Shift）：锁定到 0° / 90° / 180° / -90°
  if (ortho) {
    if (Math.abs(rawDx) >= Math.abs(rawDy)) {
      const a = rawDx < -1e-6 ? 180 : 0;
      return { angleDeg: a, projectedDist: Math.abs(rawDx), guideKind: 'ortho', guideAngleDeg: a };
    }
    const a = rawDy < -1e-6 ? -90 : 90;
    return { angleDeg: a, projectedDist: Math.abs(rawDy), guideKind: 'ortho', guideAngleDeg: a };
  }

  const rawAngle = rawDist > 1e-6 ? (Math.atan2(rawDy, rawDx) * 180) / Math.PI : 0;

  // 4. 极轴追踪（F10）：接近步进角容差时自动吸附
  if (polar && rawDist > 1e-4 && polarStepDeg > 0) {
    const snapped = Math.round(rawAngle / polarStepDeg) * polarStepDeg;
    const diff = Math.abs(rawAngle - snapped);
    if (diff <= polarToleranceDeg) {
      const a = normalizeAngleDeg(snapped);
      const rad = (a * Math.PI) / 180;
      const proj = Math.max(0, rawDx * Math.cos(rad) + rawDy * Math.sin(rad));
      return { angleDeg: a, projectedDist: proj, guideKind: 'polar', guideAngleDeg: a };
    }
  }

  // 5. 自由方向
  return {
    angleDeg: normalizeAngleDeg(rawAngle),
    projectedDist: rawDist,
    guideKind: 'none',
    guideAngleDeg: null,
  };
}

/**
 * 计算 CAD 精确移动 / 复制 / 测距 的最终位移向量与目标点。
 * 自动处理：实时盲打草稿、直接距离输入（DDE）、@dx,dy、#x,y、dist<angle、轴锁/正交/极轴。
 */
export function computeCadMoveVector(input: CadMoveComputeInput): CadMoveComputeResult {
  const {
    base,
    cursor,
    axisLock,
    ortho,
    polar,
    polarStepDeg = 15,
    polarToleranceDeg = 4,
    inputMode,
    originWorld = { x: 0, y: 0 },
    typingBuf = '',
    activeField = 0,
  } = input;

  let lockedFirst = input.lockedFirst;
  let lockedSecond = input.lockedSecond;
  let absoluteTarget = input.absoluteTarget ?? null;
  let effectiveMode: MoveInputMode = inputMode;

  // 解析正在输入的草稿以实现“敲字即实时预览”
  if (typingBuf.trim() !== '') {
    const parsed = parseCadCoordinateInput(typingBuf);
    if (parsed) {
      if (parsed.kind === 'absolute') {
        absoluteTarget = { x: parsed.x, y: parsed.y };
      } else if (parsed.kind === 'relative') {
        effectiveMode = 'cartesian';
        lockedFirst = parsed.dx;
        lockedSecond = parsed.dy;
      } else if (parsed.kind === 'polar') {
        effectiveMode = 'polar';
        lockedFirst = parsed.distance;
        lockedSecond = parsed.angleDeg;
      } else if (parsed.kind === 'scalar') {
        if (activeField === 0) lockedFirst = parsed.value;
        else lockedSecond = parsed.value;
      }
    }
  }

  // 情况 A：绝对坐标 #x,y（将基点直接移动到标尺坐标系下 (x,y)）
  if (absoluteTarget) {
    const tx = r2(originWorld.x + absoluteTarget.x);
    const ty = r2(originWorld.y + absoluteTarget.y);
    const dx = r2(tx - base.x);
    const dy = r2(ty - base.y);
    return {
      dx,
      dy,
      target: { x: tx, y: ty },
      distance: r2(Math.hypot(dx, dy)),
      angleDeg: normalizeAngleDeg((Math.atan2(dy, dx) * 180) / Math.PI),
      guideKind: 'none',
      guideAngleDeg: null,
    };
  }

  const rawDx = cursor.x - base.x;
  const rawDy = cursor.y - base.y;

  // 情况 B：直角坐标分量模式（ΔX / ΔY）
  if (effectiveMode === 'cartesian') {
    const dir = resolveConstrainedDirection({
      rawDx,
      rawDy,
      axisLock,
      ortho,
      polar,
      polarStepDeg,
      polarToleranceDeg,
      lockedAngleDeg: null,
    });
    const rad = (dir.angleDeg * Math.PI) / 180;
    const freeDx = dir.guideKind === 'none' ? rawDx : Math.cos(rad) * dir.projectedDist;
    const freeDy = dir.guideKind === 'none' ? rawDy : Math.sin(rad) * dir.projectedDist;
    const dx = r2(lockedFirst !== null ? lockedFirst : freeDx);
    const dy = r2(lockedSecond !== null ? lockedSecond : freeDy);
    return {
      dx,
      dy,
      target: { x: r2(base.x + dx), y: r2(base.y + dy) },
      distance: r2(Math.hypot(dx, dy)),
      angleDeg: normalizeAngleDeg((Math.atan2(dy, dx) * 180) / Math.PI),
      guideKind: dir.guideKind,
      guideAngleDeg: dir.guideAngleDeg,
    };
  }

  // 情况 C：极坐标 / 直接距离输入模式（DDE：沿当前约束方向移动指定距离）
  const dir = resolveConstrainedDirection({
    rawDx,
    rawDy,
    axisLock,
    ortho,
    polar,
    polarStepDeg,
    polarToleranceDeg,
    lockedAngleDeg: lockedSecond,
  });

  const dist = lockedFirst !== null ? lockedFirst : dir.projectedDist;
  const rad = (dir.angleDeg * Math.PI) / 180;
  const dx = r2(Math.cos(rad) * dist);
  const dy = r2(Math.sin(rad) * dist);
  const finalAngle = dist < 0 ? normalizeAngleDeg(dir.angleDeg + 180) : dir.angleDeg;

  return {
    dx,
    dy,
    target: { x: r2(base.x + dx), y: r2(base.y + dy) },
    distance: r2(Math.abs(dist)),
    angleDeg: finalAngle,
    guideKind: dir.guideKind,
    guideAngleDeg: dir.guideAngleDeg,
  };
}

/* ------------------------------------------------------------------ 旋转与缩放计算 */

export interface CadRotateComputeInput {
  base: Point2D;
  cursor: Point2D;
  ortho: boolean;
  polar: boolean;
  polarStepDeg?: number;
  lockedAngleDeg: number | null;
  typingBuf?: string;
}

export interface CadRotateComputeResult {
  deltaDeg: number;
  guideKind: CadGuideKind;
}

/** 计算 CAD 基点旋转角度（支持正交 90° / 极轴 15° / 键盘直接输入角度或表达式） */
export function computeCadRotateAngle(input: CadRotateComputeInput): CadRotateComputeResult {
  const { base, cursor, ortho, polar, polarStepDeg = 15, lockedAngleDeg, typingBuf = '' } = input;
  let locked = lockedAngleDeg;
  if (typingBuf.trim() !== '') {
    const v = evaluateNumericExpr(typingBuf);
    if (v !== null) locked = v;
  }
  if (locked !== null && Number.isFinite(locked)) {
    return { deltaDeg: r2(locked), guideKind: 'locked-angle' };
  }

  const dx = cursor.x - base.x;
  const dy = cursor.y - base.y;
  if (Math.hypot(dx, dy) < 1e-4) return { deltaDeg: 0, guideKind: 'none' };

  const rawDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (ortho) {
    return { deltaDeg: normalizeAngleDeg(Math.round(rawDeg / 90) * 90), guideKind: 'ortho' };
  }
  if (polar && polarStepDeg > 0) {
    const snapped = Math.round(rawDeg / polarStepDeg) * polarStepDeg;
    if (Math.abs(rawDeg - snapped) <= 4) {
      return { deltaDeg: normalizeAngleDeg(snapped), guideKind: 'polar' };
    }
  }
  return { deltaDeg: normalizeAngleDeg(rawDeg), guideKind: 'none' };
}

export interface CadScaleComputeInput {
  base: Point2D;
  cursor: Point2D;
  referenceDist: number;
  lockedFactor: number | null;
  typingBuf?: string;
}

export interface CadScaleComputeResult {
  factor: number;
  cursorDist: number;
}

/** 计算 CAD 基点缩放倍率（支持直接输入倍率如 1.5、0.5、200/150） */
export function computeCadScaleFactor(input: CadScaleComputeInput): CadScaleComputeResult {
  const { base, cursor, referenceDist, lockedFactor, typingBuf = '' } = input;
  const cursorDist = Math.hypot(cursor.x - base.x, cursor.y - base.y);
  let locked = lockedFactor;
  if (typingBuf.trim() !== '') {
    const v = evaluateNumericExpr(typingBuf);
    if (v !== null && v > 0) locked = v;
  }
  if (locked !== null && Number.isFinite(locked) && locked > 0) {
    return { factor: Math.max(0.01, Math.min(1000, r4(locked))), cursorDist: r2(cursorDist) };
  }
  const ref = Math.max(1, referenceDist);
  const raw = cursorDist / ref;
  return {
    factor: Math.max(0.05, Math.min(100, r4(raw))),
    cursorDist: r2(cursorDist),
  };
}
