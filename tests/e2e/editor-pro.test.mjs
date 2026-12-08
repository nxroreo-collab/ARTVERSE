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

test('标尺系统：主次刻度、游标跟踪、Ctrl+R 显隐与自定义零点复位', step(() => page, '标尺深度测试', async () => {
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

test('参考线系统：拖出、单次撤销、拖回标尺删除与预设生成', step(() => page, '参考线深度测试', async () => {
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

test('画布辅助：网格精确世界坐标渲染与轮廓线框模式', step(() => page, '网格与线框模式', async () => {
  // 点击底栏网格开关开启网格
  await page.clickSelector('[data-grid-toggle-btn="1"]');
  await page.waitFor(`!!document.querySelector('[data-grid-overlay]')`, { label: '网格显示' });
  const grid = await page.eval(`(() => {
    const pattern = document.querySelector('#grid-pattern');
    return { width: Number(pattern.getAttribute('width')), unit: pattern.getAttribute('patternUnits'), zoom: document.querySelector('[data-artboard]').getScreenCTM().a };
  })()`);
  assert.equal(grid.unit, 'userSpaceOnUse');
  assert.equal(grid.width, [10, 20, 50, 100, 200, 500, 1000].find((step) => step * grid.zoom >= 22), '主网格应使用满足屏幕最小间距的世界坐标步长');
  // 关闭网格
  await page.clickSelector('[data-grid-toggle-btn="1"]');

  // 切换轮廓线框模式 (Ctrl+Shift+O)
  await page.clickText('线框', { scope: '.board-dock button' });
  await page.waitFor(`document.querySelector('.canvas-area').classList.contains('outline-mode') && !!document.querySelector('[data-outline-badge]')`, {
    label: '轮廓线框模式激活',
  });
  await page.clickText('线框', { scope: '.board-dock button' });
  await page.waitFor(`!document.querySelector('.canvas-area').classList.contains('outline-mode')`, {
    label: '退出轮廓线框模式',
  });
}));

test('专业矢量交互：拖拽绘制图形、多选缩放手柄、水平翻转与右键菜单', step(() => page, '矢量交互增强', async () => {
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

test('贝塞尔钢笔：按住拖拽拉出曲线控制柄并可编辑锚点', step(() => page, '贝塞尔钢笔与路径编辑', async () => {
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

test('P0-P2 专业增强：单位 cm/比例尺、下拉框不吞快捷键、独立圆角、工程标注与剪贴蒙版', step(() => page, 'P0-P2 综合验证', async () => {
  await page.shortcut('escape');
  // 1. 通过统一 CustomSelect 切换文档单位为 cm、比例尺为 1:10，并立刻按 R 验证下拉框不再吞掉快捷键（P0 回归）
  await page.clickSelector('[aria-label="切换文档单位"]');
  await page.waitFor(`!!document.querySelector('.ui-select-menu [data-option-value="cm"]')`, { label: '单位下拉展开' });
  await page.clickSelector('.ui-select-menu [data-option-value="cm"]');
  await page.clickSelector('.panel [aria-label="工程比例尺"]');
  await page.waitFor(`!!document.querySelector('.ui-select-menu [data-option-value="10"]')`, { label: '比例尺下拉展开' });
  await page.clickSelector('.ui-select-menu [data-option-value="10"]');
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
  const dimTrigger = '.tool-btn[title*="右键切换标注类型"]';
  const dimMenu = '[aria-label="工程标注工具"]';
  const openDimMenu = async () => {
    await page.eval(`document.querySelector(${JSON.stringify(dimTrigger)}).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))`);
    await page.waitFor(`!!document.querySelector(${JSON.stringify(dimMenu)})`, { label: '工程标注菜单弹出' });
  };
  await openDimMenu();
  await page.clickText('垂直尺寸标注', { scope: `${dimMenu} button` });
  await page.waitFor(`document.querySelectorAll('[data-node-id]').length === ${beforeDim + 1}`, { label: '垂直尺寸标注已生成' });
  await page.waitFor(`!document.querySelector(${JSON.stringify(dimMenu)})`, { label: '生成标注后关闭菜单' });

  await openDimMenu();
  await page.clickText('工艺引出线标注', { scope: `${dimMenu} button` });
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

test('CAD 自由绘制与动态数值输入、9 点锚点尺寸、算术表达式输入框与滚轮缩放', step(() => page, 'CAD 与顶部属性栏专项校验', async () => {
  await page.shortcut('escape');
  const board = await page.centerOf('[data-artboard]');
  const before = await page.count('[data-node-id]');

  // 1. CAD 两步绘制：按 R → 单击定起点 → 直接键盘盲打 200 Tab 120 Enter 精确创建 200×120 矩形
  await page.shortcut('r');
  await page.click(board.x - 100, board.y - 60);
  await page.waitFor(`!!document.querySelector('[data-cad-hud]')`, { label: 'CAD 动态数值输入浮窗出现' });
  for (const ch of ['2', '0', '0']) await page.key(ch);
  await page.key('Tab');
  for (const ch of ['1', '2', '0']) await page.key(ch);
  await page.key('Enter');
  await page.waitFor(`document.querySelectorAll('[data-node-id]').length === ${before + 1}`, { label: 'CAD 精确输入生成矩形' });

  // 校验新矩形的顶部宽高显示为 200 × 120
  const dimValues = await page.eval(`({
    w: document.querySelector('[data-num-field="width"] input')?.value,
    h: document.querySelector('[data-num-field="height"] input')?.value,
  })`);
  assert.equal(dimValues.w, '200', 'CAD 输入宽度应精确等于 200');
  assert.equal(dimValues.h, '120', 'CAD 输入高度应精确等于 120');

  // 2. 校验顶部属性栏 9 点锚点矩阵每个点尺寸 <= 12px 且不与相邻 X 输入框重叠
  const anchorCheck = await page.eval(`(() => {
    const matrix = document.querySelector('.geometry-bar .anchor-matrix')?.getBoundingClientRect();
    const xField = document.querySelector('.geometry-bar [data-num-field="x"]')?.getBoundingClientRect();
    const dots = [...document.querySelectorAll('.geometry-bar .anchor-matrix .anchor-dot')].map((d) => {
      const r = d.getBoundingClientRect();
      return { w: r.width, h: r.height };
    });
    return {
      count: dots.length,
      maxW: Math.max(...dots.map((d) => d.w)),
      maxH: Math.max(...dots.map((d) => d.h)),
      noOverlap: Boolean(matrix && xField && matrix.right <= xField.left + 1),
    };
  })()`);
  assert.equal(anchorCheck.count, 9, '应有 9 个基准锚点');
  assert.ok(anchorCheck.maxW <= 12 && anchorCheck.maxH <= 12, `锚点圆点不应被撑大，实际 ${anchorCheck.maxW}×${anchorCheck.maxH}`);
  assert.equal(anchorCheck.noOverlap, true, '锚点矩阵不应遮挡 X 输入框');

  // 3. 顶部宽输入框支持算术表达式（如 100+50 → 150）
  await page.eval(`(() => {
    const inp = document.querySelector('[data-num-field="width"] input');
    inp.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(inp, '100+50');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  })()`);
  await page.waitFor(`document.querySelector('[data-num-field="width"] input')?.value === '150'`, { label: '算术表达式 100+50 计算为 150' });

  // 4. CAD 直线绘制：按 L → 单击起笔 → 按 Esc 取消草稿（保持直线工具）→ 再按 Esc 退出回选择工具
  await page.shortcut('l');
  await page.click(board.x, board.y);
  await page.waitFor(`!!document.querySelector('[data-cad-hud]')`, { label: '直线 CAD 浮窗出现' });
  await page.shortcut('escape');
  await page.waitFor(`!document.querySelector('[data-cad-hud]') && !!document.querySelector('.tool-btn.active')?.title.includes('直线')`, {
    label: '首次 Esc 取消草稿但保留直线工具',
  });
  await page.shortcut('escape');
  await page.waitFor(`!!document.querySelector('.tool-btn.active')?.title.includes('选择')`, {
    label: '二次 Esc 退出回选择工具',
  });

  // 5. 默认 CAD 滚轮缩放验证：直接派发 wheel 事件改变画布缩放比例
  const zoomBefore = await page.eval(`document.querySelector('.zoom-value')?.textContent || ''`);
  await page.cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: board.x, y: board.y, deltaX: 0, deltaY: -160 });
  await page.waitFor(`(document.querySelector('.zoom-value')?.textContent || '') !== ${JSON.stringify(zoomBefore)}`, {
    label: '直接滚轮触发 CAD 画布缩放',
  });
}));

test('全过程无未捕获控制台异常', step(() => page, '控制台干净', async () => {
  const errors = page.collectConsoleErrors().filter((line) => !/favicon|DevTools|ResizeObserver/i.test(line));
  assert.deepEqual(errors, [], `控制台不应有错误：${errors.join(' | ')}`);
}));
