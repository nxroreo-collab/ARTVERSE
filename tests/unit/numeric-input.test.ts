import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAdaptiveGridStep,
  computeCadShapeGeometry,
  constrainPointWithOrtho,
  evaluateNumericExpr,
  formatCleanNumber,
} from '../../src/editor/numeric-input.ts';

test('formatCleanNumber：去除多余尾零与 -0，保留最多两位小数', () => {
  assert.equal(formatCleanNumber(100), '100');
  assert.equal(formatCleanNumber(100.0), '100');
  assert.equal(formatCleanNumber(261.6001), '261.6');
  assert.equal(formatCleanNumber(261.634), '261.63');
  assert.equal(formatCleanNumber(-0.0001), '0');
  assert.equal(formatCleanNumber(Number.NaN), '0');
});

test('evaluateNumericExpr：支持四则运算、括号、中文乘除号、负号与百分比，拒绝非法与除零', () => {
  assert.equal(evaluateNumericExpr('261.63'), 261.63);
  assert.equal(evaluateNumericExpr('100 + 50'), 150);
  assert.equal(evaluateNumericExpr('200 - 30 * 2'), 140);
  assert.equal(evaluateNumericExpr('(800 - 40) / 4'), 190);
  assert.equal(evaluateNumericExpr('120×1.5'), 180);
  assert.equal(evaluateNumericExpr('300÷4'), 75);
  assert.equal(evaluateNumericExpr('-45 + 15'), -30);
  assert.equal(evaluateNumericExpr('200 * 50%'), 100);
  assert.equal(evaluateNumericExpr('100 / 0'), null);
  assert.equal(evaluateNumericExpr(''), null);
  assert.equal(evaluateNumericExpr('abc'), null);
  assert.equal(evaluateNumericExpr('10 + (20'), null);
  assert.equal(evaluateNumericExpr('1.2.3'), null);
});

test('computeCadShapeGeometry：矩形支持自由两点、Shift 正方、Alt 中心、单维与双维锁定', () => {
  const free = computeCadShapeGeometry({
    tool: 'rect',
    start: { x: 100, y: 100 },
    cursor: { x: 250, y: 180 },
    shiftKey: false,
    altKey: false,
  });
  assert.deepEqual(free.rect, { x: 100, y: 100, width: 150, height: 80 });

  // 向左上角反向绘制
  const rev = computeCadShapeGeometry({
    tool: 'rect',
    start: { x: 200, y: 200 },
    cursor: { x: 120, y: 150 },
    shiftKey: false,
    altKey: false,
  });
  assert.deepEqual(rev.rect, { x: 120, y: 150, width: 80, height: 50 });

  // Shift 1:1 正方形
  const sq = computeCadShapeGeometry({
    tool: 'rect',
    start: { x: 10, y: 20 },
    cursor: { x: 110, y: 60 },
    shiftKey: true,
    altKey: false,
  });
  assert.deepEqual(sq.rect, { x: 10, y: 20, width: 100, height: 100 });

  // Alt 中心向外绘制
  const center = computeCadShapeGeometry({
    tool: 'rect',
    start: { x: 200, y: 200 },
    cursor: { x: 260, y: 240 },
    shiftKey: false,
    altKey: true,
  });
  assert.deepEqual(center.rect, { x: 140, y: 160, width: 120, height: 80 });

  // CAD 锁定宽度 200，高度跟随光标自由拖动
  const lockW = computeCadShapeGeometry({
    tool: 'rect',
    start: { x: 50, y: 50 },
    cursor: { x: 120, y: 140 },
    shiftKey: false,
    altKey: false,
    lockedFirst: 200,
    lockedSecond: null,
  });
  assert.deepEqual(lockW.rect, { x: 50, y: 50, width: 200, height: 90 });

  // CAD 双维锁定（200 × 120）
  const lockBoth = computeCadShapeGeometry({
    tool: 'rect',
    start: { x: 50, y: 50 },
    cursor: { x: 50, y: 50 },
    shiftKey: false,
    altKey: false,
    lockedFirst: 200,
    lockedSecond: 120,
  });
  assert.deepEqual(lockBoth.rect, { x: 50, y: 50, width: 200, height: 120 });
});

test('computeCadShapeGeometry：直线四向 tlbr/trbl、长度+角度锁定与 Shift 15° 极轴吸附', () => {
  // 左下 → 右上：应判定为 trbl
  const upRight = computeCadShapeGeometry({
    tool: 'line',
    start: { x: 100, y: 200 },
    cursor: { x: 200, y: 100 },
    shiftKey: false,
    altKey: false,
  });
  assert.equal(upRight.lineDir, 'trbl');
  assert.deepEqual(upRight.rect, { x: 100, y: 100, width: 100, height: 100 });
  assert.equal(upRight.angleDeg, -45);

  // 精确输入长度 100、角度 0°（纯水平线，height=0）
  const horiz = computeCadShapeGeometry({
    tool: 'line',
    start: { x: 50, y: 80 },
    cursor: { x: 50, y: 80 },
    shiftKey: false,
    altKey: false,
    lockedFirst: 100,
    lockedSecond: 0,
  });
  assert.deepEqual(horiz.rect, { x: 50, y: 80, width: 100, height: 0 });
  assert.equal(horiz.lineDir, 'tlbr');
  assert.equal(horiz.length, 100);

  // Shift 15° 极轴吸附（约 18° 应吸附到 15°）
  const snapped = computeCadShapeGeometry({
    tool: 'line',
    start: { x: 0, y: 0 },
    cursor: { x: 100, y: 32 },
    shiftKey: true,
    altKey: false,
  });
  assert.equal(snapped.angleDeg, 15);
});


test('computeCadShapeGeometry：正交模式 (ortho=true) 对直线与形状绘制生效', () => {
  // 水平偏斜 20° 的直线在正交模式下强制锁死 0° 纯水平线
  const lineH = computeCadShapeGeometry({
    tool: 'line',
    start: { x: 100, y: 100 },
    cursor: { x: 240, y: 140 },
    shiftKey: false,
    altKey: false,
    ortho: true,
  });
  assert.equal(lineH.angleDeg, 0);
  assert.equal(lineH.guideKind, 'ortho');
  assert.equal(lineH.p2.y, 100);
  assert.equal(lineH.p2.x, 240);

  // 垂直偏斜直线强制锁死 90° 纯垂直线
  const lineV = computeCadShapeGeometry({
    tool: 'line',
    start: { x: 100, y: 100 },
    cursor: { x: 120, y: 260 },
    shiftKey: false,
    altKey: false,
    ortho: true,
  });
  assert.equal(lineV.angleDeg, 90);
  assert.equal(lineV.p2.x, 100);
  assert.equal(lineV.p2.y, 260);

  // 矩形在正交模式下自动 1:1 正方
  const sq = computeCadShapeGeometry({
    tool: 'rect',
    start: { x: 0, y: 0 },
    cursor: { x: 120, y: 60 },
    shiftKey: false,
    altKey: false,
    ortho: true,
  });
  assert.equal(sq.rect.width, 120);
  assert.equal(sq.rect.height, 120);
});

test('constrainPointWithOrtho & computeAdaptiveGridStep：钢笔正交约束与缩放自适应网格', () => {
  const res = constrainPointWithOrtho({ x: 50, y: 50 }, { x: 180, y: 78 }, { ortho: true });
  assert.deepEqual(res.point, { x: 180, y: 50 });
  assert.equal(res.guideKind, 'ortho');

  // 低缩放比时网格间距自动按 1-2-5 序列倍增，保证屏幕像素间距 >= 22px
  const s1 = computeAdaptiveGridStep(10, 0.25, 22);
  assert.ok(s1 * 0.25 >= 22, `期望 ${s1} * 0.25 >= 22`);
  const s2 = computeAdaptiveGridStep(10, 4, 22);
  assert.equal(s2, 10);
});
