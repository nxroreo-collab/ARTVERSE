/**
 * 绘界 ARTVERSE · 品牌画板（brand/board.svg → brand/preview.png）
 *   node brand/board.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  PALETTE, GLYPH, gradDefs, gradDefsUser, aPath, aMask, markGroup, TEXT,
  horizontalLockup, horizontalSize, verticalLockup, verticalSize,
} from './lib/identity.mjs';

const W = 1600, PAD = 80;
const FONT = `font-family="Segoe UI, Microsoft YaHei, sans-serif"`;

const t = (x, y, str, { size = 13, fill = PALETTE.ink, weight = 400, track = 0, anchor = 'start', opacity = 1 } = {}) =>
  `<text x="${x}" y="${y}" ${FONT} font-size="${size}" font-weight="${weight}" fill="${fill}"${track ? ` letter-spacing="${track}"` : ''}${anchor !== 'start' ? ` text-anchor="${anchor}"` : ''}${opacity !== 1 ? ` opacity="${opacity}"` : ''}>${str}</text>`;

const card = (x, y, w, h, { fill = '#fff', r = 20, stroke = PALETTE.line } = {}) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}"/>`;

let g = '';

/* ---------------- 页头 ---------------- */
g += t(PAD, 58, 'BRAND IDENTITY', { size: 11, fill: PALETTE.muted, weight: 600, track: 2.4 });
g += t(PAD, 104, '绘界 ARTVERSE · 标识与使用规范', { size: 30, weight: 700 });
g += t(W - PAD, 58, 'v1.0 / 2026-12', { size: 12, fill: PALETTE.muted, anchor: 'end' });
g += t(W - PAD, 82, 'brand/svg · brand/tools', { size: 12, fill: PALETTE.muted, anchor: 'end' });

/* ---------------- 1 · 主标识 ---------------- */
const heroY = 140, heroH = 320;
g += card(PAD, heroY, W - PAD * 2, heroH, { r: 24 });
{
  const M = 132;
  const { w, h } = horizontalSize(M);
  g += horizontalLockup(PAD + (W - PAD * 2 - w) / 2, heroY + (heroH - h) / 2, { M });
}

/* ---------------- 2 · 四个形态 ---------------- */
const rowY = 500, rowH = 246, gap = 24;
const cw = (W - PAD * 2 - gap * 3) / 4;

const variants = [
  {
    label: '主标记', note: '蓝色渐变与折叠 A',
    draw: (x, y) => `<g transform="translate(${x},${y})">${markGroup(112)}</g>`,
  },
  {
    label: '深色底', note: '用于深色界面 / 深底物料',
    draw: (x, y) => `<g transform="translate(${x},${y})">${markGroup(112)}</g>`,
    dark: true,
  },
  {
    label: '单色', note: '跟随 currentColor，A 镂空',
    draw: (x, y) => `<g transform="translate(${x},${y}) scale(${112 / 64})">
      <rect width="64" height="64" rx="16" fill="${PALETTE.ink}" mask="url(#boardMonoMaskInk)"/></g>`,
  },
  {
    label: '无底色 A', note: '单色印刷 / 水印 / 角标',
    draw: (x, y) => `<g transform="translate(${x},${y}) scale(${112 / 64})">${aPath(GLYPH.normal, 'url(#gu)')}</g>`,
  },
];

variants.forEach((v, i) => {
  const x = PAD + i * (cw + gap);
  g += card(x, rowY, cw, rowH, { fill: v.dark ? PALETTE.darkCard : '#fff', stroke: v.dark ? PALETTE.darkLine : PALETTE.line });
  g += v.draw(x + cw / 2 - 56, rowY + 42);
  g += t(x + 26, rowY + rowH - 46, v.label, { size: 15, weight: 600, fill: v.dark ? '#fff' : PALETTE.ink });
  g += t(x + 26, rowY + rowH - 24, v.note, { size: 11.5, fill: v.dark ? '#8D939E' : PALETTE.muted });
});

/* ---------------- 3 · 尺寸阶梯 ---------------- */
const szY = 780, szH = 240;
g += card(PAD, szY, W - PAD * 2, szH, { r: 24 });
g += t(PAD + 26, szY + 38, '尺寸阶梯', { size: 15, weight: 600 });
g += t(PAD + 122, szY + 38, '16px 起仍可辨识；16–32px 使用加粗版（favicon）', { size: 11.5, fill: PALETTE.muted });
{
  const sizes = [112, 80, 56, 40, 32, 24, 16];
  let x = PAD + 40;
  const base = szY + 180;
  for (const s of sizes) {
    g += `<g transform="translate(${x},${base - s})">${markGroup(s, { glyph: s <= 32 ? GLYPH.bold : GLYPH.normal, radius: s <= 32 ? 14 : 16 })}</g>`;
    g += t(x + s / 2, base + 24, `${s}px`, { size: 11, fill: PALETTE.muted, anchor: 'middle' });
    x += s + (s >= 56 ? 56 : s >= 32 ? 40 : 32);
  }
}

/* ---------------- 4 · 色彩 & 字体 ---------------- */
const cy = 1012, chH = 262;
const halfW = (W - PAD * 2 - gap) / 2;
g += card(PAD, cy, halfW, chH, { r: 24 });
g += card(PAD + halfW + gap, cy, halfW, chH, { r: 24 });

/* 色彩 */
g += t(PAD + 26, cy + 40, '色彩', { size: 15, weight: 600 });
const swatches = [
  ['品牌紫', PALETTE.violet],
  ['紫（浅）', PALETTE.violetLight],
  ['青', PALETTE.teal],
  ['墨', PALETTE.ink],
];
swatches.forEach(([name, hex], i) => {
  const x = PAD + 26 + i * 116;
  g += `<rect x="${x}" y="${cy + 62}" width="100" height="70" rx="12" fill="${hex}"/>`;
  g += t(x, cy + 152, name, { size: 11.5, fill: PALETTE.inkSoft });
  g += t(x, cy + 170, hex, { size: 11, fill: PALETTE.muted });
});
g += `<rect x="${PAD + 26}" y="${cy + 192}" width="${halfW - 52}" height="34" rx="17" fill="url(#g)"/>`;
g += t(PAD + 26, cy + 246, '主渐变 135°：#72CFFF → #1264EF → #173CA1', { size: 11, fill: PALETTE.muted });

/* 字体 */
g += t(PAD + halfW + gap + 26, cy + 40, '字标', { size: 15, weight: 600 });
{
  const bx = PAD + halfW + gap + 26;
  g += `<g transform="translate(${bx},${cy + 118}) scale(46)"><path d="${TEXT.cjk.d}" fill="${PALETTE.ink}"/></g>`;
  g += t(bx + 112, cy + 118 - 26, '绘界', { size: 11, fill: PALETTE.muted });
  g += t(bx + 112, cy + 118 - 8, TEXT.cjkFontName, { size: 10.5, fill: PALETTE.muted });
  g += `<g transform="translate(${bx},${cy + 152}) scale(17)"><path d="${TEXT.latin.d}" fill="${PALETTE.violet}"/></g>`;
  g += t(bx + 118, cy + 152, 'ARTVERSE · ' + TEXT.latinFontName + ' · 字距 0.16em', { size: 10.5, fill: PALETTE.muted });
  g += t(bx, cy + 200, '字标已转曲（path），不依赖本机字体；改字需重跑 brand/build.mjs。', { size: 11, fill: PALETTE.muted });
  g += t(bx, cy + 222, '使用标记时，标记高度 ≈ 中文字标的 1.4 倍，间距 ≈ 标记的 0.3 倍。', { size: 11, fill: PALETTE.muted });
}

/* ---------------- 5 · 应用示意 ---------------- */
const ay = 1304, aH = 470;
g += card(PAD, ay, W - PAD * 2, aH, { r: 24 });
g += t(PAD + 26, ay + 40, '应用示意', { size: 15, weight: 600 });

/* 侧边栏（36px 标记 + 品牌名） */
{
  const sx = PAD + 40, sy = ay + 74, sw = 300, sh = 352;
  g += `<rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" rx="16" fill="${PALETTE.paper}" stroke="${PALETTE.line}"/>`;
  g += `<g transform="translate(${sx + 20},${sy + 22})">${markGroup(36)}</g>`;
  g += t(sx + 68, sy + 38, '绘界 ARTVERSE', { size: 13.5, weight: 700 });
  g += t(sx + 68, sy + 54, 'LOCAL EDITION', { size: 8.5, fill: PALETTE.muted, track: 1.2 });
  const navGroups = [
    { title: '创作', items: ['工作台', '项目管理', '模板库', '素材库'] },
    { title: '系统', items: ['设置'] },
  ];
  let ny = sy + 88;
  for (const grp of navGroups) {
    g += t(sx + 20, ny, grp.title, { size: 10, fill: PALETTE.muted, track: 0.6 });
    ny += 14;
    for (const n of grp.items) {
      const active = n === '工作台';
      g += `<rect x="${sx + 14}" y="${ny}" width="${sw - 28}" height="30" rx="8" fill="${active ? PALETTE.surface : 'none'}"/>`;
      g += `<rect x="${sx + 26}" y="${ny + 10}" width="10" height="10" rx="3" fill="${active ? PALETTE.violet : '#C9CBD2'}"/>`;
      g += t(sx + 46, ny + 20, n, { size: 12, fill: active ? PALETTE.ink : PALETTE.inkSoft, weight: active ? 600 : 400 });
      ny += 34;
    }
    ny += 10;
  }
  g += `<line x1="${sx + 16}" y1="${sy + sh - 66}" x2="${sx + sw - 16}" y2="${sy + sh - 66}" stroke="${PALETTE.line}"/>`;
  g += t(sx + 20, sy + sh - 42, '本地单人版 v0.7', { size: 10.5, fill: PALETTE.muted });
  g += t(sx + 20, sy + sh - 26, '数据保存在本机 data/', { size: 10.5, fill: PALETTE.muted });
}

/* 浏览器标签页 + 深色顶栏 */
{
  const bx = PAD + 420, by = ay + 74, bw = 560;
  /* 浏览器窗口 */
  g += `<rect x="${bx}" y="${by}" width="${bw}" height="46" rx="12" fill="${PALETTE.surface}" stroke="${PALETTE.line}"/>`;
  g += `<rect x="${bx + 16}" y="${by + 10}" width="236" height="26" rx="8" fill="#fff" stroke="${PALETTE.line}"/>`;
  g += `<g transform="translate(${bx + 24},${by + 14})"><g transform="scale(0.28)"><rect width="64" height="64" rx="13" fill="url(#g)"/>${aPath(GLYPH.bold)}</g></g>`;
  g += t(bx + 50, by + 27, '绘界 ARTVERSE · 本地设计工具', { size: 11, fill: PALETTE.inkSoft });
  g += t(bx + bw - 16, by + 27, '×', { size: 14, fill: PALETTE.muted, anchor: 'end' });

  /* 深色编辑器顶栏 */
  g += `<rect x="${bx}" y="${by + 70}" width="${bw}" height="280" rx="16" fill="${PALETTE.dark}"/>`;
  g += `<rect x="${bx}" y="${by + 70}" width="${bw}" height="52" rx="16" fill="${PALETTE.darkCard}"/>`;
  g += `<rect x="${bx}" y="${by + 106}" width="${bw}" height="16" fill="${PALETTE.darkCard}"/>`;
  g += `<g transform="translate(${bx + 20},${by + 84})">${markGroup(24)}</g>`;
  g += t(bx + 54, by + 101, '绘界 ARTVERSE', { size: 12, weight: 600, fill: '#fff' });
  g += t(bx + bw - 20, by + 101, '导出 · 分享 · 设置', { size: 11, fill: '#8D939E', anchor: 'end' });
  /* 画布 */
  g += `<rect x="${bx + 24}" y="${by + 142}" width="${bw - 48}" height="${190}" rx="10" fill="#101218"/>`;
  g += `<rect x="${bx + 56}" y="${by + 158}" width="${bw - 112}" height="140" rx="6" fill="#1A1D24" stroke="${PALETTE.violet}" stroke-dasharray="4 4" stroke-opacity=".5"/>`;
  g += t(bx + bw / 2, by + 232, '画布', { size: 12, fill: '#5C6270', anchor: 'middle' });
}

/* ---------------- 页脚 ---------------- */
const fy = ay + aH + 44;
g += t(PAD, fy, '所有资产由 brand/build.mjs 生成；改色 / 改字距请改 brand/lib/identity.mjs 后重跑。', { size: 11.5, fill: PALETTE.muted });
g += t(W - PAD, fy, '© 2026 绘界 ARTVERSE', { size: 11.5, fill: PALETTE.muted, anchor: 'end' });

const H = fy + 40;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>${gradDefs('g')}${gradDefsUser('gu')}
    <mask id="boardMonoMaskInk" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64">
      <rect width="64" height="64" fill="#fff"/>${aMask(GLYPH.normal)}
    </mask>
  </defs>
  <rect width="${W}" height="${H}" fill="${PALETTE.surface}"/>
  ${g}
</svg>
`;

fs.writeFileSync(path.resolve('brand/board.svg'), svg, 'utf8');
console.log('board.svg', W + '×' + H);
