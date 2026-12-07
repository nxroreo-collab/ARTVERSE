import test from 'node:test';
import assert from 'node:assert/strict';
import type { GroupNode, LineNode, PathNode, RectNode, TextNode } from '../../src/shared/design-schema.ts';
import { createEmptyDocument, validateDocument } from '../../src/shared/design-schema.ts';
import { parseCadCommandAlias } from '../../src/editor/cad/command-machine.ts';
import {
  applyExtendPreview,
  applyTrimPreview,
  computeExtendPreview,
  computeTrimPreview,
  measureNodesAreaAndPerimeter,
  measurePolygonAreaAndPerimeter,
} from '../../src/editor/cad/trim-extend-area.ts';
import { buildHorizontalDimension, buildVerticalDimension } from '../../src/editor/annotations.ts';
import { moveNodes, reflowAutoLayouts, scaleNodesAround, withPageNodes } from '../../src/editor/ops.ts';

function makeLine(id: string, x: number, y: number, w: number, h: number, dir: 'tlbr' | 'trbl' = 'tlbr'): LineNode {
  return {
    id,
    type: 'line',
    x,
    y,
    width: w,
    height: h,
    dir,
    stroke: { color: '#000', width: 1 },
  };
}

function makeRect(id: string, x: number, y: number, w: number, h: number): RectNode {
  return {
    id,
    type: 'rect',
    x,
    y,
    width: w,
    height: h,
    fill: { kind: 'solid', color: '#4f46e5' },
  };
}

test('Phase 3 别名解析：TR / EX / AA / DIM / DIMH / DIMV', () => {
  assert.deepEqual(parseCadCommandAlias('TR'), { type: 'modal', kind: 'trim' });
  assert.deepEqual(parseCadCommandAlias('trim'), { type: 'modal', kind: 'trim' });
  assert.deepEqual(parseCadCommandAlias('EX'), { type: 'modal', kind: 'extend' });
  assert.deepEqual(parseCadCommandAlias('AA'), { type: 'modal', kind: 'area' });
  assert.deepEqual(parseCadCommandAlias('DIM'), { type: 'action', action: 'dim-both' });
  assert.deepEqual(parseCadCommandAlias('DIMH'), { type: 'action', action: 'dim-h' });
  assert.deepEqual(parseCadCommandAlias('DIMV'), { type: 'action', action: 'dim-v' });
});

test('TR 快捷修剪：十字相交端段截断与双边界中段分裂', () => {
  // 水平线 (0,50)-(100,50) 与垂直线 (50,0)-(50,100) 十字相交于 (50,50)
  const hLine = makeLine('h1', 0, 50, 100, 0);
  const vLine = makeLine('v1', 50, 0, 0, 100);

  // 点击水平线右半段 (80, 50) -> 剪除 (50,50)-(100,50)，保留 (0,50)-(50,50)
  const previewEnd = computeTrimPreview([hLine, vLine], { x: 80, y: 51 }, 10);
  assert.ok(previewEnd);
  assert.equal(previewEnd.targetNodeId, 'h1');
  assert.deepEqual(previewEnd.removeP1, { x: 50, y: 50 });
  assert.deepEqual(previewEnd.removeP2, { x: 100, y: 50 });

  const trimmedEnd = applyTrimPreview([hLine, vLine], previewEnd);
  const updatedH = trimmedEnd.find((n) => n.id === 'h1') as LineNode;
  assert.equal(updatedH.x, 0);
  assert.equal(updatedH.width, 50);

  // 双竖线 x=30 与 x=70 穿过水平线 (0,50)-(100,50)，点击中段 (50,50) -> 分裂为 0..30 与 70..100 两段
  const vLeft = makeLine('vl', 30, 0, 0, 100);
  const vRight = makeLine('vr', 70, 0, 0, 100);
  const previewMid = computeTrimPreview([hLine, vLeft, vRight], { x: 50, y: 50 }, 10);
  assert.ok(previewMid);
  assert.equal(previewMid.replacementNodes.length, 2);
  const splitRes = applyTrimPreview([hLine, vLeft, vRight], previewMid);
  const hPieces = splitRes.filter((n) => n.type === 'line' && n.y === 50) as LineNode[];
  assert.equal(hPieces.length, 2);
  assert.deepEqual(
    hPieces.map((l) => [l.x, l.width]).sort((a, b) => a[0] - b[0]),
    [
      [0, 30],
      [70, 30],
    ],
  );
});

test('EX 快捷延伸：直线与开放折线向最近边界精确延伸', () => {
  // 短水平线 (0,50)-(80,50)，右侧有竖线边界 x=200
  const shortLine = makeLine('s1', 0, 50, 80, 0);
  const wall = makeLine('w1', 200, 0, 0, 120);

  const preview = computeExtendPreview([shortLine, wall], { x: 75, y: 51 }, 12);
  assert.ok(preview);
  assert.equal(preview.targetNodeId, 's1');
  assert.deepEqual(preview.fromPoint, { x: 80, y: 50 });
  assert.deepEqual(preview.toPoint, { x: 200, y: 50 });

  const extended = applyExtendPreview([shortLine, wall], preview);
  const resLine = extended.find((n) => n.id === 's1') as LineNode;
  assert.equal(resLine.x, 0);
  assert.equal(resLine.width, 200);

  // 开放折线 PathNode 尾端向矩形左边缘 x=150 延伸
  const openPoly: PathNode = {
    id: 'p1',
    type: 'path',
    x: 0,
    y: 0,
    width: 60,
    height: 40,
    d: 'M 0 0 L 0 40 L 60 40',
    closed: false,
    fill: { kind: 'none' },
  };
  const targetBox = makeRect('b1', 150, 0, 50, 100);
  const polyPrev = computeExtendPreview([openPoly, targetBox], { x: 55, y: 40 }, 12);
  assert.ok(polyPrev);
  assert.deepEqual(polyPrev.toPoint, { x: 150, y: 40 });
  const polyUpdated = polyPrev.updatedNode as PathNode;
  assert.equal(polyUpdated.width, 150);
});

test('AA 面积与切割周长测量：对象净面积/物理㎡、工程比例尺与多点圈选', () => {
  // 1000 × 500 mm 矩形 -> 0.5 ㎡，周长 3000 mm = 3 m
  const board = makeRect('b1', 0, 0, 1000, 500);
  const m1 = measureNodesAreaAndPerimeter([board], 'mm', 1);
  assert.equal(m1.areaDocUnitSq, 500000);
  assert.equal(m1.areaSqMeters, 0.5);
  assert.equal(m1.perimeterDocUnit, 3000);
  assert.equal(m1.perimeterMeters, 3);
  assert.equal(m1.boundsWidth, 1000);
  assert.equal(m1.boundsHeight, 500);

  // 1:10 比例尺下，实际面积放大 100 倍（50 ㎡），周长放大 10 倍（30 m）
  const mScaled = measureNodesAreaAndPerimeter([board], 'mm', 10);
  assert.equal(mScaled.areaSqMeters, 50);
  assert.equal(mScaled.perimeterMeters, 30);

  // 自由多点圈选直角三角形 (0,0)-(100,0)-(0,100) -> 面积 5000 mm² = 0.005 ㎡，周长 ≈ 341.42 mm
  const tri = measurePolygonAreaAndPerimeter(
    [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 0, y: 100 },
    ],
    'mm',
    1,
  );
  assert.equal(tri.areaDocUnitSq, 5000);
  assert.equal(tri.areaSqMeters, 0.005);
  assert.ok(Math.abs(tri.perimeterDocUnit - 341.42) < 0.05);
});

test('动态关联尺寸标注：目标移动与缩放后经 reflowAutoLayouts 自动重算位置与数值且通过 Schema 校验', () => {
  let doc = createEmptyDocument({ width: 800, height: 600, unit: 'mm' });
  const rect = makeRect('r_target', 100, 100, 200, 80);
  const dimH = buildHorizontalDimension({
    bounds: { x: 100, y: 100, width: 200, height: 80 },
    pageHeight: 600,
    unit: 'mm',
    scaleRatio: 1,
    targetIds: ['r_target'],
  });
  const dimV = buildVerticalDimension({
    bounds: { x: 100, y: 100, width: 200, height: 80 },
    pageHeight: 600,
    unit: 'mm',
    scaleRatio: 1,
    targetIds: ['r_target'],
  });

  doc = withPageNodes(doc, [rect, dimH, dimV], 0);
  assert.equal(validateDocument(doc).ok, true);

  // 1. 移动目标矩形 (+50, +30) 后同步标注 -> 标注组保留原 ID 且位置随目标平移
  doc = withPageNodes(doc, moveNodes(doc.pages[0].nodes, ['r_target'], 50, 30), 0);
  doc = reflowAutoLayouts(doc);
  const movedDimH = doc.pages[0].nodes.find((n) => n.id === dimH.id) as GroupNode;
  assert.ok(movedDimH);
  assert.ok(movedDimH.x > dimH.x + 40);
  assert.ok(movedDimH.y > dimH.y + 20);

  // 2. 绕原点放大目标矩形 2 倍（200×80 -> 400×160）后同步标注 -> 数值自动刷新为 400 mm / 160 mm
  doc = withPageNodes(doc, scaleNodesAround(doc.pages[0].nodes, ['r_target'], { x: 0, y: 0 }, 2), 0);
  doc = reflowAutoLayouts(doc);
  const scaledDimH = doc.pages[0].nodes.find((n) => n.id === dimH.id) as GroupNode;
  const scaledDimV = doc.pages[0].nodes.find((n) => n.id === dimV.id) as GroupNode;
  const textH = scaledDimH.children.find((c) => c.type === 'text') as TextNode;
  const textV = scaledDimV.children.find((c) => c.type === 'text') as TextNode;
  assert.equal(textH.text, '400 mm');
  assert.equal(textV.text, '160 mm');
  assert.equal(validateDocument(doc).ok, true);
});
