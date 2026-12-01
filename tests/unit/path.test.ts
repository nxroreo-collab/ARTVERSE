/**
 * 纯函数单测：src/editor/path.ts（SVG path 最小解析 / 序列化 / 逐点编辑）
 * 运行：node --test tests/unit/path.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  parsePath,
  serializePath,
  pathPoints,
  updatePathPoint,
  pointsToPath,
  pathBounds,
} from '../../src/editor/path.ts';

/* ------------------------------------------------------------------ parsePath */

test('parsePath：绝对 / 相对命令统一大写，参数正确', () => {
  assert.deepEqual(parsePath('M 10 20 L 30 40'), [
    { cmd: 'M', nums: [10, 20] },
    { cmd: 'L', nums: [30, 40] },
  ]);
  assert.deepEqual(parsePath('m 5 6 l 7 8 z'), [
    { cmd: 'M', nums: [5, 6] },
    { cmd: 'L', nums: [7, 8] },
    { cmd: 'Z', nums: [] },
  ]);
});

test('parsePath：支持负数 / 小数 / 科学计数 / 逗号分隔', () => {
  assert.deepEqual(parsePath('M-5.5,10.25L 3e2 4e-1'), [
    { cmd: 'M', nums: [-5.5, 10.25] },
    { cmd: 'L', nums: [300, 0.4] },
  ]);
  assert.deepEqual(parsePath('M 1.5.5 2'), [{ cmd: 'M', nums: [1.5, 0.5, 2] }]);
});

test('parsePath：非法输入不抛异常，返回空数组', () => {
  assert.deepEqual(parsePath(''), []);
  assert.deepEqual(parsePath('garbage'), []);
  assert.deepEqual(parsePath('这不是路径'), []);
});

test('parsePath：多个参数对与省略命令复用', () => {
  const cmds = parsePath('M 0 0 10 10 L 20 20');
  assert.deepEqual(cmds[0], { cmd: 'M', nums: [0, 0, 10, 10] });
  assert.deepEqual(cmds[1], { cmd: 'L', nums: [20, 20] });
});

/* ------------------------------------------------------------------ serializePath */

test('serializePath：输出标准格式，无参数命令不带空格', () => {
  assert.equal(
    serializePath([
      { cmd: 'M', nums: [10, 20] },
      { cmd: 'L', nums: [30, 40] },
      { cmd: 'Z', nums: [] },
    ]),
    'M 10 20 L 30 40 Z',
  );
});

test('serializePath：数值保留两位小数', () => {
  const out = serializePath([{ cmd: 'M', nums: [1.23456, 7.005] }]);
  assert.equal(out, 'M 1.23 7.01');
});

test('parsePath / serializePath 往返一致', () => {
  const d = 'M 10 20 L 30 40 C 50 60 70 80 90 100 Q 12 14 16 18 Z';
  const roundTripped = serializePath(parsePath(d));
  assert.equal(roundTripped, d);
  assert.deepEqual(parsePath(roundTripped), parsePath(d));
});

/* ------------------------------------------------------------------ pathPoints */

test('pathPoints：M / L / Z 的点数与角色', () => {
  const points = pathPoints('M 0 0 L 10 10 Z');
  assert.equal(points.length, 2, 'Z 没有坐标点');
  assert.deepEqual(
    points.map((p) => ({ cmd: p.cmd, x: p.x, y: p.y, role: p.role })),
    [
      { cmd: 'M', x: 0, y: 0, role: 'anchor' },
      { cmd: 'L', x: 10, y: 10, role: 'anchor' },
    ],
  );
});

test('pathPoints：C 出 3 个点（两个控制点 + 一个锚点）', () => {
  const points = pathPoints('M 0 0 C 10 0 20 10 30 10');
  // M 1 点 + C 3 点
  assert.equal(points.length, 4);
  const curve = points.filter((p) => p.cmd === 'C');
  assert.equal(curve.length, 3);
  assert.deepEqual(
    curve.map((p) => ({ role: p.role, x: p.x, y: p.y, pointIndex: p.pointIndex })),
    [
      { role: 'control', x: 10, y: 0, pointIndex: 0 },
      { role: 'control', x: 20, y: 10, pointIndex: 1 },
      { role: 'anchor', x: 30, y: 10, pointIndex: 2 },
    ],
  );
  assert.equal(points[0].cmdIndex, 0);
  assert.equal(curve[0].cmdIndex, 1);
});

test('pathPoints：Q 出 2 个点（控制点 + 锚点）', () => {
  const points = pathPoints('M 0 0 Q 10 0 20 10');
  const quad = points.filter((p) => p.cmd === 'Q');
  assert.equal(quad.length, 2);
  assert.deepEqual(
    quad.map((p) => ({ role: p.role, x: p.x, y: p.y })),
    [
      { role: 'control', x: 10, y: 0 },
      { role: 'anchor', x: 20, y: 10 },
    ],
  );
});

test('pathPoints：一个命令带多组坐标时逐组成点', () => {
  const points = pathPoints('M 0 0 10 10 20 20');
  assert.equal(points.length, 3);
  assert.deepEqual(
    points.map((p) => [p.x, p.y]),
    [
      [0, 0],
      [10, 10],
      [20, 20],
    ],
  );
  assert.ok(points.every((p) => p.role === 'anchor'));
});

test('pathPoints：奇数个参数只取整对，不报错', () => {
  assert.deepEqual(pathPoints('M 0 0 L 10'), pathPoints('M 0 0').slice(0, 1));
  assert.equal(pathPoints('M 0 0 L 10').length, 1);
});

test('pathPoints：空 / 非法 d 返回空数组且不抛异常', () => {
  assert.deepEqual(pathPoints(''), []);
  assert.deepEqual(pathPoints('nonsense'), []);
});

/* ------------------------------------------------------------------ pathBounds */

test('pathBounds：取点集包围盒（支持负坐标）', () => {
  assert.deepEqual(pathBounds([{ x: -5, y: 10 }, { x: 15, y: -2 }]), { x: -5, y: -2, width: 20, height: 12 });
});

test('pathBounds：0 尺寸时宽度/高度兜底为 0.5', () => {
  assert.deepEqual(pathBounds([{ x: 1, y: 1 }, { x: 1, y: 5 }]), { x: 1, y: 1, width: 0.5, height: 4 });
  assert.deepEqual(pathBounds([{ x: 3, y: 3 }]), { x: 3, y: 3, width: 0.5, height: 0.5 });
});

test('pathBounds：空点集返回全 0', () => {
  assert.deepEqual(pathBounds([]), { x: 0, y: 0, width: 0, height: 0 });
});

test('pathBounds：小数坐标精度不丢', () => {
  const b = pathBounds([
    { x: 0.5, y: 1.25 },
    { x: 1.25, y: 2.5 },
  ]);
  assert.deepEqual(b, { x: 0.5, y: 1.25, width: 0.75, height: 1.25 });
});

/* ------------------------------------------------------------------ updatePathPoint */

test('updatePathPoint：只改目标点，其余命令与点保持不变', () => {
  const d = 'M 0 0 L 10 10 C 20 20 30 30 40 40';
  assert.equal(updatePathPoint(d, 1, 0, 12, 13), 'M 0 0 L 12 13 C 20 20 30 30 40 40');
  // 改二次曲线的控制点（pointIndex 1 是控制点）
  assert.equal(updatePathPoint(d, 2, 1, 31, 32), 'M 0 0 L 10 10 C 20 20 31 32 40 40');
  // 改 C 的锚点（pointIndex 2）
  assert.equal(updatePathPoint(d, 2, 2, 41, 42), 'M 0 0 L 10 10 C 20 20 30 30 41 42');
});

test('updatePathPoint：数值四舍五入到两位小数', () => {
  assert.equal(updatePathPoint('M 0 0', 0, 0, 1.23456, 2.34567), 'M 1.23 2.35');
});

test('updatePathPoint：越界命令 / 非法 d 原样返回，不抛异常', () => {
  assert.equal(updatePathPoint('M 0 0', 5, 0, 1, 2), 'M 0 0');
  assert.equal(updatePathPoint('garbage', 0, 0, 1, 2), 'garbage');
});

/* ------------------------------------------------------------------ pointsToPath */

test('pointsToPath：生成 M/L 路径，closed 时补 Z', () => {
  assert.equal(pointsToPath([{ x: 0, y: 0 }, { x: 10, y: 20 }], false), 'M 0 0 L 10 20');
  assert.equal(pointsToPath([{ x: 0, y: 0 }, { x: 10, y: 20 }], true), 'M 0 0 L 10 20 Z');
  assert.equal(pointsToPath([{ x: 0, y: 0 }], false), 'M 0 0');
  assert.equal(pointsToPath([], false), 'M 0 0');
});

test('pointsToPath：坐标保留两位小数', () => {
  assert.equal(
    pointsToPath(
      [
        { x: 1.234, y: 5.678 },
        { x: 9.876, y: 0.123 },
      ],
      false,
    ),
    'M 1.23 5.68 L 9.88 0.12',
  );
});

test('pointsToPath 产出的 d 能被 parsePath 读回', () => {
  const d = pointsToPath([{ x: 0, y: 0 }, { x: 10, y: 20 }], true);
  assert.deepEqual(parsePath(d), [
    { cmd: 'M', nums: [0, 0] },
    { cmd: 'L', nums: [10, 20] },
    { cmd: 'Z', nums: [] },
  ]);
});
