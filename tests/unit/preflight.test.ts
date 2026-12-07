/**
 * 单元测试：导出（把场景 1「文字超出文本框」纳入印前检查）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createEmptyDocument } from '../../src/shared/design-schema.ts';
import type { TextNode } from '../../src/shared/design-schema.ts';
import { runPreflight } from '../../src/export/preflight.ts';
import type { PreflightFontAuditProvider } from '../../src/export/preflight.ts';
import { fontEntryToCssFamily, suggestFontEntry, suggestReplacementFonts } from '../../src/fonts/outline.ts';
import type { ServerFontListEntry } from '../../src/fonts/outline.ts';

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

const MOCK_FONTS: ServerFontListEntry[] = [
  { file: 'msyh.ttc', name: 'Microsoft YaHei', faceIndex: 0, format: 'ttc', hasKerning: false },
  { file: 'msyh.ttc', name: 'Microsoft YaHei UI', faceIndex: 1, format: 'ttc', hasKerning: false },
  { file: 'PlusJakartaSans.otf', name: 'Plus Jakarta Sans Bold', faceIndex: 0, format: 'otf', hasKerning: true },
  { file: 'simsun.ttc', name: 'SimSun', faceIndex: 0, format: 'ttc', hasKerning: false },
];

test('字体匹配与推荐：支持 TTC faceIndex 精确命中、CSS 族名规范化与中文替代排序', () => {
  const uiMatch = suggestFontEntry(MOCK_FONTS, textNode({ fontFamily: '"Microsoft YaHei UI", sans-serif', text: '界面' }));
  assert.ok(uiMatch);
  assert.equal(uiMatch.matchedFamily, true);
  assert.equal(uiMatch.entry.file, 'msyh.ttc');
  assert.equal(uiMatch.entry.faceIndex, 1);

  assert.equal(fontEntryToCssFamily(MOCK_FONTS[2]), '"Plus Jakarta Sans", sans-serif');

  const reps = suggestReplacementFonts(
    MOCK_FONTS,
    textNode({ fontFamily: '"Plus Jakarta Sans", sans-serif', text: '品牌标语' }),
    'PlusJakartaSans.otf',
    3,
  );
  assert.ok(reps.length >= 2);
  assert.equal(reps[0].name, 'Microsoft YaHei', '中文文案应优先推荐本机中文字体');
});

test('印前检查：接入本机字体验证 → 未安装字体报 font-not-installed 并附一键替换清单', async () => {
  const provider: PreflightFontAuditProvider = {
    listFonts: async () => MOCK_FONTS,
    checkCoverage: async () => null,
  };
  const doc = docWithText(textNode({ height: 400, fontFamily: '"NonExistentBrandFont", sans-serif', text: '开业大吉' }));
  const result = await runPreflight(doc, { ...OPTS, fontAuditProvider: provider });
  const hit = result.issues.find((i) => i.code === 'font-not-installed');
  assert.ok(hit, `应报 font-not-installed，实际：${result.issues.map((i) => i.code).join(',')}`);
  assert.equal(hit.level, 'warn');
  assert.equal(hit.nodeId, 't1');
  assert.ok(hit.fontFix && hit.fontFix.suggestedFonts.length > 0, '应携带推荐替换字体清单');
  assert.equal(hit.fontFix.suggestedFonts[0].name, 'Microsoft YaHei');
});

test('印前检查：接入缺字探测 → OTF 本机已装不误报白名单，缺字在转曲/DXF 场景升格为 error', async () => {
  const checkedCalls: { file: string; faceIndex?: number; text: string }[] = [];
  const provider: PreflightFontAuditProvider = {
    listFonts: async () => MOCK_FONTS,
    checkCoverage: async (opts) => {
      checkedCalls.push(opts);
      return {
        file: opts.file,
        faceIndex: opts.faceIndex ?? 0,
        fontName: 'Plus Jakarta Sans Bold',
        format: 'otf',
        hasKerning: true,
        totalUnique: 6,
        supported: 2,
        missing: ['绘', '界', '设', '计'],
      };
    },
  };
  const doc = docWithText(textNode({ height: 400, fontFamily: '"Plus Jakarta Sans", sans-serif', text: 'AV 绘界设计' }));

  // 1) 普通 PNG 导出：缺字为 warn，且不再误报静态 font-whitelist
  const pngResult = await runPreflight(doc, { ...OPTS, format: 'png', fontAuditProvider: provider });
  assert.ok(!pngResult.issues.some((i) => i.code === 'font-whitelist'), '本机已安装 OTF 不应误报静态白名单');
  const warnHit = pngResult.issues.find((i) => i.code === 'font-missing-glyphs');
  assert.ok(warnHit);
  assert.equal(warnHit.level, 'warn');
  assert.deepEqual(warnHit.fontFix?.missingChars, ['绘', '界', '设', '计']);
  assert.equal(checkedCalls[0]?.file, 'PlusJakartaSans.otf');

  // 2) 开启文字转曲（PDF/SVG）或 DXF 导出：缺字直接升格为 error
  const pdfOutlineResult = await runPreflight(doc, { ...OPTS, format: 'pdf', outlineText: true, fontAuditProvider: provider });
  const errHit = pdfOutlineResult.issues.find((i) => i.code === 'font-missing-glyphs');
  assert.ok(errHit);
  assert.equal(errHit.level, 'error');
  assert.match(errHit.message, /缺少 4 个字形/);
});
