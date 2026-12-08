/**
 * E2E · 导出管线
 * 覆盖：对话框、格式切换、PDF 色彩空间与文字转曲选项、印前检查、真实下载（PNG / ZIP）
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createEnv, step, waitForEditor } from './harness.mjs';

/** 读 PNG 头里的宽高（用于校验导出尺寸） */
function pngSize(buffer) {
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

let env;
let page;
let designId;

before(async () => {
  env = await createEnv({ tag: 'export' });
  const boot = await env.bootstrapDesign({ name: 'E2E 导出稿' });
  designId = boot.designId;
  page = await env.open(`/editor/${designId}`);
  await waitForEditor(page);
});

after(async () => {
  await env.close();
});

async function openExportDialog() {
  if (!(await page.eval(`!!document.querySelector('.modal')`))) {
    await page.shortcut('ctrl+e');
    await page.waitFor(`!!document.querySelector('.modal')`, { label: '导出弹窗打开' });
  }
  return page.eval(`document.querySelector('.modal').innerText`);
}

test('导出对话框可打开并列出四种格式', step(() => page, '打开导出', async () => {
  const text = await openExportDialog();
  for (const format of ['SVG', 'PNG', 'JPG', 'PDF']) {
    assert.ok(text.includes(format), `对话框应包含格式 ${format}`);
  }
  assert.ok(/印前|检查|DPI|出血/.test(text), '应有尺寸/印前相关信息');
}));

test('PDF 显示色彩空间（含 CMYK）与文字转曲开关', step(() => page, 'PDF 选项', async () => {
  await page.eval(`(() => {
    const button = [...document.querySelectorAll('.modal button')].find((el) => el.textContent.trim() === 'PDF');
    button?.click();
    return true;
  })()`);
  const text = await page.eval(`document.querySelector('.modal').innerText`);
  assert.ok(text.includes('色彩空间'), 'PDF 应有色彩空间选项');
  assert.ok(text.includes('CMYK'), '色彩空间应包含 CMYK');
  assert.ok(text.includes('ICC'), '应说明未嵌入 ICC');
  assert.ok(text.includes('文字转曲'), 'PDF 应有文字转曲开关');
}));

test('切到 PNG 时隐藏 CMYK 选项（避免无效状态）', step(() => page, 'PNG 选项', async () => {
  await page.eval(`(() => {
    const button = [...document.querySelectorAll('.modal button')].find((el) => el.textContent.trim() === 'PNG');
    button?.click();
    return true;
  })()`);
  const text = await page.eval(`document.querySelector('.modal').innerText`);
  assert.ok(!text.includes('DeviceCMYK'), 'PNG 不应出现 CMYK 选项');
}));

test('导出 PNG：真实下载、字节头与尺寸都正确（px 稿默认 1:1）', step(() => page, '导出 PNG', async () => {
  const downloadDir = await page.enableDownloads();
  await page.clickSelector('.modal-foot .btn-primary');
  const file = await page.waitForDownload(downloadDir, { extension: '.png', timeout: 60000 });
  const buffer = fs.readFileSync(file);
  assert.ok(buffer.length > 5000, `PNG 应有一定体积，实际 ${buffer.length} 字节`);
  assert.deepEqual([...buffer.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'PNG 魔数应为 89 50 4E 47');

  // 回归：px 稿件默认 DPI 应为 96（1x = 文档像素），不再被放大 3.1 倍
  const size = pngSize(buffer);
  assert.equal(size.width, 1200, `px 稿 1x 导出宽度应等于文档宽 1200，实际 ${size.width}`);
  assert.equal(size.height, 800, `px 稿 1x 导出高度应等于文档高 800，实际 ${size.height}`);
  fs.rmSync(downloadDir, { recursive: true, force: true });
}));

test('导出全部画板为 ZIP', step(() => page, '导出 ZIP', async () => {
  await page.shortcut('ctrl+e');
  await page.waitFor(`!!document.querySelector('.modal')`, { label: '重新打开导出弹窗' });
  await page.clickText('全部画板');
  const downloadDir = await page.enableDownloads();
  await page.clickSelector('.modal-foot .btn-primary');
  const file = await page.waitForDownload(downloadDir, { extension: '.zip', timeout: 60000 });
  const buffer = fs.readFileSync(file);
  assert.equal(buffer.subarray(0, 2).toString('ascii'), 'PK', 'ZIP 应以 PK 开头');
  assert.ok(buffer.length > 500, `ZIP 应有一定体积，实际 ${buffer.length} 字节`);
  fs.rmSync(downloadDir, { recursive: true, force: true });
}));

test('印前检查给出可读结论', step(() => page, '印前检查', async () => {
  await page.shortcut('ctrl+e');
  await page.waitFor(`!!document.querySelector('.modal')`, { label: '打开导出弹窗' });
  await page.waitFor(`/印前检查/.test(document.querySelector('.modal').innerText)`, { label: '印前检查渲染' });
  const text = await page.eval(`document.querySelector('.modal').innerText`);
  assert.ok(/(错误|警告|提示)\s*\d/.test(text), `应给出分级统计，实际片段：${text.slice(0, 120)}`);
  await page.shortcut('escape');
}));

test('超宽真矢量 PDF 的画面和印前框等比缩放', async () => {
  const wide = await env.api('POST', '/api/designs', { name: '超宽 PDF', width: 6000, height: 1000, unit: 'mm' });
  assert.equal(wide.status, 200);
  const editor = await env.open(`/editor/${wide.body.data.id}`);
  await waitForEditor(editor);
  await editor.shortcut('ctrl+e');
  await editor.waitFor(`!!document.querySelector('.modal')`);
  await editor.clickText('PDF', { scope: '.modal button' });
  await editor.clickText('启用真矢量 PDF 输出', { scope: '.modal label' });
  const folder = await editor.enableDownloads();
  await editor.clickSelector('.modal-foot .btn-primary');
  const file = await editor.waitForDownload(folder, { extension: '.pdf' });
  const pdf = fs.readFileSync(file).toString('latin1');
  const parseBox = (name) => pdf.match(new RegExp(`/${name} \\[([^\\]]+)\\]`))?.[1].split(/\s+/).map(Number);
  const media = parseBox('MediaBox');
  assert.ok(media);
  assert.ok(Math.abs(media[2] - 14400) < 0.01);
  assert.ok(Math.abs(media[3] - media[2] / 6) < 0.01);
  for (const name of ['BleedBox', 'TrimBox']) {
    const box = parseBox(name);
    assert.ok(box && box[0] >= 0 && box[1] >= 0 && box[2] <= media[2] + 0.01 && box[3] <= media[3] + 0.01, name);
  }
});
