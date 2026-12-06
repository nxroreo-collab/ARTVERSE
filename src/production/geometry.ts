import Clipper from 'clipper-lib';
import svgpath from 'svgpath';
import { newId, translateNode, cloneNodeWithNewIds, unionBounds } from '../shared/design-schema.ts';
import type { SceneNode, PathNode } from '../shared/design-schema.ts';

const scale = 1000;
type Point = [number, number];
const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function flatten(points: Point[], out: Point[], depth = 0) {
  const a = points[0],
    b = points[points.length - 1],
    chord = distance(a, b);
  const polygon = points.slice(1).reduce((sum, p, i) => sum + distance(points[i], p), 0);
  const deviation = Math.max(
    ...points.map((p) =>
      chord ? Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / chord : distance(a, p),
    ),
  );
  if (depth >= 16 || (deviation <= 0.025 && polygon - chord <= 0.025)) {
    out.push(b);
    return;
  }
  let level = points;
  const left = [a],
    right = [b];
  while (level.length > 1) {
    level = level.slice(1).map((p, i): Point => [(p[0] + level[i][0]) / 2, (p[1] + level[i][1]) / 2]);
    left.push(level[0]);
    right.unshift(level[level.length - 1]);
  }
  flatten(left, out, depth + 1);
  flatten(right, out, depth + 1);
}
function shapePath(n: SceneNode): string {
  const w = n.width,
    h = n.height;
  if (n.type === 'path') return n.d;
  if (n.type === 'line') return n.dir === 'trbl' ? `M0 ${h} L${w} 0` : `M0 0 L${w} ${h}`;
  if (n.type === 'rect') {
    const r = Math.min(n.cornerRadius ?? 0, w / 2, h / 2);
    return r
      ? `M${r} 0 H${w - r} a${r} ${r} 0 0 1 ${r} ${r} V${h - r} a${r} ${r} 0 0 1 ${-r} ${r} H${r} a${r} ${r} 0 0 1 ${-r} ${-r} V${r} a${r} ${r} 0 0 1 ${r} ${-r} Z`
      : `M0 0 H${w} V${h} H0 Z`;
  }
  if (n.type === 'ellipse')
    return `M0 ${h / 2} a${w / 2} ${h / 2} 0 1 1 ${w} 0 a${w / 2} ${h / 2} 0 1 1 ${-w} 0 Z`;
  if (n.type === 'polygon') {
    const inner = n.innerRatio ?? 1,
      count = n.sides * (inner < 1 ? 2 : 1);
    return (
      Array.from({ length: count }, (_, i) => {
        const angle = (i * Math.PI * 2) / count - Math.PI / 2,
          r = i % 2 ? inner : 1;
        return (i ? 'L' : 'M') + ((1 + r * Math.cos(angle)) * w) / 2 + ' ' + ((1 + r * Math.sin(angle)) * h) / 2;
      }).join(' ') + ' Z'
    );
  }
  throw Error((n.name || n.id) + '：请选择闭合矢量形状');
}
export function contours(n: SceneNode): Clipper.Paths {
  if (n.type === 'bool' || n.type === 'group') {
    if (n.rotation || (n.type === 'group' && n.clip)) throw Error('请先展开旋转或裁剪的编组');
    return combine(n.children, n.type === 'bool' ? n.op : 'union');
  }
  return readContours(n).map(({ ring, closed }) => {
    if (!closed) throw Error((n.name || n.id) + '：刀线未闭合');
    return ring;
  });
}
function readContours(n: SceneNode) {
  const rings: { ring: Clipper.Path; closed: boolean }[] = [];
  let points: Point[] = [];
  function finish(closed: boolean) {
    if (!points.length) return;
    const ring = points.map(([px, py]) => ({ X: Math.round(px * scale), Y: Math.round(py * scale) }));
    if (closed && (ring.length < 3 || Math.abs(Clipper.Clipper.Area(ring)) < 1)) throw Error('刀线面积为零');
    rings.push({ ring, closed });
    points = [];
  }
  const src = svgpath(shapePath(n)).abs().unshort().unarc().translate(n.x, n.y);
  if (n.rotation) src.rotate(n.rotation, n.x + n.width / 2, n.y + n.height / 2);
  src.iterate((s, _i, x, y) => {
    switch (s[0]) {
      case 'M':
        finish(false);
        points = [[s[1], s[2]]];
        break;
      case 'H':
        points.push([s[1], y]);
        break;
      case 'V':
        points.push([x, s[1]]);
        break;
      case 'L':
        points.push([s[1], s[2]]);
        break;
      case 'C':
        flatten(
          [
            [x, y],
            [s[1], s[2]],
            [s[3], s[4]],
            [s[5], s[6]],
          ],
          points,
        );
        break;
      case 'Q':
        flatten(
          [
            [x, y],
            [s[1], s[2]],
            [s[3], s[4]],
          ],
          points,
        );
        break;
      case 'Z':
      case 'z': {
        finish(true);
        break;
      }
      default:
        throw Error('不支持的路径指令 ' + s[0]);
    }
  });
  finish(false);
  if (!rings.length) throw Error((n.name || n.id) + '：刀线未闭合');
  return rings;
}
type Operation = 'union' | 'subtract' | 'intersect' | 'exclude';
function combine(nodes: SceneNode[], op: Operation) {
  if (!nodes.length) throw Error('请选择矢量形状');
  let solution = contours(nodes[0]);
  for (const node of nodes.slice(1)) {
    const engine = new Clipper.Clipper();
    engine.AddPaths(solution, Clipper.PolyType.ptSubject, true);
    engine.AddPaths(contours(node), Clipper.PolyType.ptClip, true);
    solution = [];
    engine.Execute(
      { union: 1, subtract: 2, intersect: 0, exclude: 3 }[op],
      solution,
      Clipper.PolyFillType.pftEvenOdd,
      Clipper.PolyFillType.pftEvenOdd,
    );
  }
  return solution;
}
export function cutPath(nodes: SceneNode[], op: Operation = 'union', offset = 0): PathNode {
  let rings = Clipper.Clipper.SimplifyPolygons(combine(nodes, op), Clipper.PolyFillType.pftEvenOdd);
  if (!Number.isFinite(offset)) throw Error('偏移必须为有限数值');
  if (offset) {
    const engine = new Clipper.ClipperOffset();
    engine.AddPaths(rings, Clipper.JoinType.jtRound, Clipper.EndType.etClosedPolygon);
    rings = [];
    engine.Execute(rings, offset * scale);
  }
  return pathFromRings(rings);
}
function pathFromRings(rings: Clipper.Paths): PathNode {
  if (!rings.length) throw Error('运算后轮廓为空');
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const ring of rings)
    for (const p of ring) {
      bounds.left = Math.min(bounds.left, p.X);
      bounds.right = Math.max(bounds.right, p.X);
      bounds.top = Math.min(bounds.top, p.Y);
      bounds.bottom = Math.max(bounds.bottom, p.Y);
    }
  const d = rings
    .map(
      (ring) =>
        ring
          .map((p, i) => (i ? 'L' : 'M') + (p.X - bounds.left) / scale + ' ' + (p.Y - bounds.top) / scale)
          .join(' ') + ' Z',
    )
    .join(' ');
  return {
    id: newId(),
    name: '刀线',
    type: 'path',
    x: bounds.left / scale,
    y: bounds.top / scale,
    width: (bounds.right - bounds.left) / scale,
    height: (bounds.bottom - bounds.top) / scale,
    d,
    closed: true,
    fill: { kind: 'none' },
    stroke: { color: '#ec008c', width: 0.1 },
  };
}
export function checkCuts(nodes: SceneNode[]) {
  if (!nodes.length) throw Error('缺少名为「刀线」的路径');
  const edges = new Set<string>();
  for (const n of nodes)
    for (const pts of contours(n)) {
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i],
          q = pts[(i + 1) % pts.length];
        if (p.X === q.X && p.Y === q.Y) continue;
        const edge = [p.X + ',' + p.Y, q.X + ',' + q.Y].sort().join(':');
        if (edges.has(edge)) throw Error((n.name || n.id) + '：存在重复走刀边');
        edges.add(edge);
      }
    }
}
export function repeatGrid(nodes: SceneNode[], cols: number, rows: number, gap: number) {
  const b = unionBounds(nodes);
  if (
    !b ||
    !Number.isInteger(cols) ||
    !Number.isInteger(rows) ||
    cols < 1 ||
    rows < 1 ||
    cols * rows > 1000 ||
    !Number.isFinite(gap)
  )
    throw Error('阵列行列必须为正整数，总数不超过 1000');
  const copies: SceneNode[] = [];
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++)
      if (x || y)
        for (const n of nodes)
          copies.push(
            translateNode(
              cloneNodeWithNewIds(n, () => newId()),
              x * (b.width + gap),
              y * (b.height + gap),
            ),
          );
  return copies;
}

export function expandStroke(node: SceneNode): PathNode {
  if (!('stroke' in node) || !node.stroke || node.type === 'text') throw Error('请选择带描边的矢量形状');
  const stroke = node.stroke;
  if (stroke.dash?.length || (stroke.align && stroke.align !== 'center')) throw Error('仅支持连续居中描边');
  const offset = new Clipper.ClipperOffset();
  for (const { ring, closed } of readContours(node)) {
    const cap = stroke.cap ?? (node.type === 'line' ? 'round' : 'butt');
    offset.AddPath(
      ring,
      { round: 1, bevel: 0, miter: 2 }[stroke.join ?? 'miter'],
      closed
        ? Clipper.EndType.etClosedLine
        : {
            butt: Clipper.EndType.etOpenButt,
            square: Clipper.EndType.etOpenSquare,
            round: Clipper.EndType.etOpenRound,
          }[cap],
    );
  }
  const rings: Clipper.Paths = [];
  offset.Execute(rings, (stroke.width * scale) / 2);
  return {
    ...pathFromRings(rings),
    name: '描边轮廓',
    stroke: undefined,
    fill: { kind: 'solid', color: stroke.color },
  };
}
