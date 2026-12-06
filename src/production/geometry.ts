/**
 * 生产级刀版与几何校验适配层：
 * 底层轮廓采样、布尔与偏移全面复用 src/editor/vector-engine.ts，消除双份 clipper-lib 重复维护，
 * 并自动支持四圆角（cornerRadii）与压感矢量路径（brushPath）。
 */
import Clipper from 'clipper-lib';
import { unionBounds } from '../shared/design-schema.ts';
import type { BoolOp, PathNode, SceneNode } from '../shared/design-schema.ts';
import { createGridArray } from '../editor/array-ops.ts';
import {
  CLIPPER_SCALE,
  clipperPathsToPathNode,
  sampleNodeContoursDetailed,
  shapeToLocalPathD,
} from '../editor/vector-engine.ts';

const scale = CLIPPER_SCALE;

function readStrictContours(n: SceneNode) {
  if (n.type !== 'bool' && n.type !== 'group' && shapeToLocalPathD(n) === null) {
    throw Error((n.name || n.id) + '：请选择闭合矢量形状');
  }
  const { rings } = sampleNodeContoursDetailed(n, { strictPathClose: true });
  if (!rings.length) throw Error((n.name || n.id) + '：刀线未闭合');
  for (const { ring, closed } of rings) {
    if (closed && (ring.length < 3 || Math.abs(Clipper.Clipper.Area(ring)) < 1)) {
      throw Error('刀线面积为零');
    }
  }
  return rings;
}

export function contours(n: SceneNode): Clipper.Paths {
  if (n.type === 'bool' || n.type === 'group') {
    if (n.rotation || (n.type === 'group' && n.clip)) throw Error('请先展开旋转或裁剪的编组');
    return combineStrict(n.children, n.type === 'bool' ? n.op : 'union');
  }
  return readStrictContours(n).map(({ ring, closed }) => {
    if (!closed) throw Error((n.name || n.id) + '：刀线未闭合');
    return ring;
  });
}

function combineStrict(nodes: SceneNode[], op: BoolOp): Clipper.Paths {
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

export function cutPath(nodes: SceneNode[], op: BoolOp = 'union', offset = 0): PathNode {
  let rings = Clipper.Clipper.SimplifyPolygons(combineStrict(nodes, op), Clipper.PolyFillType.pftEvenOdd);
  if (!Number.isFinite(offset)) throw Error('偏移必须为有限数值');
  if (offset) {
    const engine = new Clipper.ClipperOffset();
    engine.AddPaths(rings, Clipper.JoinType.jtRound, Clipper.EndType.etClosedPolygon);
    rings = [];
    engine.Execute(rings, offset * scale);
  }
  const node = clipperPathsToPathNode(rings, {
    name: '刀线',
    fill: { kind: 'none' },
    stroke: { color: '#ec008c', width: 0.1 },
  });
  if (!node) throw Error('运算后轮廓为空');
  return node;
}

/** 计算单个或多个刀版节点的总闭合切割周长（与节点同单位） */
export function cutPerimeter(nodes: SceneNode[]): number {
  let total = 0;
  for (const n of nodes) {
    for (const ring of contours(n)) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        total += Math.hypot(b.X - a.X, b.Y - a.Y) / scale;
      }
    }
  }
  return Math.round(total * 100) / 100;
}

export function checkCuts(nodes: SceneNode[]): void {
  if (!nodes.length) throw Error('缺少名为「刀线」的路径');
  const edges = new Set<string>();
  for (const n of nodes) {
    for (const pts of contours(n)) {
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const q = pts[(i + 1) % pts.length];
        if (p.X === q.X && p.Y === q.Y) continue;
        const edge = [p.X + ',' + p.Y, q.X + ',' + q.Y].sort().join(':');
        if (edges.has(edge)) throw Error((n.name || n.id) + '：存在重复走刀边');
        edges.add(edge);
      }
    }
  }
}

export function repeatGrid(nodes: SceneNode[], cols: number, rows: number, gap: number): SceneNode[] {
  const b = unionBounds(nodes);
  if (
    !b ||
    !Number.isInteger(cols) ||
    !Number.isInteger(rows) ||
    cols < 1 ||
    rows < 1 ||
    cols * rows > 1000 ||
    !Number.isFinite(gap)
  ) {
    throw Error('阵列行列必须为正整数，总数不超过 1000');
  }
  const { nodes: all, newIds } = createGridArray(
    nodes,
    nodes.map((n) => n.id),
    { cols, rows, gapX: gap, gapY: gap },
  );
  const newSet = new Set(newIds);
  return all.filter((n) => newSet.has(n.id));
}

export function expandStroke(node: SceneNode): PathNode {
  if (!('stroke' in node) || !node.stroke || node.type === 'text') throw Error('请选择带描边的矢量形状');
  const stroke = node.stroke;
  if (stroke.dash?.length || (stroke.align && stroke.align !== 'center')) throw Error('仅支持连续居中描边');
  const offset = new Clipper.ClipperOffset();
  for (const { ring, closed } of readStrictContours(node)) {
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
  const out = clipperPathsToPathNode(rings, {
    name: '描边轮廓',
    fill: { kind: 'solid', color: stroke.color },
  });
  if (!out) throw Error('运算后轮廓为空');
  return out;
}
