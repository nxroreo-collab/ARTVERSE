import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeEqualSpacingSnap,
  computeMeasureGuides,
  computeRulerTicks,
  computeSnap,
  constrainAxisDelta,
  generateGuidePresets,
  rectAnchorPoint,
  resizeRectByAnchor,
  snapScalar,
} from '../../src/editor/geometry-aids.ts';
import {
  beziersToPath,
  flipPathD,
  insertAnchorOnSegment,
  pathToBeziers,
  removeAnchor,
  scalePathD,
  toggleAnchorSmooth,
} from '../../src/editor/path.ts';
import { addGuidesBatch, flipNodes, resizeNodeTo, setAllGuidesLock } from '../../src/editor/ops.ts';
import { createEmptyDocument, createNode } from '../../src/shared/design-schema.ts';
import type { PathNode, RectNode } from '../../src/shared/design-schema.ts';

test('computeRulerTicks：生成主/次刻度并支持自定义零点偏移', () => {
  const res = computeRulerTicks(0, 1, 400, 100);
  const majors = res.ticks.filter((t) => t.major);
  const minors = res.ticks.filter((t) => !t.major);
  assert.ok(majors.length >= 4, '应生成多个主刻度');
  assert.ok(minors.length > majors.length, '应生成次刻度');
  const zeroTick = majors.find((t) => t.value === 0);
  assert.ok(zeroTick, '应包含 0 刻度');
  assert.equal(zeroTick.world, 100, '0 刻度应位于 originWorld=100 处');
});

test('computeSnap：隐藏参考线（enableGuides=false）时不参与吸附', () => {
  const frame = { x: 0, y: 0, width: 800, height: 600 };
  const moving = { x: 197, y: 100, width: 50, height: 50 };
  const withGuide = computeSnap({
    moving,
    targets: [],
    guideLines: { v: [200], h: [] },
    frame,
    threshold: 8,
    enableGuides: true,
  });
  assert.equal(withGuide.dx, 3);
  assert.deepEqual(withGuide.gv, [200]);

  const withoutGuide = computeSnap({
    moving,
    targets: [],
    guideLines: { v: [200], h: [] },
    frame,
    threshold: 8,
    enableGuides: false,
  });
  assert.equal(withoutGuide.dx, 0);
  assert.deepEqual(withoutGuide.gv, []);
});

test('computeEqualSpacingSnap：返回增量 delta 而非绝对位移，累加后精确居中', () => {
  const left = { x: 0, y: 0, width: 100, height: 50 };
  const right = { x: 300, y: 0, width: 100, height: 50 };
  // 理想 x = (100 + 300 - 60)/2 = 170；当前移动后在 173（偏移 +3）
  const eq = computeEqualSpacingSnap({ x: 173, y: 0, width: 60, height: 50 }, [left, right], 'h', 10);
  assert.ok(eq, '应命中等距吸附');
  assert.equal(eq.delta, -3, 'delta 应为 -3');
  assert.equal(173 + eq.delta, 170, '累加后应精确落在 170');
  assert.equal(eq.gap, 70, '左右间距应相等为 70');
});

test('snapScalar 与 constrainAxisDelta：单轴吸附与 Shift 0/45/90° 约束', () => {
  assert.deepEqual(snapScalar(98, [0, 100, 200], 5), { value: 100, snapped: 100 });
  assert.deepEqual(snapScalar(90, [0, 100, 200], 5), { value: 90, snapped: null });
  assert.deepEqual(constrainAxisDelta(100, 10), { dx: 100, dy: 0 });
  assert.deepEqual(constrainAxisDelta(10, -100), { dx: 0, dy: -100 });
  assert.deepEqual(constrainAxisDelta(50, -45), { dx: 50, dy: -50 });
});

test('computeMeasureGuides：对象在画板内部时输出四向内边距，分离时输出最近间距', () => {
  const board = { x: 0, y: 0, width: 400, height: 300 };
  const box = { x: 50, y: 40, width: 100, height: 80 };
  const inside = computeMeasureGuides(box, board);
  assert.equal(inside.length, 4);
  assert.deepEqual(
    inside.map((l) => l.distance).sort((a, b) => a - b),
    [40, 50, 180, 250],
  );

  const other = { x: 200, y: 40, width: 60, height: 80 };
  const outside = computeMeasureGuides(box, other);
  assert.equal(outside.length, 1);
  assert.equal(outside[0].distance, 50);
  assert.equal(outside[0].axis, 'h');
});

test('generateGuidePresets：中心十字 / 三分九宫格 / 安全边距 / 4×4 网格', () => {
  const page = { id: 'p1', x: 10, y: 20, width: 300, height: 200 };
  assert.equal(generateGuidePresets(page, 'center').length, 2);
  assert.equal(generateGuidePresets(page, 'thirds').length, 4);
  const margins = generateGuidePresets(page, 'margins', { margin: 15 });
  assert.deepEqual(
    margins.map((g) => g.position),
    [25, 295, 35, 205],
  );
  assert.equal(generateGuidePresets(page, 'grid', { cols: 4, rows: 3 }).length, 5);
});

test('9 点锚点：按中心锚点缩放时中心点坐标保持不变', () => {
  const rect = { x: 100, y: 100, width: 80, height: 40 };
  assert.deepEqual(rectAnchorPoint(rect, 'mc'), { x: 140, y: 120 });
  const resized = resizeRectByAnchor(rect, 120, 60, 'mc');
  assert.deepEqual(resized, { x: 80, y: 90, width: 120, height: 60 });
  assert.deepEqual(rectAnchorPoint(resized, 'mc'), { x: 140, y: 120 });
});

test('路径缩放修复与镜像翻转：resizeNodeTo 同步缩放 path.d，flipNodes 镜像坐标', () => {
  const pathNode: PathNode = {
    ...(createNode('path') as PathNode),
    id: 'p_1',
    x: 10,
    y: 20,
    width: 100,
    height: 50,
    d: 'M 0 0 L 100 50',
  };
  const scaled = resizeNodeTo([pathNode], 'p_1', { x: 10, y: 20, width: 200, height: 100 })[0] as PathNode;
  assert.equal(scaled.d, 'M 0 0 L 200 100');

  assert.equal(scalePathD('M 0 0 C 10 20 30 40 50 50', 2, 0.5), 'M 0 0 C 20 10 60 20 100 25');
  assert.equal(flipPathD('M 0 0 L 20 50', 100, 50, 'h'), 'M 100 0 L 80 50');

  const r1: RectNode = { ...(createNode('rect') as RectNode), id: 'r1', x: 0, y: 0, width: 40, height: 20, rotation: 30 };
  const r2: RectNode = { ...(createNode('rect') as RectNode), id: 'r2', x: 100, y: 0, width: 40, height: 20 };
  const flipped = flipNodes([r1, r2], ['r1', 'r2'], 'h');
  assert.equal(flipped[0].x, 100);
  assert.equal(flipped[0].rotation, -30);
  assert.equal(flipped[1].x, 0);
});

test('贝塞尔路径结构化编辑：解析、De Casteljau 插点、删点、平滑/尖角切换', () => {
  const d = 'M 0 0 C 20 0 80 100 100 100';
  const parsed = pathToBeziers(d);
  assert.equal(parsed.anchors.length, 2);
  assert.deepEqual(parsed.anchors[0].outHandle, { x: 20, y: 0 });
  assert.deepEqual(parsed.anchors[1].inHandle, { x: 80, y: 100 });
  assert.equal(beziersToPath(parsed.anchors, false), d);

  const inserted = insertAnchorOnSegment(d, 0, 0.5);
  const p2 = pathToBeziers(inserted);
  assert.equal(p2.anchors.length, 3);
  assert.equal(p2.anchors[1].x, 50);
  assert.equal(p2.anchors[1].y, 50);
  assert.equal(p2.anchors[1].smooth, true);

  const toggledCorner = toggleAnchorSmooth(inserted, 1);
  const p3 = pathToBeziers(toggledCorner);
  assert.equal(p3.anchors[1].inHandle, undefined);
  assert.equal(p3.anchors[1].outHandle, undefined);

  const toggledSmooth = toggleAnchorSmooth(toggledCorner, 1);
  const p4 = pathToBeziers(toggledSmooth);
  assert.ok(p4.anchors[1].inHandle && p4.anchors[1].outHandle, '再次切换应重新生成切线控制柄');

  const removed = removeAnchor(inserted, 1);
  assert.equal(pathToBeziers(removed).anchors.length, 2);
});

test('参考线批量添加去重与批量锁定', () => {
  const doc = createEmptyDocument({ width: 800, height: 600, unit: 'px' });
  const pageId = doc.pages[0].id;
  const d1 = addGuidesBatch(doc, [
    { axis: 'x', position: 100, pageId },
    { axis: 'y', position: 50, pageId },
  ]);
  const d2 = addGuidesBatch(d1, [{ axis: 'x', position: 100, pageId }]);
  assert.equal(d2.guides?.length, 2, '重复参考线应去重');
  const locked = setAllGuidesLock(d2, true, pageId);
  assert.ok(locked.guides?.every((g) => g.locked === true));
});
