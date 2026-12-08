import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createEnv, waitForEditor } from './harness.mjs';

test('首页创建三画板制作稿、续编活动页并按实际规格导出', async () => {
  const env = await createEnv({tag:'studio'});
  try {
    const p = await env.open('/');
    await p.waitFor("!!document.querySelector('.starter-grid')");
    await p.clickText('多画板制作稿');
    await waitForEditor(p);
    await p.clickSelector('[data-custom-select="board-picker"]');
    assert.equal(await p.count('.ui-select-menu .ui-select-opt'),3);
    await p.clickText('宣传画面',{scope:'.ui-select-menu .ui-select-opt'});
    await p.clickSelector('[title="收起左栏"]');
    await p.clickSelector('[title="收起右栏"]');
    assert.equal(await p.count('.editor-body .left-panel'),0);
    assert.equal(await p.count('.editor-body .panel'),0);
    await p.clickText('导出',{scope:'.editor-actions button'});
    await p.waitFor("document.querySelector('.delivery-preview')?.innerText.includes('2400 × 1200 mm')");
    await p.clickText('SVG',{scope:'.modal button'});
    const dir = await p.enableDownloads();
    await p.clickText('导出 宣传画面 · SVG');
    const file = await p.waitForDownload(dir,{extension:'.svg'});
    assert.match(fs.readFileSync(file,'utf8'),/viewBox="3560 0 2400 1200"/);
    await p.goto(env.base+'/');
    await p.waitFor("!!document.querySelector('.featured-design')");
    await p.clickSelector('.featured-design');
    await waitForEditor(p);
    assert.ok(await p.eval("document.querySelector('[data-custom-select=\"board-picker\"]')?.textContent?.includes('宣传画面')"));
    await p.goto(env.base+'/');
    await p.waitFor("!!document.querySelector('.starter-grid')");
    await p.clickText('户外宣传牌',{scope:'.starter-grid button'});
    await waitForEditor(p,{nodes:1});
    assert.ok(await p.count('[data-node-id]') > 10);
    await p.screenshot('户外宣传牌');
  } finally {await env.close();}
});
