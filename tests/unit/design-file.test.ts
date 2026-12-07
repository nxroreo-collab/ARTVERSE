import assert from 'node:assert/strict';
import test from 'node:test';
import { createEmptyDocument, createNode } from '../../src/shared/design-schema.ts';
import { mergeImportedPages, parseDesignFile, serializeDesignFile } from '../../src/import/design-file.ts';

test('design-file: 序列化与反序列化完整往返无损', () => {
  const doc = createEmptyDocument({ width: 600, height: 900, unit: 'mm', title: '春季海报' });
  const rect = createNode('rect', { x: 20, y: 30, width: 100, height: 50, unit: 'mm' });
  const text = createNode('text', { x: 40, y: 120, unit: 'mm' });
  doc.pages[0].nodes.push(rect, text);
  doc.styles.colors['brand'] = '#7c3aed';

  const { filename, content } = serializeDesignFile(doc, '春季/大促:海报');
  assert.equal(filename, '春季-大促-海报.artverse.json');

  const parsed = parseDesignFile(content);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.name, '春季/大促:海报');
  assert.equal(parsed.document.canvas.unit, 'mm');
  assert.equal(parsed.document.pages.length, 1);
  assert.equal(parsed.document.pages[0].nodes.length, 2);
  assert.equal(parsed.document.styles.colors['brand'], '#7c3aed');
});

test('design-file: 兼容直接导入裸 DesignDocument JSON 并拒绝非法文件', () => {
  const rawDoc = createEmptyDocument({ width: 1080, height: 1080, unit: 'px', title: '裸文档' });
  const ok = parseDesignFile(JSON.stringify(rawDoc));
  assert.equal(ok.ok, true);

  const badJson = parseDesignFile('{invalid');
  assert.equal(badJson.ok, false);

  const wrongSchema = parseDesignFile(JSON.stringify({ hello: 'world' }));
  assert.equal(wrongSchema.ok, false);
});

test('design-file: mergeImportedPages 自动重分配 ID、向右排布画板并合并参考线与色板', () => {
  const current = createEmptyDocument({ width: 800, height: 600, unit: 'px', title: '主文档' });
  const imported = createEmptyDocument({ width: 500, height: 600, unit: 'px', title: '导入文档' });
  const nodeA = createNode('rect', { x: 10, y: 20, width: 100, height: 80, unit: 'px' });
  imported.pages[0].nodes.push(nodeA);
  imported.pages[0].name = '画板 1';
  imported.styles.colors['imported-primary'] = '#ef4444';
  imported.guides = [{ id: 'g1', axis: 'x', position: 100, pageId: imported.pages[0].id }];

  const merged = mergeImportedPages(current, imported);
  assert.equal(merged.addedCount, 1);
  assert.equal(merged.firstAddedIndex, 1);
  assert.equal(merged.doc.pages.length, 2);

  const appended = merged.doc.pages[1];
  assert.notEqual(appended.id, imported.pages[0].id);
  assert.equal(appended.name, '画板 1 (2)');
  assert.ok(appended.x > current.pages[0].x + current.pages[0].width, '导入画板应排布在现有画板右侧');
  assert.notEqual(appended.nodes[0].id, nodeA.id, '导入节点应生成全新 ID 防止冲突');
  assert.equal(appended.nodes[0].x, appended.x + 10, '导入节点 X 应随画板同步平移');
  assert.equal(merged.doc.styles.colors['imported-primary'], '#ef4444');
  assert.equal(merged.doc.guides?.length, 1);
  assert.equal(merged.doc.guides?.[0].pageId, appended.id);
  assert.equal(merged.doc.guides?.[0].position, appended.x + 100);
});
