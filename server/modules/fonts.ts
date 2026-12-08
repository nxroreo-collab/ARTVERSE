/**
 * 字体 / 文字轮廓化接口。
 *
 * 挂载方式（由 server/index.ts 负责）：
 *   import { fontsRouter } from './modules/fonts.ts';
 *   app.use('/api', fontsRouter);
 * → GET  /api/fonts          列出本机字体（只有 .ttf / .ttc，按名称排序，最多 300 条）
 * → POST /api/fonts/outline  文字 → 单位 em 的 SVG path（y 向下，基线在 y=0）
 *
 * 安全约定（重要）：
 * - file 只接受 C:\Windows\Fonts 下的「纯文件名」；含 .. / 斜杠 / 盘符 / 绝对路径一律 400，
 *   解析出的绝对路径还会再校验一次必须位于字体目录内，防止路径穿越读取任意文件。
 * - text 最长 2000 个字符，超出 400；空文本允许（返回空 path，前端自行处理）。
 * - 文件不存在 404；字体解析失败 400 并带原因。
 * - 内存缓存：同一个 file + text + letterSpacing + lineHeight 不重复解析。
 */
import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { OutlineResult } from '../lib/ttf.ts';
import { FONT_DIR, checkFontCoverage, listSystemFonts, outlineText } from '../lib/ttf.ts';
import { asRecord, badRequest, handler, HttpError, ok } from '../lib/http.ts';

export const fontsRouter = Router();

const MAX_TEXT_LENGTH = 2000;
const MAX_FONTS = 500;
const MAX_FILE_NAME_LENGTH = 128;
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_ENTRY_BYTES = 2 * 1024 * 1024;
const ALLOWED_EXT = /\.(ttf|ttc|otf)$/i;

/* ------------------------------------------------------------------ 参数校验 */

/** 只接受系统字体目录下的纯文件名，返回规范化的文件名 */
function safeFontFile(raw: unknown): string {
  if (typeof raw !== 'string') throw badRequest('字段 file 必须是字符串');
  const file = raw.trim();
  if (file === '') throw badRequest('字段 file 不能为空');
  if (file.length > MAX_FILE_NAME_LENGTH) throw badRequest('字段 file 过长');
  // 纯文件名：不允许任何路径分隔符、父目录、盘符
  if (file.includes('..')) throw badRequest('字段 file 不能包含 ..');
  if (file.includes('/') || file.includes('\\')) throw badRequest('字段 file 只能是字体文件名，不能包含路径');
  if (file.includes(':')) throw badRequest('字段 file 不能包含盘符');
  if (path.isAbsolute(file) || file !== path.basename(file)) throw badRequest('字段 file 只能是字体文件名');
  if (!ALLOWED_EXT.test(file)) throw badRequest('只支持 .ttf / .ttc / .otf 字体文件');

  const dir = path.resolve(FONT_DIR);
  const full = path.resolve(dir, file);
  const normalizedDir = dir.toLowerCase();
  const normalizedFull = full.toLowerCase();
  if (normalizedFull !== normalizedDir && !normalizedFull.startsWith(`${normalizedDir}${path.sep}`)) {
    throw badRequest('字段 file 超出系统字体目录范围');
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(full);
  } catch {
    throw new HttpError(404, 'NOT_FOUND', '字体文件不存在');
  }
  if (!stat.isFile()) throw new HttpError(404, 'NOT_FOUND', '字体文件不存在');
  return file;
}

function optionalNumber(body: Record<string, unknown>, key: string, min: number, max: number): number | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) throw badRequest(`字段 ${key} 必须是数字`);
  if (n < min || n > max) throw badRequest(`字段 ${key} 必须在 ${min} ~ ${max} 之间`);
  return n;
}

/* ------------------------------------------------------------------ 内存缓存 */

const outlineCache = new Map<string, { value: OutlineResult; bytes: number }>();
let outlineCacheBytes = 0;

function cacheKey(file: string, faceIndex: number, text: string, letterSpacing: number, lineHeight: number, kerning: boolean): string {
  return `${file}#${faceIndex}\u0000${kerning ? 1 : 0}\u0000${letterSpacing}\u0000${lineHeight}\u0000${text}`;
}

function estimateResultBytes(key: string, value: OutlineResult): number {
  return Buffer.byteLength(key, 'utf8') + Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function readCache(key: string): OutlineResult | undefined {
  const entry = outlineCache.get(key);
  if (!entry) return undefined;
  // LRU：命中后移至队尾
  outlineCache.delete(key);
  outlineCache.set(key, entry);
  return entry.value;
}

function writeCache(key: string, value: OutlineResult): void {
  const bytes = estimateResultBytes(key, value);
  if (bytes > MAX_ENTRY_BYTES) return;
  const existing = outlineCache.get(key);
  if (existing) {
    outlineCacheBytes -= existing.bytes;
    outlineCache.delete(key);
  }
  while (outlineCacheBytes + bytes > MAX_CACHE_BYTES && outlineCache.size > 0) {
    const oldestKey = outlineCache.keys().next().value;
    if (typeof oldestKey !== 'string') break;
    const oldest = outlineCache.get(oldestKey);
    outlineCache.delete(oldestKey);
    if (oldest) outlineCacheBytes -= oldest.bytes;
  }
  outlineCache.set(key, { value, bytes });
  outlineCacheBytes += bytes;
}

/** 测试/排障用：清空缓存 */
export function clearOutlineCache(): void {
  outlineCache.clear();
  outlineCacheBytes = 0;
}

/* ------------------------------------------------------------------ 路由 */

fontsRouter.get(
  '/fonts',
  handler((_req, res) => {
    const fonts = listSystemFonts()
      .filter((font) => ALLOWED_EXT.test(font.file))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN') || a.file.localeCompare(b.file, 'en') || a.faceIndex - b.faceIndex)
      .slice(0, MAX_FONTS)
      .map((font) => ({
        file: font.file,
        name: font.name,
        faceIndex: font.faceIndex,
        format: font.format,
        unitsPerEm: font.unitsPerEm,
        numGlyphs: font.numGlyphs,
        hasKerning: font.hasKerning,
      }));
    ok(res, fonts);
  }),
);

fontsRouter.post(
  '/fonts/check',
  handler((req, res) => {
    const body = asRecord(req.body);
    if (typeof body.text !== 'string') throw badRequest('字段 text 必须是字符串');
    if (body.text.length > MAX_TEXT_LENGTH) throw badRequest(`文字长度不能超过 ${MAX_TEXT_LENGTH} 个字符`);
    const file = safeFontFile(body.file);
    const faceIndex = Math.floor(optionalNumber(body, 'faceIndex', 0, 15) ?? 0);
    try {
      const coverage = checkFontCoverage({ file, faceIndex, text: body.text });
      ok(res, coverage);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw badRequest(`字体解析失败：${reason}`);
    }
  }),
);

fontsRouter.post(
  '/fonts/outline',
  handler((req, res) => {
    const body = asRecord(req.body);
    if (typeof body.text !== 'string') throw badRequest('字段 text 必须是字符串');
    if (body.text.length > MAX_TEXT_LENGTH) throw badRequest(`文字长度不能超过 ${MAX_TEXT_LENGTH} 个字符`);
    const file = safeFontFile(body.file);
    const faceIndex = Math.floor(optionalNumber(body, 'faceIndex', 0, 15) ?? 0);
    const letterSpacing = optionalNumber(body, 'letterSpacing', -100, 100) ?? 0;
    const lineHeight = optionalNumber(body, 'lineHeight', 0.1, 10) ?? 1.2;
    const kerning = body.kerning !== false;

    const key = cacheKey(file, faceIndex, body.text, letterSpacing, lineHeight, kerning);
    const cached = readCache(key);
    if (cached) {
      ok(res, cached);
      return;
    }

    let result: OutlineResult;
    try {
      result = outlineText({ file, faceIndex, text: body.text, letterSpacing, lineHeight, kerning });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw badRequest(`字体解析失败：${reason}`);
    }
    writeCache(key, result);
    ok(res, result);
  }),
);
