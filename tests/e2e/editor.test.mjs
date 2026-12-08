/**
 * E2E · 编辑器核心与 v0.5 新能力
 * 覆盖：渲染、选择、文字转曲、新建/编组/撤销、智能布局、组件变体
 *
 * 数据由 `env.bootstrapDesign()` 造：两个图形 + 一个中文文字节点 + 一个渐变矩形。
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createEnv, step, waitForEditor } from './harness.mjs';

let env;
let page;
let designId;

async function fetchDoc() {
  const res = await env.api('GET', `/api/designs/${designId}`);
  assert.equal(res.status, 200, '设计稿应能读取');
  return res.body.data;
}

function walk(nodes) {
  return nodes.flatMap((node) => [node, ...(node.children ? walk(node.children) : [])]);
}

async function nodePoints(count) {
  return page.eval(`(() => [...document.querySelectorAll('[data-node-id]')].slice(0, ${count}).map((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x + Math.min(24, r.width / 2), y: r.y + Math.min(24, r.height / 2) };
  }))()`);
}

test('重开后续画像素图层会保留原笔迹', async () => {
  const { designId: id } = await env.bootstrapDesign({ name: '像素图层回归' });
  const editor = await env.open(`/editor/${id}`);
  await waitForEditor(editor);
  const chooseBrush = async () => {
    await editor.shortcut('ctrl+k');
    await editor.waitFor(`!!document.querySelector('.cmd-palette-input')`);
    await editor.fill('.cmd-palette-input', '像素画笔');
    await editor.clickText('像素画笔工具', { scope: '.cmd-palette-item' });
  };
  const ink = `(async () => {
    const element = document.querySelector('.canvas-area svg image[href^="data:image/png"]');
    if (!element) return null;
    const image = new Image();
    image.src = element.getAttribute('href');
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const counts = { left: 0, right: 0 };
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i]) counts[((i - 3) / 4) % canvas.width < canvas.width / 2 ? 'left' : 'right']++;
    }
    return counts;
  })()`;
  await chooseBrush();
  let center = await editor.centerOf('[data-artboard]');
  await editor.drag({ x: center.x - 105, y: center.y - 50 }, { x: center.x - 65, y: center.y - 50 });
  const first = await editor.eval(ink);
  assert.ok(first?.left > 0 && first.right === 0, '第一笔应只出现在左半边');
  await editor.clickSelector('.top-btn-save-dirty');
  await editor.waitFor(`!!document.querySelector('.status.saved')`);

  await editor.goto(`${env.base}/editor/${id}`);
  await waitForEditor(editor);
  await editor.waitFor(`!!document.querySelector('.canvas-area svg image[href^="data:image/png"]')`);
  assert.deepEqual(await editor.eval(ink), first);
  await chooseBrush();
  center = await editor.centerOf('[data-artboard]');
  await editor.drag({ x: center.x + 65, y: center.y + 50 }, { x: center.x + 105, y: center.y + 50 });
  await editor.waitFor(`(${ink}).then((counts) => counts?.right > 0)`, { label: '重开后绘制右侧笔迹' });
  assert.equal((await editor.eval(ink)).left, first.left, '续画不应清除已有的左侧笔迹');
});

before(async () => {
  env = await createEnv({ tag: 'editor' });
  // 种子数据只有模板与素材，项目/设计稿由测试自己造，保证确定
  const boot = await env.bootstrapDesign();
  designId = boot.designId;
  page = await env.open(`/editor/${designId}`);
  await waitForEditor(page, { nodes: 4 });
});

after(async () => {
  await env.close();
});

test('画布渲染出画板、标尺与 4 个顶层节点', step(() => page, '画布渲染', async () => {
  assert.ok((await page.count('svg')) > 0, '应渲染 SVG');
  assert.equal(await page.count('[data-artboard]'), 1, '应有一个数据画板锚点');
  assert.equal(await page.count('[data-node-id]'), 4, '初始化文档应有 4 个顶层节点');
  assert.ok((await page.count('tspan')) > 0, '文字节点应渲染出 tspan');
  assert.ok((await page.count('linearGradient')) > 0, '渐变节点应渲染出 linearGradient');
}));

test('单选与多选（Shift 加选）', step(() => page, '选择', async () => {
  const points = await nodePoints(2);
  await page.click(points[0].x, points[0].y);
  assert.ok(await page.hasText('矩形 A'), '属性面板应显示被选中节点名');
  await page.click(points[1].x, points[1].y, { modifiers: 8 });
  await page.waitFor(`document.body.innerText.includes('已选 2')`, { label: '多选生效' });
  await page.shortcut('escape');
}));

test('文字转曲：文字变路径、保存后服务端无文字节点', step(() => page, '文字转曲', async () => {
  const tspansBefore = await page.count('tspan');
  assert.ok(tspansBefore > 0, '前置条件：应有文字');

  // 第 3 个节点是文字
  const points = await nodePoints(3);
  await page.click(points[2].x, points[2].y);
  await page.waitFor(`[...document.querySelectorAll('.panel button')].some((el) => el.textContent.includes('轮廓化为路径'))`, {
    label: '转曲按钮出现',
  });

  await page.clickText('轮廓化为路径');
  await page.waitFor(`document.querySelectorAll('tspan').length < ${tspansBefore}`, { label: '文字已转路径', timeout: 30000 });

  await page.clickText('保存');
  await page.waitFor(`document.body.innerText.includes('已保存')`, { label: '保存完成', timeout: 30000 });

  const doc = await fetchDoc();
  const all = walk(doc.document.pages[0].nodes);
  assert.equal(all.filter((node) => node.type === 'text').length, 0, '转曲后不应再有文字节点');
  assert.ok(all.filter((node) => node.type === 'path').length >= 1, '应生成路径节点');
}));

test('新建矩形 → 编组 → 撤销', step(() => page, '编组与撤销', async () => {
  const before = await page.count('[data-node-id]');
  await page.shortcut('r');
  const artboard = await page.centerOf('[data-artboard]');
  // CAD 两步自由绘制：第一下定起点，移动后第二下确认落图
  await page.click(artboard.x + 60, artboard.y + 60);
  await page.waitFor(`!!document.querySelector('[data-cad-hud]')`, { label: 'CAD 动态数值浮窗弹出' });
  await page.click(artboard.x + 160, artboard.y + 140);
  await page.waitFor(`document.querySelectorAll('[data-node-id]').length === ${before + 1}`, { label: '矩形创建' });

  const points = await nodePoints(2);
  await page.click(points[0].x, points[0].y);
  await page.click(points[1].x, points[1].y, { modifiers: 8 });
  await page.shortcut('ctrl+g');
  await page.waitFor(`document.querySelectorAll('[data-node-id]').length < ${before + 1}`, { label: '编组生效' });

  await page.shortcut('ctrl+z');
  await page.waitFor(`document.querySelectorAll('[data-node-id]').length === ${before + 1}`, { label: '撤销恢复' });
}));

test('智能布局：开启后子对象按规则排列并落库', step(() => page, '智能布局', async () => {
  const points = await nodePoints(2);
  await page.click(points[0].x, points[0].y);
  await page.click(points[1].x, points[1].y, { modifiers: 8 });
  await page.shortcut('ctrl+g');

  const toggled = await page.eval(`(() => {
    const group = [...document.querySelectorAll('.panel .group')].find((el) => el.textContent.includes('智能布局'));
    if (!group) return false;
    const button = [...group.querySelectorAll('button')].find((el) => el.textContent.trim() === '启用');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  assert.equal(toggled, true, '属性面板应能开启智能布局');

  await page.clickText('保存');
  await page.waitFor(`document.body.innerText.includes('已保存')`, { label: '保存完成', timeout: 20000 });

  const doc = await fetchDoc();
  const groupNode = doc.document.pages[0].nodes.find((node) => node.type === 'group' && node.layout);
  assert.ok(groupNode, '服务端文档里应存在带 layout 的编组（验证 schema 不剥字段）');
  const kids = [...groupNode.children].sort((a, b) => a.x - b.x);
  assert.ok(kids.length >= 2, '编组应至少有 2 个子对象');
  const gap = kids[1].x - (kids[0].x + kids[0].width);
  assert.ok(Math.abs(gap - groupNode.layout.gap) < 0.6, `子对象间距应等于布局设定：实际 ${gap.toFixed(2)} / 期望 ${groupNode.layout.gap}`);
}));

test('组件变体：同族两个变体写入文档', step(() => page, '组件变体', async () => {
  await page.clickText('组件', { scope: '.left-panel .panel-tab' });
  await page.waitFor(`document.body.innerText.includes('创建组件')`, { label: '组件面板' });

  await page.fill('.left-panel input[placeholder*="组件名"]', '测试组件');
  await page.clickText('创建', { scope: '.left-panel button' });
  await page.waitFor(`[...document.querySelectorAll('.left-panel input')].some((el) => String(el.value).includes('测试组件'))`, {
    label: '组件族出现',
  });

  await page.clickText('变体', { scope: '.left-panel button' });
  await page.fill('.left-panel input[placeholder*="变体名"]', '大号');
  await page.clickText('用当前选区创建', { scope: '.left-panel button' });

  await page.clickText('保存');
  await page.waitFor(`document.body.innerText.includes('已保存')`, { label: '保存完成', timeout: 20000 });

  const doc = await fetchDoc();
  const components = doc.document.components ?? [];
  assert.ok(components.length >= 2, `应至少有两个组件/变体，实际 ${components.length}`);
  const families = new Set(components.map((c) => c.family ?? c.name));
  assert.equal(families.size, 1, '两个组件应属于同一族');
  const variants = components.map((c) => c.variant ?? '默认');
  assert.ok(variants.includes('默认'), `应有默认变体，实际 ${variants.join('/')}`);
  assert.ok(variants.includes('大号'), `应有「大号」变体，实际 ${variants.join('/')}`);
}));

test('过程中没有未捕获的页面异常', step(() => page, '控制台干净', async () => {
  const errors = page.collectConsoleErrors().filter((line) => !/favicon|DevTools|ResizeObserver/i.test(line));
  assert.deepEqual(errors, [], `控制台不应有错误：${errors.join(' | ')}`);
}));

test('批量导入文案：多行一次生成多个文本框（自动定高）', step(() => page, '批量导入文案', async () => {
  // 重新进入编辑器，拿到干净状态（无选中、属性页签），避免依赖上一个用例留下的弹窗/选中
  const editorUrl = await page.eval('location.href');
  await page.goto(editorUrl);
  await waitForEditor(page, { nodes: 4 });

  const before = await page.eval(`document.querySelectorAll('[data-node-id]').length`);
  await page.waitFor(`document.body.innerText.includes('批量导入文案')`, { label: '属性面板就绪' });
  await page.clickText('批量导入文案');
  await page.waitFor(`!!document.querySelector('.modal')`, { label: '批量导入弹窗' });

  await page.fill('.modal textarea.textarea', '第一条批量文案\n第二条批量文案\n第三条批量文案');
  await page.waitFor(`[...document.querySelectorAll('.modal button')].some((b) => b.textContent.includes('生成 3 个文本框'))`, {
    label: '按钮按行数更新',
  });
  await page.clickText('生成 3 个文本框');
  await page.waitFor(`document.querySelectorAll('[data-node-id]').length >= ${before + 3}`, { label: '生成 3 个文本框' });

  const after = await page.eval(`document.querySelectorAll('[data-node-id]').length`);
  assert.equal(after, before + 3, `节点数应从 ${before} 增加到 ${before + 3}，实际 ${after}`);

  // 落库校验：刷新后仍在
  await page.clickText('保存');
  await page.waitFor(`document.body.innerText.includes('已保存')`, { label: '保存完成' });
  const doc = await fetchDoc();
  const names = walk(doc.document.pages[0].nodes).map((n) => n.name);
  assert.ok(names.includes('文案 1') && names.includes('文案 3'), `生成后应落库，实际名称：${names.join(' / ')}`);
  await page.key('escape');
}));
