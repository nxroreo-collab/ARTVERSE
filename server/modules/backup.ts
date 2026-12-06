/**
 * 数据备份模块：完整备份下载 / 从备份恢复 / 清空所有数据。
 *
 * 挂载方式（由 server/index.ts 负责，入口里加两行）：
 *   import { backupRouter } from './modules/backup.ts';
 *   app.use('/api', backupRouter);
 * → GET  /api/backup   下载 zip（artverse.db + uploads/**）
 * → POST /api/restore  上传 zip 覆盖恢复（raw body，上限 200MB）
 * → POST /api/reset    先备份再清空数据
 *
 * 说明：
 * - zip 用 STORE（不压缩）写，文件名 UTF-8 且置 general purpose bit 11；
 * - 读 zip 也只依赖 Node 内置能力（STORE / DEFLATE），不引入第三方库；
 * - 恢复/清空后数据库连接仍指向旧数据页缓存，响应里明确要求重启服务。
 */
import { Router } from 'express';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DATA_DIR, RASTER_DIR, UPLOAD_DIR, db } from '../db.ts';
import { badRequest, handler, HttpError, ok } from '../lib/http.ts';

const DB_FILE = process.env.ARTVERSE_DB ?? path.join(DATA_DIR, 'artverse.db');
const MAX_BACKUP_BYTES = 200 * 1024 * 1024;

export const backupRouter = Router();

/* ------------------------------------------------------------------ 基础工具 */

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 形如 20261201-083500，用于备份文件名与目录名 */
function timestamp(): string {
  const d = new Date();
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

function fileHash(buf: Buffer): string {
  // 轻量校验不做加密，只用于结果里展示与往返对比，不参与安全判断
  let h = 0x811c9dc5;
  for (let i = 0; i < buf.length; i++) {
    h ^= buf[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** WAL 里的数据先落盘，保证单独拷 artverse.db 就是完整快照 */
function checkpoint(): void {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch (e) {
    console.warn('[backup] WAL checkpoint 失败（继续打包）:', e instanceof Error ? e.message : e);
  }
}

function existsFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ zip 写入（STORE） */

export interface ZipEntry {
  name: string;
  data: Buffer;
  mtime?: Date;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d: Date): { time: number; date: number } {
  const time = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((Math.floor(d.getSeconds() / 2)) & 31);
  const date = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
  return { time, date };
}

/**
 * 写出最小的合法 zip：local file header + data + central directory + EOCD。
 * 只用 STORE，UTF-8 文件名（bit 11）。中文文件名/目录名可被系统资源管理器正确解开。
 */
export function writeZip(entries: ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const data = entry.data;
    const { time, date } = dosDateTime(entry.mtime ?? new Date());
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // local file header signature
    local.writeUInt16LE(20, 4); // version needed to extract (2.0)
    local.writeUInt16LE(0x0800, 6); // general purpose bit 11: UTF-8 name
    local.writeUInt16LE(0, 8); // compression: STORE
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); // compressed size
    local.writeUInt32LE(data.length, 22); // uncompressed size
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra length

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); // central directory signature
    central.writeUInt16LE(20, 4); // version made by (MS-DOS, 2.0)
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8); // flags: UTF-8
    central.writeUInt16LE(0, 10); // method STORE
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk number start
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(offset, 42); // local header offset

    localParts.push(local, nameBuf, data);
    centralParts.push(central, Buffer.from(nameBuf));
    offset += local.length + nameBuf.length + data.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const localBuf = Buffer.concat(localParts);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // end of central directory signature
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // disk with central directory
  eocd.writeUInt16LE(entries.length, 8); // entries on this disk
  eocd.writeUInt16LE(entries.length, 10); // total entries
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(localBuf.length, 16); // central directory offset
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([localBuf, centralBuf, eocd]);
}

/* ------------------------------------------------------------------ zip 读取 */

export interface ReadZipEntry {
  name: string;
  data: Buffer;
}

/**
 * 解析 zip：从 EOCD 找中央目录，再按 local header 偏移取数据。
 * 支持 STORE 与 DEFLATE（方便直接用 Windows 资源管理器压出来的 zip）。
 */
export function readZip(buf: Buffer): ReadZipEntry[] {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw badRequest('不是有效的 zip：文件太小');

  let eocd = -1;
  const scanFrom = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= scanFrom; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw badRequest('不是有效的 zip：找不到中央目录');

  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > buf.length) throw badRequest('zip 文件结构损坏（中央目录越界）');

  const entries: ReadZipEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < total; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) {
      throw badRequest('zip 中央目录损坏');
    }
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);

    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;

    if (!name || name.endsWith('/')) continue; // 目录项跳过
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw badRequest(`zip 条目损坏：${name}`);
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > buf.length) throw badRequest(`zip 条目数据越界：${name}`);

    const raw = buf.subarray(dataStart, dataStart + compSize);
    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(raw);
    } else if (method === 8) {
      try {
        data = zlib.inflateRawSync(raw);
      } catch {
        throw badRequest(`zip 条目解压失败：${name}`);
      }
    } else {
      throw badRequest(`不支持的 zip 压缩方式：${method}（仅支持 STORE / DEFLATE）`);
    }

    // bit 11 是 UTF-8 文件名标记；本工具产出的包一定置位，直接按 utf8 解码即可
    entries.push({ name, data });
  }

  return entries;
}

/* ------------------------------------------------------------------ 数据目录扫描 / 备份 */

function collectDirEntries(rootDir: string, prefix: string): ZipEntry[] {
  const out: ZipEntry[] = [];
  const walk = (dir: string, relPrefix: string) => {
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      const abs = path.join(dir, item.name);
      const rel = `${relPrefix}/${item.name}`;
      if (item.isDirectory()) walk(abs, rel);
      else if (item.isFile()) {
        try {
          const stat = fs.statSync(abs);
          out.push({ name: rel, data: fs.readFileSync(abs), mtime: stat.mtime });
        } catch (e) {
          console.warn(`[backup] 跳过无法读取的文件 ${rel}:`, e instanceof Error ? e.message : e);
        }
      }
    }
  };
  walk(rootDir, prefix);
  return out;
}

function collectUploadEntries(): ZipEntry[] {
  return [...collectDirEntries(UPLOAD_DIR, 'uploads'), ...collectDirEntries(RASTER_DIR, 'raster')];
}

/** 把当前数据库与上传素材复制到 data/backup-<时间戳>/，返回目录路径 */
function createLocalBackup(): string {
  const base = path.join(DATA_DIR, `backup-${timestamp()}`);
  let dir = base;
  let i = 1;
  while (fs.existsSync(dir)) dir = `${base}-${i++}`;
  fs.mkdirSync(dir, { recursive: true });

  for (const [src, name] of [
    [DB_FILE, 'artverse.db'],
    [`${DB_FILE}-wal`, 'artverse.db-wal'],
    [`${DB_FILE}-shm`, 'artverse.db-shm'],
  ] as const) {
    if (!existsFile(src)) continue;
    try {
      fs.copyFileSync(src, path.join(dir, name));
    } catch (e) {
      console.warn(`[backup] 复制 ${name} 失败:`, e instanceof Error ? e.message : e);
    }
  }

  try {
    if (fs.existsSync(UPLOAD_DIR)) fs.cpSync(UPLOAD_DIR, path.join(dir, 'uploads'), { recursive: true, force: true });
  } catch (e) {
    console.warn('[backup] 复制 uploads 失败:', e instanceof Error ? e.message : e);
  }
  try {
    if (fs.existsSync(RASTER_DIR)) fs.cpSync(RASTER_DIR, path.join(dir, 'raster'), { recursive: true, force: true });
  } catch (e) {
    console.warn('[backup] 复制 raster 失败:', e instanceof Error ? e.message : e);
  }

  return dir;
}

/* ------------------------------------------------------------------ 恢复用路径校验 */

function resolveSafeTarget(baseDir: string, rel: string): string {
  const normalized = rel.replace(/\\/g, '/');
  const parts = normalized.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.length === 0 || parts.some((p) => p === '..') || /^[a-zA-Z]:/.test(normalized) || normalized.startsWith('/')) {
    throw badRequest(`备份包中包含非法文件路径：${rel}`);
  }
  const root = path.resolve(baseDir);
  const target = path.resolve(root, ...parts);
  if (target !== root && !target.startsWith(root + path.sep)) throw badRequest(`备份包中包含非法文件路径：${rel}`);
  return target;
}

function clearDirectory(dir: string, label: string): string[] {
  const warnings: string[] = [];
  let items: fs.Dirent[];
  try {
    items = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return warnings;
  }
  for (const item of items) {
    try {
      fs.rmSync(path.join(dir, item.name), { recursive: true, force: true });
    } catch {
      warnings.push(`无法删除旧${label}：${item.name}`);
    }
  }
  return warnings;
}

function clearUploads(): string[] {
  return [...clearDirectory(UPLOAD_DIR, '素材'), ...clearDirectory(RASTER_DIR, '像素图层')];
}

/** Windows 上服务运行中数据库文件被占用时的退路：清空所有表（保留 schema） */
function clearAllTables(): void {
  db.exec(
    `BEGIN;
     DELETE FROM comments;
     DELETE FROM share_links;
     DELETE FROM reviews;
     DELETE FROM activity_logs;
     DELETE FROM deliverables;
     DELETE FROM design_versions;
     DELETE FROM designs;
     DELETE FROM projects;
     DELETE FROM templates;
     DELETE FROM assets;
     DELETE FROM brands;
     DELETE FROM ai_settings;
     DELETE FROM api_keys;
     COMMIT;`,
  );
}

/** 覆盖数据库文件：优先原子替换，失败退回直接写（Windows 上文件被打开时 rename 会失败） */
function replaceDatabase(data: Buffer): { method: string } {
  const tmp = path.join(DATA_DIR, `.restore-${timestamp()}-${Math.random().toString(36).slice(2, 8)}.db`);
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(tmp, data);

  try {
    fs.renameSync(tmp, DB_FILE);
    return { method: 'rename' };
  } catch {
    // 继续尝试下面两种
  }
  try {
    fs.copyFileSync(tmp, DB_FILE);
    fs.rmSync(tmp, { force: true });
    return { method: 'copy' };
  } catch {
    // 继续尝试直接写
  }
  try {
    fs.writeFileSync(DB_FILE, data);
    fs.rmSync(tmp, { force: true });
    return { method: 'write' };
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw new HttpError(
      500,
      'INTERNAL_ERROR',
      `数据库文件被占用，恢复未完成：${e instanceof Error ? e.message : '未知错误'}。请先停止服务（Ctrl+C）后重试恢复。`,
    );
  }
}

/* ------------------------------------------------------------------ GET /backup */

backupRouter.get(
  '/backup',
  handler(async (_req, res) => {
    checkpoint();

    const entries: ZipEntry[] = [];
    if (existsFile(DB_FILE)) {
      entries.push({ name: 'artverse.db', data: fs.readFileSync(DB_FILE), mtime: fs.statSync(DB_FILE).mtime });
    }
    // checkpoint 后 WAL 通常为 0 字节；若仍有内容（被占用/异常）一并打包，保证可恢复。
    // -shm 只是索引缓存，不带（SQLite 会自行重建）。
    const walPath = `${DB_FILE}-wal`;
    if (existsFile(walPath)) {
      const stat = fs.statSync(walPath);
      if (stat.size > 0) entries.push({ name: 'artverse.db-wal', data: fs.readFileSync(walPath), mtime: stat.mtime });
    }
    entries.push(...collectUploadEntries());

    const zip = writeZip(entries);
    const filename = `artverse-backup-${timestamp()}.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(zip.length));
    res.setHeader('Cache-Control', 'no-store');
    res.end(zip);
    console.log(`[backup] 导出备份 ${filename}（${zip.length} 字节，${entries.length} 个文件，db ${fileHash(zip).slice(0, 8)}）`);
  }),
);

/* ------------------------------------------------------------------ POST /restore */

backupRouter.post(
  '/restore',
  express.raw({ type: () => true, limit: MAX_BACKUP_BYTES }),
  handler(async (req, res) => {
    const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (buffer.length === 0) throw badRequest('没有收到备份文件内容（请以 raw zip 上传）');
    if (buffer.length > MAX_BACKUP_BYTES) throw badRequest('备份包超过 200MB 限制');

    const entries = readZip(buffer);
    const dbEntry = entries.find((e) => e.name.replace(/\\/g, '/') === 'artverse.db')
      ?? entries.find((e) => e.name.replace(/\\/g, '/').endsWith('/artverse.db'));
    if (!dbEntry) throw badRequest('备份包中缺少 artverse.db，无法恢复');

    const uploadEntries = entries
      .map((e) => ({ rel: e.name.replace(/\\/g, '/'), data: e.data }))
      .filter((e) => e.rel.startsWith('uploads/') && e.rel.length > 'uploads/'.length)
      .map((e) => ({ rel: e.rel.slice('uploads/'.length), data: e.data }));
    const rasterEntries = entries
      .map((e) => ({ rel: e.name.replace(/\\/g, '/'), data: e.data }))
      .filter((e) => e.rel.startsWith('raster/') && e.rel.length > 'raster/'.length)
      .map((e) => ({ rel: e.rel.slice('raster/'.length), data: e.data }));
    const uploadTargets = uploadEntries.map((e) => resolveSafeTarget(UPLOAD_DIR, e.rel));
    const rasterTargets = rasterEntries.map((e) => resolveSafeTarget(RASTER_DIR, e.rel));

    // 先备份当前数据，再动任何文件
    const preBackupDir = createLocalBackup();
    checkpoint();

    const warnings: string[] = [];
    if (entries.some((e) => e.name.replace(/\\/g, '/') === 'artverse.db-wal')) {
      warnings.push('备份包内含有 artverse.db-wal（未落盘的数据库增量），恢复时已忽略；如果恢复后数据不全，请用备份方工具的完整快照重试');
    }
    const replace = replaceDatabase(dbEntry.data);

    // 旧 WAL/SHM 必须清掉，否则重启时可能回放旧数据（被占用清不掉时明确告警）
    for (const suffix of ['-wal', '-shm'] as const) {
      const p = `${DB_FILE}${suffix}`;
      if (!fs.existsSync(p)) continue;
      try {
        fs.rmSync(p, { force: true });
      } catch {
        warnings.push(`无法删除旧 ${path.basename(p)}（文件被占用），重启前请确认服务已停止`);
      }
    }

    warnings.push(...clearUploads());
    for (let i = 0; i < uploadEntries.length; i++) {
      const dest = uploadTargets[i];
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, uploadEntries[i].data);
    }
    for (let i = 0; i < rasterEntries.length; i++) {
      const dest = rasterTargets[i];
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, rasterEntries[i].data);
    }

    console.log(`[backup] 从备份恢复：db ${dbEntry.data.length} 字节（${replace.method}），素材 ${uploadEntries.length} 个，像素图层 ${rasterEntries.length} 个，恢复前备份 ${preBackupDir}`);

    ok(res, {
      restored: true,
      needRestart: true,
      preBackupDir,
      dbBytes: dbEntry.data.length,
      dbReplaceMethod: replace.method,
      uploadsRestored: uploadEntries.length,
      rastersRestored: rasterEntries.length,
      warnings,
      message:
        `恢复完成（数据库 ${dbEntry.data.length} 字节、素材 ${uploadEntries.length} 个、像素图层 ${rasterEntries.length} 个，恢复前数据已备份到 ${preBackupDir}）。` +
        '注意：当前服务里的数据库连接仍指向旧数据页缓存，必须重启服务（Ctrl+C 后重新 npm start）才会真正生效；' +
        '请在重启前不要再进行保存操作。',
    });
  }),
);

/* ------------------------------------------------------------------ POST /reset */

backupRouter.post(
  '/reset',
  handler(async (_req, res) => {
    checkpoint();
    const preBackupDir = createLocalBackup();
    const warnings: string[] = [];

    // 1) 上传素材清空
    warnings.push(...clearUploads());

    // 2) 数据库：能删文件就删（下次启动重建 + seed）；被占用则退化为清空所有表
    let dbDeleted = false;
    try {
      if (fs.existsSync(DB_FILE)) fs.rmSync(DB_FILE, { force: true });
      dbDeleted = true;
    } catch {
      dbDeleted = false;
    }

    if (dbDeleted) {
      for (const suffix of ['-wal', '-shm'] as const) {
        const p = `${DB_FILE}${suffix}`;
        if (!fs.existsSync(p)) continue;
        try {
          fs.rmSync(p, { force: true });
        } catch {
          warnings.push(`无法删除旧 ${path.basename(p)}（文件被占用）`);
        }
      }
    } else {
      try {
        clearAllTables();
        checkpoint();
        warnings.push('数据库文件正被服务占用，已改为清空所有表数据（重启后会重新写入内置模板）');
      } catch (e) {
        throw new HttpError(
          500,
          'INTERNAL_ERROR',
          `清空数据库失败：${e instanceof Error ? e.message : '未知错误'}。请停止服务后手动删除 data 目录下的数据库文件。`,
        );
      }
    }

    console.log(`[backup] 已清空数据（dbDeleted=${dbDeleted}），恢复前备份 ${preBackupDir}`);

    ok(res, {
      reset: true,
      needRestart: true,
      dbDeleted,
      preBackupDir,
      warnings,
      message:
        `已清空全部数据（清空前备份在 ${preBackupDir}）。` +
        (dbDeleted
          ? '数据库文件已删除，重启服务后会重新初始化内置模板与示例素材。'
          : '数据库文件被运行中的服务占用，已清空所有表数据；建议立刻重启服务以重新初始化内置模板与示例素材。'),
    });
  }),
);
