import fs from 'node:fs';
import { createEmptyDocument } from '../src/shared/design-schema.ts';
import type { SceneNode } from '../src/shared/design-schema.ts';

export const signTemplateId = 'tpl_outdoor_sign_elevation';

export function outdoorSignTemplate() {
  const doc = createEmptyDocument({ width: 1037, height: 740, unit: 'px', background: '#ffffff' });
  const page = doc.pages[0];
  page.name = '正立面与制作标注';
  const nodes = page.nodes;
  const blue = '#003f98', red = '#e60012', ink = '#231815';
  const add = (node: SceneNode) => nodes.push(node);
  const id = () => 'sign_' + (nodes.length + 1);
  function rect(name: string, x: number, y: number, width: number, height: number, color = blue, radius = 0) {
    add({ id: id(), name, type: 'rect', x, y, width, height, fill: { kind: 'solid', color }, cornerRadius: radius });
  }
  function line(x: number, y: number, endX: number, endY: number, color = ink) {
    const left = Math.min(x, endX), top = Math.min(y, endY);
    add({ id: id(), name: '尺寸界线', type: 'path', x: left, y: top, width: Math.max(1, Math.abs(x-endX)),
      height: Math.max(1, Math.abs(y-endY)), d: `M ${x-left} ${y-top} L ${endX-left} ${endY-top}`,
      fill: { kind: 'none' }, stroke: { color, width: 1 } });
  }
  function label(text: string, cx: number, cy: number, size: number, rotation = 0, color = red, weight = 700, letterSpacing = 0, leading = 1.13) {
    const width = Math.max(...text.split('\n').map(s => s.length)) * size * 1.1;
    const height = text.split('\n').length * size * leading;
    add({ id: id(), name: text, type: 'text', x: cx-width/2, y: cy-height/2, width, height,
      text, fontSize: size, fontFamily: 'Arial, Microsoft YaHei, sans-serif', fontWeight: weight, align: 'center',
      lineHeight: leading, letterSpacing, rotation, color, wrap: false });
  }
  function art(file: string, name: string, x: number, y: number, width: number, height: number) {
    const src = 'data:image/png;base64,' + fs.readFileSync(new URL('./sign-art/' + file + '.png', import.meta.url)).toString('base64');
    doc.assets.push({ id: file, kind: 'image', src, mimeType: 'image/png', name });
    add({ id: id(), name, type: 'image', x, y, width, height, src, assetId: file, fit: 'fill' });
  }
  rect('左侧宣传立柱',132,131,116,551);
  rect('左框边',248,153,17,529);
  rect('下横梁',265,492,588,18);
  add({ id: id(), name: '弧顶及右支腿', type: 'path', x: 248, y: 153, width: 615, height: 529,
    d: 'M0 0 H543 C583 0 615 32 615 73 V529 H597 V73 C597 42 574 17 543 17 H0 Z', fill: {kind:'solid',color:blue} });
  for (const x of [421,679]) rect('竖向连接件',x,170,10,322);
  for (const y of [262,391]) rect('横向连接件',265,y,22,10);
  rect('内画框',286,192,538,279);
  rect('宣传画面底板',297,202,516,258,'#ffffff');
  art('banner','宣传主题与天空横幅',297,202,516,56);
  art('intro','我国家常见的传统毒品',318,259,83,178);
  art('knowledge','禁毒知识科普',402,259,96,178);
  art('synthetic','合成毒品',499,259,86,178);
  art('prevention','毒品定义与防范',588,259,100,178);
  art('warnings','新型毒品与危害',694,259,99,178);
  art('footer','署名与底部飘带',297,437,516,23);
  art('illustration','人物、盾牌与警示丝带',132,378,116,229);
  art('emblem','禁毒徽记',129,212,110,110);
  rect('竖排警示牌',824,256,21,151,red,10);
  label('警\n钟\n长\n鸣',835,331,16,0,'#ffffff',700,0,1.47);
  label('禁毒户外宣传牌：346X256cm（画面尺寸:240X120cm），2个',486,23,24,0,ink,400,1.8);
  line(119,72,119,131); line(863,72,863,217); line(119,93,431,93); line(557,93,863,93);
  label('346cm',492,89,26);
  line(15,131.5,142,131.5); line(15,681.5,336,681.5); line(49,132,49,345); line(49,473,49,682);
  label('256cm',50,410,26,-90);
  line(248,131,262,131); line(248,152,262,152); label('10cm',272,135,14,-90);
  line(311,510,311,556); line(311,623,311,681); label('80cm',312,591,19,-90);
  for (const [left,right,y,title] of [[132,248,702,'54.00 cm'],[845,863,706,'8.00 cm']] as const) {
    line(left,682,left,y,'#3099eb'); line(right,682,right,y,'#3099eb');
    if(right-left>80){line(left,y,left+20,y,'#3099eb');line(right-18,y,right,y,'#3099eb');}
    label(title,(left+right)/2,y+(right-left>80?0:8),14);
  }
  line(679,510,679,528,'#3099eb'); line(689,510,689,528,'#3099eb'); label('5.00 cm',684,533,11);
  label('4.01 cm',828,185,14,-44);
  line(798,471,890,471); line(798,492,890,492); line(798,471,798,492); line(890,471,890,492);
  label('10cm',916,481,18);
  line(840,272,878,281); label('9X70cm',914,291,19);
  line(841,369,905,379); label('1.5公分PVC字',970,385,18,0,ink);
  line(213,525,455,563); label('1.5公分UV',460,580,19,0,ink);
  return { id: signTemplateId, name: '禁毒户外宣传牌 · 立面标注图', category: '标识标牌', tags: ['禁毒','施工示意','户外'], w:1037, h:740, unit:'px' as const, doc };
}
