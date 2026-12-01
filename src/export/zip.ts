/**
 * 最小 ZIP 写入器：只用 STORE（不压缩）方式。
 *
 * 为什么手写：项目不引入第三方库；批量导出只是打包已生成的 PNG/JPG/SVG/PDF，
 * 这些文件本身已是压缩格式，再 deflate 收益很小，STORE 实现简单且完全可预期。
 *
 * 支持：
 * - local file header / central directory / EOCD 完整结构
 * - UTF-8 文件名（设置 general purpose bit 11 = 0x0800），中文名在 Windows 资源管理器 / Expand-Archive 可正常显示
 * - 多于一个文件时按传入顺序写入
 *
 * 限制：不支持 ZIP64（单文件 ≤ 4GB、条目 ≤ 65535）、不支持分卷、不支持加密。
 */
import type { ExportArtifact } from './types.ts';

/* ------------------------------------------------------------------ CRC32 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/* ------------------------------------------------------------------ 结构写入 */

export interface ZipEntryInput {
  name: string;
  data: Uint8Array;
  date?: Date;
}

const ZIP_VERSION = 20;
/** general purpose bit 11：文件名为 UTF-8 */
const FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0;

function dosDateTime(date: Date): { time: number; date: number } {
  const d = Number.isFinite(date.getTime()) ? date : new Date();
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dateBits = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time: time & 0xffff, date: dateBits & 0xffff };
}

function normalizeEntryName(name: string): string {
  const normalized = (name || 'file').replace(/\\/g, '/').replace(/^\/+/, '');
  return normalized || 'file';
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}

export function createZip(entries: ZipEntryInput[]): Uint8Array {
  if (entries.length === 0) throw new Error('ZIP 至少需要一个文件');
  if (entries.length > 65000) throw new Error('ZIP 条目过多（超过 65000），请分批导出');

  const encoder = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(normalizeEntryName(entry.name));
    if (nameBytes.length > 0xffff) throw new Error(`文件名过长：${entry.name}`);
    if (entry.data.length > 0xffffffff) throw new Error(`单个文件超过 4GB，ZIP 不支持：${entry.name}`);
    const crc = crc32(entry.data);
    const { time, date } = dosDateTime(entry.date ?? new Date());

    const local = new Uint8Array(30);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, ZIP_VERSION, true);
    lv.setUint16(6, FLAG_UTF8, true);
    lv.setUint16(8, METHOD_STORE, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, entry.data.length, true);
    lv.setUint32(22, entry.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);

    const localOffset = offset;
    localChunks.push(local, nameBytes, entry.data);
    offset += local.length + nameBytes.length + entry.data.length;

    const central = new Uint8Array(46);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, ZIP_VERSION, true); // version made by
    cv.setUint16(6, ZIP_VERSION, true); // version needed
    cv.setUint16(8, FLAG_UTF8, true);
    cv.setUint16(10, METHOD_STORE, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, entry.data.length, true);
    cv.setUint32(24, entry.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true); // extra length
    cv.setUint16(32, 0, true); // comment length
    cv.setUint16(34, 0, true); // disk start
    cv.setUint16(36, 0, true); // internal attributes
    cv.setUint32(38, 0, true); // external attributes
    cv.setUint32(42, localOffset, true);
    centralChunks.push(central, nameBytes);
  }

  const centralOffset = offset;
  const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true); // disk number
  ev.setUint16(6, 0, true); // central dir disk
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralOffset, true);
  ev.setUint16(20, 0, true); // comment length

  const total = offset + centralSize + eocd.length;
  return concatChunks([...localChunks, ...centralChunks, eocd], total);
}

/* ------------------------------------------------------------------ 产物打包 */

export interface ZipArtifactsResult {
  bytes: Uint8Array;
  entryNames: string[];
}

/** 把导出产物打包成 ZIP；同名文件自动加序号避免覆盖 */
export async function zipArtifacts(artifacts: ExportArtifact[]): Promise<ZipArtifactsResult> {
  const used = new Map<string, number>();
  const entries: ZipEntryInput[] = [];
  const entryNames: string[] = [];
  for (const artifact of artifacts) {
    const name = uniqueName(artifact.filename, used);
    const buffer = await artifact.blob.arrayBuffer();
    entries.push({ name, data: new Uint8Array(buffer) });
    entryNames.push(name);
  }
  return { bytes: createZip(entries), entryNames };
}

function uniqueName(filename: string, used: Map<string, number>): string {
  const base = normalizeEntryName(filename);
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : '';
  const seen = used.get(base) ?? 0;
  used.set(base, seen + 1);
  if (seen === 0) return base;
  let candidate = `${stem}-${seen + 1}${ext}`;
  let guard = seen + 1;
  while (used.has(candidate)) {
    guard += 1;
    candidate = `${stem}-${guard}${ext}`;
  }
  used.set(candidate, 1);
  return candidate;
}
