import test from 'node:test';
import assert from 'node:assert/strict';
import { createEnv, waitForEditor } from './harness.mjs';

test('画板随窗口与活动页居中，属性栏和色板可编辑对象', async () => {
  const env = await createEnv({ tag: 'workspace' });
  try {
    const { designId } = await env.bootstrapDesign();
    const editor = await env.open('/editor/' + designId);
    await waitForEditor(editor);
    const centered = async () => {
      await editor.waitFor(`(() => {
        const board = document.querySelector('[data-artboard]').getBoundingClientRect();
        const area = document.querySelector('.canvas-area').getBoundingClientRect();
        return Math.abs(board.left + board.right - area.left - area.right) < 3
          && Math.abs(board.top + board.bottom - area.top - area.bottom) < 3
          && board.width <= area.width && board.height <= area.height;
      })()`);
    };
    await centered();
    await editor.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await centered();
    const rect = await editor.centerOf('[data-node-id=n_rect_a]');
    await editor.click(rect.x, rect.y);
    await editor.clickSelector('[aria-label="填充 #1371e9"]');
    const fill = () => editor.eval("document.querySelector('.canvas-area rect[rx=\"12\"]').getAttribute('fill')");
    assert.equal(await fill(), '#1371e9');
    await editor.shortcut('ctrl+z');
    assert.equal(await fill(), '#3b82f6');
    await editor.eval("document.querySelector('.geometry-bar input').focus()");
    await editor.fill('.geometry-bar input', '125');
    await editor.shortcut('enter');
    await editor.waitFor("document.querySelector('[data-node-id=n_rect_a]').getAttribute('x') === '125'");
    const editedRect = await editor.centerOf('[data-node-id=n_rect_a]');
    const count = await editor.count('[data-node-id]');
    await editor.clickSelector('.tool-btn[title^=文字]');
    await editor.click(editedRect.x,editedRect.y);
    assert.equal(await editor.count('[data-node-id]'), count+1, '可直接在底色对象上叠加文字');
    await editor.shortcut('ctrl+z');
    assert.equal(await editor.count('[data-node-id]'), count);
    await editor.clickSelector('[data-custom-select="board-picker"]');
    await editor.waitFor("!!document.querySelector('.ui-select-menu [data-option-value=\"1\"]')");
    await editor.clickSelector('.ui-select-menu [data-option-value="1"]');
    await editor.waitFor("document.querySelector('[data-artboard]').getAttribute('x') !== '0'");
    await centered();
  } finally {
    await env.close();
  }
});
