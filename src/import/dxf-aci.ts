/**
 * AutoCAD ACI（1~255）标准色板映射 & DXF/DWG 文件头与中文编码（UTF-8 / GB18030）探测工具。
 */

const ACI_BASE: Record<number, string> = {
  1: '#ef4444', // 红
  2: '#eab308', // 黄
  3: '#22c55e', // 绿
  4: '#06b6d4', // 青
  5: '#2563eb', // 蓝
  6: '#ec008c', // 洋红（常用于刀线）
  7: '#0f172a', // 默认前景色（浅底画板自适应深墨色）
  8: '#64748b', // 深灰
  9: '#94a3b8', // 浅灰
  10: '#dc2626',
  11: '#f87171',
  12: '#b91c1c',
  20: '#ea580c',
  30: '#f97316',
  40: '#f59e0b',
  50: '#eab308',
  60: '#84cc16',
  70: '#65a30d',
  80: '#22c55e',
  90: '#16a34a',
  100: '#10b981',
  110: '#14b8a6',
  120: '#06b6d4',
  130: '#0ea5e9',
  140: '#0284c7',
  150: '#2563eb',
  160: '#3b82f6',
  170: '#4f46e5',
  180: '#6366f1',
  190: '#7c3aed',
  200: '#9333ea',
  210: '#a855f7',
  220: '#c026d3',
  230: '#db2777',
  240: '#e11d48',
  250: '#1e293b',
  251: '#334155',
  252: '#475569',
  253: '#64748b',
  254: '#94a3b8',
  255: '#cbd5e1',
};

function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const hex = (v: number) =>
    Math.max(0, Math.min(255, Math.round((v + m) * 255)))
      .toString(16)
      .padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/** 将 AutoCAD ACI 颜色索引（1~255）映射为可读十六进制颜色 */
export function aciToHex(aci: number | undefined, fallback = '#0f172a'): string {
  if (aci === undefined || !Number.isFinite(aci)) return fallback;
  const idx = Math.abs(Math.round(aci));
  if (idx === 0 || idx === 256) return fallback;
  if (ACI_BASE[idx]) return ACI_BASE[idx];
  if (idx >= 10 && idx <= 249) {
    const hueBand = Math.floor((idx - 10) / 10); // 0..23
    const tone = (idx - 10) % 10; // 0..9
    const h = (hueBand / 24) * 360;
    const isLight = tone % 2 === 1;
    const sat = isLight ? 0.55 : 0.82;
    const lightLevels = [0.5, 0.72, 0.42, 0.62, 0.34, 0.54, 0.26, 0.45, 0.18, 0.36];
    return hslToHex(h, sat, lightLevels[tone] ?? 0.45);
  }
  return fallback;
}

/** 将 DXF TrueColor（组码 420，24 位 RGB 整数）转为 #rrggbb */
export function trueColorToHex(val: number): string {
  const n = Math.max(0, Math.min(0xffffff, Math.round(val)));
  return '#' + n.toString(16).padStart(6, '0');
}

export interface DecodedCadFile {
  text: string;
  encoding: 'utf-8' | 'gb18030';
  isDwg: boolean;
  isBinaryDxf: boolean;
}

/** 探测文件头并按 UTF-8 → GB18030 自动解码 ASCII DXF（兼容国内 AutoCAD / 中望 / 浩辰中文标注） */
export function decodeDxfBytes(bytes: Uint8Array): DecodedCadFile {
  const headAscii = Array.from(bytes.subarray(0, 24), (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');

  // 二进制 DWG 魔数：AC1006 ~ AC1032 等且紧随二进制零字节
  if (/^AC10\d{2}/.test(headAscii) && bytes.subarray(6, 20).some((b) => b === 0)) {
    return { text: '', encoding: 'utf-8', isDwg: true, isBinaryDxf: false };
  }

  // 二进制 DXF 魔数："AutoCAD Binary DXF"
  if (headAscii.startsWith('AutoCAD Binary DXF')) {
    return { text: '', encoding: 'utf-8', isDwg: false, isBinaryDxf: true };
  }

  // 1. 优先严格 UTF-8 解码
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { text: text.replace(/^\uFEFF/, ''), encoding: 'utf-8', isDwg: false, isBinaryDxf: false };
  } catch {
    // 2. 回退 GB18030（兼容 GBK / GB2312 中文 CAD 图纸）
    try {
      const text = new TextDecoder('gb18030').decode(bytes);
      return { text, encoding: 'gb18030', isDwg: false, isBinaryDxf: false };
    } catch {
      const text = new TextDecoder('utf-8').decode(bytes);
      return { text: text.replace(/^\uFEFF/, ''), encoding: 'utf-8', isDwg: false, isBinaryDxf: false };
    }
  }
}
