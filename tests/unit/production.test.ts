import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { newOrder, previewOrder, parseTable, readRows, sample, orderState } from '../../src/production/order.ts';
import { cutPath, contours, expandStroke, repeatGrid, checkCuts, cutPerimeter } from '../../src/production/geometry.ts';
import { validateDocument } from '../../src/shared/design-schema.ts';
import { sha256Hex } from '../../src/lib/sha256.ts';

test('普通 HTTP 下的交付摘要与标准 SHA-256 一致', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {} });
    for (const length of [0, 3, 55, 56, 63, 64, 129, 1024]) {
      const input = Uint8Array.from({ length: length + 3 }, (_, i) => i % 241).subarray(3);
      assert.equal(await sha256Hex(input), createHash('sha256').update(input).digest('hex'));
    }
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor);
  }
});
const rows = () => readRows(parseTable(sample), [0, 1, 2, 3, 4, 5]);
test('80 块三规格，二次改名保留实例字号与人工对象，保存重开幂等', () => {
  const original = newOrder('验收'),
    first = previewOrder(original, rows());
  assert.equal(first.changes.length, 80);
  assert.equal(first.doc.pages.length, 83);
  const checked = validateDocument(first.doc);
  assert.ok(checked.ok);
  const doc = checked.document,
    page = doc.pages[3],
    cn = page.nodes.find((n) => n.name === '中文名称');
  assert.ok(cn?.type === 'text');
  cn.fontSize = 9;
  page.nodes.push({ ...cn, id: 'manual' });
  const next = rows()
    .slice(0, 6)
    .map((r) => ({ ...r, cn: '接待室' }));
  const second = previewOrder(doc, next);
  assert.equal(second.changes.length, 6);
  assert.equal(second.doc.pages.length, 83);
  const text = second.doc.pages[3].nodes.find((n) => n.id === cn.id);
  assert.ok(text?.type === 'text');
  assert.equal(text.text, '接待室');
  assert.equal(text.fontSize, 9);
  assert.ok(second.doc.pages[3].nodes.some((n) => n.id === 'manual'));
  assert.equal(previewOrder(second.doc, next).changes.length, 0);
  const branded = previewOrder(second.doc, next, '/logo.png');
  assert.equal(branded.changes.length, 80);
  assert.equal(orderState(branded.doc)?.revision, 3);
  assert.ok(validateDocument(branded.doc).ok);
});
test('CSV 字段映射、引号、重复编号和规格报错', () => {
  const t = parseTable('英文,编号,中文,规格\n"Hall, A",001,大厅,S');
  assert.equal(readRows(t, [1, 2, 0, 3, -1, -1])[0].en, 'Hall, A');
  assert.throws(() => readRows([...t, t[1]], [1, 2, 0, 3, -1, -1]), /第 3 行.*重复/);
  assert.throws(() => readRows([t[0], [...t[1].slice(0, 3), 'X']], [1, 2, 0, 3, -1, -1]), /规格/);
});
test('实体差集保留内孔，正负偏移与重复走刀检查', () => {
  const rect = {
    type: 'rect' as const,
    id: 'base',
    x: 0,
    y: 0,
    width: 100,
    height: 80,
    fill: { kind: 'none' as const },
  };
  const hole = { ...rect, type: 'ellipse' as const, id: 'hole', x: 30, y: 20, width: 30, height: 30 };
  const cut = cutPath([rect, hole], 'subtract');
  assert.equal(contours(cut).length, 2);
  checkCuts([cut]);
  assert.throws(() => checkCuts([cut, cut]), /重复/);
  assert.throws(() => checkCuts([{ ...cut, d: 'M0 0 L100 0 L100 80' }]), /未闭合/);
  for (const delta of [-2, 2]) {
    const p = cutPath([cut], 'union', delta);
    assert.equal(p.width, 100 + delta * 2);
    assert.equal(contours(p).length, 2);
  }
  assert.equal(contours(expandStroke({ ...rect, stroke: { width: 4, color: '#000' } })).length, 2);
  const grid = repeatGrid([rect, hole], 2, 3, 5);
  assert.equal(grid.length, 10);
  assert.equal(grid[0].x, 105);
  assert.equal(new Set(grid.map((n) => n.id)).size, grid.length);
});

test('统一几何内核支持四圆角 cornerRadii 与切割周长 cutPerimeter 计算', () => {
  const roundedRect = {
    type: 'rect' as const,
    id: 'r4',
    x: 0,
    y: 0,
    width: 100,
    height: 60,
    cornerRadii: [10, 0, 10, 0] as [number, number, number, number],
    fill: { kind: 'none' as const },
  };
  const cut = cutPath([roundedRect], 'union', 0);
  assert.equal(contours(cut).length, 1);
  const perim = cutPerimeter([cut]);
  // 100x60 矩形周长 320，减掉两个 10mm 圆角：320 - 4*10 + pi*10 ≈ 311.42
  assert.ok(perim > 308 && perim < 314, `四圆角切割周长应约 311.4mm，实际 ${perim}`);
});
