/**
 * 绘界 ARTVERSE · 标识的「唯一真相」
 *
 * 标记几何、渐变、字标度量都在这里定义；build.mjs（出资产）与 board.mjs（出预览画板）
 * 都从这里取，避免两处画出来的东西对不上。
 */
import fs from 'node:fs';
import path from 'node:path';
import { outlineText } from '../../server/lib/ttf.ts';

export const PALETTE = {
  violet: '#1264EF',
  violetLight: '#72CFFF',
  teal: '#173CA1',
  pink: '#E950F7',
  ink: '#0F1015',
  inkSoft: '#575A5F',
  muted: '#7B7F87',
  paper: '#FFFFFF',
  surface: '#F7F7F8',
  line: '#E3E3E3',
  dark: '#0B0C10',
  darkCard: '#14161C',
  darkLine: '#272B34',
};

export const TILE = { size: 64, r: 16 };

/** 白色 A 的字形参数（64 网格；已按视觉重心上移 0.75） */
export const GLYPH = {
  normal: { apex: [32, 14.8], left: [17.5, 49.3], right: [46.5, 49.3], w: 6.6, bar: 5.4, barY: 37.2, barFrom: 23.7, barTo: 40.3 },
  bold: { apex: [32, 13], left: [14.5, 51], right: [49.5, 51], w: 8, bar: 6.8, barY: 36, barFrom: 20.4, barTo: 43.6 },
};

export function gradDefs(id = 'g') {
  return `<linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="${PALETTE.violetLight}"/>
    <stop offset="0.55" stop-color="${PALETTE.violet}"/>
    <stop offset="1" stop-color="${PALETTE.teal}"/>
  </linearGradient>`;
}

/**
 * 供「描边」使用的渐变：objectBoundingBox 在水平线上会退化（bbox 高度为 0 → 不渲染），
 * 所以凡是给 stroke 上渐变的地方必须用 userSpaceOnUse + 64 网格坐标。
 */
export function gradDefsUser(id = 'g') {
  return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="8" y1="8" x2="56" y2="56">
    <stop offset="0" stop-color="${PALETTE.violetLight}"/>
    <stop offset="0.55" stop-color="${PALETTE.violet}"/>
    <stop offset="1" stop-color="${PALETTE.teal}"/>
  </linearGradient>`;
}

/** A 笔画（白色 / 或指定颜色） */
export function aPath(g = GLYPH.normal, color = '#fff') {
  const alpha = g === GLYPH.bold ? 1 : 0.84;
  return `<path d="M10 46 28 15 Q31 10 35 15 L52 45 37 38 31 26 20 46Z" fill="${color}"/>
    <path d="M18 50 40 34 54 42 32 53Z" fill="${color}" opacity="${alpha}"/>`;
}

/** A 笔画（黑色，用于遮罩抠空） */
export function aMask(g = GLYPH.normal) {
  return aPath(g, '#000');
}

/* ---------------------------------------------------------------- 字标 */

/**
 * 中文字标字体回退链。仓库里不带 CJK 字体（授权问题），只用系统字体出轮廓；
 * 若换到无等线的机器，会顺延到雅黑 / 黑体，观感略有差异但不至于构建失败。
 */
const CJK_FONTS = [
  'C:\\Windows\\Fonts\\Dengb.ttf',    // 等线 Bold（首选）
  'C:\\Windows\\Fonts\\msyhbd.ttc',   // 微软雅黑 Bold
  'C:\\Windows\\Fonts\\simhei.ttf',   // 黑体
];
const LATIN_FONT = path.resolve('brand/fonts/PlusJakartaSans-700-latin.ttf');

function resolveCjkFont() {
  for (const file of CJK_FONTS) {
    try {
      if (fs.statSync(file).isFile()) return file;
    } catch {
      /* 继续试下一个 */
    }
  }
  throw new Error('找不到可用的中文字体：请确认 C:\\Windows\\Fonts 下有 Dengb.ttf / msyhbd.ttc / simhei.ttf');
}

const cjkFile = resolveCjkFont();
const cjkName = path.basename(cjkFile);

export const TEXT = {
  cjk: outlineText({ file: cjkFile, text: '绘界', letterSpacing: 0.02 }),
  latin: outlineText({ file: LATIN_FONT, text: 'ARTVERSE', letterSpacing: 0.16 }),
  cjkFontName: cjkName === 'Dengb.ttf' ? 'DengXian Bold（等线 Bold，系统字体）' : `${cjkName}（系统字体）`,
  latinFontName: 'Plus Jakarta Sans 700（项目自托管）',
};

export const CJK_H = 0.88;
export const LAT_CAP = 0.73;

/** 横向锁定几何：以标记边长为 100 的相对单位 */
export const H_GEOM = { M: 100, gap: 30, cjk: 68, cjkBaseline: 66, latin: 21, latinBaseline: 92, pad: 18 };
/** 竖排锁定几何 */
export const V_GEOM = { M: 96, gap: 26, cjk: 54, latin: 17, pad: 18 };

/** 一个标记（可缩放），返回 `<g>` 内容，坐标系 0..mSize */
export function markGroup(mSize, { gradientId = 'g', glyph = GLYPH.normal, radius = TILE.r } = {}) {
  return `<g transform="scale(${mSize / TILE.size})">
    <rect width="64" height="64" rx="${radius}" fill="url(#${gradientId})"/>
    ${aPath(glyph)}
  </g>`;
}

/**
 * 横向锁定（含透明留白 pad），返回 SVG 片段，外框见 horizontalSize。
 * @param {{dark?:boolean, M?:number, pad?:number}} o
 */
export function horizontalLockup(x, y, { dark = false, M = 100, pad = H_GEOM.pad } = {}) {
  const k = M / 100;
  const textColor = dark ? '#FFFFFF' : PALETTE.ink;
  const subColor = dark ? '#C4A2FF' : PALETTE.violet;
  const tx = x + pad * k + M + H_GEOM.gap * k;
  const oy = y + pad * k;
  return `<g>
    <g transform="translate(${x + pad * k},${oy})">${markGroup(M)}</g>
    <g transform="translate(${tx},${oy + H_GEOM.cjkBaseline * k}) scale(${H_GEOM.cjk * k})"><path d="${TEXT.cjk.d}" fill="${textColor}"/></g>
    <g transform="translate(${tx},${oy + H_GEOM.latinBaseline * k}) scale(${H_GEOM.latin * k})"><path d="${TEXT.latin.d}" fill="${subColor}"/></g>
  </g>`;
}

export function horizontalSize(M = 100) {
  const k = M / 100;
  const w = (H_GEOM.pad * 2 + 100 + H_GEOM.gap + Math.max(TEXT.cjk.advance * H_GEOM.cjk, TEXT.latin.advance * H_GEOM.latin)) * k;
  const h = (H_GEOM.pad * 2 + 100) * k;
  return { w, h };
}

export function verticalLockup(x, y, { dark = false, M = 96, pad = V_GEOM.pad } = {}) {
  const k = M / 96;
  const textColor = dark ? '#FFFFFF' : PALETTE.ink;
  const subColor = dark ? '#C4A2FF' : PALETTE.violet;
  const cjkAdv = TEXT.cjk.advance * V_GEOM.cjk * k;
  const latAdv = TEXT.latin.advance * V_GEOM.latin * k;
  const textW = Math.max(cjkAdv, latAdv);
  const boxW = Math.max(M, textW) + pad * 2 * k;
  const cx = x + boxW / 2;
  const cjkBase = y + pad * k + M + V_GEOM.gap * k + CJK_H * V_GEOM.cjk * k;
  return `<g>
    <g transform="translate(${cx - M / 2},${y + pad * k})">${markGroup(M)}</g>
    <g transform="translate(${cx - cjkAdv / 2},${cjkBase}) scale(${V_GEOM.cjk * k})"><path d="${TEXT.cjk.d}" fill="${textColor}"/></g>
    <g transform="translate(${cx - latAdv / 2},${cjkBase + 10 * k + LAT_CAP * V_GEOM.latin * k}) scale(${V_GEOM.latin * k})"><path d="${TEXT.latin.d}" fill="${subColor}"/></g>
  </g>`;
}

export function verticalSize(M = 96) {
  const k = M / 96;
  const textW = Math.max(TEXT.cjk.advance * V_GEOM.cjk, TEXT.latin.advance * V_GEOM.latin) * k;
  const w = Math.max(M, textW) + V_GEOM.pad * 2 * k;
  const h = (V_GEOM.pad * 2 + 96 + V_GEOM.gap + CJK_H * V_GEOM.cjk + 10 + LAT_CAP * V_GEOM.latin) * k;
  return { w, h };
}
