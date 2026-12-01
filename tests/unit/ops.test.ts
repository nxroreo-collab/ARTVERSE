/**
 * 纯函数单测：src/editor/ops.ts（不可变编辑操作层）
 * 只跑内存里的文档变换，不启动服务、不渲染。
 * 运行：node --test tests/unit/ops.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type {
  ComponentDef,
  DesignDocument,
  GroupNode,
  RectNode,
  SceneNode,
  TextNode,
} from '../../src/shared/design-schema.ts';
import { findNode, nodeBounds } from '../../src/shared/design-schema.ts';
import {
  reflowGroup,
  alignSelection,
  distributeSelection,
  groupSelection,
  ungroupNode,
  reorderNodes,
  reorderByDrop,
  patchTree,
  replaceColorInDoc,
  groupComponentsByFamily,
  addComponentVariant,
  switchInstanceComponent,
} from '../../src/editor/ops.ts';
import type { AlignKind } from '../../src/editor/ops.ts';

/* ------------------------------------------------------------------ 夹具 */

function rect(id: string, x = 0, y = 0, width = 10, height = 10, extra: Partial<RectNode> = {}): RectNode {
  return { id, type: 'rect', x, y, width, height, fill: { kind: 'solid', color: '#3b82f6' }, ...extra };
}

function textNode(id: string, extra: Partial<TextNode> = {}): TextNode {
  return {
    id,
    type: 'text',
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    text: '文字',
    fontSize: 10,
    fontFamily: 'sans-serif',
    fontWeight: 400,
    color: '#000000',
    align: 'left',
    lineHeight: 1.2,
    ...extra,
  };
}

function group(id: string, x: number, y: number, children: SceneNode[], extra: Partial<GroupNode> = {}): GroupNode {
  return { id, type: 'group', x, y, width: 0, height: 0, children, ...extra };
}

function makeDoc(nodes: SceneNode[] = [], components: ComponentDef[] = []): DesignDocument {
  return {
    schema: 'artverse.design',
    schemaVersion: 3,
    canvas: { unit: 'mm', width: 100, height: 100, dpi: 300, bleed: 3, safeArea: 10, background: '#ffffff', showArtboard: true },
    pages: [{ id: 'p1', name: '画板 1', x: 0, y: 0, width: 100, height: 100, background: { kind: 'solid', color: '#ffffff' }, nodes }],
    styles: { colors: {} },
    textStyles: {},
    assets: [],
    guides: [],
    components,
    metadata: {},
  };
}

function idsOf(nodes: SceneNode[]): string[] {
  return nodes.map((n) => n.id);
}

function idOfAt(nodes: SceneNode[], id: string): SceneNode {
  const node = findNode(nodes, id);
  assert.ok(node, `找不到节点 ${id}`);
  return node as SceneNode;
}

/* ------------------------------------------------------------------ reflowGroup（智能布局） */

function layoutGroup(children: SceneNode[], layout: GroupNode['layout'], x = 10, y = 20): GroupNode {
  return { id: 'g', type: 'group', name: '智能布局', x, y, width: 0, height: 0, children, layout };
}

test('reflowGroup：row 横向排列，gap / padding / 尺寸精确', () => {
  const g = layoutGroup(
    [rect('a', 0, 0, 10, 6), rect('b', 100, 100, 20, 8)],
    { direction: 'row', gap: 4, padding: 5, align: 'start' },
  );
  const out = reflowGroup(g);
  const a = idOfAt(out.children, 'a');
  const b = idOfAt(out.children, 'b');
  assert.deepEqual({ x: a.x, y: a.y }, { x: 15, y: 25 });
  assert.deepEqual({ x: b.x, y: b.y }, { x: 29, y: 25 });
  assert.equal(out.width, 44); // 10 + 4 + 20 + 5*2
  assert.equal(out.height, 18); // max(6,8) + 5*2
  assert.equal(out.id, 'g');
  assert.equal(out.layout?.direction, 'row');
});

test('reflowGroup：column 纵向排列', () => {
  const g = layoutGroup(
    [rect('a', 0, 0, 10, 6), rect('b', 0, 0, 20, 8)],
    { direction: 'column', gap: 4, padding: 5, align: 'start' },
  );
  const out = reflowGroup(g);
  const a = idOfAt(out.children, 'a');
  const b = idOfAt(out.children, 'b');
  assert.deepEqual({ x: a.x, y: a.y }, { x: 15, y: 25 });
  assert.deepEqual({ x: b.x, y: b.y }, { x: 15, y: 35 });
  assert.equal(out.width, 30); // max(10,20) + 10
  assert.equal(out.height, 28); // 6 + 4 + 8 + 10
});

test('reflowGroup：小数 gap / padding 也按精确值排布', () => {
  const g = layoutGroup(
    [rect('a', 0, 0, 10, 5), rect('b', 0, 0, 20, 5)],
    { direction: 'row', gap: 3.25, padding: 2.5, align: 'start' },
    0,
    0,
  );
  const out = reflowGroup(g);
  const a = idOfAt(out.children, 'a');
  const b = idOfAt(out.children, 'b');
  assert.equal(a.x, 2.5);
  assert.equal(b.x, 15.75); // 2.5 + 10 + 3.25
  assert.equal(out.width, 38.25); // 10 + 3.25 + 20 + 5
});

test('reflowGroup：align 四种模式（start / center / end / stretch）横向交叉轴位置正确', () => {
  const children = [rect('a', 0, 0, 10, 6), rect('b', 0, 0, 20, 8)];

  const start = reflowGroup(layoutGroup(children, { direction: 'row', gap: 4, padding: 5, align: 'start' }));
  assert.deepEqual(idsOf(start.children).map((id) => idOfAt(start.children, id).y), [25, 25]);

  const center = reflowGroup(layoutGroup(children, { direction: 'row', gap: 4, padding: 5, align: 'center' }));
  assert.deepEqual(idsOf(center.children).map((id) => idOfAt(center.children, id).y), [26, 25]);

  const end = reflowGroup(layoutGroup(children, { direction: 'row', gap: 4, padding: 5, align: 'end' }));
  assert.deepEqual(idsOf(end.children).map((id) => idOfAt(end.children, id).y), [27, 25]);

  const stretch = reflowGroup(layoutGroup([rect('a', 0, 0, 10, 4), rect('b', 0, 0, 20, 8)], { direction: 'row', gap: 4, padding: 5, align: 'stretch' }));
  const a = idOfAt(stretch.children, 'a');
  const b = idOfAt(stretch.children, 'b');
  assert.deepEqual({ y: a.y, height: a.height }, { y: 25, height: 8 });
  assert.deepEqual({ y: b.y, height: b.height }, { y: 25, height: 8 });
  assert.equal(a.width, 10, 'stretch 只拉伸交叉轴，宽度保持不变');
});

test('reflowGroup：幂等（跑两次结果完全相同）', () => {
  const g = layoutGroup(
    [rect('a', 0, 0, 10, 6), rect('b', 0, 0, 20, 8), rect('c', 0, 0, 5, 5)],
    { direction: 'row', gap: 4, padding: 5, align: 'center' },
  );
  const once = reflowGroup(g);
  const twice = reflowGroup(once);
  assert.deepEqual(twice, once);
  assert.deepEqual(idsOf(twice.children), ['a', 'b', 'c']);
});

test('reflowGroup：空编组 / 无 layout / 负 gap-padding 不报错', () => {
  const empty = group('g', 0, 0, [], { layout: { direction: 'row', gap: 4, padding: 5, align: 'start' } });
  assert.equal(reflowGroup(empty), empty);

  const noLayout = group('g', 0, 0, [rect('a')]);
  assert.equal(reflowGroup(noLayout), noLayout);

  const negative = layoutGroup(
    [rect('a', 0, 0, 10, 5), rect('b', 0, 0, 10, 5)],
    { direction: 'row', gap: -10, padding: -5, align: 'start' },
    0,
    0,
  );
  const out = reflowGroup(negative);
  assert.equal(idOfAt(out.children, 'a').x, 0);
  assert.equal(idOfAt(out.children, 'b').x, 10);
  assert.equal(out.width, 20);
});

/* ------------------------------------------------------------------ alignSelection */

const ALIGN_FRAME = { x: 0, y: 0, width: 100, height: 80 };

test('alignSelection：单选取画板 frame，六向位置正确', () => {
  const horizontal: Array<[AlignKind, number]> = [
    ['left', 0],
    ['hcenter', 45],
    ['right', 90],
  ];
  for (const [kind, expectedX] of horizontal) {
    const out = alignSelection([rect('a', 10, 10, 10, 10)], ['a'], kind, ALIGN_FRAME);
    assert.deepEqual({ x: idOfAt(out, 'a').x, y: idOfAt(out, 'a').y }, { x: expectedX, y: 10 }, `${kind} 横向对齐位置不对`);
  }

  const vertical: Array<[AlignKind, number]> = [
    ['top', 0],
    ['vcenter', 35],
    ['bottom', 70],
  ];
  for (const [kind, expectedY] of vertical) {
    const out = alignSelection([rect('a', 10, 10, 10, 10)], ['a'], kind, ALIGN_FRAME);
    assert.deepEqual({ x: idOfAt(out, 'a').x, y: idOfAt(out, 'a').y }, { x: 10, y: expectedY }, `${kind} 纵向对齐位置不对`);
  }
});

test('alignSelection：多选以选区并集为 frame', () => {
  const nodes = [rect('a', 10, 10, 10, 10), rect('b', 50, 30, 20, 20)];
  // fallback 故意给一个无关 frame，多选时应被忽略
  const ignoredFrame = { x: -999, y: -999, width: 1, height: 1 };

  const xCases: Array<[AlignKind, number[]]> = [
    ['left', [10, 10]],
    ['hcenter', [35, 30]],
    ['right', [60, 50]],
  ];
  for (const [kind, expected] of xCases) {
    const out = alignSelection(nodes, ['a', 'b'], kind, ignoredFrame);
    assert.deepEqual([idOfAt(out, 'a').x, idOfAt(out, 'b').x], expected, `${kind} 横向位置不对`);
  }

  const yCases: Array<[AlignKind, number[]]> = [
    ['top', [10, 10]],
    ['vcenter', [25, 20]],
    ['bottom', [40, 30]],
  ];
  for (const [kind, expected] of yCases) {
    const out = alignSelection(nodes, ['a', 'b'], kind, ignoredFrame);
    assert.deepEqual([idOfAt(out, 'a').y, idOfAt(out, 'b').y], expected, `${kind} 纵向位置不对`);
  }
});

test(
  '【已知问题】alignSelection：单选嵌套在编组内的节点时是 no-op',

  () => {
    const nodes = [group('g', 0, 0, [rect('nested', 10, 10, 10, 10)])];
    const out = alignSelection(nodes, ['nested'], 'left', { x: 0, y: 0, width: 200, height: 200 });
    assert.equal(idOfAt(out, 'nested').x, 0);
  },
);

test('alignSelection：空选择原样返回', () => {
  const nodes = [rect('a')];
  assert.equal(alignSelection(nodes, [], 'left', ALIGN_FRAME), nodes);
});

/* ------------------------------------------------------------------ distributeSelection */

test('distributeSelection：3 个及以上等距分布（水平）', () => {
  const nodes = [rect('a', 0, 0, 10, 10), rect('b', 30, 0, 20, 10), rect('c', 100, 0, 10, 10)];
  const out = distributeSelection(nodes, ['a', 'b', 'c'], 'h');
  const a = idOfAt(out, 'a');
  const b = idOfAt(out, 'b');
  const c = idOfAt(out, 'c');
  assert.deepEqual([a.x, b.x, c.x], [0, 45, 100]);
  assert.equal(b.x - (a.x + a.width), 35);
  assert.equal(c.x - (b.x + b.width), 35);
});

test('distributeSelection：垂直方向等距与顺序无关', () => {
  const nodes = [rect('a', 0, 0, 10, 10), rect('b', 0, 30, 10, 20), rect('c', 0, 100, 10, 10)];
  const out = distributeSelection(nodes, ['c', 'a', 'b'], 'v');
  assert.deepEqual([idOfAt(out, 'a').y, idOfAt(out, 'b').y, idOfAt(out, 'c').y], [0, 45, 100]);
});

test('distributeSelection：少于 3 个时原样返回', () => {
  const nodes = [rect('a'), rect('b', 100)];
  assert.equal(distributeSelection(nodes, ['a', 'b'], 'h'), nodes);
  assert.equal(distributeSelection(nodes, ['a'], 'h'), nodes);
});

test(
  '【已知问题】distributeSelection：嵌套选中节点不参与分布（静默 no-op）',

  () => {
    const nodes = [
      group('g1', 0, 0, [rect('a', 0, 0, 10, 10)]),
      group('g2', 0, 0, [rect('c', 100, 0, 10, 10)]),
      rect('d', 30, 0, 10, 10),
    ];
    const out = distributeSelection(nodes, ['a', 'c', 'd'], 'h');
    // 三个点应被均分到 0 / 50 / 100
    assert.equal(idOfAt(out, 'd').x, 50);
  },
);

/* ------------------------------------------------------------------ groupSelection / ungroupNode */

test('groupSelection：选中节点坐标不偏移，编组包围盒正确', () => {
  const nodes = [rect('a', 0, 0, 10, 10), rect('b', 50, 0, 10, 10), rect('c', 100, 0, 10, 10)];
  const result = groupSelection(nodes, ['a', 'c']);
  assert.ok(result.groupId);
  assert.deepEqual(idsOf(result.nodes), [result.groupId as string, 'b']);

  const g = idOfAt(result.nodes, result.groupId as string) as GroupNode;
  assert.deepEqual(idsOf(g.children), ['a', 'c'], '编组内顺序按原列表顺序');
  assert.deepEqual(nodeBounds(g), { x: 0, y: 0, width: 110, height: 10 });
  assert.deepEqual({ x: (g.children[0] as RectNode).x, y: (g.children[0] as RectNode).y }, { x: 0, y: 0 });
  assert.deepEqual({ x: (g.children[1] as RectNode).x, y: (g.children[1] as RectNode).y }, { x: 100, y: 0 });
});

test('ungroupNode：解组后子节点坐标不偏移、childIds 正确', () => {
  const nodes = [rect('a', 0, 0, 10, 10), rect('b', 50, 0, 10, 10), rect('c', 100, 0, 10, 10)];
  const grouped = groupSelection(nodes, ['a', 'c']);
  const before = grouped.nodes;
  const g = idOfAt(before, grouped.groupId as string) as GroupNode;
  const coords = g.children.map((n) => ({ id: n.id, x: n.x, y: n.y }));

  const result = ungroupNode(before, grouped.groupId as string);
  assert.deepEqual(result.childIds, ['a', 'c']);
  const after = result.nodes;
  assert.deepEqual(idsOf(after).sort(), ['a', 'b', 'c']);
  for (const expected of coords) {
    const node = idOfAt(after, expected.id);
    assert.deepEqual({ x: node.x, y: node.y }, { x: expected.x, y: expected.y }, `${expected.id} 坐标偏移了`);
  }
});

test('ungroupNode：嵌套编组解组后回到父编组', () => {
  const nodes = [
    group('outer', 0, 0, [group('inner', 0, 0, [rect('r1'), rect('r2')]), rect('r3')]),
    rect('other'),
  ];
  const result = ungroupNode(nodes, 'inner');
  assert.deepEqual(result.childIds, ['r1', 'r2']);
  const outer = idOfAt(result.nodes, 'outer') as GroupNode;
  assert.deepEqual(idsOf(outer.children), ['r1', 'r2', 'r3']);
  assert.equal(idOfAt(result.nodes, 'other').id, 'other');
});

test('ungroupNode：非编组 / 不存在 id 原样返回', () => {
  const nodes = [rect('a'), group('g', 0, 0, [rect('b')])];
  const leaf = ungroupNode(nodes, 'a');
  assert.equal(leaf.nodes, nodes);
  assert.deepEqual(leaf.childIds, []);

  const missing = ungroupNode(nodes, 'nope');
  assert.deepEqual(missing.nodes, nodes);
  assert.deepEqual(missing.childIds, []);
});

test('groupSelection：少于 2 个选中时不编组', () => {
  const nodes = [rect('a'), rect('b')];
  const result = groupSelection(nodes, ['a']);
  assert.equal(result.groupId, null);
  assert.equal(result.nodes, nodes);
});

test('groupSelection：选中不同编组里的嵌套节点时，在公共父级创建编组', () => {
  const nodes = [group('g1', 0, 0, [rect('a')]), group('g2', 0, 0, [rect('b', 20)])];
  const result = groupSelection(nodes, ['a', 'b']);
  assert.ok(result.groupId, '应创建编组，而不是静默 no-op');

  // 新编组在根层级，并把两个嵌套节点抽了出来
  const created = result.nodes.find((n) => n.id === result.groupId);
  assert.ok(created, '新编组应在根层级');
  assert.equal(created.type, 'group');
  const childIds = (created as GroupNode).children.map((n) => n.id).sort();
  assert.deepEqual(childIds, ['a', 'b'], '新编组应包含被抽出的两个节点');

  // 抽空的父编组被丢弃，避免留下空容器
  const rootIds = result.nodes.map((n) => n.id);
  assert.ok(!rootIds.includes('g1'), '被抽空的 g1 应被移除');
  assert.ok(!rootIds.includes('g2'), '被抽空的 g2 应被移除');

  // 子节点坐标保持绝对不变
  const a = (created as GroupNode).children.find((n) => n.id === 'a');
  assert.equal(a?.x, nodes[0].type === 'group' ? nodes[0].children[0].x : 0, '坐标不应被平移');
});

test('groupSelection：同一编组内的嵌套节点编组后仍在该父级内', () => {
  const nodes = [group('outer', 0, 0, [rect('a'), rect('b', 60)])];
  const result = groupSelection(nodes, ['a', 'b']);
  assert.ok(result.groupId);

  const outer = result.nodes.find((n) => n.id === 'outer');
  assert.ok(outer && outer.type === 'group', '外层编组应保留');
  assert.equal(outer.children.length, 1, '外层编组里只剩一个新编组');
  assert.equal(outer.children[0].id, result.groupId, '新编组应在公共父容器内部');
});

test('groupSelection：抽空后父级仍有其它节点时父级保留', () => {
  const nodes = [group('g', 0, 0, [rect('a'), rect('keep', 80)])];
  const result = groupSelection(nodes, ['a', ...[]] as string[]);
  assert.equal(result.groupId, null, '只选一个不编组');

  const nodes2 = [group('g', 0, 0, [rect('a'), rect('b', 40), rect('keep', 80)])];
  const result2 = groupSelection(nodes2, ['a', 'b']);
  assert.ok(result2.groupId);
  const g = result2.nodes.find((n) => n.id === 'g');
  assert.ok(g && g.type === 'group');
  assert.equal(g.children.length, 2, '父级应保留 keep 与新编组');
  assert.equal(g.children[1].id, 'keep', 'keep 应排在新编组之后');
});

/* ------------------------------------------------------------------ reorderNodes / reorderByDrop */

function abc(): SceneNode[] {
  return [rect('a'), rect('b'), rect('c')];
}

test('reorderNodes：顶层 front / back / up / down', () => {
  assert.deepEqual(idsOf(reorderNodes(abc(), 'a', 'front')), ['b', 'c', 'a']);
  assert.deepEqual(idsOf(reorderNodes(abc(), 'c', 'back')), ['c', 'a', 'b']);
  assert.deepEqual(idsOf(reorderNodes(abc(), 'a', 'up')), ['b', 'a', 'c']);
  assert.deepEqual(idsOf(reorderNodes(abc(), 'c', 'down')), ['a', 'c', 'b']);
});

test('reorderNodes：边界（已在最前/最后）与未知 id', () => {
  assert.deepEqual(idsOf(reorderNodes(abc(), 'a', 'back')), ['a', 'b', 'c']);
  assert.deepEqual(idsOf(reorderNodes(abc(), 'c', 'front')), ['a', 'b', 'c']);
  const nodes = abc();
  assert.equal(reorderNodes(nodes, 'missing', 'front'), nodes);
});

test('reorderNodes：嵌套编组内排序只改组内顺序', () => {
  const nodes = [group('g', 0, 0, [rect('x'), rect('y'), rect('z')]), rect('other')];
  const out = reorderNodes(nodes, 'x', 'front');
  const g = idOfAt(out, 'g') as GroupNode;
  assert.deepEqual(idsOf(g.children), ['y', 'z', 'x']);
  assert.deepEqual(idsOf(out), ['g', 'other']);
  // 原对象不被修改
  assert.deepEqual(idsOf((nodes[0] as GroupNode).children), ['x', 'y', 'z']);
});

test('reorderByDrop：同层 before / after 放置正确', () => {
  assert.deepEqual(idsOf(reorderByDrop(abc(), 'c', 'a', 'before')), ['c', 'a', 'b']);
  assert.deepEqual(idsOf(reorderByDrop(abc(), 'a', 'c', 'after')), ['b', 'c', 'a']);
  assert.deepEqual(idsOf(reorderByDrop(abc(), 'a', 'b', 'after')), ['b', 'a', 'c']);
});

test('reorderByDrop：自身 / 未知 id / 跨容器 原样返回', () => {
  const nodes = abc();
  assert.equal(reorderByDrop(nodes, 'a', 'a', 'before'), nodes);
  assert.equal(reorderByDrop(nodes, 'a', 'missing', 'after'), nodes);

  const nested = [group('g', 0, 0, [rect('x'), rect('y')]), rect('z')];
  assert.equal(reorderByDrop(nested, 'x', 'z', 'before'), nested);
});

test('reorderByDrop：嵌套组内拖拽排序', () => {
  const nodes = [group('g', 0, 0, [rect('x'), rect('y'), rect('z')])];
  const out = reorderByDrop(nodes, 'z', 'x', 'before');
  const g = idOfAt(out, 'g') as GroupNode;
  assert.deepEqual(idsOf(g.children), ['z', 'x', 'y']);

  const out2 = reorderByDrop(nodes, 'x', 'y', 'after');
  assert.deepEqual(idsOf((idOfAt(out2, 'g') as GroupNode).children), ['y', 'x', 'z']);
});

/* ------------------------------------------------------------------ patchTree */

test('patchTree：只改目标节点，父节点被克隆、兄弟节点保持引用', () => {
  const b = rect('b');
  const c = rect('c');
  const g = group('g', 0, 0, [b, c]);
  const a = rect('a');
  const nodes = [a, g];

  const calls: string[] = [];
  const out = patchTree(nodes, new Set(['b']), (node) => {
    calls.push(node.id);
    return { ...node, name: 'patched' } as SceneNode;
  });

  assert.deepEqual(calls, ['b']);
  assert.equal(out[0], a, '未命中的顶层节点应保持引用');
  assert.notEqual(out[1], g, '父编组应被克隆');
  const outGroup = out[1] as GroupNode;
  assert.equal((outGroup.children[0] as SceneNode).name, 'patched');
  assert.equal(outGroup.children[1], c, '兄弟节点保持引用');
  assert.equal((g.children[0] as SceneNode).name, undefined, '原对象不被修改');
});

test('patchTree：命中最高层后不再深入子节点', () => {
  const children = [rect('b'), rect('c')];
  const nodes = [group('g', 0, 0, children)];
  const calls: string[] = [];
  const out = patchTree(nodes, new Set(['g', 'b']), (node) => {
    calls.push(node.id);
    return { ...node, name: 'top' } as SceneNode;
  });
  assert.deepEqual(calls, ['g']);
  assert.equal(findNode(out, 'g')?.name, 'top');
  assert.equal(findNode(out, 'b')?.name, undefined, '子节点不应再被 patch');
});

test('patchTree：深层嵌套可达', () => {
  const nodes = [group('outer', 0, 0, [group('mid', 0, 0, [group('inner', 0, 0, [rect('leaf')])])])];
  const out = patchTree(nodes, new Set(['leaf']), (node) => ({ ...node, name: 'deep' }) as SceneNode);
  assert.equal(findNode(out, 'leaf')?.name, 'deep');
  assert.equal((findNode(nodes, 'leaf') as SceneNode).name, undefined);
});

/* ------------------------------------------------------------------ replaceColorInDoc */

function colorDoc(): DesignDocument {
  return makeDoc([
    rect('solid', 0, 0, 10, 10, { fill: { kind: 'solid', color: '#ffffff' }, stroke: { color: '#ffffff', width: 1 } }),
    group('g', 0, 0, [
      rect('grad', 0, 0, 50, 50, {
        fill: {
          kind: 'linear',
          angle: 0,
          stops: [
            { offset: 0, color: '#ffffff' },
            { offset: 1, color: '#000000' },
          ],
        },
      }),
      textNode('t1', { color: '#ffffff' }),
      rect('token-rect', 0, 0, 5, 5, { fill: { kind: 'token', token: 'brand' } }),
    ]),
  ]);
}

test('replaceColorInDoc：替换节点填充 / 描边 / 渐变 stops / 文字色 / 画板背景', () => {
  const doc = colorDoc();
  doc.styles = { colors: { brand: '#ffffff', other: '#000000' } };
  doc.pages[0].background = { kind: 'solid', color: '#ffffff' };

  const result = replaceColorInDoc(doc, '#FFFFFF', '#123456');

  assert.equal(result.count, 5, '应命中：画板背景、填充、描边、渐变、文字色');
  assert.equal((findNode(result.doc.pages[0].nodes, 'solid') as RectNode).fill.kind, 'solid');
  assert.deepEqual((findNode(result.doc.pages[0].nodes, 'solid') as RectNode).fill, { kind: 'solid', color: '#123456' });
  assert.equal((findNode(result.doc.pages[0].nodes, 'solid') as RectNode).stroke?.color, '#123456');

  const grad = findNode(result.doc.pages[0].nodes, 'grad') as RectNode;
  assert.ok(grad.fill.kind === 'linear');
  assert.equal(grad.fill.stops[0].color, '#123456');
  assert.equal(grad.fill.stops[1].color, '#000000', '未命中色标保持不变');

  assert.equal((findNode(result.doc.pages[0].nodes, 't1') as TextNode).color, '#123456');

  assert.equal(result.doc.styles.colors.brand, '#123456', 'token 定义也要替换');
  assert.equal(result.doc.styles.colors.other, '#000000');

  // token 填充本身保持 token 引用
  assert.deepEqual((findNode(result.doc.pages[0].nodes, 'token-rect') as RectNode).fill, { kind: 'token', token: 'brand' });

  // 原文档不被修改
  assert.equal((doc.pages[0].background as { color: string }).color, '#ffffff');
  const docSolid = findNode(doc.pages[0].nodes, 'solid') as RectNode;
  assert.equal((docSolid.fill as { color: string }).color, '#ffffff');
});

test('replaceColorInDoc：没有命中时 count 为 0 且文档等价', () => {
  const doc = colorDoc();
  const result = replaceColorInDoc(doc, '#abcdef', '#123456');
  assert.equal(result.count, 0);
  assert.deepEqual(result.doc, doc);
});

/* ------------------------------------------------------------------ 组件 */

function component(id: string, name: string, family?: string, variant?: string): ComponentDef {
  return {
    id,
    name,
    family,
    variant,
    node: group(`node-${id}`, 0, 0, [rect(`child-${id}`, 0, 0, 10, 10)]),
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

test('groupComponentsByFamily：同族聚合，无 family 用 name 兜底', () => {
  const components = [
    component('c1', '按钮', 'btn', '默认'),
    component('c2', '按钮悬停', 'btn', 'hover'),
    component('c3', '卡片'),
  ];
  const grouped = groupComponentsByFamily(components);
  assert.equal(grouped.length, 2);
  assert.deepEqual(grouped[0], { family: 'btn', items: [components[0], components[1]] });
  assert.deepEqual(grouped[1], { family: '卡片', items: [components[2]] });
  assert.deepEqual(groupComponentsByFamily([]), []);
});

test('addComponentVariant：变体入库并复用同族 family', () => {
  const doc = makeDoc([rect('a', 0, 0, 10, 10), rect('b', 20, 0, 10, 10), rect('c', 40, 0, 10, 10)]);
  const result = addComponentVariant(doc, ['a', 'b'], 'btn', 'hover');

  assert.ok(result.componentId);
  assert.equal(result.doc.components?.length, 1);
  const added = result.doc.components?.[0] as ComponentDef;
  assert.equal(added.id, result.componentId);
  assert.equal(added.family, 'btn');
  assert.equal(added.variant, 'hover');
  assert.equal(added.name, 'btn · hover');
  assert.equal(added.node.type, 'group');
  assert.deepEqual(idsOf((added.node as GroupNode).children), ['a', 'b']);
  assert.equal(result.doc.pages[0].nodes.length, 3, '原画板节点不应被移除');

  const empty = addComponentVariant(doc, [], 'btn', 'x');
  assert.equal(empty.componentId, null);
  assert.equal(empty.doc, doc);
});

test('addComponentVariant：单选时主组件就是该节点本身', () => {
  const a = rect('a');
  const doc = makeDoc([a]);
  const result = addComponentVariant(doc, ['a'], 'card', '默认');
  const added = result.doc.components?.[0] as ComponentDef;
  assert.equal((added.node as RectNode).id, 'a');
});

test('switchInstanceComponent：切变体后位置保持、组件 id 与名称更新', () => {
  const compA: ComponentDef = {
    id: 'cmpA',
    name: '按钮 A',
    family: 'btn',
    variant: 'A',
    node: group('masterA', 0, 0, [rect('ma', 0, 0, 20, 10)]),
  };
  const compB: ComponentDef = {
    id: 'cmpB',
    name: '按钮 B',
    family: 'btn',
    variant: 'B',
    node: group('masterB', 5, 5, [rect('mb', 5, 5, 40, 30)]),
  };
  const instance: GroupNode = {
    id: 'inst',
    type: 'group',
    name: '按钮 A',
    x: 100,
    y: 50,
    width: 20,
    height: 10,
    componentId: 'cmpA',
    children: [rect('inst-child', 100, 50, 20, 10)],
  };
  const doc = makeDoc([instance], [compA, compB]);

  const out = switchInstanceComponent(doc, 'inst', 'cmpB');
  const switched = findNode(out.pages[0].nodes, 'inst') as GroupNode;
  assert.equal(switched.id, 'inst');
  assert.equal(switched.componentId, 'cmpB');
  assert.equal(switched.name, '按钮 B');
  assert.deepEqual(nodeBounds(switched), { x: 100, y: 50, width: 40, height: 30 }, '左上角位置保持、尺寸随新变体');
  assert.equal(out.pages[0].nodes.length, 1);
  assert.notEqual(switched.children[0].id, 'mb', '新变体内容必须是新 id');
  assert.notEqual(switched.children[0].id, 'inst-child', '旧实例内容被替换');
  // 原对象不被修改
  assert.equal((doc.pages[0].nodes[0] as GroupNode).componentId, 'cmpA');
});

test('switchInstanceComponent：目标不存在 / 实例不是编组时原样返回', () => {
  const comp = component('cmp1', '按钮');
  const instance = group('inst', 0, 0, [rect('x')], { componentId: 'cmp1' });
  const doc = makeDoc([instance], [comp]);
  assert.equal(switchInstanceComponent(doc, 'inst', 'missing'), doc);

  const leafDoc = makeDoc([rect('leaf')], [comp]);
  assert.equal(switchInstanceComponent(leafDoc, 'leaf', 'cmp1'), leafDoc);

  assert.equal(switchInstanceComponent(doc, 'missing', 'cmp1'), doc);
});
