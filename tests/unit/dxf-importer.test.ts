/**
 * CAD 文件导入器单元测试：
 * - 与 src/export/dxf.ts 双向往返（导出 DXF → 导入解析 → 坐标与 CUTCONTOUR 刀线层完整保留）
 * - 全核心实体：LINE / LWPOLYLINE（含圆弧凸度 bulge）/ POLYLINE+VERTEX / CIRCLE / ARC / ELLIPSE / SPLINE / TEXT / MTEXT / SOLID / BLOCKS+INSERT
 * - $INSUNITS 单位换算、图层过滤、按图层自动编组、ACI 调色板、GB18030 中文编码探测与 DWG 二进制文件头识别
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildDxfFromDocument } from '../../src/export/dxf.ts';
import { aciToHex, decodeDxfBytes, trueColorToHex } from '../../src/import/dxf-aci.ts';
import {
  cleanCadText,
  importDxfToNodes,
  inspectDxf,
  renderDxfPreviewSvg,
} from '../../src/import/dxf-importer.ts';
import { createEmptyDocument, validateDocument, type GroupNode, type PathNode, type TextNode } from '../../src/shared/design-schema.ts';

test('DXF 双向往返：本工具导出的 R12 DXF 可 100% 导回且自动识别 CUTCONTOUR 刀线层', () => {
  const doc = createEmptyDocument({ width: 300, height: 120, unit: 'mm', title: '门牌往返' });
  doc.pages[0].nodes = [
    {
      id: 'n1',
      type: 'rect',
      name: '外框刀线',
      x: 10,
      y: 10,
      width: 280,
      height: 100,
      fill: { kind: 'none' },
      stroke: { color: '#ec008c', width: 0.1 },
    },
    {
      id: 'n2',
      type: 'ellipse',
      name: '装饰圆',
      x: 50,
      y: 30,
      width: 40,
      height: 40,
      fill: { kind: 'solid', color: '#2563eb' },
    },
  ];

  const exported = buildDxfFromDocument(doc);
  assert.ok(exported.dxf.includes('CUTCONTOUR'));

  const summary = inspectDxf(exported.dxf);
  assert.equal(summary.version, 'AC1009');
  assert.equal(summary.detectedUnit, 'mm');
  assert.ok(summary.layers.some((l) => l.name === 'CUTCONTOUR'));
  assert.ok(summary.layers.some((l) => l.name === 'ARTWORK'));
  assert.ok(summary.boundsMm && Math.abs(summary.boundsMm.width - 280) < 1 && Math.abs(summary.boundsMm.height - 100) < 1);

  const imported = importDxfToNodes(exported.dxf, {
    targetRect: { x: 0, y: 0, width: 300, height: 120 },
    docUnit: 'mm',
    fitMode: 'real-1to1',
    groupByLayer: false,
  });
  assert.equal(imported.nodes.length, 2);
  const cutNode = imported.nodes.find((n) => n.name === '刀线') as PathNode | undefined;
  assert.ok(cutNode, 'CUTCONTOUR 图层应自动命名刀线并赋予洋红描边');
  assert.equal(cutNode.stroke?.color, '#ec008c');
  assert.ok(Math.abs(cutNode.width - 280) < 1 && Math.abs(cutNode.height - 100) < 1);

  const outDoc = createEmptyDocument({ width: 300, height: 120, unit: 'mm' });
  outDoc.pages[0].nodes = imported.nodes;
  assert.equal(validateDocument(outDoc).ok, true);
});

const RICH_DXF = [
  '0', 'SECTION', '2', 'HEADER',
  '9', '$ACADVER', '1', 'AC1027',
  '9', '$INSUNITS', '70', '4',
  '0', 'ENDSEC',
  '0', 'SECTION', '2', 'TABLES',
  '0', 'TABLE', '2', 'LAYER',
  '0', 'LAYER', '2', 'WALL', '70', '0', '62', '5',
  '0', 'LAYER', '2', 'HIDDEN_REF', '70', '1', '62', '-8',
  '0', 'LAYER', '2', 'LABEL', '70', '0', '62', '1',
  '0', 'ENDTAB',
  '0', 'ENDSEC',
  '0', 'SECTION', '2', 'BLOCKS',
  '0', 'BLOCK', '2', 'BOLT', '10', '0', '20', '0',
  '0', 'CIRCLE', '8', '0', '10', '0', '20', '0', '40', '5',
  '0', 'LINE', '8', '0', '10', '-5', '20', '0', '11', '5', '21', '0',
  '0', 'ENDBLK',
  '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  // LWPOLYLINE 带圆弧凸度 bulge=1（半圆）
  '0', 'LWPOLYLINE', '8', 'WALL', '70', '1',
  '10', '0', '20', '0', '42', '0',
  '10', '100', '20', '0', '42', '1',
  '10', '100', '20', '60', '42', '0',
  '10', '0', '20', '60', '42', '0',
  // ARC + ELLIPSE + SPLINE + SOLID
  '0', 'ARC', '8', 'WALL', '10', '50', '20', '30', '40', '20', '50', '0', '51', '180',
  '0', 'ELLIPSE', '8', 'WALL', '10', '50', '20', '30', '11', '30', '21', '0', '40', '0.5', '41', '0', '42', '6.283185',
  '0', 'SPLINE', '8', 'WALL', '70', '0', '71', '2',
  '40', '0', '40', '0', '40', '0', '40', '1', '40', '1', '40', '1',
  '10', '0', '20', '0', '10', '50', '20', '80', '10', '100', '20', '0',
  '0', 'SOLID', '8', 'WALL', '10', '10', '20', '10', '11', '20', '21', '10', '12', '10', '22', '20', '13', '20', '23', '20',
  // MTEXT 带 AutoCAD 控制符
  '0', 'MTEXT', '8', 'LABEL', '10', '20', '20', '40', '40', '10', '1', '{\\fSimHei;会议室}\\PØ200 ±2 90%%d',
  // INSERT 块引用（缩放×2 旋转 90°）
  '0', 'INSERT', '8', 'WALL', '2', 'BOLT', '10', '80', '20', '20', '41', '2', '42', '2', '50', '90',
  // 冻结隐藏层实体
  '0', 'LINE', '8', 'HIDDEN_REF', '10', '0', '20', '0', '11', '500', '21', '500',
  '0', 'ENDSEC',
  '0', 'EOF',
].join('\n');

test('DXF 全实体解析：LWPOLYLINE 圆弧凸度、SPLINE、MTEXT 清洗、BLOCKS/INSERT 展开与按图层编组', () => {
  const summary = inspectDxf(RICH_DXF);
  assert.equal(summary.version, 'AC1027');
  const wallLayer = summary.layers.find((l) => l.name === 'WALL');
  const hiddenLayer = summary.layers.find((l) => l.name === 'HIDDEN_REF');
  assert.ok(wallLayer && wallLayer.visible === true);
  assert.ok(hiddenLayer && hiddenLayer.visible === false);

  const res = importDxfToNodes(RICH_DXF, {
    targetRect: { x: 0, y: 0, width: 400, height: 300 },
    docUnit: 'mm',
    fitMode: 'real-1to1',
    selectedLayers: ['WALL', 'LABEL'],
    groupByLayer: true,
    includeText: true,
  });

  // WALL 层多个图元应自动打成 1 个 GroupNode，LABEL 层 1 个 TextNode 保留为顶层节点
  const wallGroup = res.nodes.find((n) => n.type === 'group' && n.name === 'CAD · WALL') as GroupNode | undefined;
  assert.ok(wallGroup, 'WALL 层应自动编组');
  assert.ok(wallGroup.children.length >= 6, `WALL 层含折线/弧/椭圆/样条/实体/展开后的块，实际 ${wallGroup.children.length}`);
  assert.ok(
    wallGroup.children.some((c) => c.type === 'path' && c.d.includes(' A ')),
    'LWPOLYLINE 凸度 bulge 应输出 SVG A 圆弧指令',
  );
  // 块内半径 5 的圆经缩放×2 应变成直径 20
  assert.ok(
    wallGroup.children.some((c) => c.type === 'ellipse' && Math.abs(c.width - 20) < 0.5),
    'INSERT 块内圆应按缩放因子展开',
  );

  const labelNode = res.nodes.find((n) => n.type === 'text') as TextNode | undefined;
  assert.ok(labelNode);
  assert.equal(labelNode.text, '会议室\nØ200 ±2 90°');

  // 校验整份生成文档完全合法
  const doc = createEmptyDocument({ width: 400, height: 300, unit: 'mm' });
  doc.pages[0].nodes = res.nodes;
  assert.equal(validateDocument(doc).ok, true);

  const preview = renderDxfPreviewSvg(RICH_DXF, ['WALL', 'LABEL']);
  assert.ok(preview.startsWith('<svg') && preview.includes('会议室'));
});

test('DXF 编码与文件头探测：识别 DWG 魔数、Binary DXF、UTF-8 与 GB18030，及 ACI 色板', () => {
  assert.equal(aciToHex(1), '#ef4444');
  assert.equal(aciToHex(6), '#ec008c');
  assert.equal(aciToHex(7), '#0f172a');
  assert.equal(trueColorToHex(0x12ab34), '#12ab34');

  const dwgBytes = new Uint8Array([0x41, 0x43, 0x31, 0x30, 0x33, 0x32, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  assert.equal(decodeDxfBytes(dwgBytes).isDwg, true);

  const binDxf = new TextEncoder().encode('AutoCAD Binary DXF\r\n\x1a\x00');
  assert.equal(decodeDxfBytes(binDxf).isBinaryDxf, true);

  // GBK 编码字节 "中文" = 0xD6 0xD0 0xCE 0xC4（非合法 UTF-8）
  const gbkBytes = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]);
  const decoded = decodeDxfBytes(gbkBytes);
  assert.equal(decoded.encoding, 'gb18030');
  assert.equal(decoded.text, '中文');

  assert.equal(cleanCadText('{\\fArial;\\H2.5;A%%c50\\P%%p0.5}'), 'AØ50\n±0.5');
});
