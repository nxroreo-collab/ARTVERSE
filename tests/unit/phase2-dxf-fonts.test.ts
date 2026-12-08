/**
 * Phase 2 专项单元测试：
 * 1. 工业级 DXF 导出：原生 CIRCLE / ELLIPSE / LINE / 圆角精确 bulge / SVG 圆弧 A 保真 / R12 & R2000 双版本 / 工艺图层分离 / 1:N 比例尺 / 切割总长统计与往返导入
 * 2. OpenType CFF / Type 2 CharString 轮廓解析器（含 Local Subr 子程序与贝塞尔曲线）
 * 3. GPOS/kern 字距调整（Kerning）与缺字覆盖率探测（使用仓库自带 PlusJakartaSans TTF，跨平台确定性运行）
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { buildDxfFromDocument } from '../../src/export/dxf.ts';
import { importDxfToNodes, inspectDxf } from '../../src/import/dxf-importer.ts';
import { createEmptyDocument } from '../../src/shared/design-schema.ts';
import { parseCffTable, renderCffGlyph } from '../../server/lib/cff.ts';
import { checkFontCoverage, outlineText } from '../../server/lib/ttf.ts';

test('DXF 累积嵌套编组旋转并保留原生直线', () => {
  const doc = createEmptyDocument({ width: 100, height: 100, unit: 'mm', title: '编组旋转' });
  const line = { id: 'line', type: 'line', x: 10, y: 20, width: 40, height: 0, stroke: { color: '#000000', width: 1 } } as const;
  doc.pages[0].nodes = [{ id: 'outer', type: 'group', x: 10, y: 20, width: 40, height: 0, rotation: 45, children: [
    { id: 'inner', type: 'group', x: 10, y: 20, width: 40, height: 0, rotation: 45, children: [line] },
  ] }];
  const result = buildDxfFromDocument(doc);
  assert.equal(result.entityBreakdown.LINE, 1);
  assert.match(result.dxf, /\r\n10\r\n30\r\n20\r\n100\r\n30\r\n0\r\n11\r\n30\r\n21\r\n60\r\n/);
});

test('工业级 DXF（R12 & R2000）：正圆直出 CIRCLE、圆角直出精确 bulge、直线直出 LINE、椭圆 R2000 直出 ELLIPSE 且支持双向往返', () => {
  const doc = createEmptyDocument({ width: 300, height: 200, unit: 'mm', title: '工业切割标牌' });
  doc.pages[0].nodes = [
    {
      id: 'cut_frame',
      type: 'rect',
      name: '外框刀线',
      x: 10,
      y: 10,
      width: 200,
      height: 100,
      cornerRadius: 10,
      fill: { kind: 'none' },
      stroke: { color: '#ec008c', width: 0.2 },
    },
    {
      id: 'hole_circle',
      type: 'ellipse',
      name: '安装圆孔_刀线',
      x: 20,
      y: 20,
      width: 10,
      height: 10,
      fill: { kind: 'none' },
      stroke: { color: '#ec008c', width: 0.2 },
    },
    {
      id: 'oval_logo',
      type: 'ellipse',
      name: '椭圆装饰',
      x: 80,
      y: 40,
      width: 60,
      height: 30,
      rotation: 15,
      fill: { kind: 'solid', color: '#2563eb' },
    },
    {
      id: 'score_line',
      type: 'line',
      name: '折痕线',
      x: 10,
      y: 60,
      width: 200,
      height: 0,
      stroke: { color: '#10b981', width: 0.2, dash: [4, 2] },
    },
    {
      id: 'engrave_arc',
      type: 'path',
      name: '表面雕刻弧线',
      x: 100,
      y: 120,
      width: 40,
      height: 20,
      d: 'M 0 20 A 20 20 0 0 1 40 20',
      fill: { kind: 'none' },
      stroke: { color: '#06b6d4', width: 0.2 },
    },
  ];

  // 1) R12 导出验证
  const r12 = buildDxfFromDocument(doc, { version: 'R12', includeArtboardFrame: true });
  assert.equal(r12.version, 'R12');
  assert.ok(r12.dxf.includes('AC1009'));
  assert.equal(r12.entityBreakdown.CIRCLE, 1, '正圆应直出原生 CIRCLE');
  assert.equal(r12.entityBreakdown.LINE, 1, '直线应直出原生 LINE');
  assert.ok(r12.dxf.includes('\r\n42\r\n0.414214'), '圆角矩形应输出精确 90° 圆弧凸度 bulge=tan(π/8)');
  assert.ok(r12.layers.includes('CUTCONTOUR'));
  assert.ok(r12.layers.includes('SCORE'));
  assert.ok(r12.layers.includes('ENGRAVE'));
  assert.ok(r12.layers.includes('ARTBOARD'));

  // 2) R2000 导出验证（轻量 LWPOLYLINE + 原生 ELLIPSE）
  const r2000 = buildDxfFromDocument(doc, { version: 'R2000' });
  assert.equal(r2000.version, 'R2000');
  assert.ok(r2000.dxf.includes('AC1015'));
  assert.equal(r2000.entityBreakdown.CIRCLE, 1);
  assert.equal(r2000.entityBreakdown.ELLIPSE, 1, 'R2000 模式非正圆椭圆应直出原生 ELLIPSE');
  assert.equal(r2000.entityBreakdown.LINE, 1);
  assert.ok(r2000.entityBreakdown.LWPOLYLINE >= 2, 'R2000 模式多段线应输出 LWPOLYLINE');
  assert.ok(r2000.dxf.length < r12.dxf.length, 'R2000 体积应显著小于 R12');

  // 精确切割长度校验（仅工艺层 cutOnly=true 应包含圆角外框 + 安装孔 + 折痕 + 雕刻半圆弧）
  const cutOnly = buildDxfFromDocument(doc, { version: 'R2000', cutOnly: true });
  assert.equal(cutOnly.entityCount, 4, 'cutOnly 应剔除 ARTWORK 椭圆装饰并保留 4 条工艺路径');
  const expectedCutLen =
    (2 * (200 + 100) - (8 - 2 * Math.PI) * 10) + // 圆角外框
    Math.PI * 10 + // 直径 10mm 安装孔
    200 + // 200mm 折痕线
    Math.PI * 20; // 半径 20mm 半圆弧
  assert.ok(
    Math.abs(cutOnly.totalCutLengthMm - expectedCutLen) < 0.5,
    `切割总长估算误差应 < 0.5mm（实际 ${cutOnly.totalCutLengthMm} vs 理论 ${expectedCutLen.toFixed(2)}）`,
  );

  // R2000 双向往返导入校验
  const summary = inspectDxf(r2000.dxf);
  assert.equal(summary.version, 'AC1015');
  assert.equal(summary.entityCounts.CIRCLE, 1);
  assert.equal(summary.entityCounts.ELLIPSE, 1);
  assert.equal(summary.entityCounts.LINE, 1);
  const reimported = importDxfToNodes(r2000.dxf, {
    targetRect: { x: 0, y: 0, width: 300, height: 200 },
    docUnit: 'mm',
    fitMode: 'real-1to1',
    groupByLayer: false,
  });
  assert.equal(reimported.nodes.length, 5, 'R2000 导出的 5 个原生实体应 100% 无损导回');
});

test('工业级 DXF：支持工程比例尺 1:N 还原为 1:1 物理毫米', () => {
  const doc = createEmptyDocument({ width: 300, height: 100, unit: 'mm', title: '1:10 立面图' });
  doc.canvas.scaleRatio = 10;
  doc.pages[0].nodes = [
    { id: 'c1', type: 'ellipse', name: '圆牌', x: 0, y: 0, width: 100, height: 100, fill: { kind: 'none' }, stroke: { color: '#000', width: 1 } },
  ];
  const scaled = buildDxfFromDocument(doc, { applyScaleRatio: true });
  assert.ok(scaled.dxf.includes('\r\n40\r\n500\r\n'), '1:10 比例下 100mm 圆应输出半径 500mm（直径 1m）');
  assert.ok(Math.abs(scaled.totalCutLengthMm - 1000 * Math.PI) < 1);
});

/* ------------------------------------------------------------------ CFF / Type 2 CharString */

function buildCffIndex(items: Buffer[]): Buffer {
  if (items.length === 0) return Buffer.from([0, 0]);
  const totalData = items.reduce((s, b) => s + b.length, 0);
  const offSize = totalData + 1 <= 255 ? 1 : 2;
  const header = Buffer.alloc(3 + (items.length + 1) * offSize);
  header.writeUInt16BE(items.length, 0);
  header[2] = offSize;
  let off = 1;
  for (let i = 0; i <= items.length; i += 1) {
    if (offSize === 1) header[3 + i] = off;
    else header.writeUInt16BE(off, 3 + i * 2);
    if (i < items.length) off += items[i].length;
  }
  return Buffer.concat([header, ...items]);
}

function cffInt(n: number): Buffer {
  if (n >= -107 && n <= 107) return Buffer.from([n + 139]);
  const b = Buffer.alloc(3);
  b[0] = 28;
  b.writeInt16BE(n, 1);
  return b;
}

test('OpenType CFF 解析器：执行 Type 2 CharString（含 rmoveto/hlineto/vlineto/rrcurveto 与 Local Subr）输出精确 SVG 路径', () => {
  // 构造最小合法 CFF v1 表：
  // Header(4B) + Name INDEX + Top DICT INDEX + String INDEX(空) + Global Subr INDEX(空) + CharStrings INDEX + Private DICT + Local Subr INDEX
  const hdr = Buffer.from([1, 0, 4, 1]);
  const nameIdx = buildCffIndex([Buffer.from('TestOTF', 'ascii')]);
  const strIdx = buildCffIndex([]);
  const gsubrIdx = buildCffIndex([]);

  // Local Subr #0（bias 107 → 调用操作数 -107）：绘制一条三次贝塞尔曲线 rrcurveto(50, 0, 50, 50, 0, 50) + return(11)
  const localSubr0 = Buffer.concat([cffInt(50), cffInt(0), cffInt(50), cffInt(50), cffInt(0), cffInt(50), Buffer.from([8, 11])]);
  const localSubrIdx = buildCffIndex([localSubr0]);

  // Glyph 0 (.notdef): endchar(14)
  // Glyph 1 ('A'): rmoveto(0,0) hlineto(100) vlineto(100) callsubr(-107) endchar(14)
  const g0 = Buffer.from([14]);
  const g1 = Buffer.concat([
    cffInt(0), cffInt(0), Buffer.from([21]), // rmoveto 0 0
    cffInt(100), Buffer.from([6]), // hlineto 100
    cffInt(100), Buffer.from([7]), // vlineto 100
    cffInt(-107), Buffer.from([10]), // callsubr (0 - 107)
    Buffer.from([14]), // endchar
  ]);
  const csIdx = buildCffIndex([g0, g1]);

  // Private DICT: Subrs offset(op 19) = Private DICT 长度本身
  const privDict = Buffer.concat([cffInt(2), Buffer.from([19])]); // 1B int(2) + 1B op(19) = 2 bytes!

  // 计算 Top DICT 偏移（固定 28 3-byte ints 确保定长）
  const makeTopDict = (csOff: number, privSize: number, privOff: number) => {
    const int3 = (v: number) => {
      const b = Buffer.alloc(3);
      b[0] = 28;
      b.writeInt16BE(v, 1);
      return b;
    };
    return Buffer.concat([int3(csOff), Buffer.from([17]), int3(privSize), int3(privOff), Buffer.from([18])]);
  };
  const dummyTopIdx = buildCffIndex([makeTopDict(0, 0, 0)]);
  const csOff = hdr.length + nameIdx.length + dummyTopIdx.length + strIdx.length + gsubrIdx.length;
  const privOff = csOff + csIdx.length;
  const topIdx = buildCffIndex([makeTopDict(csOff, privDict.length, privOff)]);
  const cffBuf = Buffer.concat([hdr, nameIdx, topIdx, strIdx, gsubrIdx, csIdx, privDict, localSubrIdx]);

  const parsed = parseCffTable(cffBuf);
  assert.equal(parsed.charStrings.length, 2);
  assert.equal(parsed.localSubrsByFd[0].length, 1);

  const cmds: string[] = [];
  renderCffGlyph(parsed, 1, { upem: 1000, cursorEm: 0, baselineYEm: 0 }, cmds);
  const d = cmds.join(' ');
  assert.match(d, /^M 0 0 L 0\.1 0 L 0\.1 -0\.1 C 0\.15 -0\.1 0\.2 -0\.15 0\.2 -0\.2 Z$/);
});

test('字距调整（GPOS/kern Kerning）与缺字探测：使用仓库自带 PlusJakartaSans 字体跨平台验证', () => {
  const fontPath = path.resolve(process.cwd(), 'brand', 'fonts', 'PlusJakartaSans-700-latin.ttf');
  const covLatin = checkFontCoverage({ file: fontPath, text: 'ARTVERSE' });
  assert.equal(covLatin.missing.length, 0);
  assert.equal(covLatin.supported, covLatin.totalUnique);
  assert.equal(covLatin.format, 'ttf');

  const covMixed = checkFontCoverage({ file: fontPath, text: 'ART绘界' });
  assert.deepEqual(covMixed.missing, ['绘', '界']);

  const withKern = outlineText({ file: fontPath, text: 'AVATAR WA To', kerning: true });
  const withoutKern = outlineText({ file: fontPath, text: 'AVATAR WA To', kerning: false });
  assert.ok(withKern.d.length > 100);
  assert.ok(withoutKern.d.length > 100);
  if (covLatin.hasKerning) {
    assert.equal(withKern.kerningApplied, true, '包含 GPOS/kern 表的字体在 AVATAR/WA/To 上应命中字距调整');
    assert.ok(
      withKern.advance < withoutKern.advance,
      `开启 kerning 后总宽应小于关闭时（${withKern.advance} vs ${withoutKern.advance}）`,
    );
  }
});
