/**
 * 纯函数单测：src/shared/design-schema.ts
 * 只测数据层（校验 / 补默认值 / 几何 / 树遍历），不依赖 DOM。
 * 运行：node --test tests/unit/schema.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type {
  DesignDocument,
  Page,
  SceneNode,
  RectNode,
  EllipseNode,
  PolygonNode,
  TextNode,
  ImageNode,
  LineNode,
  GroupNode,
  BoolNode,
} from '../../src/shared/design-schema.ts';
import {
  validateDocument,
  ensureDocumentDefaults,
  nodeBounds,
  unionBounds,
  contentBounds,
  translateNode,
  scaleNode,
  cloneNodeWithNewIds,
  walkNodes,
  findNode,
  countNodes,
  countLayers,
  createEmptyDocument,
} from '../../src/shared/design-schema.ts';

/* ------------------------------------------------------------------ 夹具 */

function makePage(nodes: SceneNode[] = [], extra: Partial<Page> = {}): Page {
  return {
    id: 'p1',
    name: '画板 1',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    background: { kind: 'solid', color: '#ffffff' },
    nodes,
    ...extra,
  };
}

function makeDoc(pages: Page[] = [makePage()], extra: Partial<DesignDocument> = {}): DesignDocument {
  return {
    schema: 'artverse.design',
    schemaVersion: 3,
    canvas: { unit: 'mm', width: 100, height: 100, dpi: 300, bleed: 3, safeArea: 10, background: '#ffffff', showArtboard: true },
    pages,
    styles: { colors: {} },
    textStyles: {},
    assets: [],
    guides: [],
    components: [],
    metadata: {},
    ...extra,
  };
}

function rect(id: string, x = 0, y = 0, width = 10, height = 10, extra: Partial<RectNode> = {}): RectNode {
  return { id, type: 'rect', x, y, width, height, fill: { kind: 'solid', color: '#3b82f6' }, ...extra };
}

function group(id: string, x: number, y: number, children: SceneNode[], extra: Partial<GroupNode> = {}): GroupNode {
  return { id, type: 'group', x, y, width: 0, height: 0, children, ...extra };
}

function bool(id: string, children: SceneNode[], extra: Partial<BoolNode> = {}): BoolNode {
  return { id, type: 'bool', op: 'union', x: 0, y: 0, width: 10, height: 10, fill: { kind: 'solid', color: '#000' }, children, ...extra };
}

function leafNodes(): SceneNode[] {
  const ellipse: EllipseNode = { id: 'e', type: 'ellipse', x: 0, y: 0, width: 10, height: 10, fill: { kind: 'solid', color: '#f59e0b' } };
  const polygon: PolygonNode = { id: 'pg', type: 'polygon', x: 0, y: 0, width: 10, height: 10, sides: 6, fill: { kind: 'solid', color: '#8b5cf6' } };
  const text: TextNode = {
    id: 't',
    type: 'text',
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    text: 'hi',
    fontSize: 12,
    fontFamily: 'sans-serif',
    fontWeight: 400,
    color: '#000000',
    align: 'left',
    lineHeight: 1.2,
  };
  const image: ImageNode = { id: 'im', type: 'image', x: 0, y: 0, width: 10, height: 10, assetId: 'a1', src: 'data:image/png;base64,AA', fit: 'cover' };
  const line: LineNode = { id: 'ln', type: 'line', x: 0, y: 0, width: 10, height: 10, stroke: { color: '#000', width: 1 } };
  return [rect('r'), ellipse, polygon, text, image, line];
}

function expectInvalid(input: unknown): string[] {
  const result = validateDocument(input);
  assert.equal(result.ok, false);
  if (result.ok) throw new Error('unreachable');
  assert.ok(result.errors.length > 0, '失败结果必须给出 errors');
  return result.errors;
}

/* ------------------------------------------------------------------ validateDocument */

test('validateDocument：合法 v3 文档通过，并补全可选项', () => {
  const doc = makeDoc([
    makePage([
      rect('r1', 0, 0, 20, 10),
      group('g1', 0, 0, [rect('r2', 20, 0, 10, 10)]),
    ]),
  ]);
  const result = validateDocument(doc);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.document.schemaVersion, 3);
  assert.equal(result.document.canvas.showArtboard, true);
  assert.equal(result.document.pages[0].nodes.length, 2);
  assert.deepEqual(result.document.guides, []);
  assert.deepEqual(result.document.components, []);
});

test('validateDocument：createEmptyDocument 的产物能通过校验', () => {
  const doc = createEmptyDocument({ width: 148, height: 210, unit: 'mm', title: '宣传单' });
  const result = validateDocument(doc);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.document.pages.length, 1);
  assert.equal(result.document.pages[0].width, 148);
  assert.equal(result.document.metadata.title, '宣传单');
});

test('validateDocument：缺字段 / 类型错返回 ok:false 且 errors 非空', () => {
  const errors = expectInvalid({ schema: 'artverse.design' });
  assert.ok(errors.some((e) => e.includes('canvas')), `应指出 canvas 缺失，实际：${errors.join(' | ')}`);

  const wrongType = expectInvalid({ ...makeDoc(), schema: 'not-artverse' });
  assert.ok(wrongType.some((e) => e.includes('schema')));

  const badNodes = expectInvalid(makeDoc([makePage([{ id: 'x', type: 'blob', x: 0, y: 0, width: 1, height: 1 }] as unknown as SceneNode[])]));
  assert.ok(badNodes.some((e) => e.startsWith('pages.0.nodes.0')), `应定位到具体节点，实际：${badNodes.join(' | ')}`);

  const badNumber = expectInvalid({
    ...makeDoc(),
    canvas: { ...makeDoc().canvas, width: -5 },
  });
  assert.ok(badNumber.some((e) => e.includes('canvas')));
});

test('validateDocument：空 pages / 节点数值越界被拒绝', () => {
  expectInvalid({ ...makeDoc(), pages: [] });
  const opacityErrors = expectInvalid(makeDoc([makePage([rect('r', 0, 0, 10, 10, { opacity: 2 } as Partial<RectNode>)])]));
  assert.ok(opacityErrors.some((e) => e.includes('opacity')));
});

test('validateDocument：bool children 少于 2 个被拒绝', () => {
  const errors = expectInvalid(makeDoc([makePage([bool('b1', [rect('only')])])]));
  assert.ok(
    errors.some((e) => e.includes('pages.0.nodes.0.children')),
    `应报 children 数量不足，实际：${errors.join(' | ')}`,
  );
});

test('validateDocument：重复节点 id 被拒绝', () => {
  const errors = expectInvalid(makeDoc([makePage([rect('dup'), rect('dup', 20, 0)])]));
  assert.ok(errors.includes('节点 id 重复: dup'), `实际：${errors.join(' | ')}`);
});

test('validateDocument：图片引用不存在的素材被拒绝，素材存在则通过', () => {
  const image: ImageNode = { id: 'img', type: 'image', x: 0, y: 0, width: 10, height: 10, assetId: 'asset-1', src: 'data:', fit: 'cover' };
  const errors = expectInvalid(makeDoc([makePage([image])]));
  assert.ok(errors.some((e) => e.includes('引用了不存在的素材 asset-1')), `实际：${errors.join(' | ')}`);

  const withAsset = makeDoc([makePage([image])], {
    assets: [{ id: 'asset-1', kind: 'image', src: 'data:', mimeType: 'image/png' }],
  });
  assert.equal(validateDocument(withAsset).ok, true);
});

test('validateDocument：空 group 被拒绝', () => {
  const errors = expectInvalid(makeDoc([makePage([group('g-empty', 0, 0, [])])]));
  assert.ok(errors.includes('group g-empty 为空'), `实际：${errors.join(' | ')}`);
});

test('validateDocument：嵌套超过 10 层被拒绝', () => {
  let node: SceneNode = rect('inner');
  for (let i = 0; i < 12; i++) node = group(`g${i}`, 0, 0, [node]);
  const errors = expectInvalid(makeDoc([makePage([node])]));
  assert.ok(errors.includes('嵌套层级超过 10 层'), `实际：${errors.join(' | ')}`);
});

/* ------------------------------------------------------------------ ensureDocumentDefaults */

test('ensureDocumentDefaults：v1/v2 老文档补齐 canvas / pages / schemaVersion', () => {
  const legacy = {
    schema: 'artverse.design',
    schemaVersion: 2,
    canvas: { unit: 'mm', width: 210, height: 297, dpi: 300, bleed: 3, safeArea: 10, background: '#fafafa' },
    pages: [{ id: 'old-page', name: '', background: { kind: 'solid', color: '#fafafa' }, nodes: [] }],
    metadata: {},
  } as unknown as DesignDocument;

  const out = ensureDocumentDefaults(legacy);

  assert.equal(out.schemaVersion, 3);
  assert.equal(out.canvas.showArtboard, true);
  const page = out.pages[0];
  assert.equal(page.x, 0);
  assert.equal(page.y, 0);
  assert.equal(page.width, 210);
  assert.equal(page.height, 297);
  assert.equal(page.name, '画板 1');
  assert.deepEqual(out.styles, { colors: {} });
  assert.deepEqual(out.assets, []);
  assert.deepEqual(out.guides, []);
  assert.deepEqual(out.components, []);
  assert.deepEqual(out.textStyles, {});
});

test('ensureDocumentDefaults：保留已有值，不覆盖显式设置', () => {
  const doc = makeDoc(
    [makePage([], { x: 40, y: 20, width: 300, height: 200, name: '主视觉' })],
    { canvas: { ...makeDoc().canvas, showArtboard: false } },
  );
  const out = ensureDocumentDefaults(doc);
  assert.equal(out.pages[0].x, 40);
  assert.equal(out.pages[0].y, 20);
  assert.equal(out.pages[0].width, 300);
  assert.equal(out.pages[0].name, '主视觉');
  assert.equal(out.canvas.showArtboard, false);
});

test('ensureDocumentDefaults：pages 为空时生成占位画板，且不修改入参', () => {
  const legacy = {
    schema: 'artverse.design',
    schemaVersion: 1,
    canvas: { unit: 'mm', width: 90, height: 54, dpi: 300, bleed: 0, safeArea: 0, background: '#eeeeee' },
    pages: [],
    metadata: {},
  } as unknown as DesignDocument;

  const out = ensureDocumentDefaults(legacy);

  assert.equal(out.pages.length, 1);
  assert.equal(out.pages[0].id, 'p_1');
  assert.equal(out.pages[0].width, 90);
  assert.equal(out.pages[0].height, 54);
  assert.deepEqual(out.pages[0].background, { kind: 'solid', color: '#eeeeee' });

  // 入参不被就地修改
  assert.equal(legacy.schemaVersion, 1);
  assert.equal((legacy.canvas as { showArtboard?: boolean }).showArtboard, undefined);
  assert.equal(legacy.pages.length, 0);
});

test('validateDocument：v2 老文档通过校验且返回补全后的 v3 文档', () => {
  const legacy = {
    schema: 'artverse.design',
    schemaVersion: 2,
    canvas: { unit: 'mm', width: 60, height: 90, dpi: 300, bleed: 3, safeArea: 10, background: '#ffffff' },
    pages: [{ id: 'p-old', name: '画板', background: { kind: 'solid', color: '#ffffff' }, nodes: [] }],
    styles: { colors: {} },
    assets: [],
    metadata: {},
  } as unknown as DesignDocument;

  const result = validateDocument(legacy);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.document.schemaVersion, 3);
  assert.equal(result.document.pages[0].width, 60);
  assert.equal(result.document.pages[0].x, 0);
});

/* ------------------------------------------------------------------ 几何：nodeBounds */

test('nodeBounds：各叶子类型返回自身 x/y/width/height（含负坐标）', () => {
  for (const node of leafNodes()) {
    const moved = { ...node, x: -3.5, y: 7.25, width: 12, height: 9 } as SceneNode;
    assert.deepEqual(nodeBounds(moved), { x: -3.5, y: 7.25, width: 12, height: 9 }, `类型 ${node.type} 包围盒不符`);
  }
});

test('nodeBounds：group / bool 用子节点包围盒，而不是自身字段', () => {
  const g = group('g', 0, 0, [rect('a', 100, 50, 10, 20), rect('b', -5, 70, 20, 10)]);
  g.width = 999;
  g.height = 999;
  assert.deepEqual(nodeBounds(g), { x: -5, y: 50, width: 115, height: 30 });

  const b = bool('b', [rect('c', 10, 10, 20, 20), rect('d', 40, 30, 10, 10)]);
  assert.deepEqual(nodeBounds(b), { x: 10, y: 10, width: 40, height: 30 });
});

test('nodeBounds：空编组退化为自身位置、0 尺寸', () => {
  assert.deepEqual(nodeBounds(group('empty', 12, 34, [])), { x: 12, y: 34, width: 0, height: 0 });
});

test('nodeBounds：旋转节点只返回未旋转包围盒（当前实现不考虑旋转外接框）', () => {
  const rotated = rect('r', 10, 20, 30, 40, { rotation: 45 });
  assert.deepEqual(nodeBounds(rotated), { x: 10, y: 20, width: 30, height: 40 });
  // 90° 旋转同样不会扩大包围盒 —— 这是现状，记录以便后续决定是否支持 OBB
  assert.deepEqual(nodeBounds({ ...rotated, rotation: 90 }), { x: 10, y: 20, width: 30, height: 40 });
});

/* ------------------------------------------------------------------ unionBounds / contentBounds */

test('unionBounds：空集返回 null，单元素等于自身，多元素取并集', () => {
  assert.equal(unionBounds([]), null);

  const single = rect('a', 5, 6, 10, 20);
  assert.deepEqual(unionBounds([single]), { x: 5, y: 6, width: 10, height: 20 });

  const union = unionBounds([rect('a', 0, 0, 10, 10), rect('b', 20, 30, 10, 10), group('g', 0, 0, [rect('c', -10, 5, 5, 5)])]);
  assert.deepEqual(union, { x: -10, y: 0, width: 40, height: 40 });
});

test('contentBounds：包含所有画板与内容，跨画板取并集', () => {
  const doc = makeDoc([
    makePage([rect('a', -10, -10, 20, 20)], { id: 'p1', x: 0, y: 0, width: 100, height: 100 }),
    makePage([], { id: 'p2', x: 200, y: 50, width: 100, height: 120 }),
  ]);
  assert.deepEqual(contentBounds(doc), { x: -10, y: -10, width: 310, height: 180 });
});

test('contentBounds：无节点时退化为画板并集', () => {
  const doc = makeDoc([
    makePage([], { id: 'p1', x: 0, y: 0, width: 100, height: 100 }),
    makePage([], { id: 'p2', x: 150, y: 0, width: 50, height: 80 }),
  ]);
  assert.deepEqual(contentBounds(doc), { x: 0, y: 0, width: 200, height: 100 });
});

test('contentBounds：单画板单节点时包含画板与节点', () => {
  const doc = makeDoc([makePage([rect('a', 20, 30, 10, 10)], { x: 0, y: 0, width: 100, height: 100 })]);
  assert.deepEqual(contentBounds(doc), { x: 0, y: 0, width: 100, height: 100 });
});

/* ------------------------------------------------------------------ translateNode / scaleNode / cloneNodeWithNewIds */

test('translateNode：叶子与嵌套编组整体平移，原对象不被修改', () => {
  const leaf = rect('a', 10, 20, 5, 5);
  const movedLeaf = translateNode(leaf, 5, -7);
  assert.deepEqual({ x: movedLeaf.x, y: movedLeaf.y }, { x: 15, y: 13 });
  assert.deepEqual({ x: leaf.x, y: leaf.y }, { x: 10, y: 20 });

  const original = group('g', 0, 0, [rect('a', 0, 0, 10, 10), group('inner', 0, 0, [rect('b', 30, 30, 10, 10)])]);
  const moved = translateNode(original, 10, 20) as GroupNode;
  assert.deepEqual({ x: moved.x, y: moved.y }, { x: 10, y: 20 });
  assert.deepEqual({ x: (moved.children[0] as RectNode).x, y: (moved.children[0] as RectNode).y }, { x: 10, y: 20 });
  const inner = moved.children[1] as GroupNode;
  assert.deepEqual({ x: (inner.children[0] as RectNode).x, y: (inner.children[0] as RectNode).y }, { x: 40, y: 50 });
  // 原对象保持不动
  assert.deepEqual({ x: (original.children[0] as RectNode).x, y: (original.children[0] as RectNode).y }, { x: 0, y: 0 });
  assert.equal(original.x, 0);
});

test('translateNode：bool 节点子节点同步平移', () => {
  const b = bool('b', [rect('a', 0, 0, 10, 10), rect('b2', 20, 20, 10, 10)]);
  const moved = translateNode(b, 3, 4) as BoolNode;
  assert.deepEqual({ x: (moved.children[0] as RectNode).x, y: (moved.children[0] as RectNode).y }, { x: 3, y: 4 });
  assert.deepEqual({ x: (moved.children[1] as RectNode).x, y: (moved.children[1] as RectNode).y }, { x: 23, y: 24 });
});

test('scaleNode：叶子按原点缩放位置与尺寸，尺寸不小于 0.5', () => {
  const node = rect('a', 10, 20, 30, 40);
  const scaled = scaleNode(node, { x: 0, y: 0 }, 2, 3) as RectNode;
  assert.deepEqual({ x: scaled.x, y: scaled.y, width: scaled.width, height: scaled.height }, { x: 20, y: 60, width: 60, height: 120 });

  const tiny = scaleNode(rect('b', 0, 0, 0.1, 0.1), { x: 0, y: 0 }, 0.1, 0.1) as RectNode;
  assert.equal(tiny.width, 0.5);
  assert.equal(tiny.height, 0.5);
  // 原对象不被修改
  assert.equal(node.width, 30);
});

test('scaleNode：编组按原点缩放子节点，原对象不被修改', () => {
  const g = group('g', 10, 10, [rect('a', 10, 10, 10, 10), rect('b', 40, 40, 10, 10)]);
  const scaled = scaleNode(g, { x: 0, y: 0 }, 2, 2) as GroupNode;
  assert.deepEqual({ x: scaled.x, y: scaled.y }, { x: 20, y: 20 });
  assert.deepEqual({ x: (scaled.children[0] as RectNode).x, y: (scaled.children[0] as RectNode).y }, { x: 20, y: 20 });
  assert.deepEqual({ x: (scaled.children[1] as RectNode).x, y: (scaled.children[1] as RectNode).y }, { x: 80, y: 80 });
  assert.deepEqual(nodeBounds(scaled), { x: 20, y: 20, width: 80, height: 80 });
  assert.equal(g.children[0].x === 10, true);
});

test(
  '【已知问题】scaleNode：编组缩放后 group.width / height 未同步',

  () => {
    const g = group('g', 0, 0, [rect('a', 0, 0, 10, 10), rect('b', 20, 0, 10, 10)]);
    g.width = 30;
    g.height = 10;
    const scaled = scaleNode(g, { x: 0, y: 0 }, 2, 2) as GroupNode;
    assert.equal(scaled.width, 60);
    assert.equal(scaled.height, 20);
  },
);

test('cloneNodeWithNewIds：深拷贝、嵌套组全部换新 id、原对象不变', () => {
  const original = group('g-original', 0, 0, [
    rect('r1', 0, 0, 10, 10),
    group('inner', 10, 10, [rect('r2', 10, 10, 5, 5)]),
  ]);
  let n = 0;
  const cloned = cloneNodeWithNewIds(original, () => `new-${++n}`) as GroupNode;

  const originalIds = ['g-original', 'r1', 'inner', 'r2'];
  const cloneIds: string[] = [];
  walkNodes([cloned], (node) => cloneIds.push(node.id));

  assert.equal(cloneIds.length, 4);
  for (const id of cloneIds) assert.ok(!originalIds.includes(id), `克隆后 id 仍复用旧值: ${id}`);
  assert.equal(new Set(cloneIds).size, 4, '克隆出的 id 必须互不相同');
  // 结构/属性保持
  assert.equal(cloned.type, 'group');
  assert.equal((cloned.children[0] as RectNode).width, 10);
  assert.deepEqual({ x: (cloned.children[0] as RectNode).x, y: (cloned.children[0] as RectNode).y }, { x: 0, y: 0 });
  // 原对象未被修改
  assert.equal(original.id, 'g-original');
  assert.equal((original.children[1] as GroupNode).children[0].id, 'r2');
});

test('cloneNodeWithNewIds：克隆结果修改不影响原对象（深拷贝）', () => {
  const original = rect('a', 0, 0, 10, 10);
  const cloned = cloneNodeWithNewIds(original, () => 'copy') as RectNode;
  cloned.x = 99;
  assert.equal(original.x, 0);
  assert.notEqual(cloned, original);
});

/* ------------------------------------------------------------------ 树遍历 */

function treeDoc(): DesignDocument {
  const deep = group('g2', 0, 0, [rect('c', 0, 0, 10, 10), bool('bd', [rect('d'), rect('e')])]);
  const g = group('g1', 0, 0, [rect('b'), deep]);
  return makeDoc([
    makePage([rect('a'), g], { id: 'p1' }),
    makePage([rect('f')], { id: 'p2' }),
  ]);
}

test('walkNodes：深度优先、覆盖组与布尔子节点、depth 正确', () => {
  const doc = treeDoc();
  const visited: Array<[string, number]> = [];
  walkNodes(doc.pages[0].nodes, (node, depth) => visited.push([node.id, depth]));
  assert.deepEqual(visited, [
    ['a', 0],
    ['g1', 0],
    ['b', 1],
    ['g2', 1],
    ['c', 2],
    ['bd', 2],
    ['d', 3],
    ['e', 3],
  ]);
});

test('findNode：能查到深层节点，找不到返回 null', () => {
  const doc = treeDoc();
  const found = findNode(doc.pages[0].nodes, 'e');
  assert.ok(found);
  assert.equal(found?.id, 'e');
  assert.equal(found?.type, 'rect');
  assert.equal(findNode(doc.pages[0].nodes, 'missing'), null);
  // 不同画板互不串
  assert.equal(findNode(doc.pages[0].nodes, 'f'), null);
  assert.equal(findNode(doc.pages[1].nodes, 'f')?.id, 'f');
});

test('countNodes：只数叶子节点；countLayers 数全部节点', () => {
  const doc = treeDoc();
  assert.equal(countNodes(doc), 6); // a b c d e f
  assert.equal(countLayers(doc), 9); // a g1 b g2 c bd d e + f
});
