import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createEmptyDocument,validateDocument} from '../../src/shared/design-schema.ts';
import {pageToSvgString} from '../../src/render/svg.ts';
import {createEnv,waitForEditor} from '../../tests/e2e/harness.mjs';

const out=new URL('./',import.meta.url), title='地表回声 · 地形声音展';
const doc=createEmptyDocument({width:1080,height:1500,unit:'px',title,background:'#ece9d9'});
const page=doc.pages[0];page.name='展览主海报';
const nodes=page.nodes, ink='#19231e',paper='#ece9d9',acid='#dcf451',orange='#ff6838',muted='#a2aa96';
const solid=color=>({kind:'solid',color});
const base=(name,x,y,width,height)=>({name,id:'te-'+(nodes.length+1),x,y,width,height});
function rect(name,x,y,w,h,c){nodes.push({...base(name,x,y,w,h),type:'rect',fill:solid(c)});}
function text(name,x,y,w,size,color,weight=400,family='Arial, Microsoft YaHei',spacing=0){
 nodes.push({...base(name,x,y,w,size*1.3),type:'text',text:name,fontSize:size,fontWeight:weight,fontFamily:family,color,align:'left',lineHeight:1.12,letterSpacing:spacing,wrap:false});
}
function path(name,points,fill,stroke,width=1,close=false){
 const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]),x=Math.min(...xs),y=Math.min(...ys);
 const d=points.map(([a,b],i)=>(i?'L':'M')+(a-x).toFixed(2)+' '+(b-y).toFixed(2)).join(' ')+(close?' Z':'');
 nodes.push({...base(name,x,y,Math.max(.01,Math.max(...xs)-x),Math.max(.01,Math.max(...ys)-y)),type:'path',d,fill:fill?solid(fill):{kind:'none'},stroke:stroke?{color:stroke,width}:undefined,closed:close});
}
const mono='Consolas, monospace';
text('ARTVERSE   /   FIELD STUDIES',44,31,500,18,ink,700,mono);
text('EXHIBITION SERIES     01—03',737,31,320,16,ink,400,mono);
rect('页眉分隔',44,69,992,2,ink);
text('地表回声',35,91,720,162,ink,900,'Microsoft YaHei',-7);
text('TERRAIN',737,112,300,55,ink,800,'Arial',-3);
text('ECHOES',737,165,300,55,ink,800,'Arial',-3);
text('声音装置与生成地形展',45,276,510,28,ink,700);
text('SOUND  /  LANDSCAPE  /  CODE',700,282,350,17,ink,400,mono);
rect('夜色图版',0,342,1080,786,ink);
text('FIG. 01',43,371,170,21,acid,700,mono);
text('河谷剖面   /   合成地貌',44,407,500,20,paper);
text('ALTITUDE MODEL',829,377,200,18,muted,400,mono);
text('Z  :  0—2,400 m',829,405,218,16,muted,400,mono);
for(let i=0;i<11;i++)for(let j=0;j<7;j++)rect('坐标点',43+i*98,465+j*93,2,2,'#566053');
const point=(u,v,h)=>[539+u*356+v*143,887+v*110-u*56-h];
function height(u,v){
 const ridge=(cx,cy,h,wx,wy,skew)=>h*Math.exp(-Math.pow(Math.abs((u-cx+(v-cy)*skew)/wx),1.32)-((v-cy)/wy)**2);
 const z=ridge(-.18,-.08,327,.38,.68,.57)+ridge(.37,-.18,210,.32,.53,-.34)+ridge(-.63,.17,115,.23,.44,.25);
 return z*(1+.065*Math.sin(u*19+v*6)+.038*Math.sin(v*24-u*11))*(1-Math.abs(u)**8)*(1-Math.abs(v)**8);
}
const mix=(a,b,t)=>'#'+a.map((v,i)=>Math.round(v+(b[i]-v)*t).toString(16).padStart(2,'0')).join('');
for(let j=0;j<=104;j++){
 const v=j/52-1,pts=Array.from({length:145},(_,i)=>{const u=i/72-1;return point(u,v,height(u,v));});
 const c=mix([255,133,57],[212,228,110],j/104);
 path('地形切片 '+(j+1),[...pts,point(1,v,-10),point(-1,v,-10)],ink,undefined,1,true);
 path('等距脊线 '+(j+1),pts,null,c,1.5);
}
path('标本引线',[[490,599],[430,520],[249,520]],null,orange,2);
text('A—01  /  主峰',80,505,175,20,orange,700,mono);
path('坐标指针',[[943,829],[993,803],[993,771]],null,acid,1.5);
text('NE',981,745,60,17,acid,700,mono);
text('PLATE  A',46,1060,200,17,acid,700,mono);
text('104 INTERVALS   /   GENERATIVE RELIEF',45,1085,550,15,muted,400,mono);
for(let i=0;i<59;i++){const h=4+Math.abs(Math.sin(i*.43)*Math.cos(i*.17))*29;rect('声音采样',793+i*4,1083-h/2,2,h,acid);}
rect('活动日期带',0,1128,1080,128,acid);
text('03.14 — 04.25',39,1141,654,88,ink,800,'Arial',-4);
text('2027',755,1147,250,47,ink,800);
text('SAT—SUN   /   10:00—18:00',755,1209,305,16,ink,700,mono);
text('观展指南',44,1297,280,34,ink,700);
text('用耳朵，读一座山。',406,1296,620,38,ink,700);
text('FIELD GUIDE     /     01',44,1357,335,16,ink,400,mono);
text('三组空间声音装置，将海拔、坡度与河谷回响转译为声场。',407,1360,630,21,ink);
text('沿着地形剖面移动，在不同高度听见同一座山。',407,1393,630,21,ink);
rect('页脚分隔',44,1442,992,2,ink);
text('绘界实验展厅   /   一号空间',44,1460,480,18,ink,700);
text('ARTVERSE FIELD LAB     •     SERIES 001',627,1462,411,16,ink,400,mono);
const checked=validateDocument(doc);assert.ok(checked.ok);
const env=await createEnv({tag:'terrain-poster'});
try{
 const created=await env.api('POST','/api/designs',{name:title,width:1080,height:1500,unit:'px'});
 const id=created.body.data.id;
 const saved=await env.api('PATCH','/api/designs/'+id,{document:doc,saveVersion:true});assert.equal(saved.status,200);
 const editor=await env.open('/editor/'+id);await waitForEditor(editor,{nodes:nodes.length});
 await editor.shortcut('ctrl+e');await editor.waitFor("!!document.querySelector('.modal')");
 await editor.clickText('PNG');const dir=await editor.enableDownloads();await editor.clickText('开始导出');
 const file=await editor.waitForDownload(dir,{extension:'.png',timeout:60000});const png=fs.readFileSync(file);
 assert.equal(png.readUInt32BE(16),1080);assert.equal(png.readUInt32BE(20),1500);
 fs.writeFileSync(new URL('poster.png',out),png);fs.writeFileSync(new URL('poster.svg',out),pageToSvgString(doc));fs.writeFileSync(new URL('design.json',out),JSON.stringify(doc));
 console.log('Verified',nodes.length,'objects');
}finally{await env.close();}
