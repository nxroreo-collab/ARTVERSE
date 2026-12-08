/**
 * 纯 TypeScript 的 TrueType / OpenType(sfnt) 解析器 —— 不引入任何第三方依赖。
 *
 * 为什么在 Node 侧做：浏览器拿不到系统字体轮廓（没有 FontFace 的 glyf 访问能力），
 * 本地 Node 服务可以读本机字体文件，解析 glyf 轮廓并转成 SVG path。
 *
 * 支持范围：
 * - sfnt 单字体（0x00010000 / 'true' / 'OTTO'）与 TTC 集合（'ttcf'，支持枚举并读取指定 index 字面）
 * - 表：head / maxp / cmap(format 4 + format 12) / loca / glyf / CFF  / hmtx / hhea / name / kern / GPOS
 * - 简单字形（endPtsOfContours + flags + x/y 增量）、复合字形（递归上限 8）与 CFF/OTF 轮廓
 * - 二次贝塞尔曲线按公式转三次：C1 = P0 + 2/3(Q-P0)，C2 = P2 + 2/3(Q-P2)
 * - Y 轴翻转：字体坐标 y 向上，SVG y 向下，输出 y = -y
 * - 字距：支持读取 kern 与 GPOS PairPos（Format 1/2）表计算字距调整
 *
 * 已知限制（如实说明，不掩饰）：
 * - 复合字形的「点匹配」参数（ARGS_ARE_XY_VALUES 未置位）不支持，按无偏移处理（Windows 中文字体基本不走这条）
 * - 不读 hdmx/vmtx 等可选表；不做 hinting、不做子像素定位
 * - em 单位输出，保留 4 位小数（1 em = 1 单位长度；乘 fontSize 即文档单位）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCffTable, renderCffGlyph, type CffFontData } from './cff.ts';
import { parseKerningTables, type KerningTable } from './kerning.ts';

function hasFontFiles(dir: string): boolean {
  try {
    return fs.readdirSync(dir).some((name) => /\.(ttf|ttc|otf)$/i.test(name) && !name.startsWith('.'));
  } catch {
    return false;
  }
}

function detectDefaultFontDir(): string {
  const envDir = process.env.ARTVERSE_FONT_DIR?.trim();
  if (envDir) return envDir;
  if (process.platform === 'win32') return 'C:\\Windows\\Fonts';

  const here = path.dirname(fileURLToPath(import.meta.url));
  const bundledFallback = path.resolve(here, '..', '..', 'brand', 'fonts');
  const candidates =
    process.platform === 'darwin'
      ? ['/Library/Fonts', '/System/Library/Fonts/Supplemental', '/System/Library/Fonts', bundledFallback]
      : [
          '/usr/share/fonts/truetype/dejavu',
          '/usr/share/fonts/truetype/liberation',
          '/usr/share/fonts/truetype/noto',
          '/usr/share/fonts/truetype',
          '/usr/share/fonts',
          bundledFallback,
        ];
  for (const dir of candidates) {
    if (hasFontFiles(dir)) return dir;
  }
  return bundledFallback;
}

export const FONT_DIR = detectDefaultFontDir();

export interface FontInfo {
  file: string;
  name: string;
  /** TTC 字体集合内的字面索引（单字体恒为 0） */
  faceIndex: number;
  format: 'ttf' | 'ttc' | 'otf';
  unitsPerEm: number;
  numGlyphs: number;
  /** 是否包含 kern 或 GPOS 字距调整表 */
  hasKerning: boolean;
}

export interface OutlineTextOptions {
  file: string;
  text: string;
  /** TTC 集合字面索引（默认 0） */
  faceIndex?: number;
  /** 每个字符之后额外增加的字距，单位 em（前端按 letterSpacing / fontSize 换算） */
  letterSpacing?: number;
  /** 行高，单位 em（默认 1.2；前端传 TextNode.lineHeight） */
  lineHeight?: number;
  /** 是否启用字体内置 kern/GPOS 字距调整（默认 true） */
  kerning?: boolean;
}

export interface OutlineResult {
  /** 单位 em 的 path，y 向下，基线在 y=0 */
  d: string;
  /** 总宽度（em），多行取最长行 */
  advance: number;
  lines: number;
  /** 字体 cmap 里没有的字符（去重，按出现顺序） */
  missing: string[];
  /** 本次排布是否命中了至少一次字距调整 */
  kerningApplied?: boolean;
}

export interface FontCoverageResult {
  file: string;
  faceIndex: number;
  fontName: string;
  format: 'ttf' | 'ttc' | 'otf';
  hasKerning: boolean;
  totalUnique: number;
  supported: number;
  missing: string[];
}

/* ------------------------------------------------------------------ 内部类型 */

interface Point {
  x: number;
  y: number;
  on: boolean;
}

interface TableRec {
  tag: string;
  offset: number;
  length: number;
}

interface ParsedFont {
  file: string;
  faceIndex: number;
  format: 'ttf' | 'ttc' | 'otf';
  outlineKind: 'glyf' | 'cff';
  name: string;
  unitsPerEm: number;
  numGlyphs: number;
  indexToLocFormat: number;
  cmap: Map<number, number>;
  /** TrueType glyf 偏移（CFF 字体为空数组） */
  loca: number[];
  glyfOffset: number;
  glyfLength: number;
  /** OpenType CFF 轮廓数据（TrueType 字体为 null） */
  cff: CffFontData | null;
  /** 每个字形的 advanceWidth（字体单位） */
  advances: number[];
  /** kern / GPOS 字距调整表 */
  kerning: KerningTable;
  buffer: Buffer;
}

/* ------------------------------------------------------------------ 基础读取 */

function tagAt(buf: Buffer, offset: number): string {
  return String.fromCharCode(buf[offset], buf[offset + 1], buf[offset + 2], buf[offset + 3]);
}

function u16(buf: Buffer, offset: number): number {
  return buf.readUInt16BE(offset);
}

function i16(buf: Buffer, offset: number): number {
  return buf.readInt16BE(offset);
}

function u32(buf: Buffer, offset: number): number {
  return buf.readUInt32BE(offset);
}

/** 读文件的一段（不整个读入，用于 listSystemFonts 快速取字体名） */
function readAt(fd: number, offset: number, length: number): Buffer {
  if (length <= 0) return Buffer.alloc(0);
  const buf = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    let n: number;
    try {
      n = fs.readSync(fd, buf, read, length - read, offset + read);
    } catch {
      break;
    }
    if (n <= 0) break;
    read += n;
  }
  return read === length ? buf : buf.subarray(0, read);
}

function decodeUtf16be(buf: Buffer, start: number, length: number): string {
  let out = '';
  const end = Math.min(start + length, buf.length);
  for (let i = start; i + 1 < end; i += 2) out += String.fromCharCode(buf.readUInt16BE(i));
  return out;
}

/* ------------------------------------------------------------------ sfnt / 表目录 */

/** 返回字体在文件中的起始偏移（TTC 取第 index 个） */
function sfntOffset(buf: Buffer, index: number): number {
  if (buf.length < 12) throw new Error('文件太小，不是有效的字体文件');
  const tag = u32(buf, 0);
  if (tag === 0x74746366) {
    // 'ttcf'
    const numFonts = u32(buf, 8);
    if (numFonts === 0 || numFonts > 4096) throw new Error('TTC 字体集合数量异常');
    if (index < 0 || index >= numFonts) throw new Error(`TTC 索引越界（集合内共 ${numFonts} 个字体）`);
    if (12 + index * 4 + 4 > buf.length) throw new Error('TTC 索引表越界');
    return u32(buf, 12 + index * 4);
  }
  if (tag === 0x00010000 || tag === 0x74727565 || tag === 0x4f54544f) return 0; // TrueType / 'true' / CFF 'OTTO'
  throw new Error('不是可识别的 TrueType / OpenType 字体（sfnt 头不匹配）');
}

function readTables(buf: Buffer, base: number): Map<string, TableRec> {
  if (base < 0 || base + 12 > buf.length) throw new Error('字体表目录越界');
  const numTables = u16(buf, base + 4);
  if (numTables === 0 || numTables > 4096) throw new Error(`字体表数量异常（${numTables}）`);
  const tables = new Map<string, TableRec>();
  for (let i = 0; i < numTables; i++) {
    const rec = base + 12 + i * 16;
    if (rec + 16 > buf.length) throw new Error('字体表目录越界');
    const tag = tagAt(buf, rec);
    const offset = u32(buf, rec + 8);
    let length = u32(buf, rec + 12);
    if (offset >= buf.length) continue;
    // 少量字体的表长度会带 4 字节对齐填充，允许轻微越界但截断到文件内
    if (offset + length > buf.length) length = buf.length - offset;
    tables.set(tag, { tag, offset, length });
  }
  return tables;
}

function requireTable(tables: Map<string, TableRec>, tag: string): TableRec {
  const rec = tables.get(tag);
  if (!rec) throw new Error(`缺少必需的表 ${tag}`);
  return rec;
}

/* ------------------------------------------------------------------ cmap */

function parseCmap4(buf: Buffer, sub: number, numGlyphs: number, out: Map<number, number>): void {
  if (sub + 14 > buf.length) return;
  const length = u16(buf, sub + 2);
  const end = length >= 16 ? Math.min(sub + length, buf.length) : buf.length;
  const segCount = u16(buf, sub + 6) / 2;
  if (!Number.isInteger(segCount) || segCount <= 0 || segCount > 8192) return;
  const endCodes = sub + 14;
  const startCodes = endCodes + segCount * 2 + 2;
  const idDeltas = startCodes + segCount * 2;
  const idRangeOffsets = idDeltas + segCount * 2;
  if (idRangeOffsets + segCount * 2 > end) return;
  let mapped = 0;
  for (let i = 0; i < segCount; i++) {
    const endCode = u16(buf, endCodes + i * 2);
    const startCode = u16(buf, startCodes + i * 2);
    const delta = i16(buf, idDeltas + i * 2);
    const rangeOffset = u16(buf, idRangeOffsets + i * 2);
    if (endCode < startCode) continue;
    for (let code = startCode; code <= endCode; code++) {
      if (code === 0xffff) continue; // 格式 4 的终止段
      if (++mapped > 0x110000) return;
      let gid: number;
      if (rangeOffset === 0) {
        gid = (code + delta) & 0xffff;
      } else {
        const addr = idRangeOffsets + i * 2 + rangeOffset + (code - startCode) * 2;
        if (addr + 2 > end) continue;
        gid = u16(buf, addr);
        if (gid !== 0) gid = (gid + delta) & 0xffff;
      }
      if (gid > 0 && gid < numGlyphs) out.set(code, gid);
    }
  }
}

function parseCmap12(buf: Buffer, sub: number, numGlyphs: number, out: Map<number, number>): void {
  if (sub + 16 > buf.length) return;
  const length = u32(buf, sub + 4);
  const end = length >= 16 ? Math.min(sub + length, buf.length) : buf.length;
  const nGroups = u32(buf, sub + 12);
  if (nGroups === 0 || nGroups > 200000) return;
  let mapped = 0;
  for (let g = 0; g < nGroups; g++) {
    const p = sub + 16 + g * 12;
    if (p + 12 > end) return;
    const startChar = u32(buf, p);
    const endChar = u32(buf, p + 4);
    const startGlyph = u32(buf, p + 8);
    if (endChar < startChar || endChar > 0x10ffff) continue;
    for (let code = startChar; code <= endChar; code++) {
      if (++mapped > 0x110000) return;
      const gid = startGlyph + (code - startChar);
      if (gid > 0 && gid < numGlyphs) out.set(code, gid);
    }
  }
}

function parseCmap(buf: Buffer, rec: TableRec, numGlyphs: number): Map<number, number> {
  const base = rec.offset;
  if (base + 4 > buf.length) throw new Error('cmap 表越界');
  const count = u16(buf, base + 2);
  if (count === 0 || count > 4096) throw new Error(`cmap 子表数量异常（${count}）`);
  const records: { platform: number; encoding: number; sub: number }[] = [];
  for (let i = 0; i < count; i++) {
    const p = base + 4 + i * 8;
    if (p + 8 > buf.length) break;
    records.push({ platform: u16(buf, p), encoding: u16(buf, p + 2), sub: base + u32(buf, p + 4) });
  }
  const full = new Map<number, number>();
  const bmp = new Map<number, number>();
  for (const r of records) {
    // 只认 Unicode 平面（platform 0 = Unicode，platform 3 = Windows；3,0 是 Symbol，也并入）
    if (r.platform !== 0 && r.platform !== 3) continue;
    if (r.sub + 4 > buf.length) continue;
    const format = u16(buf, r.sub);
    try {
      if (format === 12 && full.size === 0) parseCmap12(buf, r.sub, numGlyphs, full);
      else if (format === 4 && bmp.size === 0) parseCmap4(buf, r.sub, numGlyphs, bmp);
    } catch {
      // 单个子表损坏不影响其它子表
    }
  }
  // format 12 覆盖全 Unicode，优先；format 4 补齐 format 12 没有的 BMP 字符
  const map = full.size > 0 ? full : new Map<number, number>();
  for (const [code, gid] of bmp) if (!map.has(code)) map.set(code, gid);
  if (map.size === 0) throw new Error('cmap 里没有可用的 Unicode 映射（需要 format 4 或 format 12）');
  return map;
}

/* ------------------------------------------------------------------ loca / hmtx / name */

function parseLoca(buf: Buffer, locaRec: TableRec, glyfRec: TableRec, numGlyphs: number, indexToLocFormat: number): number[] {
  const count = numGlyphs + 1;
  const entrySize = indexToLocFormat === 0 ? 2 : 4;
  if (locaRec.length < count * entrySize) throw new Error('loca 表长度不足');
  const out = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const v = indexToLocFormat === 0 ? u16(buf, locaRec.offset + i * 2) * 2 : u32(buf, locaRec.offset + i * 4);
    if (v > glyfRec.length + 3) throw new Error(`loca 表数据越界（glyph ${i}）`);
    out[i] = v;
  }
  return out;
}

function parseHmtx(buf: Buffer, hheaRec: TableRec | undefined, hmtxRec: TableRec, numGlyphs: number): number[] {
  let numHMetrics = numGlyphs;
  if (hheaRec && hheaRec.length >= 36) {
    const n = u16(buf, hheaRec.offset + 34);
    if (n > 0 && n <= numGlyphs) numHMetrics = n;
  }
  const out = new Array<number>(numGlyphs).fill(0);
  let last = 0;
  for (let i = 0; i < numGlyphs; i++) {
    if (i < numHMetrics) {
      const p = hmtxRec.offset + i * 4;
      if (p + 4 > buf.length) break;
      last = u16(buf, p);
    }
    // numberOfHMetrics 之后：沿用最后一个 advanceWidth（OpenType 规范）
    out[i] = last;
  }
  return out;
}

function parseNameTable(buf: Buffer): string | null {
  if (buf.length < 6) return null;
  const count = u16(buf, 2);
  const stringOffset = u16(buf, 4);
  if (count === 0 || count > 4096) return null;
  let best: { score: number; text: string } | null = null;
  for (let i = 0; i < count; i++) {
    const p = 6 + i * 12;
    if (p + 12 > buf.length) break;
    const platform = u16(buf, p);
    const encoding = u16(buf, p + 2);
    const language = u16(buf, p + 4);
    const nameID = u16(buf, p + 6);
    const length = u16(buf, p + 8);
    const offset = u16(buf, p + 10);
    // 1 = family，4 = full name，16 = typographic family
    if (nameID !== 1 && nameID !== 4 && nameID !== 16) continue;
    const start = stringOffset + offset;
    if (start + length > buf.length) continue;
    let text: string;
    if (platform === 0 || platform === 3) {
      if (platform === 3 && encoding !== 1 && encoding !== 10 && encoding !== 0) continue;
      if (platform === 0 && encoding !== 3 && encoding !== 4) continue;
      text = decodeUtf16be(buf, start, length);
    } else if (platform === 1) {
      text = buf.toString('latin1', start, start + length);
    } else {
      continue;
    }
    text = text.replace(/\u0000/g, '').trim();
    if (!text) continue;
    let score = 0;
    if (platform === 3 && encoding === 1) score += 1000;
    else if (platform === 3 && encoding === 10) score += 900;
    else if (platform === 0) score += 800;
    else score += 200;
    if (nameID === 4) score += 600;
    else if (nameID === 16) score += 400;
    else score += 300;
    if (language === 0x0409 || language === 0) score += 50;
    if (!best || score > best.score) best = { score, text };
  }
  return best?.text ?? null;
}

/* ------------------------------------------------------------------ 完整解析 */

const rawFileCache = new Map<string, Buffer>();
const RAW_FILE_CACHE_LIMIT = 4;

function readFontBufferShared(fullPath: string): Buffer {
  const hit = rawFileCache.get(fullPath);
  if (hit) {
    rawFileCache.delete(fullPath);
    rawFileCache.set(fullPath, hit);
    return hit;
  }
  const buf = fs.readFileSync(fullPath);
  if (rawFileCache.size >= RAW_FILE_CACHE_LIMIT) {
    const oldest = rawFileCache.keys().next().value;
    if (typeof oldest === 'string') rawFileCache.delete(oldest);
  }
  rawFileCache.set(fullPath, buf);
  return buf;
}

function parseFont(fullPath: string, ttcIndex = 0): ParsedFont {
  const buffer = readFontBufferShared(fullPath);
  const base = sfntOffset(buffer, ttcIndex);
  const tables = readTables(buffer, base);
  const head = requireTable(tables, 'head');
  const maxp = requireTable(tables, 'maxp');
  const cmapRec = requireTable(tables, 'cmap');
  const hmtxRec = requireTable(tables, 'hmtx');
  if (head.length < 54) throw new Error('head 表长度不足');
  if (maxp.length < 6) throw new Error('maxp 表长度不足');
  const unitsPerEm = u16(buffer, head.offset + 18);
  if (unitsPerEm < 16 || unitsPerEm > 16384) throw new Error(`unitsPerEm 异常（${unitsPerEm}）`);
  const indexToLocFormat = i16(buffer, head.offset + 50);
  const numGlyphs = u16(buffer, maxp.offset + 4);
  if (numGlyphs === 0) throw new Error('字体没有字形（maxp.numGlyphs = 0）');
  const cmap = parseCmap(buffer, cmapRec, numGlyphs);
  const advances = parseHmtx(buffer, tables.get('hhea'), hmtxRec, numGlyphs);
  const kerning = parseKerningTables(buffer, tables.get('kern'), tables.get('GPOS'));
  const nameRec = tables.get('name');
  const name = (nameRec ? parseNameTable(readAtRange(buffer, nameRec, 1 << 16)) : null) ?? path.basename(fullPath).replace(/\.(ttf|ttc|otf)$/i, '');

  const topTag = u32(buffer, 0);
  const glyfRec = tables.get('glyf');
  const locaRec = tables.get('loca');
  const cffRec = tables.get('CFF ');

  let outlineKind: 'glyf' | 'cff';
  let loca: number[] = [];
  let glyfOffset = 0;
  let glyfLength = 0;
  let cff: CffFontData | null = null;

  if (glyfRec && locaRec) {
    if (indexToLocFormat !== 0 && indexToLocFormat !== 1) throw new Error(`indexToLocFormat 非法（${indexToLocFormat}）`);
    outlineKind = 'glyf';
    loca = parseLoca(buffer, locaRec, glyfRec, numGlyphs, indexToLocFormat);
    glyfOffset = glyfRec.offset;
    glyfLength = glyfRec.length;
  } else if (cffRec) {
    outlineKind = 'cff';
    cff = parseCffTable(buffer.subarray(cffRec.offset, cffRec.offset + cffRec.length));
  } else {
    throw new Error('字体既不包含 glyf 也不包含 CFF 轮廓表，无法轮廓化');
  }

  const format: 'ttf' | 'ttc' | 'otf' = topTag === 0x74746366 ? 'ttc' : outlineKind === 'cff' ? 'otf' : 'ttf';

  return {
    file: fullPath,
    faceIndex: ttcIndex,
    format,
    outlineKind,
    name,
    unitsPerEm,
    numGlyphs,
    indexToLocFormat,
    cmap,
    loca,
    glyfOffset,
    glyfLength,
    cff,
    advances,
    kerning,
    buffer,
  };
}

function readAtRange(buffer: Buffer, rec: TableRec, maxLength: number): Buffer {
  const start = rec.offset;
  const end = Math.min(buffer.length, start + Math.min(rec.length, maxLength));
  return start < end ? buffer.subarray(start, end) : Buffer.alloc(0);
}

/* ------------------------------------------------------------------ 字形轮廓 */

function simpleGlyph(font: ParsedFont, off: number, len: number, numContours: number): Point[][] {
  const buf = font.buffer;
  const limit = off + len;
  if (numContours === 0) return [];
  const endPts: number[] = [];
  let p = off + 10;
  for (let i = 0; i < numContours; i++) {
    if (p + 2 > limit) throw new Error('简单字形 endPtsOfContours 越界');
    endPts.push(u16(buf, p));
    p += 2;
  }
  const numPoints = endPts[endPts.length - 1] + 1;
  if (numPoints <= 0 || numPoints > 100000) throw new Error(`简单字形点数异常（${numPoints}）`);
  for (let i = 1; i < endPts.length; i++) {
    if (endPts[i] < endPts[i - 1]) throw new Error('简单字形 endPtsOfContours 非递增');
  }
  if (p + 2 > limit) throw new Error('简单字形缺少指令长度');
  p += 2 + u16(buf, p); // instructionLength + instructions，指令内容不执行
  if (p > limit) throw new Error('简单字形指令数据越界');

  const flags = new Uint8Array(numPoints);
  let fi = 0;
  while (fi < numPoints) {
    if (p >= limit) throw new Error('简单字形 flags 越界');
    const f = buf[p++];
    flags[fi++] = f;
    if (f & 0x08) {
      // REPEAT
      if (p >= limit) throw new Error('简单字形 flags 重复次数越界');
      let repeat = buf[p++];
      while (repeat-- > 0 && fi < numPoints) flags[fi++] = f;
    }
  }

  const xs = new Int32Array(numPoints);
  let x = 0;
  for (let i = 0; i < numPoints; i++) {
    const f = flags[i];
    if (f & 0x02) {
      if (p >= limit) throw new Error('简单字形 x 坐标越界');
      const v = buf[p++];
      x += f & 0x10 ? v : -v;
    } else if (!(f & 0x10)) {
      if (p + 2 > limit) throw new Error('简单字形 x 坐标越界');
      x += i16(buf, p);
      p += 2;
    }
    xs[i] = x;
  }
  const ys = new Int32Array(numPoints);
  let y = 0;
  for (let i = 0; i < numPoints; i++) {
    const f = flags[i];
    if (f & 0x04) {
      if (p >= limit) throw new Error('简单字形 y 坐标越界');
      const v = buf[p++];
      y += f & 0x20 ? v : -v;
    } else if (!(f & 0x20)) {
      if (p + 2 > limit) throw new Error('简单字形 y 坐标越界');
      y += i16(buf, p);
      p += 2;
    }
    ys[i] = y;
  }

  const contours: Point[][] = [];
  let startPt = 0;
  for (const endPt of endPts) {
    const contour: Point[] = [];
    for (let i = startPt; i <= endPt; i++) contour.push({ x: xs[i], y: ys[i], on: (flags[i] & 0x01) !== 0 });
    contours.push(contour);
    startPt = endPt + 1;
  }
  return contours;
}

const MAX_GLYPH_POINTS = 50_000;

interface GlyphBudget {
  points: number;
  visited: Set<number>;
}

function compoundGlyph(font: ParsedFont, off: number, len: number, depth: number, budget: GlyphBudget): Point[][] {
  if (depth > 8 || budget.points >= MAX_GLYPH_POINTS) return [];
  const buf = font.buffer;
  const limit = off + len;
  let p = off + 10;
  const contours: Point[][] = [];
  for (let guard = 0; guard < 64; guard++) {
    if (p + 4 > limit || budget.points >= MAX_GLYPH_POINTS) break;
    const flags = u16(buf, p);
    const glyphIndex = u16(buf, p + 2);
    p += 4;
    let arg1: number;
    let arg2: number;
    if (flags & 0x0001) {
      // ARG_1_AND_2_ARE_WORDS
      if (p + 4 > limit) throw new Error('复合字形参数越界');
      arg1 = i16(buf, p);
      arg2 = i16(buf, p + 2);
      p += 4;
    } else {
      if (p + 2 > limit) throw new Error('复合字形参数越界');
      arg1 = buf.readInt8(p);
      arg2 = buf.readInt8(p + 1);
      p += 2;
    }
    let dx = 0;
    let dy = 0;
    if (flags & 0x0002) {
      // ARGS_ARE_XY_VALUES
      dx = arg1;
      dy = arg2;
    }
    // 否则是「点匹配」参数：暂不支持，按无偏移处理
    let a = 1;
    let b = 0;
    let c = 0;
    let d = 1;
    if (flags & 0x0008) {
      // WE_HAVE_A_SCALE
      if (p + 2 > limit) throw new Error('复合字形缩放参数越界');
      a = i16(buf, p) / 16384;
      d = a;
      p += 2;
    } else if (flags & 0x0040) {
      // WE_HAVE_AN_X_AND_Y_SCALE
      if (p + 4 > limit) throw new Error('复合字形缩放参数越界');
      a = i16(buf, p) / 16384;
      d = i16(buf, p + 2) / 16384;
      p += 4;
    } else if (flags & 0x0080) {
      // WE_HAVE_A_TWO_BY_TWO
      if (p + 8 > limit) throw new Error('复合字形变换矩阵越界');
      a = i16(buf, p) / 16384;
      b = i16(buf, p + 2) / 16384;
      c = i16(buf, p + 4) / 16384;
      d = i16(buf, p + 6) / 16384;
      p += 8;
    }
    for (const contour of glyphContours(font, glyphIndex, depth + 1, budget)) {
      contours.push(
        contour.map((pt) => ({
          x: a * pt.x + c * pt.y + dx,
          y: b * pt.x + d * pt.y + dy,
          on: pt.on,
        })),
      );
    }
    if (!(flags & 0x0020)) break; // MORE_COMPONENTS
  }
  return contours;
}

function glyphContours(
  font: ParsedFont,
  glyphIndex: number,
  depth: number,
  budget: GlyphBudget = { points: 0, visited: new Set() },
): Point[][] {
  if (depth > 8 || budget.points >= MAX_GLYPH_POINTS) return [];
  if (!Number.isInteger(glyphIndex) || glyphIndex < 0 || glyphIndex >= font.numGlyphs) return [];
  if (budget.visited.has(glyphIndex)) return [];
  const start = font.loca[glyphIndex];
  const end = font.loca[glyphIndex + 1];
  if (end <= start) return []; // 空字形（如空格）
  if (start >= font.glyfLength) return [];
  const off = font.glyfOffset + start;
  const len = Math.min(end - start, font.buffer.length - off);
  if (len < 10) return [];
  const numberOfContours = i16(font.buffer, off);
  budget.visited.add(glyphIndex);
  try {
    if (numberOfContours >= 0) {
      const contours = simpleGlyph(font, off, len, numberOfContours);
      let pts = 0;
      for (const c of contours) pts += c.length;
      if (budget.points + pts > MAX_GLYPH_POINTS) {
        throw new Error(`字形总点数超过上限（${MAX_GLYPH_POINTS}）`);
      }
      budget.points += pts;
      return contours;
    }
    return compoundGlyph(font, off, len, depth, budget);
  } catch (err) {
    // 单个字形损坏就跳过它，不拖垮整段文字
    if (process.env.ARTVERSE_FONT_DEBUG) console.warn('[ttf] 字形解析失败', glyphIndex, err instanceof Error ? err.message : err);
    return [];
  } finally {
    budget.visited.delete(glyphIndex);
  }
}

/* ------------------------------------------------------------------ path 构建 */

const NUM_PRECISION = 10000;

function fmt(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const r = Math.round(n * NUM_PRECISION) / NUM_PRECISION;
  if (r === 0) return '0';
  return String(r);
}

interface EmPoint {
  x: number;
  y: number;
}

function mid(a: EmPoint, b: EmPoint): EmPoint {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * 把一条 TrueType 轮廓（on/off-curve 点）写成 SVG path 片段。
 * 二次曲线统一转成三次：C1 = P0 + 2/3(Q-P0)，C2 = P2 + 2/3(Q-P2)。
 */
function buildContour(points: { x: number; y: number; on: boolean }[], out: string[]): void {
  const n = points.length;
  if (n < 2) return;

  let startOn = -1;
  for (let i = 0; i < n; i++) {
    if (points[i].on) {
      startOn = i;
      break;
    }
  }
  let start: EmPoint;
  let cursorIndex: number;
  if (startOn < 0) {
    // 全是 off-curve：起点取前两点的隐含中点
    start = mid(points[0], points[1]);
    cursorIndex = 0;
  } else {
    start = { x: points[startOn].x, y: points[startOn].y };
    cursorIndex = (startOn + 1) % n;
  }

  const cmds: string[] = [`M ${fmt(start.x)} ${fmt(start.y)}`];
  let cur = start;
  let ctrl: EmPoint | null = null;

  const emitCubic = (p0: EmPoint, q: EmPoint, p1: EmPoint): void => {
    const c1 = { x: p0.x + (2 / 3) * (q.x - p0.x), y: p0.y + (2 / 3) * (q.y - p0.y) };
    const c2 = { x: p1.x + (2 / 3) * (q.x - p1.x), y: p1.y + (2 / 3) * (q.y - p1.y) };
    cmds.push(`C ${fmt(c1.x)} ${fmt(c1.y)} ${fmt(c2.x)} ${fmt(c2.y)} ${fmt(p1.x)} ${fmt(p1.y)}`);
  };
  const emitLine = (p: EmPoint): void => {
    cmds.push(`L ${fmt(p.x)} ${fmt(p.y)}`);
  };

  for (let k = 0; k < n; k++) {
    const idx = (cursorIndex + k) % n;
    const p = points[idx];
    const isStartPoint = startOn >= 0 && idx === startOn;
    if (p.on) {
      if (ctrl) {
        emitCubic(cur, ctrl, p);
        ctrl = null;
      } else if (!isStartPoint) {
        emitLine(p);
      }
      cur = { x: p.x, y: p.y };
    } else if (ctrl) {
      // 两个相邻 off-curve：隐含一个 on-curve 中点
      const implied = mid(ctrl, p);
      emitCubic(cur, ctrl, implied);
      cur = implied;
      ctrl = p;
    } else {
      ctrl = p;
    }
  }
  if (ctrl) {
    emitCubic(cur, ctrl, start);
    cur = start;
  }
  cmds.push('Z');
  out.push(...cmds);
}

/* ------------------------------------------------------------------ 字体缓存 */

const fontCache = new Map<string, ParsedFont>();
const FONT_CACHE_LIMIT = 6;

export function resolveFontPath(file: string): string {
  if (path.isAbsolute(file)) return path.normalize(file);
  const dir = path.resolve(FONT_DIR);
  const full = path.resolve(dir, file);
  // 防御性检查：相对文件名解析后必须仍在字体目录内（路由层还会再加一道）
  if (full.toLowerCase() !== dir.toLowerCase() && !full.toLowerCase().startsWith(dir.toLowerCase() + path.sep)) {
    throw new Error('字体文件必须位于系统字体目录内');
  }
  return full;
}

function loadFont(file: string, faceIndex = 0): ParsedFont {
  const full = resolveFontPath(file);
  const idx = Number.isInteger(faceIndex) && faceIndex >= 0 ? faceIndex : 0;
  const cacheKey = `${full}#${idx}`;
  const hit = fontCache.get(cacheKey);
  if (hit) return hit;
  const parsed = parseFont(full, idx);
  if (fontCache.size >= FONT_CACHE_LIMIT) {
    const oldest = fontCache.keys().next().value;
    if (typeof oldest === 'string') fontCache.delete(oldest);
  }
  fontCache.set(cacheKey, parsed);
  return parsed;
}

/* ------------------------------------------------------------------ 字体列表 */

let listCache: FontInfo[] | null = null;

/** 扫描系统字体目录里的 .ttf / .ttc / .otf（带缓存；TTC 枚举全部可用字面） */
export function listSystemFonts(): FontInfo[] {
  if (listCache) return listCache;
  const out: FontInfo[] = [];
  try {
    const dir = path.resolve(FONT_DIR);
    const files = fs
      .readdirSync(dir)
      .filter((name) => /\.(ttf|ttc|otf)$/i.test(name) && !name.startsWith('.'))
      .sort((a, b) => a.localeCompare(b, 'en'));
    for (const file of files) {
      const faces = readSfntFaces(path.join(dir, file));
      for (const info of faces) {
        out.push({
          file,
          name: info.name,
          faceIndex: info.faceIndex,
          format: info.format,
          unitsPerEm: info.unitsPerEm,
          numGlyphs: info.numGlyphs,
          hasKerning: info.hasKerning,
        });
      }
    }
  } catch {
    // 字体目录不可读（权限不足）→ 返回空列表且不缓存，避免后续权限恢复或测试切换目录时被卡死
    return [];
  }
  listCache = out;
  return out;
}

/** 清空缓存（测试用） */
export function clearFontCaches(): void {
  listCache = null;
  fontCache.clear();
  rawFileCache.clear();
}

function readSingleSfntFace(
  fd: number,
  base: number,
  full: string,
  faceIndex: number,
  isTtc: boolean,
): { name: string; faceIndex: number; format: 'ttf' | 'ttc' | 'otf'; unitsPerEm: number; numGlyphs: number; hasKerning: boolean } | null {
  const header = readAt(fd, base, 12);
  if (header.length < 12) return null;
  const sfntTag = u32(header, 0);
  if (sfntTag !== 0x00010000 && sfntTag !== 0x74727565 && sfntTag !== 0x4f54544f) return null;
  const numTables = u16(header, 4);
  if (!numTables || numTables > 4096) return null;
  const dir = readAt(fd, base + 12, numTables * 16);
  if (dir.length < numTables * 16) return null;
  const tables = new Map<string, TableRec>();
  for (let i = 0; i < numTables; i++) {
    const rec = i * 16;
    tables.set(tagAt(dir, rec), { tag: tagAt(dir, rec), offset: u32(dir, rec + 8), length: u32(dir, rec + 12) });
  }
  const hasOutlines = (tables.has('glyf') && tables.has('loca')) || tables.has('CFF ');
  const headRec = tables.get('head');
  const maxpRec = tables.get('maxp');
  if (!hasOutlines || !headRec || !maxpRec || !tables.has('cmap') || !tables.has('hmtx')) return null;
  const headBuf = readAt(fd, headRec.offset, 54);
  const maxpBuf = readAt(fd, maxpRec.offset, 6);
  if (headBuf.length < 20 || maxpBuf.length < 6) return null;
  const unitsPerEm = u16(headBuf, 18);
  const numGlyphs = u16(maxpBuf, 4);
  if (unitsPerEm === 0 || numGlyphs === 0) return null;
  const nameRec = tables.get('name');
  let name = path.basename(full).replace(/\.(ttf|ttc|otf)$/i, '');
  if (nameRec) {
    const nameBuf = readAt(fd, nameRec.offset, Math.min(nameRec.length, 1 << 16));
    const parsed = parseNameTable(nameBuf);
    if (parsed) name = parsed;
  }
  const format: 'ttf' | 'ttc' | 'otf' = isTtc ? 'ttc' : tables.has('CFF ') && !tables.has('glyf') ? 'otf' : 'ttf';
  const hasKerning = tables.has('kern') || tables.has('GPOS');
  return { name, faceIndex, format, unitsPerEm, numGlyphs, hasKerning };
}

function readSfntFaces(
  full: string,
): { name: string; faceIndex: number; format: 'ttf' | 'ttc' | 'otf'; unitsPerEm: number; numGlyphs: number; hasKerning: boolean }[] {
  let fd: number;
  try {
    fd = fs.openSync(full, 'r');
  } catch {
    return [];
  }
  try {
    const head12 = readAt(fd, 0, 12);
    if (head12.length < 12) return [];
    const tag = u32(head12, 0);
    if (tag === 0x74746366) {
      const numFonts = Math.min(u32(head12, 8), 16);
      if (!numFonts) return [];
      const offs = readAt(fd, 12, numFonts * 4);
      if (offs.length < numFonts * 4) return [];
      const faces = [];
      const seenNames = new Set<string>();
      for (let i = 0; i < numFonts; i += 1) {
        const base = u32(offs, i * 4);
        const face = readSingleSfntFace(fd, base, full, i, true);
        if (!face || face.name.startsWith('@')) continue;
        if (seenNames.has(face.name)) continue;
        seenNames.add(face.name);
        faces.push(face);
      }
      return faces;
    }
    const single = readSingleSfntFace(fd, 0, full, 0, false);
    return single ? [single] : [];
  } catch {
    return [];
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore
    }
  }
}

/* ------------------------------------------------------------------ 对外：文字 → path & 缺字探测 */

/** 毫秒级缺字探测：仅查字体 cmap 表，不解析轮廓 */
export function checkFontCoverage(opts: { file: string; faceIndex?: number; text: string }): FontCoverageResult {
  const font = loadFont(opts.file, opts.faceIndex ?? 0);
  const chars = Array.from(String(opts.text ?? '').replace(/\s+/g, ''));
  const unique = Array.from(new Set(chars));
  const missing: string[] = [];
  for (const ch of unique) {
    const code = ch.codePointAt(0);
    const gid = code === undefined ? undefined : font.cmap.get(code);
    if (gid === undefined || gid <= 0 || gid >= font.numGlyphs) {
      missing.push(ch);
    }
  }
  return {
    file: path.basename(font.file),
    faceIndex: font.faceIndex,
    fontName: font.name,
    format: font.format,
    hasKerning: font.kerning.hasKerning,
    totalUnique: unique.length,
    supported: unique.length - missing.length,
    missing,
  };
}

/**
 * 把一段文字转成单位 em 的 SVG path（支持 TrueType glyf 与 OpenType CFF/OTF、TTC 多字面与 kern/GPOS 字距调整）。
 * 一个 em = 1 单位长度，y 向下（字体坐标已翻转），基线在 y = 0；
 * 前端乘 fontSize 即可得到文档单位，垂直方向需把基线放到 textNode 的基线位置。
 */
export function outlineText(opts: OutlineTextOptions): OutlineResult {
  const font = loadFont(opts.file, opts.faceIndex ?? 0);
  const upem = font.unitsPerEm;
  const letterSpacing = Number.isFinite(opts.letterSpacing) ? (opts.letterSpacing as number) : 0;
  const lineHeight = Number.isFinite(opts.lineHeight) && (opts.lineHeight as number) > 0 ? (opts.lineHeight as number) : 1.2;
  const useKerning = opts.kerning !== false && font.kerning.hasKerning;
  const text = String(opts.text ?? '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ');
  const rawLines = text.split('\n');
  const cmds: string[] = [];
  const missing: string[] = [];
  const seenMissing = new Set<string>();
  let maxAdvance = 0;
  let lineIndex = 0;
  let kerningApplied = false;
  const defaultAdvance = font.advances[0] ?? upem / 2;

  for (const line of rawLines) {
    let cursor = 0; // em
    let prevGid: number | null = null;
    const baselineY = lineIndex * lineHeight; // em，向下
    for (const ch of Array.from(line)) {
      const code = ch.codePointAt(0);
      const gid = code === undefined ? undefined : font.cmap.get(code);
      if (gid === undefined || gid <= 0 || gid >= font.numGlyphs) {
        if (!seenMissing.has(ch)) {
          seenMissing.add(ch);
          missing.push(ch);
        }
        prevGid = null;
        continue;
      }

      if (prevGid !== null && useKerning) {
        const kernVal = font.kerning.get(prevGid, gid);
        if (kernVal !== 0) {
          cursor += kernVal / upem;
          kerningApplied = true;
        }
      }

      if (font.outlineKind === 'cff' && font.cff) {
        renderCffGlyph(font.cff, gid, { upem, cursorEm: cursor, baselineYEm: baselineY }, cmds);
      } else {
        const contours = glyphContours(font, gid, 0);
        for (const contour of contours) {
          // 字体坐标 → em 坐标：x 平移 cursor，y 翻转并放到该行基线
          const emPoints = contour.map((pt) => ({
            x: cursor + pt.x / upem,
            y: baselineY - pt.y / upem,
            on: pt.on,
          }));
          buildContour(emPoints, cmds);
        }
      }

      const advance = font.advances[gid];
      cursor += (Number.isFinite(advance) ? advance : defaultAdvance) / upem + letterSpacing;
      prevGid = gid;
    }
    if (cursor > maxAdvance) maxAdvance = cursor;
    lineIndex += 1;
  }

  return { d: cmds.join(' '), advance: maxAdvance, lines: rawLines.length, missing, kerningApplied };
}
