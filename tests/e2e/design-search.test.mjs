import test from 'node:test';
import assert from 'node:assert/strict';
import { createEnv, waitForEditor } from './harness.mjs';

test('设计搜索支持跨画板定位、中英文文字、嵌套分组及空结果', async () => {
  const env = await createEnv({tag:'design-search'});
  try {
    const {designId,design} = await env.bootstrapDesign();
    const doc = design.document;
    const page = doc.pages[1];
    const group = {id:'room-group',type:'group',name:'门牌',x:page.x+40,y:40,width:460,height:120};
    page.nodes.push({...group,children:[{...doc.pages[0].nodes[2],id:'room-label',x:group.x,y:group.y,text:'接待室 Reception'}]});
    const saved = await env.api('PATCH','/api/designs/'+designId,{document:doc,saveVersion:true});
    assert.equal(saved.status,200);
    const editor = await env.open('/editor/'+designId);
    await waitForEditor(editor);
    await editor.shortcut('ctrl+f');
    await editor.waitFor("!!document.querySelector('.design-search-input')");
    await editor.fill('.design-search-input','没有这段文本');
    assert.equal(await editor.count('.design-search-hit'),0);
    await editor.fill('.design-search-input','门牌 ｒｅｃｅｐｔｉｏｎ');
    assert.equal(await editor.count('.design-search-hit'),1);
    await editor.shortcut('enter');
    await editor.waitFor("document.querySelector('[data-custom-select=\"board-picker\"]')?.textContent?.includes('画板 2') && !document.querySelector('.design-search-input')");
    await editor.waitFor("document.querySelector('.inspector-title')?.textContent.includes('门牌')", { label: '搜索定位后选中门牌编组' });
    await editor.shortcut('ctrl+f');
    await editor.waitFor("!!document.querySelector('.design-search-input')");
    await editor.fill('.design-search-input','画板 1');
    await editor.clickText('画板 1',{scope:'.design-search-hit'});
    assert.ok(await editor.eval("document.querySelector('[data-custom-select=\"board-picker\"]')?.textContent?.includes('画板 1')"));
    assert.ok(await editor.eval("!!document.querySelector('.status.saved')"));
  } finally { await env.close(); }
});
