import test from 'node:test';
import assert from 'node:assert/strict';
import type { EllipseNode, LineNode, PathNode, RectNode } from '../../src/shared/design-schema.ts';
import { extractNodeSnapGeometry, findNearestOsnap, segmentIntersection } from '../../src/editor/cad/osnap.ts';

function makeRect(id: string, x: number, y: number, width: number, height: number, rotation = 0): RectNode {
  return {
    id,
    type: 'rect',
    x,
    y,
    width,
    height,
    rotation,
    fill: { kind: 'solid', color: '#ffffff' },
  };
}

function makeEllipse(id: string, x: number, y: number, width: number, height: number): EllipseNode {
  return {
    id,
    type: 'ellipse',
    x,
    y,
    width,
    height,
    fill: { kind: 'solid', color: '#ffffff' },
  };
}

function makeLine(id: string, x: number, y: number, width: number, height: number, dir: 'tlbr' | 'trbl' = 'tlbr'): LineNode {
  return {
    id,
    type: 'line',
    x,
    y,
    width,
    height,
    dir,
    stroke: { color: '#000', width: 1 },
  };
}

test('extractNodeSnapGeometry：提取矩形角点、边中点与中心（含旋转）', () => {
  const r = makeRect('r1', 100, 50, 80, 40);
  const g = extractNodeSnapGeometry(r);
  assert.equal(g.segments.length, 4);
  assert.ok(g.points.some((p) => p.kind === 'endpoint' && p.x === 100 && p.y === 50));
  assert.ok(g.points.some((p) => p.kind === 'endpoint' && p.x === 180 && p.y === 90));
  assert.ok(g.points.some((p) => p.kind === 'midpoint' && p.x === 140 && p.y === 50));
  assert.ok(g.points.some((p) => p.kind === 'center' && p.x === 140 && p.y === 70));

  // 旋转 90° 后的正方形角点仍在预期世界坐标
  const sq = makeRect('r2', 0, 0, 100, 100, 90);
  const gRot = extractNodeSnapGeometry(sq);
  assert.ok(gRot.points.some((p) => p.kind === 'endpoint' && p.x === 100 && p.y === 0));
  assert.ok(gRot.points.some((p) => p.kind === 'center' && p.x === 50 && p.y === 50));
});

test('extractNodeSnapGeometry：提取椭圆圆心与四象限点，及路径锚点与直线段中点', () => {
  const c = makeEllipse('e1', 10, 20, 100, 60);
  const gc = extractNodeSnapGeometry(c);
  assert.ok(gc.points.some((p) => p.kind === 'center' && p.x === 60 && p.y === 50));
  assert.ok(gc.points.some((p) => p.kind === 'quadrant' && p.x === 60 && p.y === 20));
  assert.ok(gc.points.some((p) => p.kind === 'quadrant' && p.x === 110 && p.y === 50));

  const path: PathNode = {
    id: 'p1',
    type: 'path',
    x: 20,
    y: 30,
    width: 100,
    height: 100,
    d: 'M 0 0 L 100 0 L 100 100',
    closed: false,
    fill: { kind: 'none' },
  };
  const gp = extractNodeSnapGeometry(path);
  assert.ok(gp.points.some((p) => p.kind === 'endpoint' && p.x === 20 && p.y === 30));
  assert.ok(gp.points.some((p) => p.kind === 'midpoint' && p.x === 70 && p.y === 30));
  assert.equal(gp.segments.length, 2);
});

test('segmentIntersection 与 findNearestOsnap：精确捕捉两条相交直线交点与排除自身节点', () => {
  const l1 = makeLine('l1', 0, 0, 100, 100, 'tlbr'); // (0,0)-(100,100)
  const l2 = makeLine('l2', 0, 0, 100, 100, 'trbl'); // (0,100)-(100,0)

  const hit = segmentIntersection(
    { x1: 0, y1: 0, x2: 100, y2: 100 },
    { x1: 0, y1: 100, x2: 100, y2: 0 },
  );
  assert.deepEqual(hit, { x: 50, y: 50 });

  // 在交点 (50,50) 附近，交点优先级高于两条直线各自的中点
  const snap = findNearestOsnap(
    { x: 51, y: 49.5 },
    [l1, l2],
    { enabled: true, thresholdWorld: 10 },
  );
  assert.ok(snap);
  assert.equal(snap.kind, 'intersection');
  assert.equal(snap.x, 50);
  assert.equal(snap.y, 50);

  // 排除 l1 与 l2 后无法捕捉
  const excluded = findNearestOsnap(
    { x: 51, y: 49.5 },
    [l1, l2],
    { enabled: true, thresholdWorld: 10, includePageCorners: false },
    { excludeIds: new Set(['l1', 'l2']) },
  );
  assert.equal(excluded, null);
});
