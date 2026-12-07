import test from 'node:test';
import assert from 'node:assert/strict';
import type { PathNode, RectNode, SceneNode } from '../../src/shared/design-schema.ts';
import { translateNode } from '../../src/shared/design-schema.ts';
import {
  computeCadMoveVector,
  computeCadRotateAngle,
  computeCadScaleFactor,
  parseCadCoordinateInput,
} from '../../src/editor/cad/modal-math.ts';
import {
  createCadModalSession,
  evaluateCadSession,
  parseCadCommandAlias,
  reduceCadModalKey,
  setCadBasePoint,
} from '../../src/editor/cad/command-machine.ts';
import { cloneNodesWithTransform, rotateNodesAround, scaleNodesAround } from '../../src/editor/ops.ts';

const baseEvalOpts = {
  ortho: false,
  polar: true,
  polarStepDeg: 15,
  originWorld: { x: 0, y: 0 },
};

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

test('parseCadCoordinateInput：支持标量、算术式、相对坐标、绝对坐标与极坐标', () => {
  assert.deepEqual(parseCadCoordinateInput('150'), { kind: 'scalar', value: 150 });
  assert.deepEqual(parseCadCoordinateInput('240/2+10'), { kind: 'scalar', value: 130 });
  assert.deepEqual(parseCadCoordinateInput('@100,-50'), { kind: 'relative', dx: 100, dy: -50 });
  assert.deepEqual(parseCadCoordinateInput('100,50'), { kind: 'relative', dx: 100, dy: 50 });
  assert.deepEqual(parseCadCoordinateInput('#200,100'), { kind: 'absolute', x: 200, y: 100 });
  assert.deepEqual(parseCadCoordinateInput('100<45'), { kind: 'polar', distance: 100, angleDeg: 45 });
  assert.equal(parseCadCoordinateInput('abc'), null);
});

test('parseCadCommandAlias：支持 M / CO / RO / SC / DI 及绘图工具别名', () => {
  assert.deepEqual(parseCadCommandAlias('M'), { type: 'modal', kind: 'move' });
  assert.deepEqual(parseCadCommandAlias('move'), { type: 'modal', kind: 'move' });
  assert.deepEqual(parseCadCommandAlias('CO'), { type: 'modal', kind: 'copy' });
  assert.deepEqual(parseCadCommandAlias('RO'), { type: 'modal', kind: 'rotate' });
  assert.deepEqual(parseCadCommandAlias('SC'), { type: 'modal', kind: 'scale' });
  assert.deepEqual(parseCadCommandAlias('DI'), { type: 'modal', kind: 'measure' });
  assert.deepEqual(parseCadCommandAlias('REC'), { type: 'tool', tool: 'rect' });
  assert.deepEqual(parseCadCommandAlias('L'), { type: 'tool', tool: 'line' });
  assert.equal(parseCadCommandAlias('UNKNOWN'), null);
});

test('computeCadMoveVector：支持 X/Y 轴锁、正交 F8、极轴 F10、直接距离输入与绝对/相对坐标', () => {
  // 1. X 轴锁定 + 鼠标偏斜但向右 + 直接输入距离 150
  const xLocked = computeCadMoveVector({
    base: { x: 100, y: 100 },
    cursor: { x: 160, y: 185 },
    axisLock: 'x',
    ortho: false,
    polar: false,
    inputMode: 'polar',
    lockedFirst: 150,
    lockedSecond: null,
  });
  assert.equal(xLocked.dx, 150);
  assert.equal(xLocked.dy, 0);
  assert.equal(xLocked.guideKind, 'axis-x');

  // 2. Y 轴锁定 + 鼠标在基点上方 + 输入算术式 "150/2"
  const yUp = computeCadMoveVector({
    base: { x: 100, y: 200 },
    cursor: { x: 140, y: 120 },
    axisLock: 'y',
    ortho: false,
    polar: false,
    inputMode: 'polar',
    lockedFirst: null,
    lockedSecond: null,
    typingBuf: '150/2',
  });
  assert.equal(yUp.dx, 0);
  assert.equal(yUp.dy, -75);
  assert.equal(yUp.guideKind, 'axis-y');

  // 3. 正交模式（F8）向左 + 距离 80
  const orthoLeft = computeCadMoveVector({
    base: { x: 200, y: 100 },
    cursor: { x: 120, y: 118 },
    axisLock: 'none',
    ortho: true,
    polar: false,
    inputMode: 'polar',
    lockedFirst: 80,
    lockedSecond: null,
  });
  assert.equal(orthoLeft.dx, -80);
  assert.equal(orthoLeft.dy, 0);
  assert.equal(orthoLeft.guideKind, 'ortho');

  // 4. 显式锁定 60° 角度 + 距离 100
  const angleLock = computeCadMoveVector({
    base: { x: 0, y: 0 },
    cursor: { x: 50, y: 20 },
    axisLock: 'none',
    ortho: true, // 显式角优先级应高于正交
    polar: false,
    inputMode: 'polar',
    lockedFirst: 100,
    lockedSecond: 60,
  });
  assert.equal(angleLock.dx, 50);
  assert.equal(angleLock.dy, 86.6);
  assert.equal(angleLock.guideKind, 'locked-angle');

  // 5. 相对坐标 @100,-50 与绝对坐标 #250,150（带标尺原点偏移）
  const rel = computeCadMoveVector({
    base: { x: 10, y: 20 },
    cursor: { x: 30, y: 40 },
    axisLock: 'none',
    ortho: false,
    polar: false,
    inputMode: 'polar',
    lockedFirst: null,
    lockedSecond: null,
    typingBuf: '@100,-50',
  });
  assert.equal(rel.dx, 100);
  assert.equal(rel.dy, -50);

  const abs = computeCadMoveVector({
    base: { x: 100, y: 100 },
    cursor: { x: 120, y: 120 },
    axisLock: 'none',
    ortho: false,
    polar: false,
    inputMode: 'polar',
    lockedFirst: null,
    lockedSecond: null,
    originWorld: { x: 50, y: 50 },
    typingBuf: '#200,100',
  });
  // 目标世界坐标为 (50+200, 50+100) = (250, 150)，相对基点 (100, 100) 位移 (150, 50)
  assert.equal(abs.dx, 150);
  assert.equal(abs.dy, 50);
});

test('CAD 模态状态机：M 移动全流程（选基点 → X 轴锁 → 盲打 120 → Enter 确认；C 切复制；Esc 取消）', () => {
  const rect = makeRect('r1', 100, 100, 80, 40);
  let session = createCadModalSession('move', [rect], ['r1'], { x: 100, y: 100 });
  assert.equal(session.phase, 'pick-base');

  // 指定基点 (100, 100)
  session = setCadBasePoint(session, { x: 100, y: 100 });
  session = { ...session, cursorPoint: { x: 160, y: 135 } };

  // 按 X 锁定水平方向
  let step = reduceCadModalKey(session, { key: 'x' }, baseEvalOpts);
  assert.equal(step.handled, true);
  assert.equal(step.session.axisLock, 'x');
  session = step.session;

  // 依次敲 1 2 0
  for (const ch of ['1', '2', '0']) {
    step = reduceCadModalKey(session, { key: ch }, baseEvalOpts);
    assert.equal(step.handled, true);
    session = step.session;
  }
  assert.equal(session.typingBuf, '120');

  // 预览求值应立即给出 (dx=120, dy=0)
  const preview = evaluateCadSession(session, baseEvalOpts);
  assert.equal(preview.dx, 120);
  assert.equal(preview.dy, 0);

  // 按 C 切换为复制移动
  step = reduceCadModalKey(session, { key: 'c' }, baseEvalOpts);
  assert.equal(step.session.copyMode, true);
  session = step.session;

  // Enter 提交
  step = reduceCadModalKey(session, { key: 'Enter' }, baseEvalOpts);
  assert.equal(step.effect.type, 'commit');
  const finalEv = evaluateCadSession(step.session, baseEvalOpts);
  assert.equal(finalEv.dx, 120);
  assert.equal(finalEv.dy, 0);

  // CO 复制命令按 Enter 应返回 commit-and-continue（支持连续落位）
  let coSession = createCadModalSession('copy', [rect], ['r1'], { x: 100, y: 100 });
  coSession = setCadBasePoint(coSession, { x: 100, y: 100 });
  coSession = { ...coSession, cursorPoint: { x: 200, y: 100 } };
  const coCommit = reduceCadModalKey(coSession, { key: 'Enter' }, baseEvalOpts);
  assert.equal(coCommit.effect.type, 'commit-and-continue');

  // Esc 取消
  const esc = reduceCadModalKey(coSession, { key: 'Escape' }, baseEvalOpts);
  assert.equal(esc.effect.type, 'cancel');
});

test('CAD 模态状态机：在 pick-base 阶段直接敲数字自动以选区中心为基点直通', () => {
  const rect = makeRect('r1', 100, 100, 80, 40); // 中心 (140, 120)
  const session = createCadModalSession('move', [rect], ['r1'], { x: 200, y: 120 });
  assert.equal(session.phase, 'pick-base');

  const step = reduceCadModalKey(session, { key: '5' }, baseEvalOpts);
  assert.equal(step.handled, true);
  assert.equal(step.session.phase, 'pick-target');
  assert.deepEqual(step.session.basePoint, { x: 140, y: 120 });
  assert.equal(step.session.typingBuf, '5');
});

test('旋转与缩放数学 + ops.ts 任意基点变换（含路径 d 同步缩放）', () => {
  const rot = computeCadRotateAngle({
    base: { x: 0, y: 0 },
    cursor: { x: 100, y: 10 },
    ortho: false,
    polar: true,
    lockedAngleDeg: null,
    typingBuf: '90',
  });
  assert.equal(rot.deltaDeg, 90);

  const sc = computeCadScaleFactor({
    base: { x: 0, y: 0 },
    cursor: { x: 50, y: 0 },
    referenceDist: 100,
    lockedFactor: null,
    typingBuf: '2',
  });
  assert.equal(sc.factor, 2);

  // 矩形中心 (100, 0)，绕原点 (0,0) 旋转 90° → 新中心应在 (0, 100)，rotation 变为 90
  const rect = makeRect('r1', 80, -20, 40, 40);
  const rotated = rotateNodesAround([rect], ['r1'], { x: 0, y: 0 }, 90)[0];
  assert.equal(rotated.x, -20);
  assert.equal(rotated.y, 80);
  assert.equal(rotated.rotation, 90);

  // 路径绕基点 (0, 0) 放大 2 倍，path.d 内部坐标应同步放大 2 倍
  const pathNode: PathNode = {
    id: 'p1',
    type: 'path',
    x: 10,
    y: 20,
    width: 30,
    height: 40,
    d: 'M 0 0 L 30 40',
    fill: { kind: 'none' },
  };
  const scaled = scaleNodesAround([pathNode], ['p1'], { x: 0, y: 0 }, 2)[0] as PathNode;
  assert.equal(scaled.x, 20);
  assert.equal(scaled.y, 40);
  assert.equal(scaled.width, 60);
  assert.equal(scaled.height, 80);
  assert.equal(scaled.d, 'M 0 0 L 60 80');

  // 克隆变换保留原节点并产生新 ID
  const dup = cloneNodesWithTransform([rect] as SceneNode[], ['r1'], (n) => translateNode(n, 50, 0));
  assert.equal(dup.nodes.length, 2);
  assert.equal(dup.newIds.length, 1);
  assert.notEqual(dup.newIds[0], 'r1');
  assert.equal(dup.nodes[0].x, 80);
  assert.equal(dup.nodes[1].x, 130);
});
