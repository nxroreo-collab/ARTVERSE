import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createEnv, waitForEditor } from '../tests/e2e/harness.mjs';
import { sample } from '../src/production/order.ts';
import { cutPath, contours } from '../src/production/geometry.ts';

const env = await createEnv({ tag: 'production-order' });
const output = path.resolve('examples/door-order');
try {
  const page = await env.open('/batch');
  const logoUrl = await page.eval(`(async()=>{
    const canvas = document.createElement('canvas');
    canvas.width=240;canvas.height=120;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#135765';ctx.fillRect(0,0,240,120);
    ctx.fillStyle='#fff';
    for (const [x,y,h] of [[47,62,27],[87,42,47],[127,22,67]]) ctx.fillRect(x,y,26,h);
    const image=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    const response=await fetch('/api/assets/upload?name=OrderLogo',{method:'POST',body:image,headers:{'Content-Type':'image/png'}});
    return (await response.json()).data.url;
  })()`);
  await page.clickText('新建门牌订单');
  await waitForEditor(page);
  await page.clickText('载入 80 块示例');
  await page.clickText('应用清单');
  await page.eval("document.querySelector('.modal-close').click()");
  await page.shortcut('ctrl+z');
  await page.waitFor("document.querySelector('[title=切换画板]').options.length===3");
  await page.shortcut('ctrl+y');
  await page.waitFor("document.querySelector('[title=切换画板]').options.length===83");
  await page.shortcut('ctrl+s');
  const id = await page.eval("location.pathname.split('/').pop()");
  let saved;
  for (let i = 0; i < 40; i++) {
    saved = (await env.api('GET', '/api/designs/' + id)).body.data.document;
    if (saved.pages.length === 83) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(saved.pages.length, 83);
  const text = saved.pages[3].nodes.find((n) => n.name === '中文名称');
  text.fontSize = 14;
  const master = saved.pages[0],
    rect = {
      type: 'rect',
      id: 'S-logo-base',
      x: master.x + 126,
      y: 3,
      width: 12,
      height: 12,
      fill: { kind: 'solid', color: '#006878' },
    };
  const hole = { ...rect, type: 'ellipse', x: rect.x + 3, y: 6, width: 6, height: 6 };
  master.nodes.push({
    ...cutPath([rect, hole], 'subtract'),
    id: 'S-logo',
    name: '带孔标志',
    fill: rect.fill,
    stroke: undefined,
  });
  // Keep an independent, measurable two-contour toolpath on the first plate.
  const first = saved.pages[3];
  const cut = cutPath(
    [
      { ...rect, x: first.x + 126, y: first.y + 3 },
      { ...hole, x: first.x + 129, y: first.y + 6 },
    ],
    'subtract',
  );
  assert.equal(contours(cut).length, 2);
  first.nodes.push(cut);
  const savedManual = await env.api('PATCH', '/api/designs/' + id, { document: saved, saveVersion: true });
  assert.equal(savedManual.status, 200);
  await page.goto(env.base + '/editor/' + id + '?production=1');
  await waitForEditor(page);
  const lines = sample.trim().split(/\r?\n/);
  for (let i = 1; i <= 6; i++) {
    const cells = lines[i].split(',');
    cells[1] = '接待室';
    cells[2] = 'Reception';
    lines[i] = cells.join(',');
  }
  async function setCsv(csv) {
    await page.eval(`(() => {const el=document.querySelector('textarea[aria-label="门牌清单"]');
   Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(csv)});
   el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  }
  const valid = lines.join('\n');
  await setCsv(valid.replace('Reception', 'Very long room title '.repeat(20)));
  await page.eval(`(() => {
    const select=[...document.querySelectorAll('label')].find(el=>el.textContent.includes('统一标志')).querySelector('select');
    select.value=${JSON.stringify(logoUrl)};select.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await page.clickText('应用清单');
  await page.clickText('交付');
  await page.clickText('生成交付包');
  await page.waitFor("document.querySelector('pre[role=alert]')!==null", {
    timeout: 240000,
    label: '完成首轮交付检查',
  });
  assert.match(
    await page.eval("document.querySelector('[role=status]').textContent"),
    /79 \/ 80/,
    await page.eval("document.querySelector('pre[role=alert]').textContent.slice(0,500)"),
  );
  assert.match(await page.eval("document.querySelector('pre[role=alert]').textContent"), /101.*溢出/);
  await page.clickText('清单');
  await setCsv(valid);
  await page.clickText('应用清单');
  await page.clickText('交付');
  const dir = await page.enableDownloads();
  await page.clickText('生成交付包');
  const zip = await page.waitForDownload(dir, { extension: '.zip', timeout: 120000 });
  await page.waitFor("document.querySelector('[role=status]')?.textContent.includes('复用 79')");
  fs.mkdirSync(output, { recursive: true });
  fs.copyFileSync(zip, path.join(output, 'delivery.zip'));
  await page.eval("document.querySelector('.modal-close').click()");
  await page.shortcut('ctrl+s');
  await page.waitFor("document.querySelector('.status.saved')!==null");
  const final = (await env.api('GET', '/api/designs/' + id)).body.data.document;
  assert.equal(final.pages.length, 83);
  assert.equal(final.pages[3].nodes.find((n) => n.name === '中文名称').fontSize, 14);
  assert.equal(final.pages[3].nodes.find((n) => n.name === '中文名称').text, '接待室');
  assert.equal(final.pages.filter(p=>p.nodes.some(n=>n.name==='订单标志' && n.src===logoUrl)).length,80);
  fs.writeFileSync(path.join(output, 'order.csv'), '\uFEFF' + valid);
  console.log(
    '80 plates; 3 masters; undo/redo, reload, six renamed, manual override, failed item and 79 reused verified.',
  );
} finally {
  await env.close();
}
