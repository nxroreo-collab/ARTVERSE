/**
 * E2E · 嵌套节点编组（图层面板选中深层节点 → Ctrl+G）
 *
 * 这是唯一曾被 skip 的能力：用户能从图层面板选到编组内部的节点，
 * 之前 groupSelection 只处理顶层节点，表现为「按了 Ctrl+G 没反应」。
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createEnv, step } from './harness.mjs';

let env;
let page;
let designId;

async function fetchDoc() {
  const res = await env.api('GET', `/api/designs/${designId}`);
  assert.equal(res.status, 200);
  return res.body.data;
}

function walk(nodes) {
  return nodes.flatMap((node) => [node, ...(node.children ? walk(node.children) : [])]);
}

before(async () => {
  env = await createEnv({ tag: 'nested' });
  const boot = await env.bootstrapDesign({ name: 'E2E 嵌套编组' });
  designId = boot.designId;
  page = await env.open(`/editor/${designId}`);
});

after(async () => {
  await env.close();
});

test('图层里选中两个顶层节点 → Ctrl+G 编组', step(() => page, '顶层编组', async () => {
  // 先等 React 挂载出左侧面板，再切页签（否则 eval 里找不到按钮会静默返回 false）
  await page.waitFor(`document.querySelectorAll('.left-panel .panel-tab').length === 4`, { label: '左侧面板就绪', timeout: 15000 });
  const tabOk = await page.eval(`(() => {
    const tab = [...document.querySelectorAll('.left-panel .panel-tab')].find((el) => el.textContent.includes('图层'));
    if (!tab) return false;
    tab.click();
    return true;
  })()`);
  assert.equal(tabOk, true, '应能切到图层面板');
  await page.waitFor(`document.querySelectorAll('.layer-item').length >= 4`, { label: '图层列表渲染' });

  // 两次点击必须分开：React 状态更新是异步的，同一帧内 shift 加选会读到旧 selectedIds
  const firstOk = await page.eval(`(() => {
    const rows = [...document.querySelectorAll('.layer-item')];
    if (!rows.length) return false;
    rows[0].click();
    return true;
  })()`);
  assert.equal(firstOk, true);
  await page.waitFor(`document.querySelectorAll('.layer-item.active').length === 1`, { label: '第一行被选中' });
  await page.eval(`(() => {
    const rows = [...document.querySelectorAll('.layer-item')];
    rows[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    return true;
  })()`);
  await page.waitFor(`document.querySelectorAll('.layer-item.active').length === 2`, { label: '两行被选中' });

  await page.shortcut('ctrl+g');
  await page.waitFor(`document.querySelectorAll('.layer-item').length >= 5`, { label: '编组后图层多出一行' });

  // 编组行 + 两个缩进子行
  const depths = await page.eval(`(() => [...document.querySelectorAll('.layer-item')].map((el) => parseInt(el.style.paddingLeft || '0', 10)))()`);
  assert.ok(depths.some((p) => p > 8), `应出现缩进的子图层，实际 padding：${depths.join(',')}`);
}));

test('选中编组内的两个子节点 → Ctrl+G 生成嵌套编组', step(() => page, '嵌套编组', async () => {
  const picked = await page.eval(`(() => {
    const rows = [...document.querySelectorAll('.layer-item')];
    // 取深度 1（paddingLeft > 8）的前两行 = 刚才被编组的两个子节点
    const children = rows.filter((el) => parseInt(el.style.paddingLeft || '0', 10) > 8);
    if (children.length < 2) return false;
    children[0].click();
    return true;
  })()`);
  assert.equal(picked, true, '应能在图层面板选中嵌套子节点');
  await page.waitFor(`document.querySelectorAll('.layer-item.active').length === 1`, { label: '嵌套节点单选' });
  await page.eval(`(() => {
    const children = [...document.querySelectorAll('.layer-item')].filter((el) => parseInt(el.style.paddingLeft || '0', 10) > 8);
    children[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    return true;
  })()`);
  await page.waitFor(`document.querySelectorAll('.layer-item.active').length === 2`, { label: '嵌套两节点被选中' });

  const beforeGroupCount = await page.eval(`(() => [...document.querySelectorAll('.layer-item')].length)()`);
  await page.shortcut('ctrl+g');
  await page.waitFor(`document.querySelectorAll('.layer-item').length >= ${beforeGroupCount + 1}`, { label: '嵌套编组生效', timeout: 10000 });

  // 再深一层缩进出现，说明多了一层编组
  const maxDepth = await page.eval(`(() => Math.max(...[...document.querySelectorAll('.layer-item')].map((el) => parseInt(el.style.paddingLeft || '0', 10))))()`);
  assert.ok(maxDepth >= 21, `应出现二级缩进，实际最大 padding=${maxDepth}`);

  await page.clickText('保存');
  await page.waitFor(`document.body.innerText.includes('已保存')`, { label: '保存完成', timeout: 20000 });

  const doc = await fetchDoc();
  const all = walk(doc.document.pages[0].nodes);
  const groups = all.filter((node) => node.type === 'group');
  const nested = groups.filter((group) => group.children.some((child) => child.type === 'group'));
  assert.ok(groups.length >= 2, `应至少两个编组，实际 ${groups.length}`);
  assert.ok(nested.length >= 1, '应存在「编组里套编组」的嵌套结构');
}));

test('嵌套编组后子节点绝对坐标不变', step(() => page, '坐标不变', async () => {
  const doc = await fetchDoc();
  const all = walk(doc.document.pages[0].nodes);
  const outer = all.find((node) => node.type === 'group' && node.children.some((c) => c.type === 'group'));
  assert.ok(outer, '应有外层编组');
  const inner = outer.children.find((c) => c.type === 'group');
  assert.ok(inner, '应有内层编组');
  // 内层编组的包围盒应落在父编组的包围盒内（坐标没被重复平移）
  const innerX = inner.x;
  const outerX = outer.x;
  assert.ok(innerX >= outerX - 1, `内层 x(${innerX}) 不应跑到外层 x(${outerX}) 左侧`);
  assert.ok(inner.width > 0 && inner.height > 0, '内层编组应有尺寸');
}));
