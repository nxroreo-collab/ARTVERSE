/**
 * E2E · 编辑器导入中心、源文件互通、矢量二维码与高频刚需操作回归验证
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createEnv, waitForEditor } from './harness.mjs';

test('编辑器一级导入入口、SVG/源文件导入、矢量二维码、画板横竖互换与 Backspace 删除', async () => {
  const env = await createEnv({ tag: 'editor-import-essentials' });
  try {
    const boot = await env.bootstrapDesign({ name: '导入与刚需验证稿' });
    const p = await env.open(`/editor/${boot.designId}`);
    await waitForEditor(p, { nodes: 4 });

    // 1. 顶栏一级「导入」按钮可见，点击弹出统一导入中心
    await p.waitFor(`!!document.querySelector('[data-editor-import="1"]')`, { label: '顶栏一级导入按钮存在' });
    await p.clickSelector('[data-editor-import="1"]');
    await p.waitFor(`!!document.querySelector('[data-import-hub="1"]')`, { label: '导入中心弹窗打开' });

    // 2. 通过导入中心的 SVG 隐藏 input 导入可编辑矢量 SVG
    await p.eval(`(() => {
      const inp = document.querySelector('[data-import-hub="1"] input[accept*=".svg"]');
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect x="10" y="10" width="100" height="100" fill="#2563eb"/><circle cx="60" cy="60" r="30" fill="#f59e0b"/></svg>';
      const file = new File([svg], 'demo-logo.svg', { type: 'image/svg+xml' });
      const dt = new DataTransfer();
      dt.items.add(file);
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await p.waitFor(`document.querySelectorAll('[data-node-id]').length >= 6`, { label: 'SVG 导入生成可编辑矢量节点' });

    // 3. 验证 Backspace 快捷键删除当前选中的导入节点
    const countBeforeBackspace = await p.count('[data-node-id]');
    await p.shortcut('backspace');
    await p.waitFor(`document.querySelectorAll('[data-node-id]').length < ${countBeforeBackspace}`, {
      label: 'Backspace 键应能删除选中对象',
    });

    // 4. 打开矢量二维码弹窗并插入二维码（生成编组节点）
    await p.clickSelector('[data-editor-import="1"]');
    await p.waitFor(`!!document.querySelector('[data-import-hub="1"]')`);
    await p.clickText('插入矢量二维码', { scope: '[data-import-hub="1"] button' });
    await p.waitFor(`!!document.querySelector('[data-qrcode-dialog="1"]')`, { label: '二维码弹窗打开' });
    const countBeforeQr = await p.count('[data-node-id]');
    await p.clickText('插入到画布', { scope: '.modal button' });
    await p.waitFor(`document.querySelectorAll('[data-node-id]').length === ${countBeforeQr + 1}`, {
      label: '矢量二维码插入画布',
    });

    // 5. 验证属性栏「在图层中查看」正确将 LeftPanel 切换至「图层」页签（先切到画板页签再测）
    await p.clickText('画板', { scope: '.left-panel .panel-tab' });
    await p.waitFor(`document.querySelector('.left-panel .panel-tab.active')?.textContent.includes('画板')`);
    await p.clickText('在图层中查看', { scope: '.panel button' });
    await p.waitFor(`document.querySelector('.left-panel .panel-tab.active')?.textContent.includes('图层')`, {
      label: '属性栏跳转应切换左侧面板至图层页签',
    });

    // 6. 取消选中 → 测试画板「横竖互换」按钮
    await p.shortcut('escape');
    await p.waitFor(`document.body.innerText.includes('横竖互换')`, { label: '画板横竖互换按钮出现' });
    const sizeExpression = `(() => {
      const board = document.querySelector('[data-artboard]');
      return board ? [Number(board.getAttribute('width')), Number(board.getAttribute('height'))] : null;
    })()`;
    const beforeSize = await p.eval(sizeExpression);
    assert.ok(beforeSize && beforeSize[0] !== beforeSize[1], '横竖互换用例需要非正方形画板');
    await p.clickText('横竖互换', { scope: '.panel button' });
    await p.waitFor(`JSON.stringify(${sizeExpression}) === ${JSON.stringify(JSON.stringify([...beforeSize].reverse()))}`, {
      label: '横竖互换后画板尺寸对调',
    });

    // 7. 通过导入中心导入 .artverse.json 设计源文件并选择「追加为新画板」
    const pagesBeforeImport = await p.eval(`document.querySelectorAll('.board-dock nav button').length`);
    await p.clickSelector('[data-editor-import="1"]');
    await p.waitFor(`!!document.querySelector('[data-import-hub="1"]')`);
    await p.eval(`(() => {
      const inp = document.querySelector('[data-import-hub="1"] input[accept*=".json"]');
      const payload = {
        format: 'artverse.design.file',
        version: 1,
        exportedAt: new Date().toISOString(),
        name: '外部导入稿',
        document: {
          schema: 'artverse.design',
          schemaVersion: 3,
          canvas: { unit: 'px', width: 800, height: 600, dpi: 96, bleed: 0, safeArea: 10, background: '#ffffff', showArtboard: true },
          pages: [{
            id: 'p_ext',
            name: '外部画板',
            x: 0,
            y: 0,
            width: 800,
            height: 600,
            background: { kind: 'solid', color: '#ffffff' },
            nodes: [{ id: 'n_ext_1', type: 'rect', name: '外部矩形', x: 50, y: 50, width: 200, height: 120, fill: { kind: 'solid', color: '#10b981' } }]
          }],
          styles: { colors: {} },
          assets: [],
          guides: [],
          components: [],
          metadata: { title: '外部导入稿' }
        }
      };
      const file = new File([JSON.stringify(payload)], 'external.artverse.json', { type: 'application/json' });
      const dt = new DataTransfer();
      dt.items.add(file);
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await p.waitFor(`document.body.innerText.includes('追加为新画板')`, { label: '设计源文件导入确认弹窗弹出' });
    await p.clickText('追加为新画板', { scope: '.modal button' });
    await p.waitFor(`document.querySelectorAll('.board-dock nav button').length === ${pagesBeforeImport + 1}`, {
      label: '追加新画板成功',
    });

    // 8. 验证系统剪贴板粘贴纯文本生成文本框
    const nodesOnNewBoard = await p.count('[data-node-id]');
    await p.eval(`(() => {
      const dt = new DataTransfer();
      dt.setData('text/plain', '客户发来的促销主标题');
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      window.dispatchEvent(ev);
    })()`);
    await p.waitFor(`document.querySelectorAll('[data-node-id]').length === ${nodesOnNewBoard + 1}`, {
      label: '粘贴外部纯文本应自动创建文本框',
    });
    await p.waitFor(`document.body.innerText.includes('客户发来的促销主标题')`, {
      label: '粘贴的文本内容应渲染在画布中',
    });

    const errors = p.collectConsoleErrors().filter((line) => !/favicon|DevTools|ResizeObserver/i.test(line));
    assert.deepEqual(errors, [], `控制台不应出现异常：${errors.join(' | ')}`);
  } finally {
    await env.close();
  }
});
