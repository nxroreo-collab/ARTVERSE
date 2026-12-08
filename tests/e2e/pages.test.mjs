/**
 * E2E · 各业务页面
 * 覆盖：工作台、项目管理、模板库、素材库（收藏/以图搜图）、设置（主题）、分享页、审阅页
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createEnv, step } from './harness.mjs';

let env;
let page;

before(async () => {
  env = await createEnv({ tag: 'pages' });
  // 造一个项目 + 设计稿，供工作台/分享/审阅用例使用
  await env.bootstrapDesign({ name: 'E2E 页面稿' });
});

after(async () => {
  await env.close();
});

test('工作台：统计、最近设计、模板推荐', step(() => page, '工作台', async () => {
  page = await env.open('/');
  // 冷启动时 React 懒加载路由可能慢于 goto 的 readyState，先等外壳出现再断言
  await page.waitFor(`document.body.innerText.includes('工作台') || document.body.innerText.includes('绘界')`, { label: '工作台外壳渲染' });
  const text = await page.text();
  assert.ok(text.includes('工作台') || text.includes('绘界'), '应渲染工作台');
  const stats = await env.api('GET', '/api/workbench');
  assert.equal(stats.status, 200);
  const { projects, templates, assets } = stats.body.data.stats;
  assert.ok(projects > 0 && templates > 0 && assets >= 0, `种子数据应齐全：${projects}/${templates}/${assets}`);
  assert.ok((await page.count('a,button')) > 5, '工作台应有可点击入口');
}));

test('项目管理页：列出项目', step(() => page, '项目管理', async () => {
  page = await env.open('/projects');
  await page.waitFor(`document.body.innerText.includes('项目')`, { label: '项目管理页渲染' });
  const text = await page.text();
  assert.ok(text.includes('项目'), '应渲染项目管理');
  const list = await env.api('GET', '/api/projects');
  assert.ok(Array.isArray(list.body.data) && list.body.data.length > 0, '应有项目数据');
  const projectName = list.body.data[0].name;
  // 页面先渲染骨架，数据是异步拉的：等名字出现再断言，避免时序导致的假失败
  await page.waitFor(`document.body.innerText.includes(${JSON.stringify(projectName)})`, { label: '项目列表渲染' });
}));

test('模板库页：列出模板', step(() => page, '模板库', async () => {
  page = await env.open('/templates');
  const text = await page.text();
  const list = await env.api('GET', '/api/templates');
  assert.ok(Array.isArray(list.body.data) && list.body.data.length > 0, '应有模板数据');
  const templateName = list.body.data[0].name;
  await page.waitFor(`document.body.innerText.includes(${JSON.stringify(templateName)})`, { label: '模板列表渲染' });
}));

test('素材库页：内置图标、收藏筛选、以图搜图', step(() => page, '素材库', async () => {
  // 先上传测试素材，再打开页面并测收藏与以图搜图
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
    'base64',
  );
  const upload = async (name, signature) => {
    const res = await fetch(`${env.base}/api/assets/upload?name=${encodeURIComponent(name)}&category=%E5%9B%BE%E7%89%87&signature=${encodeURIComponent(signature)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: png,
    });
    assert.ok([200, 201].includes(res.status), `上传素材 ${name} 应成功，实际 ${res.status}`);
    return (await res.json()).data;
  };
  const redA = await upload('红色A', JSON.stringify({ c: [240, 40, 40, 240, 40, 40, 240, 40, 40], ar: 1 }));
  await upload('红色B', JSON.stringify({ c: [242, 44, 44, 242, 44, 44, 242, 44, 44], ar: 1 }));
  await upload('蓝色C', JSON.stringify({ c: [30, 60, 240, 30, 60, 240, 30, 60, 240], ar: 1 }));

  page = await env.open('/assets');
  await page.waitFor(`document.body.innerText.includes('素材')`, { label: '素材库渲染' });
  await page.waitFor(`document.body.innerText.includes('红色A')`, { label: '测试素材渲染' });

  const list = await env.api('GET', '/api/assets');
  assert.ok(list.body.data.length >= 3, `应至少有 3 条素材，实际 ${list.body.data.length}`);

  // 收藏刚上传的素材并验证筛选
  const patched = await env.api('PATCH', `/api/assets/${redA.id}`, { favorite: true });
  assert.equal(patched.status, 200);
  const favorites = await env.api('GET', '/api/assets?favorite=1');
  assert.ok(favorites.body.data.some((item) => item.id === redA.id), '收藏后应能被筛出');

  const similar = await env.api('GET', `/api/assets/similar?assetId=${redA.id}`);
  assert.equal(similar.status, 200);
  assert.ok(similar.body.data.length >= 2, '应返回相似素材');
  assert.ok(similar.body.data[0].name === '红色B', `最相似的应是红色B，实际 ${similar.body.data[0].name}`);

  // 页面上按钮存在
  const hasSimilarButton = await page.eval(`[...document.querySelectorAll('button')].some((b) => b.title === '以图搜图' || b.getAttribute('aria-label') === '以图搜图')`);
  assert.equal(hasSimilarButton, true, '素材卡片应有以图搜图按钮');
}));

test('设置页：主题切换与快捷键/备份区块', step(() => page, '设置', async () => {
  page = await env.open('/settings');
  await page.waitFor(`document.body.innerText.includes('设置')`, { label: '设置页渲染' });
  const text = await page.text();
  assert.ok(text.includes('快捷键'), '应有快捷键配置');
  assert.ok(text.includes('备份'), '应有数据备份');
  assert.ok(text.includes('主题'), '应有主题设置');

  const switched = await page.eval(`(() => {
    const button = [...document.querySelectorAll('button')].find((el) => el.textContent.trim().includes('深色'));
    if (!button) return false;
    button.click();
    return true;
  })()`);
  assert.equal(switched, true, '应能点深色主题');
  await page.waitFor(`document.documentElement.getAttribute('data-theme') === 'dark'`, { label: '深色主题生效' });

  await page.eval(`(() => {
    const button = [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === '浅色');
    button?.click();
    return true;
  })()`);
  await page.waitFor(`document.documentElement.getAttribute('data-theme') !== 'dark'`, { label: '切回浅色' });
}));

test('分享看稿页：免登录可看', step(() => page, '分享页', async () => {
  const workbench = await env.api('GET', '/api/workbench');
  const design = workbench.body.data.recentDesigns[0];
  const link = await env.api('POST', '/api/share-links', { designId: design.id, permissions: ['view', 'comment'] });
  assert.ok([200, 201].includes(link.status), `创建分享链接应成功，实际 ${link.status}`);
  const url = link.body.data.url ?? '';
  const token = String(url).split('/share/').pop();
  assert.ok(token && token.length > 10, `应拿到 token，实际 ${url}`);

  page = await env.open(`/share/${token}`);
  await page.waitFor(`document.body.innerText.includes(${JSON.stringify(design.name)})`, { label: '分享页设计名渲染' });
  const text = await page.text();
  assert.ok(!/失效|不存在|404/.test(text), `分享页不应报错：${text.slice(0, 80)}`);
  assert.ok(text.includes(design.name), `分享页应显示设计名「${design.name}」`);
  assert.ok((await page.count('svg')) > 0, '分享页应渲染设计内容');
}));

test('审阅页：可打开并显示批注/审批', step(() => page, '审阅页', async () => {
  const workbench = await env.api('GET', '/api/workbench');
  const design = workbench.body.data.recentDesigns[0];
  const review = await env.api('POST', `/api/designs/${design.id}/reviews`, { comment: 'E2E 审阅请求', requester: 'e2e' });
  assert.ok([200, 201].includes(review.status), `发起审阅应成功，实际 ${review.status}`);

  page = await env.open(`/review/${design.id}`);
  await page.waitFor(`/批注|审阅|审批/.test(document.body.innerText)`, { label: '审阅页内容渲染' });
  const text = await page.text();
  assert.ok(/批注|审阅|审批/.test(text), `审阅页应渲染：${text.slice(0, 100)}`);
}));
