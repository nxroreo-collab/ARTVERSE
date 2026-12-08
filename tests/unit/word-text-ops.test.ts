import test from 'node:test';
import assert from 'node:assert/strict';
import { createNode, type TextNode } from '../../src/shared/design-schema.ts';
import {
  adjustRunsForTextChange,
  applyStyleToRange,
  clearRangeFormatting,
  handleListEnter,
  queryRangeStyle,
  toggleRangeFlag,
} from '../../src/editor/word-text-ops.ts';

function sampleText(text = '你好世界 Hello'): TextNode {
  return {
    ...(createNode('text', { unit: 'px' }) as TextNode),
    text,
    fontWeight: 400,
    italic: false,
    underline: false,
    strikethrough: false,
    color: '#0f172a',
    runs: [],
  };
}

test('Word 富文本：局部加粗/斜体/颜色/荧光高亮与智能切换', () => {
  let node = sampleText('绘界设计平台');
  // 选中 "设计"（索引 2..4）加粗 + 荧光黄高亮
  node = { ...node, ...toggleRangeFlag(node, 2, 4, 'bold') };
  node = { ...node, ...applyStyleToRange(node, 2, 4, { highlight: '#fef08a', color: '#dc2626' }) };

  assert.equal(node.runs?.length, 1);
  assert.equal(node.runs?.[0].start, 2);
  assert.equal(node.runs?.[0].end, 4);
  assert.equal(node.runs?.[0].style.fontWeight, 700);
  assert.equal(node.runs?.[0].style.highlight, '#fef08a');

  const queried = queryRangeStyle(node, 2, 4);
  assert.equal(queried.bold, true);
  assert.equal(queried.color, '#dc2626');
  assert.equal(queried.highlight, '#fef08a');

  // 再次对同选区执行加粗切换 -> 取消加粗
  node = { ...node, ...toggleRangeFlag(node, 2, 4, 'bold') };
  assert.equal(queryRangeStyle(node, 2, 4).bold, false);
});

test('Word 富文本：文本增删自动同步 runs 偏移与清除格式', () => {
  let node = sampleText('ABCDEF');
  node = { ...node, ...applyStyleToRange(node, 2, 5, { underline: true, strikethrough: true }) };

  // 在开头插入 "12" -> 原区间 2..5 应平移至 4..7
  const shifted = adjustRunsForTextChange('ABCDEF', '12ABCDEF', node.runs);
  assert.equal(shifted.length, 1);
  assert.equal(shifted[0].start, 4);
  assert.equal(shifted[0].end, 7);

  // 局部清除格式：清除 5..6 后应拆分为 4..5 和 6..7
  const updatedNode: TextNode = { ...node, text: '12ABCDEF', runs: shifted };
  const cleared = clearRangeFormatting(updatedNode, 5, 6);
  assert.equal(cleared.runs?.length, 2);
  assert.deepEqual([cleared.runs?.[0].start, cleared.runs?.[0].end], [4, 5]);
  assert.deepEqual([cleared.runs?.[1].start, cleared.runs?.[1].end], [6, 7]);
});

test('Word 列表回车：空行按回车退出列表，非空行延续', () => {
  assert.equal(handleListEnter('第一项\n', 4, 'bullet').exitList, true);
  assert.equal(handleListEnter('第一项\n第二项', 7, 'number').exitList, false);
  assert.equal(handleListEnter('', 0, 'none').exitList, false);
});
