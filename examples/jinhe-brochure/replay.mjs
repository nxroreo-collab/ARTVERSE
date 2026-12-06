import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createEnv, waitForEditor} from '../../tests/e2e/harness.mjs';

const reference = path.resolve(process.argv[2]);
const destination = path.dirname(fileURLToPath(import.meta.url));
const env = await createEnv({tag:'brochure'});
const p = await env.open('/');
const origin = 'http://127.0.0.1:8787';
const q = JSON.stringify;
const blue = '#1247CF', ink = '#192E47', orange = '#BD4C13', pale = '#FBE5DB';
const board = '.geometry-bar';
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));

async function field(root,label,value) {
  await p.eval(`(async()=>{
    const container=document.querySelector(${q(root)});
    const group=[...container.querySelectorAll('label')].find(el=>el.firstElementChild?.textContent.trim()===${q(label)});
    const input=group?.querySelector('textarea,select,input:not([type=color])');
    if (!input) throw Error('缺少字段 '+${q(label)});
    input.focus({preventScroll:true});
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,${q(String(value))});
    input.dispatchEvent(new Event(input.tagName==='SELECT'?'change':'input',{bubbles:true}));
    await new Promise(r=>requestAnimationFrame(r));
    input.blur();await new Promise(r=>requestAnimationFrame(r));
  })()`);
}
async function geom(x,y,w,h) {
  for(const [k,v] of Object.entries({X:x,Y:y,宽:w,高:h})) await field(board,k,v);
}
async function make(tool,x,y) {
  await p.clickSelector('.tool-btn[title^='+tool+']');
  const r=await p.centerOf('[data-artboard]');
  // Click at the intended placement, then enter exact measurements.
  await p.click(r.x-r.width/2+(x+.4)*r.width/297,r.y-r.height/2+(y+.4)*r.height/210);
}
async function color(value) {
  await p.eval(`(async()=>{
    const group=[...document.querySelectorAll('.panel .group')].find(g=>['填充','文字排版'].includes(g.querySelector('.group-title span')?.textContent));
    const input=group?.querySelector('.color-row input.input');
    if(!input)throw Error('缺少颜色字段');
    input.focus({preventScroll:true}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${q(value)});
    input.dispatchEvent(new Event('input',{bubbles:true})); await new Promise(r=>requestAnimationFrame(r));input.blur();
  })()`);
}
async function rect(x,y,w,h,c) {
  await make('矩形',x,y);await geom(x,y,w,h);await color(c);
}
async function text(x,y,w,h,size,str,c=ink,align='left',weight=400) {
  await make('文字',x,y);await geom(x,y,w,h);await field(board,'字号',size);
  await field('.panel','内容（回车换行）',str);await color(c);
  if(align!=='left') await p.eval(`var a=document.querySelector('[aria-label=文字对齐]');a.value=${q(align)};a.dispatchEvent(new Event('change',{bubbles:true}))`);
  const weightLabel=await p.eval("Array.from(document.querySelectorAll('.panel label')).find(l=>l.firstElementChild?.textContent==='字重')?.querySelector('select')?.outerHTML");
  if(weightLabel) await field('.panel','字重',weight);
}
async function picture(name,sx,sy,sw,sh,x,y,w,h) {
  await p.clickSelector('[title=上传素材]');
  const {root}=await p.cdp.send('DOM.getDocument');
  const {nodeId}=await p.cdp.send('DOM.querySelector',{nodeId:root.nodeId,selector:'.modal input[type=file]'});
  await p.cdp.send('DOM.setFileInputFiles',{nodeId,files:[reference]});
  await p.waitFor("document.querySelector('.modal img')?.naturalWidth>0");
  await p.clickText('框选图片区域');
  const r=await p.centerOf('.modal img');
  const at=(X,Y)=>({x:r.x-r.width/2+X*r.width/4761,y:r.y-r.height/2+Y*r.height/1914});
  await p.drag(at(sx,sy),at(sx+sw,sy+sh));
  await field('.modal','素材名称',name);await field('.modal','授权','仅内部');
  await p.clickText('上传',{scope:'.modal-foot button'});
  await p.waitFor("!document.querySelector('.modal')");
  await geom(x,y,w,h);
}
async function shield(x,y,w,h,c) {
  await p.clickSelector('.tool-btn[title^=钢笔]');
  const r=await p.centerOf('[data-artboard]');
  for(const [dx,dy] of [[.5,0],[1,.15],[1,.68],[.84,.83],[.5,1],[.16,.83],[0,.68],[0,.15]]) {
    await p.click(r.x-r.width/2+(x+w*dx)*r.width/297,r.y-r.height/2+(y+h*dy)*r.height/210);
  }
  await p.shortcut('c');
  await p.clickSelector('[aria-label="填充 #1371e9"]');await color(c);
}
async function pageName(name) {
  await p.clickText('对象',{scope:'.panel-tab'});await p.clickText('画板',{scope:'.object-nav button'});
  await field('.panel','画板名称',name);await p.clickText('属性',{scope:'.panel-tab'});
}
async function title(x,y,n,label) {
  await rect(x,y,89,9,blue);
  await text(x+2,y+1.7,85,7,4.2,n+'  '+label,'#FFFFFF','left',700);
}
async function save() {
  await p.shortcut('ctrl+s');await p.waitFor("!!document.querySelector('.status.saved')");
}
async function run(){
  if(process.argv[3]) await p.goto(origin+'/editor/'+process.argv[3]);
  else {await p.goto(origin);await p.clickText('印刷海报',{scope:'.starter-grid button'});}
  await waitForEditor(p);
  console.log('编辑器',await p.eval('location.href'));
  await p.fill('.title-input','锦和镇 · 珍爱生命 远离毒品｜双面三折页');
  await field(board,'宽',297);await field(board,'高',210);
  await pageName('01 外侧 · 折入页／封底／封面');
  await rect(0,0,99,9,blue);await rect(0,9,99,1.6,'#37C4F4');
  await title(5,15,'08','如何识别家庭成员的异常变化');
  await text(6,28,87,21,3.35,'家人的作息、情绪或交往发生明显变化时，先了解原因。单一表现不能判断一个人是否吸毒。');
  const family=[
    [53,'身体信号','留意睡眠、食欲、体重和精神状态的持续变化。\n\n如果家人身体不适，陪伴就医，说明观察到的变化。'],
    [104,'行为特征','留意长期缺课、缺勤、借钱或回避原有活动等变化。\n\n选一个安静的时刻谈谈近况，听听对方遇到了什么困难。'],
    [155,'心理变化','面对焦虑、低落或情绪起伏，先倾听，再寻求支持。\n\n尊重隐私，避免指责。需要帮助时，可联系当地专业服务。']
  ];
  for(const [y,k,v] of family){await rect(5,y,89,45,pale);await text(8,y+3,81,7,4.3,k,orange,'left',700);await text(8,y+13,81,30,3.35,v);}
  await rect(0,207,99,3,'#37C4F4');
  await rect(99,0,99,210,'#054F9E');
  await picture('锦和折页 · 禁毒徽章',947,290,460,451,118,19,61,60);
  await text(102,85,93,12,6.2,'健康人生  绿色无毒','#FFFFFF','center',700);
  await picture('锦和折页 · 禁毒宣传插画',809,973,735,815,99,109,99,101);
  await rect(198,0,99,210,'#BAF6FB');
  await picture('锦和折页 · 锦和镇地标',1554,709,741,875,198,84,99,117);
  await rect(198,195,99,15,blue);
  await text(200,199,95,7,3.3,'锦和镇禁毒宣传手册','#FFFFFF','center',700);
  await shield(203,4,89,72,'#F6C74B');
  await shield(205,6,85,67,blue);
  await text(209,17,77,7,3.1,'锦 和 镇   /   禁 毒 宣 传','#B9F4FF','center',700);
  await text(207,29,81,35,10,'珍爱生命\n远离毒品','#FFE06A','center',700);
  await text(200,77,95,7,3.6,'吸毒害人害己害社会',blue,'center',700);
  await save();
  console.log('外侧已保存');
  await p.clickSelector('.board-dock [title=新建画板]');await pageName('02 内侧 · 禁毒知识');
  await rect(0,0,297,9,blue);await rect(0,9,297,1.6,'#37C4F4');
  await rect(0,207,297,3,'#37C4F4');
  await rect(5,15,89,34,'#E5F1FF');
  await text(8,18,83,9,4.6,'写给每个家庭',blue,'left',700);
  await text(8,30,83,17,3.35,'认识毒品，学会拒绝。把这份折页带回家，和家人一起讨论：面对陌生人的邀约，可以怎样说“不”？');
  await title(5,54,'01','什么是毒品？');
  await text(7,68,85,24,3.6,'毒品包括鸦片、海洛因、甲基苯丙胺、吗啡、大麻、可卡因等。请勿凭包装、颜色或气味辨认不明物品。');
  await title(5,96,'02','常见的传统毒品');
  for(const [i,[k,v]] of [['海洛因','俗称“白粉”，具有成瘾风险。'],['大麻','其制品外观多样，需警惕被混入食品。'],['吗啡','属于严格管理的药品，应遵医嘱使用。'],['鸦片','又称“大烟”，来源于罂粟。'],['可卡因','具有兴奋作用，滥用会危及健康。']].entries()){
    const y=111+i*18;await rect(5,y,89,15,'#E5F1FF');await text(7,y+4,20,8,3.8,k,blue,'left',700);await text(27,y+3,65,11,3.2,v);
  }
  await title(104,15,'03','毒品危害');
  await picture('锦和折页 · 禁毒警员',3251,367,241,365,104,32,31,47);
  await text(138,32,54,47,3.45,'危害个人\n损害健康，影响生活与学习。\n\n危害家庭\n带来经济压力，影响家庭关系。');
  await text(106,83,84,13,3.45,'危害社会　毒品问题也会影响公共安全，让更多人受到伤害。');
  await title(104,101,'04','认识合成毒品');
  await text(106,115,84,23,3.5,'合成毒品的外观可能是粉末、片剂或液体。外观相似的东西，成分和风险也可能完全不同。');
  for(const [i,[k,v]] of [['01','对陌生人提供的饮品、零食保持警惕。'],['02','遇到劝诱，明确拒绝并离开现场。'],['03','发现可疑物品，及时告诉可信任的人。']].entries()){
   const y=143+i*19; await rect(104,y,89,16,'#EDF5FF');await text(107,y+4,10,7,4,k,blue,'left',700);await text(119,y+3,71,12,3.3,v);
  }
  await title(203,15,'05','揭开新型毒品的花式伪装');
  await picture('锦和折页 · 饮品包装',4493,350,185,163,265,30,26,23);
  await text(205,30,56,29,3.4,'“奶茶”“糖果”等普通包装也可能被用作伪装。不要接受来源不明的食品、饮料或药片。');
  await title(203,64,'06','禁毒知识科普小课堂');
  await text(205,78,85,18,3.4,'下面是参考示意。照片只帮助认识名称，无法凭外观判断实际成分。');
  await picture('锦和折页 · 分类图示',4016,851,674,693,212,98,72,74);
  await title(203,176,'07','青少年如何远离毒品？');
  await text(205,189,85,16,3.4,'识别同伴压力，提前想好拒绝的话。遇到危险先离开，向家人、老师或警方求助。');
  await save();console.log('内侧已保存');
  await p.goto(await p.eval('location.href'));await waitForEditor(p);
  await p.clickText('制作预览');await p.clickText('全部画板',{scope:'.modal button'});
  const dir=await p.enableDownloads();await p.clickSelector('.modal-foot .btn-primary');
  const zip=await p.waitForDownload(dir,{extension:'.zip',timeout:90000});
  fs.copyFileSync(zip,path.join(destination,'双面画稿.zip'));console.log('已导出',zip);
}
try {await run();} catch(e){console.error(e);console.error(await p.screenshot('操作现场'));process.exitCode=1;} finally{await env.close();}
process.exit(process.exitCode || 0);
