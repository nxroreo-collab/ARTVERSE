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
import { DatabaseSync } from 'node:sqlite';
import { BACKUP_DIR, DATA_DIR, DB_FILE, RASTER_DIR, TMP_DIR, UPLOAD_DIR, closeDatabase, db, reopenDatabase } from '../db.ts';
import { seedIconsIfMissing, seedIfEmpty } from '../seed.ts';
import { badRequest, handler, HttpError, ok } from '../lib/http.ts';
import { readZip as parseZipRaw, type ReadZipEntry, type ReadZipOptions } from '../lib/zip.ts';
import { sanitizeSvg } from '../lib/svg-sanitize.ts';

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

export type { ReadZipEntry };

/**
 * 解析 zip：委托给无 DB 副作用的 server/lib/zip.ts，并把格式错误统一映射为 400 VALIDATION_FAILED。
 */
export function readZip(buf: Buffer, opts?: ReadZipOptions): ReadZipEntry[] {
  try {
    return parseZipRaw(buf, opts);
  } catch (err) {
    throw badRequest(err instanceof Error ? err.message : '无效的 zip 备份文件');
  }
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

/** 把当前数据库与上传素材复制到 data/backups/backup-<时间戳>/，返回目录路径 */
function createLocalBackup(): string {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const base = path.join(BACKUP_DIR, `backup-${timestamp()}`);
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
     DELETE FROM auth_sessions;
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

/**
 * 生成一份事务一致且已脱敏的数据库备份字节：
 * - 通过 SQLite VACUUM INTO 在临时目录落盘独立单文件快照（不锁活库、无需附带 -wal）
 * - 清除临时快照里的 ai_settings.api_key 与 auth_sessions，防止备份包泄露外部大模型密钥与在线会话
 */
function buildSanitizedDbSnapshot(): { data: Buffer; mtime: Date; sanitized: boolean } | null {
  if (!existsFile(DB_FILE)) return null;
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const tmpFile = path.join(TMP_DIR, `backup-snap-${timestamp()}-${Math.random().toString(36).slice(2, 8)}.db`);
  try {
    const escaped = tmpFile.replace(/'/g, "''");
    try {
      db.exec(`VACUUM INTO '${escaped}'`);
    } catch {
      checkpoint();
      fs.copyFileSync(DB_FILE, tmpFile);
    }
    const snap = new DatabaseSync(tmpFile);
    try {
      snap.exec(`
        UPDATE ai_settings SET api_key = '' WHERE api_key <> '';
        DELETE FROM auth_sessions;
      `);
    } finally {
      snap.close();
    }
    return { data: fs.readFileSync(tmpFile), mtime: new Date(), sanitized: true };
  } catch (e) {
    console.warn('[backup] 生成脱敏快照失败，回退为直接打包（请妥善保管备份包）:', e instanceof Error ? e.message : e);
    return { data: fs.readFileSync(DB_FILE), mtime: fs.statSync(DB_FILE).mtime, sanitized: false };
  } finally {
    for (const suffix of ['', '-wal', '-shm'] as const) {
      try {
        if (fs.existsSync(`${tmpFile}${suffix}`)) fs.rmSync(`${tmpFile}${suffix}`, { force: true });
      } catch {
        /* 忽略临时文件清理错误 */
      }
    }
  }
}

backupRouter.get(
  '/backup',
  handler(async (_req, res) => {
    checkpoint();

    const entries: ZipEntry[] = [];
    const snapshot = buildSanitizedDbSnapshot();
    if (snapshot) {
      entries.push({ name: 'artverse.db', data: snapshot.data, mtime: snapshot.mtime });
    }
    // 仅当脱敏单文件快照降级回直接读原库且 WAL 非空时，才附带 -wal
    if (snapshot && !snapshot.sanitized) {
      const walPath = `${DB_FILE}-wal`;
      if (existsFile(walPath)) {
        const stat = fs.statSync(walPath);
        if (stat.size > 0) entries.push({ name: 'artverse.db-wal', data: fs.readFileSync(walPath), mtime: stat.mtime });
      }
    }
    entries.push(...collectUploadEntries());

    const zip = writeZip(entries);
    const filename = `artverse-backup-${timestamp()}.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(zip.length));
    res.setHeader('Cache-Control', 'no-store');
    res.end(zip);
    console.log(`[backup] 导出备份 ${filename}（${zip.length} 字节，${entries.length} 个文件，sanitized=${Boolean(snapshot?.sanitized)}，db ${fileHash(zip).slice(0, 8)}）`);
  }),
);

/* ------------------------------------------------------------------ POST /restore */

const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii');
const ALLOWED_RESTORE_UPLOAD_EXTS = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'svg',
  'avif',
  'bmp',
  'ttf',
  'otf',
  'woff',
  'woff2',
  'json',
]);

/** 在关闭现有数据库之前，用临时库实例校验待恢复的 artverse.db 完整性与基本结构 */
function validateRestoreDatabase(dbData: Buffer): void {
  if (dbData.length < 16 || !dbData.subarray(0, 16).equals(SQLITE_MAGIC)) {
    throw badRequest('备份包中的 artverse.db 不是有效的 SQLite 数据库文件');
  }
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const tmpFile = path.join(TMP_DIR, `restore-check-${timestamp()}-${Math.random().toString(36).slice(2, 8)}.db`);
  let conn: DatabaseSync | null = null;
  try {
    fs.writeFileSync(tmpFile, dbData);
    conn = new DatabaseSync(tmpFile);
    const checkRow = conn.prepare('PRAGMA quick_check').get() as Record<string, unknown> | undefined;
    const checkVal = checkRow ? String(Object.values(checkRow)[0] ?? '') : '';
    if (checkVal.toLowerCase() !== 'ok') {
      throw badRequest(`备份包中的数据库完整性校验失败（${checkVal || 'unknown'}）`);
    }
    const designsTable = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'designs'").get();
    if (!designsTable) {
      throw badRequest('备份包中的数据库缺少 designs 表，不是有效的绘界备份');
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw badRequest(`备份包中的数据库无法打开或已损坏：${err instanceof Error ? err.message : '未知错误'}`);
  } finally {
    if (conn) {
      try {
        conn.close();
      } catch {
        /* 忽略关闭错误 */
      }
    }
    for (const suffix of ['', '-wal', '-shm'] as const) {
      try {
        if (fs.existsSync(`${tmpFile}${suffix}`)) fs.rmSync(`${tmpFile}${suffix}`, { force: true });
      } catch {
        /* 忽略临时文件清理错误 */
      }
    }
  }
}

/** 将 staging 目录内容移动至目标目录（优先 rename，跨盘失败则 copy + 删除） */
function moveDirContents(srcDir: string, destDir: string): void {
  if (!fs.existsSync(srcDir)) return;
  const items = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const item of items) {
    const src = path.join(srcDir, item.name);
    const dest = path.join(destDir, item.name);
    if (item.isDirectory()) {
      fs.mkdirSync(dest, { recursive: true });
      moveDirContents(src, dest);
      try {
        fs.rmdirSync(src);
      } catch {
        /* 忽略空目录清理错误 */
      }
    } else if (item.isFile()) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      try {
        fs.renameSync(src, dest);
      } catch {
        fs.copyFileSync(src, dest);
        fs.rmSync(src, { force: true });
      }
    }
  }
}

/** 恢复中途失败时，从 preBackupDir 回滚数据库与素材文件并重新打开数据库连接 */
function rollbackFromPreBackup(preBackupDir: string): void {
  try {
    closeDatabase();
  } catch {
    /* 忽略关闭异常 */
  }
  for (const suffix of ['-wal', '-shm'] as const) {
    const p = `${DB_FILE}${suffix}`;
    if (fs.existsSync(p)) fs.rmSync(p, { force: true });
  }
  const backupDb = path.join(preBackupDir, 'artverse.db');
  if (existsFile(backupDb)) {
    fs.copyFileSync(backupDb, DB_FILE);
  }
  for (const suffix of ['-wal', '-shm'] as const) {
    const src = path.join(preBackupDir, `artverse.db${suffix}`);
    if (existsFile(src)) fs.copyFileSync(src, `${DB_FILE}${suffix}`);
  }
  clearUploads();
  const backupUploads = path.join(preBackupDir, 'uploads');
  if (fs.existsSync(backupUploads)) {
    fs.cpSync(backupUploads, UPLOAD_DIR, { recursive: true, force: true });
  }
  const backupRaster = path.join(preBackupDir, 'raster');
  if (fs.existsSync(backupRaster)) {
    fs.cpSync(backupRaster, RASTER_DIR, { recursive: true, force: true });
  }
  reopenDatabase();
}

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

    // 在关闭现有库之前先校验备份库完整性
    validateRestoreDatabase(dbEntry.data);

    const warnings: string[] = [];
    if (entries.some((e) => e.name.replace(/\\/g, '/') === 'artverse.db-wal')) {
      warnings.push('备份包内含有 artverse.db-wal（未落盘的数据库增量），恢复时已忽略；如果恢复后数据不全，请用备份方工具的完整快照重试');
    }

    const rawUploadEntries = entries
      .map((e) => ({ rel: e.name.replace(/\\/g, '/'), data: e.data }))
      .filter((e) => e.rel.startsWith('uploads/') && e.rel.length > 'uploads/'.length)
      .map((e) => ({ rel: e.rel.slice('uploads/'.length), data: e.data }));
    const uploadEntries: { rel: string; data: Buffer }[] = [];
    for (const item of rawUploadEntries) {
      const ext = path.posix.extname(item.rel).slice(1).toLowerCase();
      if (!ALLOWED_RESTORE_UPLOAD_EXTS.has(ext)) {
        warnings.push(`已跳过不支持的上传文件类型：uploads/${item.rel}`);
        continue;
      }
      const data = ext === 'svg' ? Buffer.from(sanitizeSvg(item.data.toString('utf8')), 'utf8') : item.data;
      uploadEntries.push({ rel: item.rel, data });
    }

    const rasterEntries = entries
      .map((e) => ({ rel: e.name.replace(/\\/g, '/'), data: e.data }))
      .filter((e) => e.rel.startsWith('raster/') && e.rel.length > 'raster/'.length)
      .map((e) => ({ rel: e.rel.slice('raster/'.length), data: e.data }));

    fs.mkdirSync(TMP_DIR, { recursive: true });
    const stagingDir = path.join(TMP_DIR, `restore-stage-${timestamp()}-${Math.random().toString(36).slice(2, 8)}`);
    const stagingUploadsDir = path.join(stagingDir, 'uploads');
    const stagingRasterDir = path.join(stagingDir, 'raster');

    let reopenedCleanly = false;
    let replace: { method: string };
    let preBackupDir = '';

    try {
      // 先在 staging 目录校验路径并落盘所有待恢复素材
      fs.mkdirSync(stagingUploadsDir, { recursive: true });
      fs.mkdirSync(stagingRasterDir, { recursive: true });
      for (const item of uploadEntries) {
        const dest = resolveSafeTarget(stagingUploadsDir, item.rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, item.data);
      }
      for (const item of rasterEntries) {
        const dest = resolveSafeTarget(stagingRasterDir, item.rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, item.data);
      }

      // 先备份当前数据，再动任何文件
      preBackupDir = createLocalBackup();
      checkpoint();

      // 关键：在替换数据库文件前先安全关闭 SQLite 连接（释放 Windows 文件锁），替换后再自动重连并跑幂等迁移
      try {
        closeDatabase();
        replace = replaceDatabase(dbEntry.data);

        for (const suffix of ['-wal', '-shm'] as const) {
          const p = `${DB_FILE}${suffix}`;
          if (!fs.existsSync(p)) continue;
          try {
            fs.rmSync(p, { force: true });
          } catch {
            warnings.push(`无法删除旧 ${path.basename(p)}（文件被占用）`);
          }
        }

        warnings.push(...clearUploads());
        moveDirContents(stagingUploadsDir, UPLOAD_DIR);
        moveDirContents(stagingRasterDir, RASTER_DIR);

        reopenDatabase();
        reopenedCleanly = true;
      } catch (err) {
        // 若替换数据库/素材或 reopenDatabase 失败，从 preBackupDir 回滚
        try {
          rollbackFromPreBackup(preBackupDir);
        } catch {
          /* 忽略回滚二次异常 */
        }
        throw err;
      }
    } finally {
      try {
        if (fs.existsSync(stagingDir)) fs.rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        /* 忽略 staging 目录清理错误 */
      }
    }

    console.log(`[backup] 从备份恢复：db ${dbEntry.data.length} 字节（${replace.method}，reopened=${reopenedCleanly}），素材 ${uploadEntries.length} 个，像素图层 ${rasterEntries.length} 个，恢复前备份 ${preBackupDir}`);

    ok(res, {
      restored: true,
      needRestart: !reopenedCleanly,
      preBackupDir,
      dbBytes: dbEntry.data.length,
      dbReplaceMethod: replace.method,
      uploadsRestored: uploadEntries.length,
      rastersRestored: rasterEntries.length,
      warnings,
      message: reopenedCleanly
        ? `恢复完成并已自动重连数据库（数据库 ${dbEntry.data.length} 字节、素材 ${uploadEntries.length} 个、像素图层 ${rasterEntries.length} 个，恢复前数据已备份到 ${preBackupDir}）。刷新页面即可使用最新数据，无需重启服务。`
        : `恢复完成（恢复前数据已备份到 ${preBackupDir}），建议重启服务后刷新页面。`,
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

    // 2) 安全关闭数据库 → 删除文件 → 重建空库并自动回填内置模板与素材
    let dbDeleted = false;
    let reinitialized = false;
    try {
      closeDatabase();
      if (fs.existsSync(DB_FILE)) fs.rmSync(DB_FILE, { force: true });
      for (const suffix of ['-wal', '-shm'] as const) {
        const p = `${DB_FILE}${suffix}`;
        if (fs.existsSync(p)) fs.rmSync(p, { force: true });
      }
      dbDeleted = true;
      reopenDatabase();
      seedIfEmpty();
      seedIconsIfMissing();
      reinitialized = true;
    } catch {
      try {
        reopenDatabase();
        clearAllTables();
        checkpoint();
        seedIfEmpty();
        seedIconsIfMissing();
        reinitialized = true;
        warnings.push('数据库文件被外部进程占用，已改为清空所有表并重新初始化内置素材');
      } catch (e) {
        throw new HttpError(
          500,
          'INTERNAL_ERROR',
          `清空数据库失败：${e instanceof Error ? e.message : '未知错误'}。请停止服务后手动删除 data 目录下的数据库文件。`,
        );
      }
    }

    console.log(`[backup] 已清空数据（dbDeleted=${dbDeleted}，reinitialized=${reinitialized}），恢复前备份 ${preBackupDir}`);

    ok(res, {
      reset: true,
      needRestart: !reinitialized,
      dbDeleted,
      preBackupDir,
      warnings,
      message: reinitialized
        ? `已清空全部数据并重新初始化内置模板与示例素材（清空前备份在 ${preBackupDir}），刷新页面即可继续使用。`
        : `已清空全部数据（清空前备份在 ${preBackupDir}），建议重启服务。`,
    });
  }),
);
