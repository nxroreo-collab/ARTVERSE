import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createEnv, waitForEditor } from '../tests/e2e/harness.mjs';
import { pageToSvgString } from '../src/render/svg.ts';
import { validateDocument } from '../src/shared/design-schema.ts';
import { signTemplateId } from '../server/outdoor-sign.ts';

const output = path.resolve('examples/outdoor-sign');
const env = await createEnv({ tag: 'outdoor-sign' });
try {
  const created = await env.api('POST', '/api/templates/' + signTemplateId + '/use', {});
  assert.equal(created.status, 201);
  const { id, document } = created.body.data;
  assert.ok(validateDocument(document).ok);
  const saved = await env.api('PATCH', '/api/designs/' + id, {document, saveVersion:true});
  assert.equal(saved.status, 200);
  const page = await env.open('/editor/' + id);
  await waitForEditor(page, {nodes: document.pages[0].nodes.length});
  await page.clickText('图层');
  await page.eval(`[...document.querySelectorAll('.layer-item')].find(el => el.textContent.includes('禁毒徽记')).click()`);
  await page.clickText('属性');
  const emblem = document.pages[0].nodes.find(n => n.name === '禁毒徽记');
  const href = `document.querySelector('image[x="${emblem.x}"][y="${emblem.y}"]').getAttribute('href')`;
  await page.waitFor(`[...document.querySelectorAll('label')].some(el => el.textContent.includes('原位替换图片'))`);
  await page.eval(`(() => {
    const select = [...document.querySelectorAll('label')].find(el => el.textContent.includes('原位替换图片')).querySelector('select');
    select.selectedIndex = 1;
    select.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  await page.waitFor(`!(${href}).startsWith('data:')`);
  await page.shortcut('ctrl+z');
  await page.waitFor(`(${href}).startsWith('data:')`);
  await page.shortcut('ctrl+e');
  await page.waitFor("!!document.querySelector('.modal')");
  await page.clickText('PNG');
  const directory = await page.enableDownloads();
  await page.clickText('开始导出');
  const file = await page.waitForDownload(directory, {extension:'.png',timeout:60000});
  const png = fs.readFileSync(file);
  assert.equal(png.readUInt32BE(16),1037);
  assert.equal(png.readUInt32BE(20),740);
  fs.mkdirSync(output,{recursive:true});
  fs.writeFileSync(path.join(output,'elevation.png'),png);
  fs.writeFileSync(path.join(output,'elevation.svg'),pageToSvgString(document));
  fs.writeFileSync(path.join(output,'design.json'),JSON.stringify(document,null,2));
  console.log(document.pages[0].nodes.length + ' nodes; PNG verified: 1037 x 740');
} finally {
  await env.close();
}
