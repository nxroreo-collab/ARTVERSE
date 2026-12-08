/**
 * 视觉回归基线
 *
 * 思路：把一份**确定的**文档分别用「分享页（纯 SVG 渲染器）」和「编辑器画布」渲染，
 * 截图像素与基线比较。像素级对比能抓到 DOM 结构断言看不出来的样式/排版回归。
 *
 * 基线按平台分目录（依赖 Chrome 版本与系统字体，win32/linux 各一套）：
 *   tests/baselines/${process.platform}/{share-doc,editor-canvas}.png
 *
 * 首次生成或有意改动外观后重算基线：
 *   PowerShell: $env:UPDATE_VISUAL='1'; npm run test:visual
 *   Linux/macOS: UPDATE_VISUAL=1 npm run test:visual
 * Linux 基线统一由 CI 的 Visual Baseline 工作流生成（见 tests/README.md）。
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, createEnv } from './harness.mjs';
import { decodePng, diffImages } from './png.mjs';

const PLATFORM = process.platform; // win32 / linux / darwin
const BASELINE_DIR = path.join(ROOT, 'tests', 'baselines', PLATFORM);
const DIFF_DIR = path.join(ROOT, 'docs', 'screenshots', 'tests');
const THRESHOLD = 0.005; // 允许 0.5% 像素差异（抗锯齿抖动）
const UPDATE = process.env.UPDATE_VISUAL === '1';

let env;
let designId;
let shareToken;

/** 一份覆盖主要节点类型与渲染特性的确定性文档 */
function richDocument(base) {
  const doc = base.document;
  doc.pages[0].nodes = [
    {
      id: 'v_grad',
      type: 'rect',
      name: '渐变',
      x: 60,
      y: 60,
      width: 300,
      height: 180,
      fill: { kind: 'linear', angle: 45, stops: [{ offset: 0, color: '#2563eb' }, { offset: 1, color: '#a855f7' }] },
      cornerRadius: 16,
    },
    {
      id: 'v_shadow',
      type: 'ellipse',
      name: '投影圆',
      x: 400,
      y: 60,
      width: 200,
      height: 200,
      fill: { kind: 'radial', stops: [{ offset: 0, color: '#fde68a' }, { offset: 1, color: '#f59e0b' }] },
      effects: [{ kind: 'shadow', blur: 18, x: 0, y: 10, color: 'rgba(15,23,42,0.45)' }],
      blendMode: 'multiply',
    },
    {
      id: 'v_star',
      type: 'polygon',
      name: '星形',
      x: 640,
      y: 60,
      width: 180,
      height: 180,
      sides: 5,
      innerRatio: 0.45,
      fill: { kind: 'solid', color: '#ef4444' },
    },
    {
      id: 'v_path',
      type: 'path',
      name: '曲线',
      x: 60,
      y: 280,
      width: 220,
      height: 140,
      d: 'M 0 140 C 40 0 180 0 220 140',
      fill: { kind: 'none' },
      stroke: { color: '#0ea5e9', width: 6, cap: 'round' },
    },
    {
      id: 'v_bool',
      type: 'bool',
      name: '布尔差集',
      op: 'subtract',
      x: 320,
      y: 280,
      width: 220,
      height: 160,
      fill: { kind: 'solid', color: '#10b981' },
      children: [
        { id: 'v_b1', type: 'rect', x: 320, y: 280, width: 160, height: 160, fill: { kind: 'solid', color: '#10b981' } },
        { id: 'v_b2', type: 'ellipse', x: 430, y: 320, width: 130, height: 130, fill: { kind: 'solid', color: '#10b981' } },
      ],
    },
    {
      id: 'v_group',
      type: 'group',
      name: '编组',
      x: 580,
      y: 280,
      width: 240,
      height: 100,
      children: [
        { id: 'v_g1', type: 'rect', x: 580, y: 280, width: 110, height: 80, fill: { kind: 'solid', color: '#e11d48' }, cornerRadius: 10 },
        { id: 'v_g2', type: 'rect', x: 710, y: 300, width: 110, height: 80, fill: { kind: 'solid', color: '#7c3aed' }, cornerRadius: 10 },
      ],
    },
    {
      id: 'v_text',
      type: 'text',
      name: '文字',
      x: 60,
      y: 470,
      width: 520,
      height: 130,
      text: '开业大吉 ARTVERSE 视觉基线：中文逐字断行，English words wrap on spaces.',
      fontSize: 26,
      fontFamily: '"Microsoft YaHei", sans-serif',
      fontWeight: 700,
      color: '#0f172a',
      align: 'left',
      lineHeight: 1.45,
      wrap: true,
    },
  ];
  return doc;
}

/** 截取指定元素区域，返回解码后的像素与原始 PNG（匹配多个时取面积最大的那个） */
async function captureElement(page, selector, name) {
  const rect = await page.eval(`(() => {
    const nodes = [...document.querySelectorAll(${JSON.stringify(selector)})];
    if (!nodes.length) return null;
    const area = (el) => {
      const r = el.getBoundingClientRect();
      return r.width * r.height;
    };
    const best = nodes.reduce((acc, el) => (area(el) > area(acc) ? el : acc), nodes[0]);
    const r = best.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  })()`);
  assert.ok(rect && rect.width > 200 && rect.height > 150, `${name}：找不到足够大的渲染区域（实际 ${rect ? `${Math.round(rect.width)}×${Math.round(rect.height)}` : '未匹配'}）`);

  const shot = await page.cdp.send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height), scale: 1 },
  });
  const png = Buffer.from(shot.data, 'base64');
  return { image: decodePng(png), png };
}

/** 基线不存在或 UPDATE_VISUAL=1 时写盘，否则返回像素差异 */
function checkBaseline(name, png, image) {
  fs.mkdirSync(BASELINE_DIR, { recursive: true });
  const file = path.join(BASELINE_DIR, `${name}.png`);
  if (UPDATE) {
    fs.writeFileSync(file, png);
    return { created: true, file, size: `${image.width}×${image.height}` };
  }
  if (!fs.existsSync(file)) {
    // 缺基线直接失败，避免「第一次跑自动生成所以永远绿」的假安全感
    assert.fail(
      `缺少视觉基线：${file}\n` +
        `当前平台：${PLATFORM}（基线按平台分目录：tests/baselines/<win32|linux|darwin>/）\n` +
        `本平台基线缺失，先在 CI 用 visual-baseline 工作流生成并提交：` +
        `Actions → Visual Baseline → Run workflow，下载 artifact visual-baselines-linux，` +
        `解压后放进 tests/baselines/linux/ 并提交。\n` +
        `在本机重算（会直接覆盖本平台基线）：\n` +
        `  PowerShell: $env:UPDATE_VISUAL='1'; npm run test:visual\n` +
        `  Linux/macOS: UPDATE_VISUAL=1 npm run test:visual\n` +
        `（基线依赖 Chrome 版本与系统字体，每个平台各一套，换机器需重新生成）`,
    );
  }
  const diff = diffImages(image, decodePng(fs.readFileSync(file)));
  if (diff.ratio > THRESHOLD) {
    // 失败现场留档：CI 的 visual job 会把这里上传成 artifact，便于定位差异
    fs.mkdirSync(DIFF_DIR, { recursive: true });
    const actualFile = path.join(DIFF_DIR, `${name}-${PLATFORM}-actual.png`);
    fs.writeFileSync(actualFile, png);
    diff.actualFile = actualFile;
  }
  return { created: false, file, diff };
}

before(async () => {
  env = await createEnv({ tag: 'visual' });
  const boot = await env.bootstrapDesign({ name: '视觉基线稿', width: 1000, height: 700 });
  designId = boot.designId;

  const doc = richDocument(boot.design);
  const saved = await env.api('PATCH', `/api/designs/${designId}`, { document: doc, saveVersion: true, message: '视觉基线' });
  assert.equal(saved.status, 200, `写入基线文档失败：${saved.status} ${saved.text}`);

  const link = await env.api('POST', '/api/share-links', { designId, permissions: ['view'] });
  shareToken = String(link.body.data.url ?? '').split('/share/').pop();
  assert.ok(shareToken, '应能创建分享链接');
});

after(async () => {
  await env.close();
});

test('分享页渲染（纯 SVG 序列化器）与基线一致', async () => {
  const page = await env.open(`/share/${shareToken}`);
  // 分享页还有 12×12 的 logo 图标，必须等「足够大的主渲染区」出现再截图
  await page.waitFor(
    `[...document.querySelectorAll('svg')].some((el) => { const r = el.getBoundingClientRect(); return r.width > 200 && r.height > 150; })`,
    { label: '分享页主渲染区', timeout: 20000 },
  );
  await page.eval(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))`);
  const { image, png } = await captureElement(page, 'svg', '分享页');
  const result = checkBaseline('share-doc', png, image);
  if (result.created) {
    console.log(`  · 已生成基线 ${path.relative(ROOT, result.file)}（${result.size}）`);
    return;
  }
  const actualHint = result.diff.actualFile ? `\n实际截图：${result.diff.actualFile}` : '';
  assert.ok(result.diff.ratio <= THRESHOLD, `分享页视觉回归：${result.diff.message}（阈值 ${(THRESHOLD * 100).toFixed(1)}%）${actualHint}`);
  console.log(`  · 分享页差异 ${result.diff.message}`);
});

test('编辑器画布与基线一致', async () => {
  const page = await env.open(`/editor/${designId}`);
  await page.waitFor(`!!document.querySelector('[data-artboard]')`, { label: '画布就绪', timeout: 15000 });
  await page.waitFor(`document.querySelectorAll('[data-node-id]').length >= 7`, { label: '节点渲染', timeout: 15000 });
  await page.eval(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))`);
  const { image, png } = await captureElement(page, '[data-artboard]', '编辑器画布');
  const result = checkBaseline('editor-canvas', png, image);
  if (result.created) {
    console.log(`  · 已生成基线 ${path.relative(ROOT, result.file)}（${result.size}）`);
    return;
  }
  const actualHint = result.diff.actualFile ? `\n实际截图：${result.diff.actualFile}` : '';
  assert.ok(result.diff.ratio <= THRESHOLD, `编辑器画布视觉回归：${result.diff.message}（阈值 ${(THRESHOLD * 100).toFixed(1)}%）${actualHint}`);
  console.log(`  · 编辑器差异 ${result.diff.message}`);
});
