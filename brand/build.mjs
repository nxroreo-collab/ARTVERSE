/**
 * 绘界 ARTVERSE · 品牌标识构建脚本
 *
 * 生成全部 SVG 资产到 brand/svg/，再由 brand/tools/render.py 栅格化成 PNG。
 *   node brand/build.mjs && npm run brand:png
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  PALETTE, TILE, GLYPH, gradDefs, gradDefsUser, aPath, aMask, markGroup,
  horizontalLockup, horizontalSize, verticalLockup, verticalSize,
} from './lib/identity.mjs';

const SVG_DIR = path.resolve('brand/svg');
fs.mkdirSync(SVG_DIR, { recursive: true });

const doc = (w, h, inner, defs = '', vb = null) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(w)}" height="${Math.round(h)}" viewBox="${vb ?? `0 0 ${Math.round(w)} ${Math.round(h)}`}">
${defs ? `<defs>${defs}</defs>` : ''}
${inner}
</svg>
`;

const files = {};

/* -------- 标记 -------- */

/* 主标记：512px 画布，64 网格等比放大 */
files['artverse-mark.svg'] = doc(512, 512, markGroup(64), gradDefs('g'), '0 0 64 64');

/* 小尺寸标记：A 加粗、圆角略收（32px 以下用） */
files['artverse-mark-small.svg'] = doc(64, 64,
  `<rect width="64" height="64" rx="14" fill="url(#g)"/>${aPath(GLYPH.bold)}`, gradDefs('g'));

/* 单色标记：整块跟随 currentColor，A 被抠空（印刷 / 单色场景） */
files['artverse-mark-mono.svg'] = doc(512, 512,
  `<rect width="64" height="64" rx="16" fill="currentColor" mask="url(#m)"/>`,
  `<mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64">
    <rect width="64" height="64" fill="#fff"/>${aMask(GLYPH.normal)}
  </mask>`, '0 0 64 64');

/* 无底色标记：只留渐变 A（白/浅色载体上使用；viewBox 沿用 64 网格） */
files['artverse-mark-flat.svg'] = doc(256, 256, aPath(GLYPH.normal, 'url(#gu)'), gradDefsUser('gu'), '0 0 64 64');

/* favicon / PWA 图标（16–32px 光学版本） */
files['artverse-favicon.svg'] = doc(32, 32,
  `<g transform="scale(0.5)"><rect width="64" height="64" rx="13" fill="url(#g)"/>${aPath(GLYPH.bold)}</g>`,
  gradDefs('g'));

/* 应用图标：满版方形，留给iOS/Android自行切角；A 内缩 18% 作为安全边距 */
files['artverse-app-icon.svg'] = doc(512, 512,
  `<rect width="64" height="64" fill="url(#g)"/><g transform="translate(5.8,5.8) scale(0.82)">${aPath(GLYPH.bold)}</g>`,
  gradDefs('g'), '0 0 64 64');

/* -------- 锁定组合 -------- */

for (const [name, dark] of [['artverse-logo-h.svg', false], ['artverse-logo-h-dark.svg', true]]) {
  const { w, h } = horizontalSize(100);
  files[name] = doc(w, h, horizontalLockup(0, 0, { dark, M: 100 }), gradDefs('g'));
}
for (const [name, dark] of [['artverse-logo-v.svg', false], ['artverse-logo-v-dark.svg', true]]) {
  const { w, h } = verticalSize(96);
  files[name] = doc(w, h, verticalLockup(0, 0, { dark, M: 96 }), gradDefs('g'));
}

/* -------- 落地 -------- */
for (const [name, content] of Object.entries(files)) {
  fs.writeFileSync(path.join(SVG_DIR, name), content, 'utf8');
}
console.log(`生成 ${Object.keys(files).length} 个 SVG：`);
for (const [name, content] of Object.entries(files)) {
  const dim = content.match(/width="(\d+)" height="(\d+)"/);
  console.log(`  svg/${name}  ${dim ? dim[1] + '×' + dim[2] : ''}  ${(content.length / 1024).toFixed(1)}KB`);
}
