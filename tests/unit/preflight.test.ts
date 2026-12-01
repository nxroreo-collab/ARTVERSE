/**
 * 单元测试：导出（把场景 1「文字超出文本框」纳入印前检查）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createEmptyDocument } from '../../src/shared/design-schema.ts';
import type { TextNode } from '../../src/shared/design-schema.ts';
import { runPreflight } from '../../src/export/preflight.ts';

function docWithText(text: TextNode) {
  const doc = createEmptyDocument({ width: 600, height: 400, unit: 'px', title: 'preflight-test' });
  doc.pages[0].nodes = [text];
  return doc;
}

function textNode(patch: Partial<TextNode> = {}): TextNode {
  return {
    id: 't1',
    type: 'text',
    name: '正文',
    x: 20,
    y: 20,
    width: 300,
    height: 40,
    text: '这是一段用于测试文字溢出检测的文本内容，它会在窄框里换很多行',
    fontSize: 20,
    fontFamily: '"Microsoft YaHei", sans-serif',
    fontWeight: 400,
    color: '#111111',
    align: 'left',
    lineHeight: 1.5,
    wrap: true,
    ...patch,
  };
}

const OPTS = { format: 'png' as const, range: 'page' as const, pageIndices: [0], withBleed: false, dpi: 96, scale: 1 };

test('印前检查：文字超出文本框高度 → text-box-overflow 警告', async () => {
  const result = await runPreflight(docWithText(textNode({ height: 40 })), OPTS);
  const issue = result.issues.find((item) => item.code === 'text-box-overflow');
  assert.ok(issue, `应报 text-box-overflow，实际：${result.issues.map((i) => i.code).join(',')}`);
  assert.equal(issue.level, 'warn');
  assert.equal(issue.nodeId, 't1', '应能定位到具体节点');
  assert.match(issue.message, /超出文本框高度/);
});

test('印前检查：文本框足够高时不再报 text-box-overflow', async () => {
  const result = await runPreflight(docWithText(textNode({ height: 400 })), OPTS);
  assert.ok(!result.issues.some((item) => item.code === 'text-box-overflow'), '不溢出不应报错');
});

test('印前检查：文字仍在画板内时不报 text-outside-artboard', async () => {
  const result = await runPreflight(docWithText(textNode({ height: 400 })), OPTS);
  assert.ok(!result.issues.some((item) => item.code === 'text-outside-artboard'), '框内文字不应越界');
});
