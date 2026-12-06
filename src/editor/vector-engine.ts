/**
 * 真矢量几何工坊（Vector Lab Engine）：
 * 基于 clipper-lib + svgpath 提供全平台通用的工业级矢量运算：
 * - 真布尔展平（union / subtract / intersect / exclude → 实体 PathNode）
 * - 路径偏移（Offset Path：正值外扩做贴纸白边/发光字围边，负值内缩）
 * - 描边转路径（Outline Stroke：开放/闭合路径描边转实心闭合路径）
 * - 路径简化与平滑拟合（Douglas-Peucker + Catmull-Rom → 三次贝塞尔）
 * - 形状生成器（Shape Builder：沿划过轨迹合并或扣除重叠矢量区域）
 */
import Clipper from 'clipper-lib';
import svgpath from 'svgpath';
import type { BoolOp, Paint, PathNode, SceneNode, Stroke } from '../shared/design-schema.ts';
import { newId } from '../shared/design-schema.ts';
import { beziersToPath, pathToBeziers, type BezierAnchor, type Point2D } from './path.ts';

export const CLIPPER_SCALE = 1000;
const SCALE = CLIPPER_SCALE;
const r2 = (v: number) => Math.round(v * 100) / 100;

type Pt = [number, number];

function dist(a: Pt, b: Pt): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function flattenCubic(points: Pt[], out: Pt[], depth = 0): void {
  const a = points[0];
  const b = points[points.length - 1];
  const chord = dist(a, b);
  const poly = points.slice(1).reduce((s, p, i) => s + dist(points[i], p), 0);
  const dev = Math.max(
    ...points.map((p) =>
      chord ? Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / chord : dist(a, p),
    ),
  );
  if (depth >= 12 || (dev <= 0.08 && poly - chord <= 0.08)) {
    out.push(b);
    return;
  }
  let level = points;
  const left: Pt[] = [a];
  const right: Pt[] = [b];
  while (level.length > 1) {
    level = level.slice(1).map((p, i): Pt => [(p[0] + level[i][0]) / 2, (p[1] + level[i][1]) / 2]);
    left.push(level[0]);
    right.unshift(level[level.length - 1]);
  }
  flattenCubic(left, out, depth + 1);
  flattenCubic(right, out, depth + 1);
}

/** 将基础形状与路径转为局部 SVG d 字符串 */
export function shapeToLocalPathD(n: SceneNode): string | null {
  const w = n.width;
  const h = n.height;
  if (n.type === 'path') return n.d;
  if (n.type === 'brushPath') return n.outlineD || n.d;
  if (n.type === 'line') return n.dir === 'trbl' ? `M 0 ${h} L ${w} 0` : `M 0 0 L ${w} ${h}`;
  if (n.type === 'rect') {
    const radii = n.cornerRadii ?? [n.cornerRadius ?? 0, n.cornerRadius ?? 0, n.cornerRadius ?? 0, n.cornerRadius ?? 0];
    const [tl, tr, br, bl] = radii.map((rv) => Math.max(0, Math.min(rv, w / 2, h / 2)));
    if (tl === 0 && tr === 0 && br === 0 && bl === 0) return `M 0 0 H ${w} V ${h} H 0 Z`;
    return [
      `M ${tl} 0`,
      `H ${w - tr}`,
      tr ? `A ${tr} ${tr} 0 0 1 ${w} ${tr}` : '',
      `V ${h - br}`,
      br ? `A ${br} ${br} 0 0 1 ${w - br} ${h}` : '',
      `H ${bl}`,
      bl ? `A ${bl} ${bl} 0 0 1 0 ${h - bl}` : '',
      `V ${tl}`,
      tl ? `A ${tl} ${tl} 0 0 1 ${tl} 0` : '',
      'Z',
    ]
      .filter(Boolean)
      .join(' ');
  }
  if (n.type === 'ellipse') {
    const rx = w / 2;
    const ry = h / 2;
    return `M 0 ${ry} A ${rx} ${ry} 0 1 1 ${w} ${ry} A ${rx} ${ry} 0 1 1 0 ${ry} Z`;
  }
  if (n.type === 'polygon') {
    const inner = n.innerRatio ?? 1;
    const count = n.sides * (inner < 1 ? 2 : 1);
    const pts = Array.from({ length: count }, (_, i) => {
      const angle = (i * Math.PI * 2) / count - Math.PI / 2;
      const r = i % 2 ? inner : 1;
      return `${i ? 'L' : 'M'} ${r2(((1 + r * Math.cos(angle)) * w) / 2)} ${r2(((1 + r * Math.sin(angle)) * h) / 2)}`;
    });
    return `${pts.join(' ')} Z`;
  }
  return null;
}

export interface SampleContourRing {
  ring: Clipper.Path;
  closed: boolean;
}

/** 详细采样节点轮廓（返回每条子环及其闭合标记） */
export function sampleNodeContoursDetailed(
  n: SceneNode,
  opts: { strictPathClose?: boolean } = {},
): { rings: SampleContourRing[]; paths: Clipper.Paths; closed: boolean } {
  if (n.type === 'bool') {
    const paths = combineNodesToClipper(n.children, n.op);
    return { rings: paths.map((ring) => ({ ring, closed: true })), paths, closed: paths.length > 0 };
  }
  if (n.type === 'group') {
    const rings: SampleContourRing[] = [];
    for (const c of n.children) {
      const sub = sampleNodeContoursDetailed(c, opts);
      rings.push(...sub.rings);
    }
    return {
      rings,
      paths: rings.map((r) => r.ring),
      closed: rings.length > 0 && rings.every((r) => r.closed),
    };
  }
  const localD = shapeToLocalPathD(n);
  if (!localD) return { rings: [], paths: [], closed: false };

  const src = svgpath(localD).abs().unshort().unarc();
  if (n.rotation) src.rotate(n.rotation, n.width / 2, n.height / 2);
  src.translate(n.x, n.y);

  const rawRings: { pts: Pt[]; closed: boolean }[] = [];
  let cur: Pt[] = [];
  let start: Pt = [0, 0];

  const flush = (closed: boolean) => {
    if (cur.length >= 2) rawRings.push({ pts: cur, closed });
    cur = [];
  };

  src.iterate((seg, _idx, x, y) => {
    switch (seg[0]) {
      case 'M':
        flush(false);
        start = [seg[1], seg[2]];
        cur = [start];
        break;
      case 'L':
        cur.push([seg[1], seg[2]]);
        break;
      case 'H':
        cur.push([seg[1], y]);
        break;
      case 'V':
        cur.push([x, seg[1]]);
        break;
      case 'C':
        flattenCubic(
          [
            [x, y],
            [seg[1], seg[2]],
            [seg[3], seg[4]],
            [seg[5], seg[6]],
          ],
          cur,
        );
        break;
      case 'Q': {
        const cx1 = x + (2 / 3) * (seg[1] - x);
        const cy1 = y + (2 / 3) * (seg[2] - y);
        const cx2 = seg[3] + (2 / 3) * (seg[1] - seg[3]);
        const cy2 = seg[4] + (2 / 3) * (seg[2] - seg[4]);
        flattenCubic(
          [
            [x, y],
            [cx1, cy1],
            [cx2, cy2],
            [seg[3], seg[4]],
          ],
          cur,
        );
        break;
      }
      case 'Z':
      case 'z':
        flush(true);
        break;
    }
  });
  const implicitClose = n.type === 'path' ? (opts.strictPathClose ? false : Boolean(n.closed)) : n.type !== 'line';
  flush(implicitClose);

  const rings: SampleContourRing[] = rawRings.map((r) => ({
    ring: r.pts.map(([px, py]) => ({ X: Math.round(px * SCALE), Y: Math.round(py * SCALE) })),
    closed: r.closed,
  }));
  const closedAll = rings.length > 0 && rings.every((r) => r.closed);
  return { rings, paths: rings.map((r) => r.ring), closed: closedAll };
}

/** 采样节点轮廓为世界坐标下的 Clipper 路径列表 */
export function sampleNodeContours(n: SceneNode): { paths: Clipper.Paths; closed: boolean } {
  const { paths, closed } = sampleNodeContoursDetailed(n);
  return { paths, closed };
}

function clipTypeFor(op: BoolOp): Clipper.ClipType {
  if (op === 'union') return Clipper.ClipType.ctUnion;
  if (op === 'subtract') return Clipper.ClipType.ctDifference;
  if (op === 'intersect') return Clipper.ClipType.ctIntersection;
  return Clipper.ClipType.ctXor;
}

export function combineNodesToClipper(
  nodes: SceneNode[],
  op: BoolOp,
  fillType: Clipper.PolyFillType = Clipper.PolyFillType.pftNonZero,
): Clipper.Paths {
  if (nodes.length === 0) return [];
  let acc = sampleNodeContours(nodes[0]).paths;
  for (let i = 1; i < nodes.length; i++) {
    const next = sampleNodeContours(nodes[i]).paths;
    if (next.length === 0) continue;
    const clipper = new Clipper.Clipper();
    clipper.AddPaths(acc, Clipper.PolyType.ptSubject, true);
    clipper.AddPaths(next, Clipper.PolyType.ptClip, true);
    const sol: Clipper.Paths = [];
    clipper.Execute(clipTypeFor(op), sol, fillType, fillType);
    acc = Clipper.Clipper.SimplifyPolygons(sol, fillType);
  }
  return acc;
}

/** 把 Clipper 路径列表转换为带局部归一化坐标的 PathNode */
export function clipperPathsToPathNode(
  paths: Clipper.Paths,
  opts: { name?: string; fill?: Paint; stroke?: Stroke; opacity?: number } = {},
): PathNode | null {
  const valid = paths.filter((p) => p.length >= 3);
  if (valid.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of valid) {
    for (const pt of ring) {
      const x = pt.X / SCALE;
      const y = pt.Y / SCALE;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  const width = Math.max(0.5, r2(maxX - minX));
  const height = Math.max(0.5, r2(maxY - minY));

  const dParts: string[] = [];
  for (const ring of valid) {
    const cmds = ring.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${r2(pt.X / SCALE - minX)} ${r2(pt.Y / SCALE - minY)}`);
    dParts.push(`${cmds.join(' ')} Z`);
  }

  return {
    id: newId('path'),
    type: 'path',
    name: opts.name ?? '矢量路径',
    x: r2(minX),
    y: r2(minY),
    width,
    height,
    d: dParts.join(' '),
    fill: opts.fill ?? { kind: 'solid', color: '#4f46e5' },
    ...(opts.stroke ? { stroke: opts.stroke } : {}),
    ...(opts.opacity !== undefined ? { opacity: opts.opacity } : {}),
    closed: true,
  };
}

/** 1. 真布尔展平：将多个图形或 BoolNode 转为单一实体 PathNode */
export function flattenBooleanToPath(
  nodes: SceneNode[],
  op: BoolOp,
  styleSource?: { name?: string; fill?: Paint; stroke?: Stroke },
): PathNode | null {
  if (nodes.length === 0) return null;
  const sol = combineNodesToClipper(nodes, op);
  const firstFill =
    styleSource?.fill ??
    ('fill' in nodes[0] ? (nodes[0] as { fill: Paint }).fill : { kind: 'solid', color: '#4f46e5' });
  const firstStroke = styleSource?.stroke ?? ('stroke' in nodes[0] ? (nodes[0] as { stroke?: Stroke }).stroke : undefined);
  const labels: Record<BoolOp, string> = {
    union: '合并路径',
    subtract: '减去路径',
    intersect: '相交路径',
    exclude: '排除路径',
  };
  return clipperPathsToPathNode(sol, {
    name: styleSource?.name ?? labels[op],
    fill: firstFill,
    stroke: firstStroke,
  });
}

/** 2. 路径偏移（Offset Path）：正值外扩（贴纸白边/发光字围边），负值内缩 */
export function offsetNodeToPath(
  node: SceneNode,
  delta: number,
  join: 'round' | 'miter' | 'square' = 'round',
): PathNode | null {
  if (Math.abs(delta) < 0.01) return null;
  const { paths, closed } = sampleNodeContours(node);
  if (paths.length === 0) return null;

  const co = new Clipper.ClipperOffset(2, 0.25 * SCALE);
  const joinType =
    join === 'miter'
      ? Clipper.JoinType.jtMiter
      : join === 'square'
        ? Clipper.JoinType.jtSquare
        : Clipper.JoinType.jtRound;
  const endType = closed ? Clipper.EndType.etClosedPolygon : Clipper.EndType.etOpenRound;
  co.AddPaths(paths, joinType, endType);

  const sol: Clipper.Paths = [];
  co.Execute(sol, delta * SCALE);
  if (sol.length === 0) return null;

  const fill: Paint =
    delta > 0
      ? { kind: 'solid', color: '#ffffff' }
      : 'fill' in node
        ? (node as { fill: Paint }).fill
        : { kind: 'solid', color: '#4f46e5' };

  return clipperPathsToPathNode(sol, {
    name: `${node.name || '图形'} ${delta > 0 ? '外扩' : '内缩'} ${Math.abs(delta)}`,
    fill,
    stroke: { color: '#ef4444', width: 1 },
  });
}

/** 3. 轮廓化描边（Outline Stroke）：将描边转为实体闭合填充路径 */
export function outlineStrokeToPath(node: SceneNode): PathNode | null {
  const stroke = 'stroke' in node ? (node as { stroke?: Stroke }).stroke : undefined;
  if (!stroke || stroke.width <= 0) return null;
  const { paths, closed } = sampleNodeContours(node);
  if (paths.length === 0) return null;

  const co = new Clipper.ClipperOffset(2, 0.2 * SCALE);
  const joinType =
    stroke.join === 'miter'
      ? Clipper.JoinType.jtMiter
      : stroke.join === 'bevel'
        ? Clipper.JoinType.jtSquare
        : Clipper.JoinType.jtRound;
  const endType = closed
    ? Clipper.EndType.etClosedLine
    : stroke.cap === 'square'
      ? Clipper.EndType.etOpenSquare
      : stroke.cap === 'butt'
        ? Clipper.EndType.etOpenButt
        : Clipper.EndType.etOpenRound;

  co.AddPaths(paths, joinType, endType);
  const sol: Clipper.Paths = [];
  co.Execute(sol, (stroke.width / 2) * SCALE);
  if (sol.length === 0) return null;

  return clipperPathsToPathNode(sol, {
    name: `${node.name || '路径'} 描边轮廓`,
    fill: { kind: 'solid', color: stroke.color },
  });
}

/* ------------------------------------------------------------------ 4. 路径简化与曲线平滑 */

function perpDistance(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Ramer-Douglas-Peucker 折线简化 */
export function simplifyPointsRDP(points: Point2D[], tolerance: number): Point2D[] {
  if (points.length <= 2) return points;
  let maxDist = 0;
  let maxIdx = 0;
  const end = points.length - 1;
  for (let i = 1; i < end; i++) {
    const d = perpDistance(points[i], points[0], points[end]);
    if (d > maxDist) {
      maxDist = d;
      maxIdx = i;
    }
  }
  if (maxDist > tolerance) {
    const left = simplifyPointsRDP(points.slice(0, maxIdx + 1), tolerance);
    const right = simplifyPointsRDP(points.slice(maxIdx), tolerance);
    return [...left.slice(0, -1), ...right];
  }
  return [points[0], points[end]];
}

/** Catmull-Rom 转平滑三次贝塞尔锚点序列 */
export function pointsToSmoothBeziers(points: Point2D[], closed = false, tension = 0.25): BezierAnchor[] {
  if (points.length === 0) return [];
  if (points.length === 1) return [{ x: r2(points[0].x), y: r2(points[0].y) }];
  const n = points.length;
  const anchors: BezierAnchor[] = points.map((p) => ({ x: r2(p.x), y: r2(p.y), smooth: true }));

  for (let i = 0; i < n; i++) {
    const prev = i > 0 ? points[i - 1] : closed ? points[n - 1] : points[0];
    const curr = points[i];
    const next = i < n - 1 ? points[i + 1] : closed ? points[0] : points[n - 1];
    const tx = (next.x - prev.x) * tension;
    const ty = (next.y - prev.y) * tension;
    if (closed || i > 0) {
      anchors[i].inHandle = { x: r2(curr.x - tx), y: r2(curr.y - ty) };
    }
    if (closed || i < n - 1) {
      anchors[i].outHandle = { x: r2(curr.x + tx), y: r2(curr.y + ty) };
    }
  }
  return anchors;
}

/** 简化并平滑已有 SVG path d 字符串 */
export function simplifyPathD(d: string, tolerance = 2.5): string {
  const { anchors, closed } = pathToBeziers(d);
  if (anchors.length <= 2) return d;
  const pts = anchors.map((a) => ({ x: a.x, y: a.y }));
  const simplified = simplifyPointsRDP(pts, tolerance);
  if (simplified.length < 2) return d;
  return beziersToPath(pointsToSmoothBeziers(simplified, closed, 0.22), closed);
}

/* ------------------------------------------------------------------ 5. 形状生成器（Shape Builder） */

/** 判断点是否在 Clipper 多边形集合内 */
export function pointInClipperPaths(paths: Clipper.Paths, x: number, y: number): boolean {
  const pt = { X: Math.round(x * SCALE), Y: Math.round(y * SCALE) };
  for (const ring of paths) {
    if (Clipper.Clipper.PointInPolygon(pt, ring) !== 0) return true;
  }
  return false;
}

/**
 * 形状生成器操作：
 * - 常规拖拽（subtract=false）：找出轨迹命中的所有图形，执行真布尔合并为一个干净的 PathNode，未命中的图形保持不变。
 * - 按住 Alt 点击/划过（subtract=true）：把命中的顶层图形从下方重叠图形中挖除。
 */
export function applyShapeBuilder(
  candidates: SceneNode[],
  strokePoints: Point2D[],
  subtract = false,
): { matchedIds: string[]; created: PathNode | null } {
  if (candidates.length < 2 || strokePoints.length === 0) return { matchedIds: [], created: null };

  const sampled = candidates.map((node) => ({ node, paths: sampleNodeContours(node).paths }));
  const hitSet = new Set<string>();
  for (const pt of strokePoints) {
    for (const item of sampled) {
      if (item.paths.length > 0 && pointInClipperPaths(item.paths, pt.x, pt.y)) {
        hitSet.add(item.node.id);
      }
    }
  }

  const matched = candidates.filter((n) => hitSet.has(n.id));
  if (matched.length === 0) return { matchedIds: [], created: null };

  if (!subtract) {
    if (matched.length < 2) return { matchedIds: [], created: null };
    const merged = flattenBooleanToPath(matched, 'union', { name: '形状生成合并' });
    return { matchedIds: matched.map((m) => m.id), created: merged };
  }

  // Alt 扣除：若命中多个图形，以最顶层（数组末尾）作为扣除器，从底部的其余命中图形中减去
  if (matched.length >= 2) {
    const cutter = matched[matched.length - 1];
    const base = matched.slice(0, -1);
    const unionBase = combineNodesToClipper(base, 'union');
    const cutterPaths = sampleNodeContours(cutter).paths;
    const clipper = new Clipper.Clipper();
    clipper.AddPaths(unionBase, Clipper.PolyType.ptSubject, true);
    clipper.AddPaths(cutterPaths, Clipper.PolyType.ptClip, true);
    const sol: Clipper.Paths = [];
    clipper.Execute(
      Clipper.ClipType.ctDifference,
      sol,
      Clipper.PolyFillType.pftNonZero,
      Clipper.PolyFillType.pftNonZero,
    );
    const firstFill = 'fill' in base[0] ? (base[0] as { fill: Paint }).fill : { kind: 'solid' as const, color: '#4f46e5' };
    const created = clipperPathsToPathNode(sol, { name: '形状生成扣除', fill: firstFill });
    return { matchedIds: matched.map((m) => m.id), created };
  }

  return { matchedIds: [matched[0].id], created: null };
}
