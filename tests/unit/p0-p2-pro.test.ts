import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmptyDocument,
  createNode,
  unitToPxAtDpi,
  validateDocument,
} from '../../src/shared/design-schema.ts';
import type { RectNode, TextNode } from '../../src/shared/design-schema.ts';
import { unitToMm } from '../../src/export/types.ts';
import { measureTextBlock, pageToSvgString, wrapLines } from '../../src/render/svg.ts';
import { createClipMask, stepRepeatNodes } from '../../src/editor/ops.ts';
import {
  buildCalloutAnnotation,
  buildHorizontalDimension,
  buildVerticalDimension,
  formatEngineeringMeasure,
} from '../../src/editor/annotations.ts';

test('P1 单位系统扩展：cm 与 m 单位校验及 DPI / mm 换算准确', () => {
  const docCm = createEmptyDocument({ width: 346, height: 256, unit: 'cm' });
  docCm.canvas.scaleRatio = 1;
  assert.equal(validateDocument(docCm).ok, true);
  assert.equal(unitToMm(346, 'cm'), 3460);
  assert.equal(unitToMm(3.46, 'm'), 3460);
  assert.ok(Math.abs(unitToPxAtDpi('cm', 254) - 100) < 0.01);
  assert.ok(Math.abs(unitToPxAtDpi('m', 25.4) - 1000) < 0.01);
});

test('P1 矩形独立四角圆角：输出精确圆弧 <path> 并通过 Schema 校验', () => {
  const doc = createEmptyDocument({ width: 400, height: 300, unit: 'px' });
  const rect: RectNode = {
    ...(createNode('rect', { x: 20, y: 20, width: 200, height: 100, unit: 'px' }) as RectNode),
    cornerRadii: [0, 40, 0, 0],
  };
  doc.pages[0].nodes.push(rect);
  assert.equal(validateDocument(doc).ok, true);
  const svg = pageToSvgString(doc, { pageIndex: 0 });
  assert.ok(svg.includes('<path d="M 20 20 H 180 A 40 40 0 0 1 220 60 V 120 H 20 V 20 Z"'), `应生成仅右上角 R=40 的精确路径，实际: ${svg}`);
});

test('P1 原生竖排文字：逐字自上而下排布且多列从右向左', () => {
  const doc = createEmptyDocument({ width: 200, height: 300, unit: 'px' });
  const t: TextNode = {
    ...(createNode('text', { x: 20, y: 20, width: 40, height: 140, unit: 'px' }) as TextNode),
    text: '警钟长鸣',
    fontSize: 16,
    lineHeight: 1.5,
    direction: 'vertical',
  };
  doc.pages[0].nodes.push(t);
  assert.equal(validateDocument(doc).ok, true);
  const svg = pageToSvgString(doc, { pageIndex: 0 });
  assert.ok(svg.includes('>警</tspan>') && svg.includes('>鸣</tspan>'), '竖排应逐字生成 tspan');
  const metrics = measureTextBlock(t);
  assert.equal(metrics.height, 96);
});

test('P1 工程尺寸标注与工艺引出线：支持水平/垂直/比例尺换算/Callout', () => {
  assert.equal(formatEngineeringMeasure(173, 'cm', 2), '346 cm');
  const h = buildHorizontalDimension({
    bounds: { x: 100, y: 100, width: 346, height: 256 },
    pageHeight: 700,
    unit: 'cm',
    scaleRatio: 1,
  });
  assert.equal(h.type, 'group');
  assert.ok(h.name?.includes('346 cm'));
  const v = buildVerticalDimension({
    bounds: { x: 100, y: 100, width: 346, height: 256 },
    pageHeight: 700,
    unit: 'cm',
    scaleRatio: 1,
  });
  assert.ok(v.name?.includes('256 cm'));
  assert.ok(v.children.some((c) => c.type === 'text' && c.rotation === -90));
  const c = buildCalloutAnnotation({
    anchor: { x: 300, y: 200 },
    pageHeight: 700,
    unit: 'cm',
    text: '1.5公分PVC字',
  });
  assert.equal(c.children.length, 3);
  assert.ok(c.children.some((n) => n.type === 'text' && n.text === '1.5公分PVC字'));
});

test('P1 快捷剪贴蒙版（Ctrl+7）：以底层容器形状作为 <clipPath> 精确裁剪上层内容', () => {
  const doc = createEmptyDocument({ width: 400, height: 300, unit: 'px' });
  const container = createNode('rect', { x: 50, y: 50, width: 100, height: 80, unit: 'px' });
  const wave = createNode('rect', { x: 40, y: 100, width: 240, height: 40, unit: 'px' });
  const res = createClipMask([container, wave], [container.id, wave.id]);
  assert.ok(res.groupId);
  doc.pages[0].nodes = res.nodes;
  const svg = pageToSvgString(doc, { pageIndex: 0 });
  assert.ok(svg.includes('<clipPath id="'), '应生成精确剪贴蒙版 clipPath');
  assert.ok(svg.includes('clip-path="url(#'), '上层内容应绑定容器 clipPath');
});

test('P2 步进与重复（线性阵列）：按指定份数与步距一次性生成等距副本', () => {
  const pillar = createNode('rect', { x: 100, y: 100, width: 10, height: 30, unit: 'px' });
  const res = stepRepeatNodes([pillar], [pillar.id], 3, 120, 0);
  assert.equal(res.nodes.length, 4);
  assert.equal(res.newIds.length, 3);
  assert.deepEqual(
    res.nodes.map((n) => n.x),
    [100, 220, 340, 460],
  );
});

test('P2 中文排版行首避头标点禁则：行首不出现孤立逗号/顿号/句号', () => {
  const lines = wrapLines('鸦片、海洛因、冰毒、吗啡、大麻。', 54, 10, 400, 'sans-serif');
  assert.ok(lines.length >= 2, '应发生自动折行');
  for (let i = 1; i < lines.length; i++) {
    assert.ok(!/^[，。、；：！？》）】」』”’]/.test(lines[i]), `第 ${i + 1} 行行首不应出现禁则标点，实际行: "${lines[i]}"`);
  }
});
