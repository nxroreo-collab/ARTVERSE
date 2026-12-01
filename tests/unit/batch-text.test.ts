/**
 * 单元测试：批量文案导入（buildTextStack）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createEmptyDocument } from '../../src/shared/design-schema.ts';
import type { TextNode } from '../../src/shared/design-schema.ts';
import { buildTextStack } from '../../src/editor/batch-text.ts';

test('buildTextStack：每行一个节点，纵向堆叠，空行跳过', () => {
  const doc = createEmptyDocument({ width: 800, height: 400, unit: 'px' });
  const nodes = buildTextStack(doc, {
    lines: ['第一行', '', '   ', '第二行'],
    x: 10,
    y: 20,
    width: 200,
    fontSize: 20,
    lineHeight: 1.5,
    gap: 10,
  });
  assert.equal(nodes.length, 2, '空行应被跳过');
  const [a, b] = nodes as TextNode[];
  assert.equal(a.type, 'text');
  assert.equal(a.x, 10);
  assert.equal(a.y, 20);
  assert.equal(a.height, 30, '单行高度 = 字号 × 行高');
  assert.equal(b.y, 20 + 30 + 10, '第二个文本框 = 第一个高度 + 间距');
  assert.equal(a.name, '文案 1');
  assert.equal(b.name, '文案 2');
});

test('buildTextStack：长文案按宽度换行，框高随之增加', () => {
  const doc = createEmptyDocument({ width: 800, height: 400, unit: 'px' });
  const [single] = buildTextStack(doc, { lines: ['短'], x: 0, y: 0, width: 400, fontSize: 20, lineHeight: 1.5, gap: 0 }) as TextNode[];
  const [long] = buildTextStack(doc, {
    lines: ['这是一段很长很长很长的文案，用于验证换行之后文本框高度会自动变大'],
    x: 0,
    y: 0,
    width: 200,
    fontSize: 20,
    lineHeight: 1.5,
    gap: 0,
  }) as TextNode[];
  assert.ok(long.height > single.height, `长文案应更高：${long.height} > ${single.height}`);
});

test('buildTextStack：空文案返回空数组', () => {
  const doc = createEmptyDocument({ width: 100, height: 100, unit: 'px' });
  assert.deepEqual(buildTextStack(doc, { lines: [], x: 0, y: 0, width: 100, fontSize: 12, lineHeight: 1.5, gap: 0 }), []);
});