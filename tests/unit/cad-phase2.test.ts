import test from 'node:test';
import assert from 'node:assert/strict';
import type { LineNode, PathNode, RectNode } from '../../src/shared/design-schema.ts';
import {
  buildCircleEllipseNode,
  buildFilletOrChamferAnchors,
  buildPolylinePathNode,
  buildPolylineWorldSvgD,
  determineOffsetSide,
  filletOrChamferNodes,
  mirrorNodesAcrossLine,
  offsetNodesInteractive,
  reflectPointAcrossLine,
} from '../../src/editor/cad/geometry-ops.ts';
import {
  createCadModalSession,
  evaluateCadSession,
  parseCadCommandAlias,
  reduceCadModalKey,
  setCadBasePoint,
} from '../../src/editor/cad/command-machine.ts';

const evalOpts = {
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

test('Phase 2 别名解析：MI / O / C / PL / F / CHA 映射到对应模态命令', () => {
  assert.deepEqual(parseCadCommandAlias('MI'), { type: 'modal', kind: 'mirror' });
  assert.deepEqual(parseCadCommandAlias('mirror'), { type: 'modal', kind: 'mirror' });
  assert.deepEqual(parseCadCommandAlias('O'), { type: 'modal', kind: 'offset' });
  assert.deepEqual(parseCadCommandAlias('offset'), { type: 'modal', kind: 'offset' });
  assert.deepEqual(parseCadCommandAlias('C'), { type: 'modal', kind: 'circle' });
  assert.deepEqual(parseCadCommandAlias('PL'), { type: 'modal', kind: 'polyline' });
  assert.deepEqual(parseCadCommandAlias('F'), { type: 'modal', kind: 'fillet' });
  assert.deepEqual(parseCadCommandAlias('CHA'), { type: 'modal', kind: 'chamfer' });
});

test('MI 任意轴镜像：点反射、垂直轴复制镜像、45°斜轴折线镜像与删除原件模式', () => {
  // 关于直线 y = x 对称：(10, 0) -> (0, 10)
  const diag = reflectPointAcrossLine({ x: 10, y: 0 }, { x: 0, y: 0 }, { x: 100, y: 100 });
  assert.deepEqual(diag, { x: 0, y: 10 });

  // 矩形 [0..40, 0..20] 关于竖直线 x=50 镜像 -> [60..100, 0..20]
  const rect = makeRect('r1', 0, 0, 40, 20);
  const keepRes = mirrorNodesAcrossLine([rect], ['r1'], { x: 50, y: 0 }, { x: 50, y: 100 }, true);
  assert.equal(keepRes.nodes.length, 2);
  assert.equal(keepRes.newIds.length, 1);
  assert.equal(keepRes.nodes[1].x, 60);
  assert.equal(keepRes.nodes[1].y, 0);

  // 原地镜像（keepSource = false）不增加节点数
  const replaceRes = mirrorNodesAcrossLine([rect], ['r1'], { x: 50, y: 0 }, { x: 50, y: 100 }, false);
  assert.equal(replaceRes.nodes.length, 1);
  assert.equal(replaceRes.nodes[0].x, 60);

  // 斜线段关于垂直轴镜像，tlbr -> trbl
  const line: LineNode = {
    id: 'l1',
    type: 'line',
    x: 0,
    y: 0,
    width: 40,
    height: 40,
    dir: 'tlbr',
    stroke: { color: '#000', width: 1 },
  };
  const mLine = mirrorNodesAcrossLine([line], ['l1'], { x: 50, y: 0 }, { x: 50, y: 100 }, false).nodes[0] as LineNode;
  assert.equal(mLine.x, 60);
  assert.equal(mLine.y, 0);
  assert.equal(mLine.dir, 'trbl');
});

test('F 倒圆角与 CHA 倒斜角：矩形、折线路径及超大半径安全钳位', () => {
  const rect = makeRect('r1', 10, 20, 100, 60);

  // 矩形倒圆角保留原生 RectNode 并钳位到 min(w,h)/2 = 30
  const filletedRect = filletOrChamferNodes([rect], ['r1'], 'fillet', 50)[0] as RectNode;
  assert.equal(filletedRect.type, 'rect');
  assert.equal(filletedRect.cornerRadius, 30);

  // 矩形倒斜角 10 -> 转为 8 顶点闭合 PathNode
  const chamferedRect = filletOrChamferNodes([rect], ['r1'], 'chamfer', 10)[0] as PathNode;
  assert.equal(chamferedRect.type, 'path');
  assert.equal(chamferedRect.closed, true);
  assert.ok(chamferedRect.d.includes('M 0 10') || chamferedRect.d.includes('M 10 0'));

  // L 形开放折线倒圆角 R15 -> 中间尖角生成带三次贝塞尔 C 的圆弧过渡，两端点不动
  const lPath: PathNode = {
    id: 'p1',
    type: 'path',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    d: 'M 0 0 L 100 0 L 100 100',
    closed: false,
    fill: { kind: 'none' },
  };
  const filletedPath = filletOrChamferNodes([lPath], ['p1'], 'fillet', 15)[0] as PathNode;
  assert.ok(filletedPath.d.includes('C '));
  assert.ok(filletedPath.d.startsWith('M 0 0'));
  assert.ok(filletedPath.d.endsWith('100 100'));

  // 纯函数直接校验倒斜角切点坐标
  const chamferAnchors = buildFilletOrChamferAnchors(
    [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
    ],
    false,
    'chamfer',
    20,
  );
  assert.deepEqual(
    chamferAnchors.map((a) => [a.x, a.y]),
    [
      [0, 0],
      [80, 0],
      [100, 20],
      [100, 100],
    ],
  );
});

test('O 交互式偏移：自动判定内外侧实现外扩与内缩', () => {
  const rect = makeRect('r1', 100, 100, 100, 80);

  assert.equal(determineOffsetSide(rect, { x: 250, y: 140 }), 1); // 外侧 -> +1 外扩
  assert.equal(determineOffsetSide(rect, { x: 150, y: 140 }), -1); // 内侧 -> -1 内缩

  const expanded = offsetNodesInteractive([rect], ['r1'], 10, { x: 250, y: 140 }, 'miter');
  assert.equal(expanded.newIds.length, 1);
  const outNode = expanded.nodes[1];
  assert.ok(Math.abs(outNode.width - 120) <= 0.5);
  assert.ok(Math.abs(outNode.height - 100) <= 0.5);

  const shrunk = offsetNodesInteractive([rect], ['r1'], 10, { x: 150, y: 140 }, 'miter');
  assert.equal(shrunk.newIds.length, 1);
  const inNode = shrunk.nodes[1];
  assert.ok(Math.abs(inNode.width - 80) <= 0.5);
  assert.ok(Math.abs(inNode.height - 60) <= 0.5);
});

test('C 精准画圆：半径/直径模式切换（D）与正圆构建', () => {
  let session = createCadModalSession('circle', [], [], { x: 100, y: 100 });
  assert.equal(session.phase, 'pick-base');
  session = setCadBasePoint(session, { x: 100, y: 100 });

  // 按 D 切换到直径模式并输入 120 -> 半径应为 60
  let step = reduceCadModalKey(session, { key: 'd' }, evalOpts);
  assert.equal(step.session.circleInputMode, 'diameter');
  session = step.session;

  for (const ch of ['1', '2', '0']) {
    session = reduceCadModalKey(session, { key: ch }, evalOpts).session;
  }
  const ev = evaluateCadSession(session, evalOpts);
  assert.equal(ev.circleRadius, 60);

  const circle = buildCircleEllipseNode({ x: 100, y: 100 }, ev.circleRadius, 'mm');
  assert.equal(circle.x, 40);
  assert.equal(circle.y, 40);
  assert.equal(circle.width, 120);
  assert.equal(circle.height, 120);
});

test('PL 连续多段线：定距续画、A/L 弧线切换、R 反向、U 撤销与 C 闭合', () => {
  let session = createCadModalSession('polyline', [], [], { x: 0, y: 0 });
  session = setCadBasePoint(session, { x: 0, y: 0 });
  session = { ...session, cursorPoint: { x: 50, y: 0 } };

  // X 轴锁定，输入 100 回车 -> 自动落第一段 (0,0)->(100,0) 并继续处于 pick-target
  session = reduceCadModalKey(session, { key: 'x' }, evalOpts).session;
  for (const ch of ['1', '0', '0']) {
    session = reduceCadModalKey(session, { key: ch }, evalOpts).session;
  }
  let res = reduceCadModalKey(session, { key: 'Enter' }, evalOpts);
  assert.equal(res.effect.type, 'none');
  session = res.session;
  assert.equal(session.polySegments.length, 1);
  assert.deepEqual(session.basePoint, { x: 100, y: 0 });

  // 切圆弧模式 A，再按 R 反转凸度
  session = reduceCadModalKey(session, { key: 'a' }, evalOpts).session;
  assert.equal(session.polySegKind, 'arc');
  session = reduceCadModalKey(session, { key: 'r' }, evalOpts).session;
  assert.equal(session.polyArcBulge, -0.5);

  // 沿 Y 轴向下 80 画一段圆弧
  session = { ...session, cursorPoint: { x: 100, y: 40 } };
  session = reduceCadModalKey(session, { key: 'y' }, evalOpts).session;
  for (const ch of ['8', '0']) {
    session = reduceCadModalKey(session, { key: ch }, evalOpts).session;
  }
  session = reduceCadModalKey(session, { key: 'Enter' }, evalOpts).session;
  assert.equal(session.polySegments.length, 2);
  assert.equal(session.polySegments[1].kind, 'arc');
  assert.deepEqual(session.basePoint, { x: 100, y: 80 });

  // 测试 U 撤销最后一段，再恢复一段直线
  session = reduceCadModalKey(session, { key: 'u' }, evalOpts).session;
  assert.equal(session.polySegments.length, 1);
  assert.deepEqual(session.basePoint, { x: 100, y: 0 });

  session = reduceCadModalKey(session, { key: 'l' }, evalOpts).session;
  session = { ...session, cursorPoint: { x: 100, y: 60 } };
  session = reduceCadModalKey(session, { key: 'y' }, evalOpts).session;
  for (const ch of ['6', '0']) {
    session = reduceCadModalKey(session, { key: ch }, evalOpts).session;
  }
  session = reduceCadModalKey(session, { key: 'Enter' }, evalOpts).session;
  assert.equal(session.polySegments.length, 2);

  // 已有 2 段，按 C 触发闭合完成
  res = reduceCadModalKey(session, { key: 'c' }, evalOpts);
  assert.deepEqual(res.effect, { type: 'polyline-finish', closed: true });

  // 构建最终闭合 PathNode
  const pathNode = buildPolylinePathNode(session.polyStart!, session.polySegments, true, 'mm');
  assert.ok(pathNode);
  assert.equal(pathNode.closed, true);
  assert.equal(pathNode.width, 100);
  assert.equal(pathNode.height, 60);
  assert.ok(pathNode.d.endsWith('Z'));

  // 校验含圆弧的世界 SVG 预览串包含 C 指令
  const arcD = buildPolylineWorldSvgD({ x: 0, y: 0 }, [{ end: { x: 100, y: 0 }, kind: 'arc', arcBulge: 0.5 }], false);
  assert.ok(arcD.includes('C '));
});
