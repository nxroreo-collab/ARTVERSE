/**
 * 生产 BOM 清单、材料成本估算与可打印车间施工工单生成器：
 * - 基于 NestingResult 与交付件规格汇总自动估算板材费、UV 打印费、切割加工费与安装辅材费
 * - 导出防公式注入的 UTF-8 BOM CSV（Excel 直接打开不乱码）与 A4 可打印 HTML 施工单
 */
import Papa from 'papaparse';
import { renderNestingSheetSvg, type NestingResult } from './nesting.ts';

const r2 = (v: number) => Math.round(v * 100) / 100;

export interface MaterialPricing {
  id: string;
  name: string;
  thicknessMm: number;
  /** 整张板材单价（元/张） */
  sheetPrice: number;
  /** UV 平板打印 / 写真覆膜加工费（元/㎡） */
  printPricePerSqm: number;
  /** 激光/CNC 切割加工费（元/米） */
  cutPricePerMeter: number;
  /** 单块安装辅材（双面胶/玻璃胶/广告钉等，元/块） */
  accessoryPerPiece: number;
}

export const MATERIAL_PRESETS: MaterialPricing[] = [
  { id: 'acrylic-3', name: '3mm 透明/乳白亚克力 + UV 反打', thicknessMm: 3, sheetPrice: 210, printPricePerSqm: 55, cutPricePerMeter: 3.5, accessoryPerPiece: 4 },
  { id: 'acrylic-5', name: '5mm 亚克力精雕烤漆 + UV', thicknessMm: 5, sheetPrice: 340, printPricePerSqm: 60, cutPricePerMeter: 4.5, accessoryPerPiece: 6 },
  { id: 'pvc-8', name: '8mm 高密度 PVC 雪弗板 + UV', thicknessMm: 8, sheetPrice: 120, printPricePerSqm: 45, cutPricePerMeter: 2.5, accessoryPerPiece: 3 },
  { id: 'acp-3', name: '3mm 铝塑板 + 户外覆膜', thicknessMm: 3, sheetPrice: 165, printPricePerSqm: 50, cutPricePerMeter: 5, accessoryPerPiece: 5 },
  { id: 'vinyl-3m', name: '车贴/户内写真 + 哑膜异形模切', thicknessMm: 0.2, sheetPrice: 95, printPricePerSqm: 38, cutPricePerMeter: 1.5, accessoryPerPiece: 0 },
  { id: 'steel-15', name: '1.5mm 304 拉丝不锈钢腐蚀烤漆', thicknessMm: 1.5, sheetPrice: 680, printPricePerSqm: 120, cutPricePerMeter: 9, accessoryPerPiece: 12 },
];

export interface BomSpecSummary {
  spec: string;
  widthMm: number;
  heightMm: number;
  quantity: number;
  unitAreaSqm: number;
  totalAreaSqm: number;
}

export interface ProductionBom {
  material: MaterialPricing;
  specs: BomSpecSummary[];
  totalPieces: number;
  sheetCount: number;
  utilization: number;
  usedAreaSqm: number;
  sheetAreaSqm: number;
  totalCutMeters: number;
  costs: {
    sheetCost: number;
    printCost: number;
    cutCost: number;
    accessoryCost: number;
    totalCost: number;
  };
  generatedAt: string;
}

export function buildProductionBom(
  nesting: NestingResult,
  items: { key: string; widthMm: number; heightMm: number; quantity: number }[],
  pricing: MaterialPricing,
): ProductionBom {
  const grouped = new Map<string, BomSpecSummary>();
  let totalPieces = 0;

  for (const item of items) {
    const qty = Math.max(1, Math.floor(item.quantity));
    totalPieces += qty;
    const spec = `${r2(item.widthMm)}×${r2(item.heightMm)}mm`;
    const unitAreaSqm = (item.widthMm * item.heightMm) / 1_000_000;
    const cur = grouped.get(spec);
    if (cur) {
      cur.quantity += qty;
      cur.totalAreaSqm = Math.round(cur.quantity * unitAreaSqm * 10000) / 10000;
    } else {
      grouped.set(spec, {
        spec,
        widthMm: r2(item.widthMm),
        heightMm: r2(item.heightMm),
        quantity: qty,
        unitAreaSqm: Math.round(unitAreaSqm * 10000) / 10000,
        totalAreaSqm: Math.round(qty * unitAreaSqm * 10000) / 10000,
      });
    }
  }

  const sheetCost = r2(nesting.sheetCount * pricing.sheetPrice);
  const printCost = r2(nesting.usedAreaSqm * pricing.printPricePerSqm);
  const cutCost = r2(nesting.totalCutMeters * pricing.cutPricePerMeter);
  const accessoryCost = r2(totalPieces * pricing.accessoryPerPiece);
  const totalCost = r2(sheetCost + printCost + cutCost + accessoryCost);

  return {
    material: pricing,
    specs: Array.from(grouped.values()).sort((a, b) => b.totalAreaSqm - a.totalAreaSqm),
    totalPieces,
    sheetCount: nesting.sheetCount,
    utilization: nesting.utilization,
    usedAreaSqm: nesting.usedAreaSqm,
    sheetAreaSqm: nesting.sheetAreaSqm,
    totalCutMeters: nesting.totalCutMeters,
    costs: { sheetCost, printCost, cutCost, accessoryCost, totalCost },
    generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
  };
}

/** 导出 UTF-8 BOM 格式的 CSV 成本与规格 BOM 清单（内置公式注入防护） */
export function bomToCsv(bom: ProductionBom): string {
  const rows: (string | number)[][] = [
    ['工艺材质', bom.material.name, '厚度(mm)', bom.material.thicknessMm, '生成时间', bom.generatedAt],
    ['总块数', bom.totalPieces, '预计耗板(张)', bom.sheetCount, '板材利用率(%)', r2(bom.utilization * 100)],
    ['净面积(㎡)', bom.usedAreaSqm, '板材总面积(㎡)', bom.sheetAreaSqm, '总切割周长(m)', bom.totalCutMeters],
    [],
    ['规格尺寸', '宽(mm)', '高(mm)', '数量(块)', '单片面积(㎡)', '小计面积(㎡)'],
    ...bom.specs.map((s) => [s.spec, s.widthMm, s.heightMm, s.quantity, s.unitAreaSqm, s.totalAreaSqm]),
    [],
    ['费用项目', '计价基准', '单价(元)', '小计(元)'],
    ['板材材料费', `${bom.sheetCount} 张`, bom.material.sheetPrice, bom.costs.sheetCost],
    ['UV打印/画面费', `${bom.usedAreaSqm} ㎡`, bom.material.printPricePerSqm, bom.costs.printCost],
    ['激光/CNC切割费', `${bom.totalCutMeters} m`, bom.material.cutPricePerMeter, bom.costs.cutCost],
    ['安装辅材费', `${bom.totalPieces} 块`, bom.material.accessoryPerPiece, bom.costs.accessoryCost],
    ['预估总成本', '', '', bom.costs.totalCost],
  ];
  return '\uFEFF' + Papa.unparse(rows, { escapeFormulae: true });
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 生成可直接浏览器打印 / 存档的 A4 车间生产施工单 HTML */
export function bomToPrintableHtml(bom: ProductionBom, nesting: NestingResult, title: string): string {
  const specRows = bom.specs
    .map(
      (s) =>
        `<tr><td>${esc(s.spec)}</td><td>${s.widthMm}</td><td>${s.heightMm}</td><td><b>${s.quantity}</b></td><td>${s.totalAreaSqm.toFixed(4)}</td></tr>`,
    )
    .join('');

  const sheetPreviews = nesting.sheets
    .slice(0, 6)
    .map(
      (sh) =>
        `<div class="sheet-card">` +
        `<div class="sheet-title">第 ${sh.sheetIndex} 板 · ${sh.widthMm}×${sh.heightMm}mm · ${sh.placements.length} 块 · 利用率 ${(sh.utilization * 100).toFixed(1)}% · 切割 ${(sh.cutPerimeterMm / 1000).toFixed(2)}m</div>` +
        `<div class="sheet-svg">${renderNestingSheetSvg(sh)}</div>` +
        `</div>`,
    )
    .join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${esc(title)} · 生产施工单</title>
<style>
  body { font-family: "Microsoft YaHei", "PingFang SC", sans-serif; color: #0f172a; margin: 24px auto; max-width: 900px; padding: 0 16px; }
  h1 { font-size: 22px; margin: 0 0 6px; }
  .meta { color: #475569; font-size: 13px; margin-bottom: 18px; display: flex; gap: 18px; flex-wrap: wrap; }
  .kpi { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 18px; }
  .kpi-box { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 12px; background: #f8fafc; }
  .kpi-val { font-size: 18px; font-weight: 700; color: #0f172a; }
  .kpi-lbl { font-size: 12px; color: #64748b; }
  h2 { font-size: 15px; margin: 20px 0 8px; border-left: 4px solid #7c3aed; padding-left: 8px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { border: 1px solid #cbd5e1; padding: 7px 10px; text-align: left; }
  th { background: #f1f5f9; }
  .sheets { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; }
  .sheet-card { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px; break-inside: avoid; }
  .sheet-title { font-size: 12px; font-weight: 600; margin-bottom: 6px; }
  .sheet-svg { height: 260px; display: flex; align-items: center; justify-content: center; }
  .sign { margin-top: 28px; display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; font-size: 13px; color: #334155; }
  .sign div { border-top: 1px dashed #94a3b8; padding-top: 8px; }
  @media print { body { margin: 0; } }
</style>
</head>
<body>
  <h1>绘界 ARTVERSE · 广告标识生产施工单</h1>
  <div class="meta">
    <span>项目/订单：<b>${esc(title)}</b></span>
    <span>工艺材质：<b>${esc(bom.material.name)}</b>（${bom.material.thicknessMm}mm）</span>
    <span>制单时间：${esc(bom.generatedAt)}</span>
  </div>

  <div class="kpi">
    <div class="kpi-box"><div class="kpi-val">${bom.totalPieces} 块</div><div class="kpi-lbl">订单总件数</div></div>
    <div class="kpi-box"><div class="kpi-val">${bom.sheetCount} 张</div><div class="kpi-lbl">耗板张数（利用率 ${(bom.utilization * 100).toFixed(1)}%）</div></div>
    <div class="kpi-box"><div class="kpi-val">${bom.totalCutMeters} m</div><div class="kpi-lbl">预估切割总长（净面积 ${bom.usedAreaSqm.toFixed(2)} ㎡）</div></div>
    <div class="kpi-box"><div class="kpi-val">¥ ${bom.costs.totalCost.toFixed(2)}</div><div class="kpi-lbl">预估综合制作成本</div></div>
  </div>

  <h2>一、规格汇总表</h2>
  <table>
    <thead><tr><th>规格尺寸</th><th>宽 (mm)</th><th>高 (mm)</th><th>数量 (块)</th><th>小计面积 (㎡)</th></tr></thead>
    <tbody>${specRows}</tbody>
  </table>

  <h2>二、成本核算明细（BOM）</h2>
  <table>
    <thead><tr><th>费用项</th><th>计量</th><th>单价</th><th>小计 (元)</th></tr></thead>
    <tbody>
      <tr><td>板材材料费</td><td>${bom.sheetCount} 张</td><td>¥ ${bom.material.sheetPrice} / 张</td><td>¥ ${bom.costs.sheetCost.toFixed(2)}</td></tr>
      <tr><td>UV 打印 / 画面覆膜</td><td>${bom.usedAreaSqm.toFixed(3)} ㎡</td><td>¥ ${bom.material.printPricePerSqm} / ㎡</td><td>¥ ${bom.costs.printCost.toFixed(2)}</td></tr>
      <tr><td>激光 / CNC 切割</td><td>${bom.totalCutMeters.toFixed(2)} m</td><td>¥ ${bom.material.cutPricePerMeter} / m</td><td>¥ ${bom.costs.cutCost.toFixed(2)}</td></tr>
      <tr><td>安装辅材</td><td>${bom.totalPieces} 块</td><td>¥ ${bom.material.accessoryPerPiece} / 块</td><td>¥ ${bom.costs.accessoryCost.toFixed(2)}</td></tr>
      <tr><td colspan="3"><b>预估总计</b></td><td><b>¥ ${bom.costs.totalCost.toFixed(2)}</b></td></tr>
    </tbody>
  </table>

  <h2>三、标准板材拼版排料图${nesting.sheets.length > 6 ? `（展示前 6 张，共 ${nesting.sheets.length} 张）` : ''}</h2>
  <div class="sheets">${sheetPreviews}</div>

  <div class="sign">
    <div>设计审核签字：________________</div>
    <div>下料/雕刻操作：________________</div>
    <div>质检出库确认：________________</div>
  </div>
</body>
</html>`;
}
