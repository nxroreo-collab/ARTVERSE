/**
 * 纯函数单测：src/export/types.ts（导出管线的共享计算，不依赖浏览器 API）
 * raster.ts / pdf.ts 需要 canvas / DOM，不在本文件测试范围。
 * 运行：node --test tests/unit/export-lib.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { DesignDocument, Page, Unit } from '../../src/shared/design-schema.ts';
import {
  FORMAT_META,
  DPI_MIN,
  DPI_MAX,
  SCALE_OPTIONS,
  formatMeta,
  extensionFor,
  mimeFor,
  clampDpi,
  clampScale,
  unitToMm,
  unitToPt,
  computeExportSize,
  estimateBytes,
  estimateBytesRange,
  sanitizeFileName,
  stripExtension,
  formatBytes,
  bytesToArrayBuffer,
  pageTitle,
} from '../../src/export/types.ts';

/* ------------------------------------------------------------------ 夹具 */

function makePage(width: number, height: number): Page {
  return { id: 'p1', name: '画板 1', x: 0, y: 0, width, height, background: { kind: 'none' }, nodes: [] };
}

function makeDoc(unit: Unit, width: number, height: number, bleed = 3, dpi = 300): DesignDocument {
  return {
    schema: 'artverse.design',
    schemaVersion: 3,
    canvas: { unit, width, height, dpi, bleed, safeArea: 10, background: '#ffffff', showArtboard: true },
    pages: [makePage(width, height)],
    styles: { colors: {} },
    textStyles: {},
    assets: [],
    guides: [],
    components: [],
    metadata: {},
  };
}

function closeTo(actual: number, expected: number, message?: string): void {
  assert.ok(Math.abs(actual - expected) < 1e-9, message ?? `期望 ${expected}，实际 ${actual}`);
}

/* ------------------------------------------------------------------ 格式元信息 */

test('格式元信息：FORMAT_META 完整，extensionFor / mimeFor / formatMeta 一致', () => {
  assert.deepEqual(Object.keys(FORMAT_META).sort(), ['dxf', 'jpg', 'pdf', 'png', 'svg']);
  assert.equal(FORMAT_META.svg.vector, true);
  assert.equal(FORMAT_META.png.mime, 'image/png');
  assert.equal(extensionFor('jpg'), 'jpg');
  assert.equal(extensionFor('pdf'), 'pdf');
  assert.equal(mimeFor('svg'), 'image/svg+xml');
  assert.equal(mimeFor('jpg'), 'image/jpeg');
  assert.deepEqual(formatMeta('png'), FORMAT_META.png);
});

test('格式元信息：未知格式回落到 PNG', () => {
  assert.deepEqual(formatMeta('webp' as never), FORMAT_META.png);
  assert.equal(extensionFor('webp' as never), 'png');
});

/* ------------------------------------------------------------------ 数值 clamp */

test('clampDpi：非法值回落 300，越界夹到 72~600，四舍五入', () => {
  assert.equal(clampDpi(Number.NaN), 300);
  assert.equal(clampDpi(Number.POSITIVE_INFINITY), 300);
  assert.equal(clampDpi(1000), DPI_MAX);
  assert.equal(clampDpi(10), DPI_MIN);
  assert.equal(clampDpi(300.6), 301);
  assert.equal(clampDpi(299.4), 299);
  assert.equal(clampDpi(300), 300);
});

test('clampScale：非法值回落 1，范围 0.25~4', () => {
  assert.equal(clampScale(Number.NaN), 1);
  assert.equal(clampScale(10), 4);
  assert.equal(clampScale(0.1), 0.25);
  assert.equal(clampScale(1.5), 1.5);
  assert.deepEqual([...SCALE_OPTIONS], [1, 2, 3]);
});

/* ------------------------------------------------------------------ 单位换算 */

test('unitToMm / unitToPt：mm 与 px 互转', () => {
  assert.equal(unitToMm(25.4, 'mm'), 25.4);
  closeTo(unitToMm(96, 'px'), 25.4);

  closeTo(unitToPt(25.4, 'mm'), 72);
  closeTo(unitToPt(96, 'px'), 72);
  closeTo(unitToPt(1, 'mm'), 72 / 25.4);
});

/* ------------------------------------------------------------------ 尺寸换算 */

test('computeExportSize：px 文档 1x / 96dpi 基础换算', () => {
  const size = computeExportSize(makeDoc('px', 1200, 800, 3, 96), 0, {
    dpi: 96,
    scale: 1,
    withBleed: false,
    cropMarks: false,
  });
  assert.equal(size.unit, 'px');
  assert.equal(size.pageWidth, 1200);
  assert.equal(size.pageHeight, 800);
  assert.equal(size.bleed, 0);
  assert.equal(size.withBleed, false);
  assert.equal(size.pxPerUnit, 1);
  assert.equal(size.width, 1200);
  assert.equal(size.height, 800);
  assert.equal(size.innerWidth, 1200);
  assert.equal(size.innerHeight, 800);
  closeTo(size.mmWidth, 317.5);
  closeTo(size.mmHeight, (800 / 96) * 25.4);
  closeTo(size.widthPt, 900);
  closeTo(size.heightPt, 600);
});

test('computeExportSize：withBleed / cropMarks 把出血算进输出', () => {
  const doc = makeDoc('px', 1200, 800, 3, 96);
  const withBleed = computeExportSize(doc, 0, { dpi: 96, scale: 1, withBleed: true, cropMarks: false });
  assert.equal(withBleed.bleed, 3);
  assert.equal(withBleed.withBleed, true);
  assert.equal(withBleed.width, 1206);
  assert.equal(withBleed.height, 806);
  assert.equal(withBleed.innerWidth, 1200);
  closeTo(withBleed.mmWidth, 319.0875);
  closeTo(withBleed.widthPt, 904.5);
  closeTo(withBleed.heightPt, 604.5);

  const cropMarks = computeExportSize(doc, 0, { dpi: 96, scale: 1, withBleed: false, cropMarks: true });
  assert.equal(cropMarks.width, 1206, '裁切线隐含包含出血');
  assert.equal(cropMarks.bleed, 3);
});

test('computeExportSize：DPI 与倍率相乘（并先做 clamp）', () => {
  const doc = makeDoc('px', 1200, 800, 0, 96);
  const clamped = computeExportSize(doc, 0, { dpi: 1000, scale: 1, withBleed: false, cropMarks: false });
  assert.equal(clamped.pxPerUnit, 6.25); // 600 / 96
  assert.equal(clamped.width, 7500);
  assert.equal(clamped.height, 5000);

  const scaled = computeExportSize(doc, 0, { dpi: 96, scale: 2, withBleed: false, cropMarks: false });
  assert.equal(scaled.pxPerUnit, 2);
  assert.equal(scaled.width, 2400);
  assert.equal(scaled.height, 1600);
});

test('computeExportSize：mm 文档按 dpi 换算像素 / mm / pt', () => {
  const doc = makeDoc('mm', 60, 90, 3, 300);
  const size = computeExportSize(doc, 0, { dpi: 300, scale: 1, withBleed: true, cropMarks: false });
  assert.equal(size.unit, 'mm');
  assert.equal(size.bleed, 3);
  closeTo(size.pxPerUnit, 300 / 25.4);
  assert.equal(size.width, 780); // 66 * 300/25.4 四舍五入
  assert.equal(size.height, 1134); // 96 * 300/25.4
  assert.equal(size.innerWidth, 709); // 60 * 300/25.4
  assert.equal(size.innerHeight, 1063); // 90 * 300/25.4
  assert.equal(size.mmWidth, 66);
  assert.equal(size.mmHeight, 96);
  closeTo(size.widthPt, (66 / 25.4) * 72);
  closeTo(size.heightPt, (96 / 25.4) * 72);
});

test('computeExportSize：越界 pageIndex 回落到第 0 个画板', () => {
  const doc = makeDoc('px', 100, 50, 0, 96);
  const size = computeExportSize(doc, 99, { dpi: 96, scale: 1, withBleed: false, cropMarks: false });
  assert.equal(size.pageWidth, 100);
  assert.equal(size.pageHeight, 50);
});

/* ------------------------------------------------------------------ 体积估算 */

test('estimateBytes：各格式公式与节点数影响', () => {
  assert.equal(estimateBytes('svg', 100, 100, 0), 2048);
  assert.equal(estimateBytes('svg', 100, 100, 10), 4248);
  assert.equal(estimateBytes('png', 100, 100), 6796); // 10000*0.27 + 4096
  assert.equal(estimateBytes('jpg', 100, 100), 4996); // 10000*0.09 + 4096
  assert.equal(estimateBytes('pdf', 100, 100), 11592); // 10000*0.34 + 8192
  assert.equal(estimateBytes('png', 0, 0), 4096, '0 尺寸按 1px 兜底');
  assert.equal(estimateBytes('webp' as never, 100, 100), 10000, '未知格式按像素数兜底');
});

test('estimateBytes：用真实导出样本校准（误差应 < 30%）', () => {
  // 实测样本：3500×1200 稿 @300DPI → 10938×3750 PNG，实际 11,111,360 字节
  const estimate = estimateBytes('png', 10938, 3750);
  const actual = 11111360;
  const err = Math.abs(estimate - actual) / actual;
  assert.ok(err < 0.3, `PNG 体积预估误差应 < 30%，实际 ${(err * 100).toFixed(1)}%（预估 ${estimate} / 实测 ${actual}）`);
});

/* ------------------------------------------------------------------ 文件名 */

test('sanitizeFileName：非法字符全部替换为 -', () => {
  assert.equal(sanitizeFileName('a\\b/c:d*e?f"g<h>i|j'), 'a-b-c-d-e-f-g-h-i-j');
  assert.equal(sanitizeFileName('a\u0001b\u007fc'), 'a-b-c');
  assert.equal(sanitizeFileName('  .hidden.  '), 'hidden');
  assert.equal(sanitizeFileName('...'), 'export');
});

test('sanitizeFileName：空名 / null 回落 fallback，保留中文', () => {
  assert.equal(sanitizeFileName(''), 'export');
  assert.equal(sanitizeFileName('   '), 'export');
  assert.equal(sanitizeFileName(null as never, '海报'), '海报');
  assert.equal(sanitizeFileName('海报 主图.png'), '海报 主图.png');
  assert.equal(sanitizeFileName('海报   主图'), '海报 主图', '连续空白折叠为一个空格');
});

test('sanitizeFileName：超长截断到 120 字符', () => {
  const out = sanitizeFileName('x'.repeat(200));
  assert.equal(out.length, 120);
  assert.equal(out, 'x'.repeat(120));
});

test('sanitizeFileName：Windows 保留名加下划线', () => {
  assert.equal(sanitizeFileName('CON'), 'CON_');
  assert.equal(sanitizeFileName('con'), 'con_');
  assert.equal(sanitizeFileName('aux'), 'aux_');
  assert.equal(sanitizeFileName('com1'), 'com1_');
  // 带扩展名时不触发保留名规则
  assert.equal(sanitizeFileName('con.txt'), 'con.txt');
});

test('stripExtension：去掉常见扩展名，不误伤短后缀 / 无后缀', () => {
  assert.equal(stripExtension('海报.png'), '海报');
  assert.equal(stripExtension('file.jpeg'), 'file');
  assert.equal(stripExtension('archive.tar.gz'), 'archive.tar');
  assert.equal(stripExtension('UPPER.PNG'), 'UPPER');
  assert.equal(stripExtension('noext'), 'noext');
  assert.equal(stripExtension('a.b.c'), 'a.b.c');
  assert.equal(stripExtension('v1.2'), 'v1.2');
});

/* ------------------------------------------------------------------ formatBytes */

test('formatBytes：B / KB / MB 分级与非法值', () => {
  assert.equal(formatBytes(0), '—');
  assert.equal(formatBytes(-5), '—');
  assert.equal(formatBytes(Number.NaN), '—');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1.0 KB');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(10 * 1024), '10 KB');
  assert.equal(formatBytes(1024 * 1024), '1.0 MB');
  assert.equal(formatBytes(1.5 * 1024 * 1024), '1.5 MB');
  assert.equal(formatBytes(10 * 1024 * 1024), '10.0 MB');
});

/* ------------------------------------------------------------------ 二进制小工具 / 页面标题 */

test('bytesToArrayBuffer：返回独立副本，不受原数组后续修改影响', () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const buffer = bytesToArrayBuffer(bytes);
  assert.equal(buffer.byteLength, 3);
  assert.deepEqual([...new Uint8Array(buffer)], [1, 2, 3]);

  bytes[0] = 9;
  assert.deepEqual([...new Uint8Array(buffer)], [1, 2, 3], 'buffer 不能与入参共享内存');
});

test('pageTitle：用画板名，空白名回落「画板 N」', () => {
  assert.equal(pageTitle(undefined, 0), '画板 1');
  assert.equal(pageTitle(makePage(100, 100), 0), '画板 1');
  assert.equal(pageTitle({ ...makePage(100, 100), name: '  ' }, 2), '画板 3');
  assert.equal(pageTitle({ ...makePage(100, 100), name: '  主图  ' }, 5), '主图');
});

test('estimateBytesRange：真实样本必须落在区间内（两个不同分辨率）', () => {
  // 样本 A：10938×3750 PNG 实测 11,111,360 字节（0.276 B/px）
  const a = estimateBytesRange('png', 10938, 3750);
  assert.ok(11111360 >= a.min && 11111360 <= a.max, `样本A 应落在区间 [${a.min}, ${a.max}]`);
  // 样本 B：3500×1200 PNG 实测 1,813,435 字节（0.432 B/px）
  const b = estimateBytesRange('png', 3500, 1200);
  assert.ok(1813435 >= b.min && 1813435 <= b.max, `样本B 应落在区间 [${b.min}, ${b.max}]`);
  assert.ok(a.min < a.max && b.min < b.max, '区间应是真区间，不是单值');
});