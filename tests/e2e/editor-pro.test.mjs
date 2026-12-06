/**
 * E2E · 专业矢量编辑器深度测试（对齐 CDR / AI）
 * 覆盖：
 * - 标尺主/次刻度、游标指示、快捷键切换 (Ctrl+R)、自定义零点拖拽与双击复位
 * - 参考线拖出、移动单次历史提交（不污染撤销栈）、拖回标尺删除、预设生成与锁定
 * - 网格渲染修复（不同缩放下保持世界坐标步长）与线框轮廓视图 (Ctrl+Shift+O)
 * - 拖拽绘制自定义尺寸图形、多选 8 点缩放手柄、9 点锚点、水平翻转、原位粘贴
 * - 画布智能右键上下文菜单（对象右键与空白右键）
 * - 贝塞尔钢笔按住拖拽绘制曲线路径与路径节点双击平滑/尖角切换
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createEnv, step, waitForEditor } from './harness.mjs';

let env;
let page;
let designId;

before(async () => {
  env = await createEnv({ tag: 'editor-pro' });
  const boot = await env.bootstrapDesign();
  designId = boot.designId;
  page = await env.open(`/editor/${designId}`);
  await waitForEditor(page, { nodes: 4 });
});

after(async () => {
  await env.close();
});

test('标尺系统：主次刻度、游标跟踪、Ctrl+R 显隐与自定义零点复位', step(page, '标尺深度测试', async () => {
  assert.ok((await page.count('.ruler-h .ruler-tick.major')) > 0, '水平标尺应有主刻度');
  assert.ok((await page.count('.ruler-h .ruler-tick.minor')) > 0, '水平标尺应有次刻度');
  assert.ok((await page.count('[data-ruler-origin]')) === 1, '应有标尺左上角零点控制区');

  // 鼠标移动触发游标线与状态栏实时坐标
  const board = await page.centerOf('[data-artboard]');
  await page.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: board.x, y: board.y });
  await page.waitFor(`!!document.querySelector('.ruler-cursor-h') && !!document.querySelector('[data-cursor-coords]')`, {
    label: '标尺游标与实时坐标显示',
  });

  // 拖拽左上角设置自定义零点，再双击复位
  const corner = await page.centerOf('[data-ruler-origin]');
  await page.drag(corner, { x: corner.x + 120, y: corner.y + 90 });
  await page.waitFor(`document.querySelector('[data-ruler-origin]').classList.contains('custom-origin')`, {
    label: '自定义零点生效',
  });
  await page.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: corner.x, y: corner.y, button: 'left', clickCount: 2 });
  await page.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: corner.x, y: corner.y, button: 'left', clickCount: 2 });
  await page.waitFor(`!document.querySelector('[data-ruler-origin]').classList.contains('custom-origin')`, {
    label: '双击复位标尺零点',
  });

  // Ctrl+R 隐藏并恢复标尺
  await page.shortcut('ctrl+r');
  await page.waitFor(`document.querySelectorAll('.ruler').length === 0`, { label: 'Ctrl+R 隐藏标尺' });
  await page.shortcut('ctrl+r');
  await page.waitFor(`document.querySelectorAll('.ruler').length === 2`, { label: 'Ctrl+R 恢复标尺' });
}));

test('参考线系统：拖出、单次撤销、拖回标尺删除与预设生成', step(page, '参考线深度测试', async () => {
  const rulerH = await page.centerOf('[data-ruler="h"]');
  const board = await page.centerOf('[data-artboard]');
  // 从顶部水平标尺拖出一条水平参考线
  await page.drag(rulerH, { x: board.x, y: board.y });
  await page.waitFor(`document.querySelectorAll('[data-guide-id]').length === 1`, { label: '拖出参考线' });

  // 拖动参考线后仅产生 1 条历史记录，按一次 Ctrl+Z 即可回退原位
  const beforePos = await page.eval(`document.querySelector('[data-guide-id]').getAttribute('y1')`);
  await page.drag({ x: board.x, y: board.y }, { x: board.x, y: board.y + 40 });
  await page.waitFor(`document.querySelector('[data-guide-id]').getAttribute('y1') !== ${JSON.stringify(beforePos)}`, {
    label: '参考线移动生效',
  });
  await page.shortcut('ctrl+z');
  await page.waitFor(`document.querySelector('[data-guide-id]').getAttribute('y1') === ${JSON.stringify(beforePos)}`, {
    label: '单次撤销即可恢复参考线位置（不污染历史栈）',
  });

  // 拖回标尺区域自动删除
  await page.drag({ x: board.x, y: board.y }, { x: board.x, y: rulerH.y });
  await page.waitFor(`document.querySelectorAll('[data-guide-id]').length === 0`, { label: '拖回标尺自动删除参考线' });

  // 在右侧属性栏使用「中心十字」预设一键生成参考线
  await page.clickText('中心十字');
  await page.waitFor(`document.querySelectorAll('[data-guide-id]').length === 2`, { label: '预设生成 2 条中心十字参考线' });

  // 清空参考线
  await page.clickText('清空');
  await page.waitFor(`document.querySelectorAll('[data-guide-id]').length === 0`, { label: '清空参考线' });
}));

test('画布辅助：网格精确世界坐标渲染与轮廓线框模式', step(page, '网格与线框模式', async () => {
  // 点击快捷按钮开启网格
  await page.clickText('网格', { scope: '.ctx-quick-toggles button' });
  await page.waitFor(`!!document.querySelector('[data-grid-overlay]')`, { label: '网格显示' });
  const patternWidth = await page.eval(`Number(document.querySelector('#grid-pattern')?.getAttribute('width') ?? 0)`);
  assert.equal(patternWidth, 10, '网格 pattern 宽度应精确等于世界坐标网格步长 10（不再受 zoom² 变形）');
  // 关闭网格
  await page.clickText('网格', { scope: '.ctx-quick-toggles button' });

  // 切换轮廓线框模式 (Ctrl+Shift+O)
  await page.clickText('线框', { scope: '.ctx-quick-toggles button' });
  await page.waitFor(`document.querySelector('.canvas-area').classList.contains('outline-mode') && !!document.querySelector('[data-outline-badge]')`, {
    label: '轮廓线框模式激活',
  });
  await page.clickText('线框', { scope: '.ctx-quick-toggles button' });
  await page.waitFor(`!document.querySelector('.canvas-area').classList.contains('outline-mode')`, {
    label: '退出轮廓线框模式',
  });
}));

test('专业矢量交互：拖拽绘制图形、多选缩放手柄、水平翻转与右键菜单', step(page, '矢量交互增强', async () => {
  const before = await page.count('[data-node-id]');
  await page.shortcut('r');
  const board = await page.centerOf('[data-artboard]');
  await page.drag({ x: board.x - 40, y: board.y - 30 }, { x: board.x + 80, y: board.y + 40 });
  await page.waitFor(`document.querySelectorAll('[data-node-id]').length === ${before + 1}`, { label: '拖拽绘制自定义矩形' });

  // 检查 9 点锚点矩阵出现并可切换中心锚点
  assert.ok((await page.count('.anchor-matrix .anchor-dot')) >= 9, '单选时应显示 9 点变换锚点矩阵');

  // 选中前两个节点，验证多选也拥有 8 个缩放手柄
  const pts = await page.eval(`[...document.querySelectorAll('[data-node-id]')].slice(0, 2).map((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x + Math.min(20, r.width / 2), y: r.y + Math.min(20, r.height / 2) };
  })`);
  await page.click(pts[0].x, pts[0].y);
  await page.click(pts[1].x, pts[1].y, { modifiers: 8 });
  await page.waitFor(`document.querySelectorAll('[data-handle]').length === 8`, { label: '多选应渲染 8 个统一缩放手柄' });

  // 右键打开智能上下文菜单并执行水平翻转
  await page.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pts[0].x, y: pts[0].y, button: 'right', clickCount: 1 });
  await page.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pts[0].x, y: pts[0].y, button: 'right', clickCount: 1 });
  await page.waitFor(`!!document.querySelector('.ctx-menu')`, { label: '画布右键菜单弹出' });
  await page.clickText('水平翻转', { scope: '.ctx-menu button' });
  await page.waitFor(`!document.querySelector('.ctx-menu')`, { label: '执行菜单命令后关闭菜单' });
}));

test('贝塞尔钢笔：按住拖拽拉出曲线控制柄并可编辑锚点', step(page, '贝塞尔钢笔与路径编辑', async () => {
  await page.shortcut('escape');
  const before = await page.count('[data-node-id]');
  await page.shortcut('p');
  const board = await page.centerOf('[data-artboard]');

  // 第 1 点（尖角）
  await page.click(board.x - 80, board.y);
  // 第 2 点按住拖拽拉出三次贝塞尔曲线控制柄
  await page.drag({ x: board.x, y: board.y - 40 }, { x: board.x + 35, y: board.y - 40 });
  // 第 3 点
  await page.click(board.x + 80, board.y);
  await page.shortcut('enter');

  await page.waitFor(`document.querySelectorAll('[data-node-id]').length === ${before + 1}`, { label: '钢笔曲线路径创建' });
  await page.waitFor(`document.querySelectorAll('[data-path-anchor]').length === 3`, { label: '路径编辑器显示 3 个锚点' });
  assert.ok((await page.count('[data-path-handle]')) >= 2, '拖拽形成的平滑锚点应带有贝塞尔控制柄');
}));

test('P0-P2 专业增强：单位 cm/比例尺、下拉框不吞快捷键、独立圆角、工程标注与剪贴蒙版', step(page, 'P0-P2 综合验证', async () => {
  await page.shortcut('escape');
  // 1. 切换文档单位为 cm、比例尺为 1:10，并立刻按 R 验证下拉框不再吞掉快捷键（P0 回归）
  await page.eval(`(() => {
    const labels = [...document.querySelectorAll('.panel label.field')];
    const unitSel = labels.find(l => l.textContent.includes('文档单位'))?.querySelector('select');
    if (unitSel) {
      unitSel.value = 'cm';
      unitSel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const scaleSel = labels.find(l => l.textContent.includes('工程比例尺'))?.querySelector('select');
    if (scaleSel) {
      scaleSel.value = '10';
      scaleSel.dispatchEvent(new Event('change', { bubbles: true }));
    }
  })()`);
  await page.waitFor(`document.querySelector('.dock-unit')?.textContent.includes('cm · 1:10')`, { label: '底栏显示 cm · 1:10' });
  await page.shortcut('r');
  await page.waitFor(`document.querySelector('.tool-btn.active')?.title.includes('矩形')`, { label: '切换下拉框后快捷键 R 立即可用' });

  // 2. 拖拽创建一个矩形，验证画布内 4 个圆角拖拽圆点与独立四角圆角切换
  const board = await page.centerOf('[data-artboard]');
  await page.drag({ x: board.x - 50, y: board.y - 40 }, { x: board.x + 50, y: board.y + 40 });
  await page.waitFor(`document.querySelectorAll('[data-corner-handle]').length === 4`, { label: '单选矩形渲染 4 个圆角拖拽手柄' });
  await page.clickText('统一圆角', { scope: '.panel button' });
  await page.waitFor(`document.body.innerText.includes('右上')`, { label: '切换为独立四角圆角输入' });

  // 3. 验证工程标注弹出菜单可一键生成垂直尺寸标注与工艺引出线
  const beforeDim = await page.count('[data-node-id]');
  await page.clickSelector('.tool-btn[title*="工程尺寸标注"]');
  await page.waitFor(`!!document.querySelector('.dim-popover')`, { label: '工程标注菜单弹出' });
  await page.clickText('垂直尺寸标注', { scope: '.dim-popover button' });
  await page.waitFor(`document.querySelectorAll('[data-node-id]').length === ${beforeDim + 1}`, { label: '垂直尺寸标注已生成' });

  await page.clickSelector('.tool-btn[title*="工程尺寸标注"]');
  await page.waitFor(`!!document.querySelector('.dim-popover')`, { label: '再次打开工程标注菜单' });
  await page.clickText('工艺引出线标注', { scope: '.dim-popover button' });
  await page.waitFor(`document.querySelectorAll('[data-node-id]').length === ${beforeDim + 2}`, { label: '工艺引出线标注已生成' });

  // 4. 验证图层面板微型色块预览存在
  assert.ok((await page.count('.layer-swatch')) > 0, '图层面板应展示图形/文字微型色块');

  // 5. 多选两个节点按 Ctrl+7 创建剪贴蒙版
  const pts = await page.eval(`[...document.querySelectorAll('[data-node-id]')].slice(0, 2).map((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x + Math.min(20, r.width / 2), y: r.y + Math.min(20, r.height / 2) };
  })`);
  const beforeMask = await page.count('[data-node-id]');
  await page.click(pts[0].x, pts[0].y);
  await page.click(pts[1].x, pts[1].y, { modifiers: 8 });
  await page.shortcut('ctrl+7');
  await page.waitFor(`document.querySelectorAll('[data-node-id]').length < ${beforeMask}`, { label: 'Ctrl+7 创建剪贴蒙版编组' });
}));

test('全过程无未捕获控制台异常', step(page, '控制台干净', async () => {
  const errors = page.collectConsoleErrors().filter((line) => !/favicon|DevTools|ResizeObserver/i.test(line));
  assert.deepEqual(errors, [], `控制台不应有错误：${errors.join(' | ')}`);
}));
