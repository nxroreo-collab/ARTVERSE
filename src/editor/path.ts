/**
 * SVG path 的最小解析与编辑：只支持绝对命令 M / L / C / Q / Z。
 * 目的不是做完整的路径引擎，而是让钢笔工具画出来的路径可以被逐点拖动。
 * 曲线命令只允许拖端点与两个控制点（已经是 C/Q 的数值级编辑）。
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

interface Cmd {
  cmd: string;
  nums: number[];
}

const CMD_RE = /([MLCQZmlcqz])([^MLCQZmlcqz]*)/g;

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
  return cmds.map((c) => `${c.cmd}${c.nums.length ? ' ' + c.nums.map((n) => Math.round(n * 100) / 100).join(' ') : ''}`).join(' ');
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

/** 由若干点生成路径字符串（钢笔工具用） */
export function pointsToPath(points: { x: number; y: number }[], closed: boolean): string {
  if (points.length === 0) return 'M 0 0';
  const [first, ...rest] = points;
  const body = rest.map((p) => `L ${Math.round(p.x * 100) / 100} ${Math.round(p.y * 100) / 100}`).join(' ');
  return `M ${Math.round(first.x * 100) / 100} ${Math.round(first.y * 100) / 100}${body ? ' ' + body : ''}${closed ? ' Z' : ''}`;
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
