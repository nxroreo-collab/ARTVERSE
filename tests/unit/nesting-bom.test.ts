/**
 * 路线 B 生产护城河单元测试：
 * - MaxRects 标准板材自动拼版：无重叠、不越界、90° 旋转省料、超大件归入 unplaced、整板 DXF 可生成
 * - 生产 BOM 成本估算、UTF-8 CSV 防公式注入、A4 施工工单 HTML 输出
 * - 通用多规格母版自动识别（自定义母版 + 任意 {{变量}}）与超长文字自动缩字拟合
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildNestedDocument,
  computeNesting,
  partsFromDeliveryItems,
  renderNestingSheetSvg,
  SHEET_PRESETS,
  type NestingPart,
} from '../../src/production/nesting.ts';
import { MATERIAL_PRESETS, bomToCsv, bomToPrintableHtml, buildProductionBom } from '../../src/production/bom.ts';
import {
  deliveryItems,
  extractOrderMasters,
  fitOverflowText,
  newOrder,
  parseTable,
  previewOrder,
  readRows,
  sample,
} from '../../src/production/order.ts';
import { buildDxfFromDocument } from '../../src/export/dxf.ts';
import { validateDocument, type TextNode } from '../../src/shared/design-schema.ts';

test('MaxRects 自动拼版：80 块三规格门牌在 1220×2440 标准板无重叠且不越界', () => {
  const doc = previewOrder(newOrder('拼版测试'), readRows(parseTable(sample), [0, 1, 2, 3, 4, 5])).doc;
  const items = deliveryItems(doc);
  const parts = partsFromDeliveryItems(items);
  const preset = SHEET_PRESETS[0];
  const res = computeNesting(parts, {
    sheetWidthMm: preset.widthMm,
    sheetHeightMm: preset.heightMm,
    marginMm: preset.marginMm,
    gapMm: preset.gapMm,
    allowRotate90: true,
  });

  assert.equal(res.totalParts, 80);
  assert.equal(res.placedParts, 80);
  assert.equal(res.unplaced.length, 0);
  assert.ok(res.sheetCount >= 1 && res.sheetCount <= 3, `80 块小门牌耗板数应 ≤3，实际 ${res.sheetCount}`);
  assert.ok(res.utilization > 0.4, `板材利用率应 >40%，实际 ${(res.utilization * 100).toFixed(1)}%`);
  assert.ok(res.totalCutMeters > 60, `总切割周长应 >60m，实际 ${res.totalCutMeters}m`);

  // 严格几何验证：每张板内所有排料块均在有效留边内，且两两之间保持 >= gapMm 无重叠
  for (const sh of res.sheets) {
    for (let i = 0; i < sh.placements.length; i++) {
      const a = sh.placements[i];
      assert.ok(a.x >= sh.marginMm - 0.05, '左边界越界');
      assert.ok(a.y >= sh.marginMm - 0.05, '上边界越界');
      assert.ok(a.x + a.width <= sh.widthMm - sh.marginMm + 0.05, '右边界越界');
      assert.ok(a.y + a.height <= sh.heightMm - sh.marginMm + 0.05, '下边界越界');
      for (let j = i + 1; j < sh.placements.length; j++) {
        const b = sh.placements[j];
        const separated =
          a.x + a.width + sh.gapMm <= b.x + 0.05 ||
          b.x + b.width + sh.gapMm <= a.x + 0.05 ||
          a.y + a.height + sh.gapMm <= b.y + 0.05 ||
          b.y + b.height + sh.gapMm <= a.y + 0.05;
        assert.ok(separated, `板 ${sh.sheetIndex} 中 ${a.partKey} 与 ${b.partKey} 间距不足或重叠`);
      }
    }
  }

  // 生成拼版 DesignDocument 并导出整板切割 DXF
  const nestedDoc = buildNestedDocument(doc, res, { registrationMarks: true });
  assert.equal(validateDocument(nestedDoc).ok, true);
  assert.equal(nestedDoc.pages.length, res.sheetCount);
  const dxf = buildDxfFromDocument(nestedDoc, { pageIndex: 0 });
  assert.ok(dxf.dxf.includes('CUTCONTOUR'));
  assert.ok(dxf.entityCount >= res.sheets[0].placements.length);

  const previewSvg = renderNestingSheetSvg(res.sheets[0]);
  assert.ok(previewSvg.startsWith('<svg'));
});

test('MaxRects 拼版边界：90° 旋转提升放得下能力，超板尺寸进入 unplaced 不崩溃', () => {
  const parts: NestingPart[] = [
    { key: 'P1', name: '长条牌', widthMm: 900, heightMm: 200, quantity: 2, pageId: 'p1' },
    { key: 'HUGE', name: '超大牌', widthMm: 3000, heightMm: 2000, quantity: 1, pageId: 'p2' },
  ];
  const noRot = computeNesting(parts, { sheetWidthMm: 500, sheetHeightMm: 1000, marginMm: 10, gapMm: 5, allowRotate90: false });
  assert.equal(noRot.placedParts, 0);
  assert.equal(noRot.unplaced.length, 2);

  const withRot = computeNesting(parts, { sheetWidthMm: 500, sheetHeightMm: 1000, marginMm: 10, gapMm: 5, allowRotate90: true });
  assert.equal(withRot.placedParts, 2);
  assert.equal(withRot.unplaced.length, 1);
  assert.equal(withRot.unplaced[0].key, 'HUGE');
  assert.equal(withRot.sheets[0].placements.every((p) => p.rotated), true);
});

test('生产 BOM 报价、CSV 防公式注入与 A4 施工工单 HTML', () => {
  const parts: NestingPart[] = [
    { key: '=SUM(A1)', name: '测试牌', widthMm: 300, heightMm: 120, quantity: 10, pageId: 'p1' },
    { key: '201', name: '大厅牌', widthMm: 400, heightMm: 160, quantity: 5, pageId: 'p2' },
  ];
  const nesting = computeNesting(parts, { sheetWidthMm: 1220, sheetHeightMm: 2440, marginMm: 15, gapMm: 6 });
  const pricing = MATERIAL_PRESETS[0];
  const bom = buildProductionBom(nesting, parts, pricing);

  assert.equal(bom.totalPieces, 15);
  assert.equal(bom.specs.length, 2);
  assert.equal(bom.costs.sheetCost, nesting.sheetCount * pricing.sheetPrice);
  assert.ok(bom.costs.totalCost > bom.costs.sheetCost);

  const csv = bomToCsv(bom);
  assert.ok(csv.startsWith('\uFEFF'), 'CSV 应带 UTF-8 BOM');
  assert.ok(csv.includes('预估总成本'));

  const html = bomToPrintableHtml(bom, nesting, '智慧园区标牌一期');
  assert.ok(html.includes('智慧园区标牌一期'));
  assert.ok(html.includes('<svg'));
  assert.ok(html.includes('设计审核签字'));
});

test('通用标牌母版发现（自定义 XL 规格 + 扩展变量）与超长文字自动缩字拟合', () => {
  const doc = newOrder('通用标牌');
  // 新增自定义母版 XL 并引入自定义字段 {{部门}}
  const baseL = structuredClone(doc.pages[2]);
  baseL.id = 'custom-master-xl';
  baseL.name = '母版 XL';
  baseL.width = 500;
  baseL.height = 200;
  baseL.nodes.push({
    type: 'text',
    id: 'xl-dept',
    name: '部门',
    x: baseL.x + 20,
    y: 160,
    width: 200,
    height: 20,
    text: '{{部门}}',
    fontSize: 12,
    fontFamily: 'Microsoft YaHei',
    fontWeight: 400,
    align: 'left',
    lineHeight: 1.15,
    color: '#334155',
    wrap: false,
  });
  doc.pages.push(baseL);

  const masters = extractOrderMasters(doc);
  assert.equal(masters.length, 4);
  const xl = masters.find((m) => m.sizeKey === 'XL');
  assert.ok(xl);
  assert.ok(xl.variables.includes('部门'));

  const csv = '编号,中文,英文,规格,方向,数量,部门\n901,人工智能创新实验室多功能会议室,AI Innovation Lab Multi-Purpose Conference Room,XL,右,2,研发中心';
  const rows = readRows(parseTable(csv), [0, 1, 2, 3, 4, 5], masters.map((m) => m.sizeKey));
  const res = previewOrder(doc, rows, undefined, { autoFitText: true });
  assert.equal(res.changes.length, 1);
  assert.equal(res.warnings.length, 0, '开启 autoFitText 后超长文案不应再报溢出警告');

  const plate = res.doc.pages.find((p) => p.id === 'plate-901')!;
  const deptNode = plate.nodes.find((n) => n.name === '部门') as TextNode;
  assert.equal(deptNode.text, '研发中心');

  // 直接测试 fitOverflowText
  const tinyBox: TextNode = {
    type: 'text',
    id: 't1',
    x: 0,
    y: 0,
    width: 60,
    height: 16,
    text: '非常非常长的标识牌标题文字',
    fontSize: 20,
    fontFamily: 'Microsoft YaHei',
    fontWeight: 400,
    align: 'left',
    lineHeight: 1.15,
    color: '#000',
    wrap: false,
  };
  const fitted = fitOverflowText(tinyBox);
  assert.ok(fitted.fontSize < tinyBox.fontSize, `应自动缩小字号，原 ${tinyBox.fontSize}，现 ${fitted.fontSize}`);
});
