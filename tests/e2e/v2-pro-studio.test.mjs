/**
 * v0.8–v2.0 新能力真实浏览器端到端验证：
 * - /brand 品牌中心展示默认品牌规范
 * - /openapi 开放平台生成 API Key 并在线验证 /api/v1/status 连通（HTTP 200）
 * - /ai AI 设计工坊生成可编辑矢量预览 → 进入编辑器精修
 * - 编辑器内：切换「绘图」模式弹出绘图笔刷与辅助尺浮条、打开 Ctrl+K 全局命令面板、打开 AI 副驾与版式体检
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createEnv, waitForEditor } from './harness.mjs';

test('v2.0 全能创作台 E2E：品牌中心、开放平台、AI 工坊、绘图模式与命令面板', async () => {
  const env = await createEnv({ tag: 'v2-pro-studio' });
  try {
    // 1. 品牌中心
    const p = await env.open('/brand');
    await p.waitFor("document.body.innerText.includes('绘界紫青品牌规范')");
    await p.waitFor("document.body.innerText.includes('政务党建标识规范')");

    // 2. 开放平台：生成 API Key 并在线测试 /api/v1/status 返回 HTTP 200
    await p.goto(`${env.base}/openapi`);
    await p.waitFor("document.body.innerText.includes('API Key 密钥管理')");
    await p.eval(`(() => {
      const inp = document.querySelector('input[placeholder*="输入应用名称"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inp, 'E2E自动化应用');
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await p.clickText('生成密钥');
    await p.waitFor("document.body.innerText.includes('新密钥明文')");
    await p.clickText('测试连通');
    await p.waitFor("document.body.innerText.includes('HTTP 200')");

    // 3. AI 设计工坊生成可编辑设计稿 → 一键进入编辑器
    await p.goto(`${env.base}/ai`);
    await p.waitFor("document.body.innerText.includes('AI 设计工坊')");
    await p.clickText('生成可编辑设计稿');
    await p.waitFor("document.body.innerText.includes('进入编辑器精修')");
    await p.clickText('进入编辑器精修');
    await waitForEditor(p, { nodes: 1 });

    // 4. 切换至「绘图」工作区模式，验证绘图笔刷与辅助尺浮条出现
    const openCommands = async () => {
      await p.shortcut('ctrl+k');
      await p.waitFor(`!!document.querySelector('[data-command-palette]')`);
    };
    await openCommands();
    await p.fill('.cmd-palette-input', '自由绘图');
    await p.clickText('切换到「自由绘图」', { scope: '.cmd-palette-item' });
    await p.waitFor("!!document.querySelector('[data-draw-strip=\"1\"]')");

    // 5. 用命令面板切回专业工作区
    await openCommands();
    await p.fill('.cmd-palette-input', '专业设计');
    await p.clickText('切换到「专业设计」', { scope: '.cmd-palette-item' });
    await p.waitFor(`!!document.querySelector('[data-workspace-mode="pro"]') && !document.querySelector('[data-command-palette]')`);

    // 6. 打开 AI 副驾与离线版式体检弹窗
    await p.clickText('AI', { scope: '.editor-actions button' });
    await p.waitFor("document.body.innerText.includes('AI 设计副驾 & 智能版式体检')");

    // 7. 验证重写后的设置中心二级菜单与新增功能
    await p.goto(`${env.base}/settings`);
    await p.waitFor("!!document.querySelector('[data-settings-tab=\"appearance\"]')");
    await p.clickText('紧凑');
    await p.waitFor("document.documentElement.getAttribute('data-density') === 'compact'");
    await p.clickText('标准');
    await p.waitFor("document.documentElement.getAttribute('data-density') === 'comfortable'");

    await p.clickSelector('[data-settings-tab="workspace"]');
    await p.waitFor("document.body.innerText.includes('画布默认值与工作区人格')");

    await p.clickSelector('[data-settings-tab="drawing"]');
    await p.waitFor("document.body.innerText.includes('绳索防抖稳定器')");

    await p.clickSelector('[data-settings-tab="export"]');
    await p.waitFor("document.body.innerText.includes('本机可用转曲字体库')");

    await p.clickSelector('[data-settings-tab="shortcuts"]');
    await p.waitFor("document.body.innerText.includes('全局命令面板')");

    await p.clickSelector('[data-settings-tab="ai"]');
    await p.waitFor("document.body.innerText.includes('AI 设计副驾网关配置')");

    await p.clickSelector('[data-settings-tab="data"]');
    await p.waitFor("document.body.innerText.includes('清理草稿缓存')");

    await p.clickSelector('[data-settings-tab="about"]');
    await p.waitFor("document.body.innerText.includes('本地服务运行诊断')");

    const errors = p.collectConsoleErrors().filter((line) => !/favicon|DevTools|ResizeObserver/i.test(line));
    assert.deepEqual(errors, [], `控制台不应出现异常：${errors.join(' | ')}`);
  } finally {
    await env.close();
  }
});
