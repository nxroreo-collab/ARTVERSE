/**
 * SVG path 解析、编辑与专业三次贝塞尔节点引擎：
 * - 兼容绝对命令 M / L / C / Q / Z（原有接口 100% 保持兼容）
 * - 支持路径整体缩放（scalePathD）与水平/垂直镜像翻转（flipPathD）
 * - 支持结构化贝塞尔锚点（inHandle / outHandle / smooth）、De Casteljau 曲线插点、删点与平滑/尖角切换
 */
export interface PathPoint {
  /** 在该命令参数里的扁平索引（每 2 个数一个点） */
  cmdIndex: number;
  pointIndex: number;
  x: number;
  y: number;
  role: 'anchor' | 'control';
  cmd: string;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface BezierAnchor {
  x: number;
  y: number;
  /** 进入当前锚点的控制柄（相对当前路径局部坐标） */
  inHandle?: Point2D;
  /** 离开当前锚点的控制柄（相对当前路径局部坐标） */
  outHandle?: Point2D;
  /** 是否为平滑节点（双柄共线对称联动） */
  smooth?: boolean;
}

export interface ParsedBezierPath {
  anchors: BezierAnchor[];
  closed: boolean;
}

interface Cmd {
  cmd: string;
  nums: number[];
}

const CMD_RE = /([MLCQZmlcqz])([^MLCQZmlcqz]*)/g;
const r2 = (v: number) => Math.round(v * 100) / 100;

export function parsePath(d: string): Cmd[] {
  const out: Cmd[] = [];
  let m: RegExpExecArray | null;
  CMD_RE.lastIndex = 0;
  while ((m = CMD_RE.exec(d))) {
    const nums = (m[2].match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number);
    out.push({ cmd: m[1].toUpperCase(), nums });
  }
  return out;
}

export function serializePath(cmds: Cmd[]): string {
  return cmds.map((c) => `${c.cmd}${c.nums.length ? ' ' + c.nums.map((n) => r2(n)).join(' ') : ''}`).join(' ');
}

export function pathPoints(d: string): PathPoint[] {
  const cmds = parsePath(d);
  const points: PathPoint[] = [];
  cmds.forEach((c, ci) => {
    const pairs = Math.floor(c.nums.length / 2);
    for (let p = 0; p < pairs; p++) {
      const isAnchor = c.cmd === 'C' ? p === 2 : c.cmd === 'Q' ? p === 1 : true;
      points.push({
        cmdIndex: ci,
        pointIndex: p,
        x: c.nums[p * 2],
        y: c.nums[p * 2 + 1],
        role: isAnchor ? 'anchor' : 'control',
        cmd: c.cmd,
      });
    }
  });
  return points;
}

export function updatePathPoint(d: string, cmdIndex: number, pointIndex: number, x: number, y: number): string {
  const cmds = parsePath(d);
  const c = cmds[cmdIndex];
  if (!c) return d;
  c.nums[pointIndex * 2] = x;
  c.nums[pointIndex * 2 + 1] = y;
  return serializePath(cmds);
}

/** 按比例缩放路径内所有绝对坐标（修复 resizeNodeTo 缩放 path 时坐标不同步问题） */
export function scalePathD(d: string, sx: number, sy: number): string {
  const cmds = parsePath(d);
  if (cmds.length === 0) return d;
  for (const c of cmds) {
    for (let i = 0; i + 1 < c.nums.length; i += 2) {
      c.nums[i] = r2(c.nums[i] * sx);
      c.nums[i + 1] = r2(c.nums[i + 1] * sy);
    }
  }
  return serializePath(cmds);
}

/** 按给定局部宽/高水平或垂直镜像翻转路径坐标 */
export function flipPathD(d: string, width: number, height: number, axis: 'h' | 'v'): string {
  const cmds = parsePath(d);
  if (cmds.length === 0) return d;
  for (const c of cmds) {
    for (let i = 0; i + 1 < c.nums.length; i += 2) {
      if (axis === 'h') c.nums[i] = r2(width - c.nums[i]);
      else c.nums[i + 1] = r2(height - c.nums[i + 1]);
    }
  }
  return serializePath(cmds);
}

/** 由若干点生成路径字符串（钢笔工具用） */
export function pointsToPath(points: { x: number; y: number }[], closed: boolean): string {
  if (points.length === 0) return 'M 0 0';
  const [first, ...rest] = points;
  const body = rest.map((p) => `L ${r2(p.x)} ${r2(p.y)}`).join(' ');
  return `M ${r2(first.x)} ${r2(first.y)}${body ? ' ' + body : ''}${closed ? ' Z' : ''}`;
}

/** 路径的包围盒（按点估算，足够用于选择与对齐） */
export function pathBounds(points: { x: number; y: number }[]): { x: number; y: number; width: number; height: number } {
  if (points.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { x: minX, y: minY, width: Math.max(0.5, maxX - minX), height: Math.max(0.5, maxY - minY) };
}

/* ------------------------------------------------------------------ 三次贝塞尔结构化编辑 */

function isCollinearOpposite(anchor: Point2D, h1: Point2D, h2: Point2D): boolean {
  const vx1 = h1.x - anchor.x;
  const vy1 = h1.y - anchor.y;
  const vx2 = h2.x - anchor.x;
  const vy2 = h2.y - anchor.y;
  const len1 = Math.hypot(vx1, vy1);
  const len2 = Math.hypot(vx2, vy2);
  if (len1 < 0.01 || len2 < 0.01) return false;
  const dot = (vx1 * vx2 + vy1 * vy2) / (len1 * len2);
  return dot < -0.96;
}

/** 将单子路径的 M/L/C/Q/Z 字符串解析为结构化 BezierAnchor 列表 */
export function pathToBeziers(d: string): ParsedBezierPath {
  const cmds = parsePath(d);
  const anchors: BezierAnchor[] = [];
  let closed = false;

  for (const c of cmds) {
    if (c.cmd === 'M' && c.nums.length >= 2) {
      anchors.push({ x: c.nums[0], y: c.nums[1] });
    } else if (c.cmd === 'L' && c.nums.length >= 2) {
      anchors.push({ x: c.nums[0], y: c.nums[1] });
    } else if (c.cmd === 'C' && c.nums.length >= 6) {
      const prev = anchors[anchors.length - 1];
      const c1 = { x: c.nums[0], y: c.nums[1] };
      const c2 = { x: c.nums[2], y: c.nums[3] };
      const target = { x: c.nums[4], y: c.nums[5] };
      if (prev && Math.hypot(c1.x - prev.x, c1.y - prev.y) >= 0.05) prev.outHandle = c1;
      const validIn = Math.hypot(c2.x - target.x, c2.y - target.y) >= 0.05 ? c2 : undefined;
      // 若闭合前的最后一条 C 回到起点坐标，将控制柄挂在起点上而非重复添加锚点
      if (anchors.length >= 2 && Math.hypot(target.x - anchors[0].x, target.y - anchors[0].y) < 0.05) {
        if (validIn) anchors[0].inHandle = validIn;
      } else {
        anchors.push({ x: target.x, y: target.y, ...(validIn ? { inHandle: validIn } : {}) });
      }
    } else if (c.cmd === 'Q' && c.nums.length >= 4) {
      const prev = anchors[anchors.length - 1];
      const qx = c.nums[0];
      const qy = c.nums[1];
      const ex = c.nums[2];
      const ey = c.nums[3];
      if (prev) {
        // 二次贝塞尔精确升阶为三次贝塞尔
        prev.outHandle = { x: r2(prev.x + (2 / 3) * (qx - prev.x)), y: r2(prev.y + (2 / 3) * (qy - prev.y)) };
        const inH = { x: r2(ex + (2 / 3) * (qx - ex)), y: r2(ey + (2 / 3) * (qy - ey)) };
        anchors.push({ x: ex, y: ey, inHandle: inH });
      } else {
        anchors.push({ x: ex, y: ey });
      }
    } else if (c.cmd === 'Z') {
      closed = true;
    }
  }

  for (const a of anchors) {
    if (a.inHandle && a.outHandle) {
      a.smooth = isCollinearOpposite(a, a.inHandle, a.outHandle);
    }
  }
  return { anchors, closed };
}

/** 将结构化 BezierAnchor 列表序列化为标准 SVG path d 字符串 */
export function beziersToPath(anchors: BezierAnchor[], closed: boolean): string {
  if (anchors.length === 0) return 'M 0 0';
  const parts: string[] = [`M ${r2(anchors[0].x)} ${r2(anchors[0].y)}`];
  const emitSeg = (a: BezierAnchor, b: BezierAnchor) => {
    if (a.outHandle || b.inHandle) {
      const c1 = a.outHandle ?? { x: a.x, y: a.y };
      const c2 = b.inHandle ?? { x: b.x, y: b.y };
      parts.push(`C ${r2(c1.x)} ${r2(c1.y)} ${r2(c2.x)} ${r2(c2.y)} ${r2(b.x)} ${r2(b.y)}`);
    } else {
      parts.push(`L ${r2(b.x)} ${r2(b.y)}`);
    }
  };
  for (let i = 1; i < anchors.length; i++) {
    emitSeg(anchors[i - 1], anchors[i]);
  }
  if (closed && anchors.length >= 2) {
    const last = anchors[anchors.length - 1];
    const first = anchors[0];
    if (last.outHandle || first.inHandle) emitSeg(last, first);
    parts.push('Z');
  }
  return parts.join(' ');
}

/** De Casteljau 算法在指定线段 segIndex 处的参数 t ∈ (0,1) 精确插入锚点而不改变曲线形状 */
export function insertAnchorOnSegment(d: string, segIndex: number, t = 0.5): string {
  const { anchors, closed } = pathToBeziers(d);
  const segCount = closed ? anchors.length : anchors.length - 1;
  if (segIndex < 0 || segIndex >= segCount || anchors.length < 2) return d;

  const a = anchors[segIndex];
  const nextIdx = (segIndex + 1) % anchors.length;
  const b = anchors[nextIdx];
  const clamped = Math.max(0.05, Math.min(0.95, t));

  const lerp = (p: Point2D, q: Point2D, k: number): Point2D => ({
    x: r2(p.x + (q.x - p.x) * k),
    y: r2(p.y + (q.y - p.y) * k),
  });

  let inserted: BezierAnchor;
  if (a.outHandle || b.inHandle) {
    const p0 = { x: a.x, y: a.y };
    const p1 = a.outHandle ?? p0;
    const p2 = b.inHandle ?? { x: b.x, y: b.y };
    const p3 = { x: b.x, y: b.y };
    const q0 = lerp(p0, p1, clamped);
    const q1 = lerp(p1, p2, clamped);
    const q2 = lerp(p2, p3, clamped);
    const r0 = lerp(q0, q1, clamped);
    const r1 = lerp(q1, q2, clamped);
    const s = lerp(r0, r1, clamped);
    a.outHandle = q0;
    b.inHandle = q2;
    inserted = { x: s.x, y: s.y, inHandle: r0, outHandle: r1, smooth: true };
  } else {
    const m = lerp(a, b, clamped);
    inserted = { x: m.x, y: m.y };
  }

  const next = [...anchors];
  next.splice(segIndex + 1, 0, inserted);
  return beziersToPath(next, closed);
}

/** 删除指定索引的锚点（至少保留 2 个点） */
export function removeAnchor(d: string, anchorIndex: number): string {
  const { anchors, closed } = pathToBeziers(d);
  if (anchors.length <= 2 || anchorIndex < 0 || anchorIndex >= anchors.length) return d;
  const next = anchors.filter((_, i) => i !== anchorIndex);
  return beziersToPath(next, closed);
}

/** 切换锚点在「尖角（无柄）」与「平滑曲线（自动切线对称柄）」之间 */
export function toggleAnchorSmooth(d: string, anchorIndex: number): string {
  const { anchors, closed } = pathToBeziers(d);
  if (anchorIndex < 0 || anchorIndex >= anchors.length) return d;
  const cur = anchors[anchorIndex];
  if (cur.inHandle || cur.outHandle) {
    cur.inHandle = undefined;
    cur.outHandle = undefined;
    cur.smooth = false;
  } else {
    const prev = anchorIndex > 0 ? anchors[anchorIndex - 1] : closed ? anchors[anchors.length - 1] : null;
    const next = anchorIndex < anchors.length - 1 ? anchors[anchorIndex + 1] : closed ? anchors[0] : null;
    if (prev && next) {
      const tx = (next.x - prev.x) * 0.2;
      const ty = (next.y - prev.y) * 0.2;
      cur.inHandle = { x: r2(cur.x - tx), y: r2(cur.y - ty) };
      cur.outHandle = { x: r2(cur.x + tx), y: r2(cur.y + ty) };
      cur.smooth = true;
    } else if (next) {
      cur.outHandle = { x: r2(cur.x + (next.x - cur.x) * 0.25), y: r2(cur.y + (next.y - cur.y) * 0.25) };
      cur.smooth = true;
    } else if (prev) {
      cur.inHandle = { x: r2(cur.x + (prev.x - cur.x) * 0.25), y: r2(cur.y + (prev.y - cur.y) * 0.25) };
      cur.smooth = true;
    }
  }
  return beziersToPath(anchors, closed);
}
