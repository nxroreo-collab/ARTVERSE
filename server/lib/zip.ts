import zlib from 'node:zlib';

/**
 * 极简 ZIP 读写工具：写入采用 STORE（不压缩），读取兼容 STORE 与 DEFLATE，零外部依赖。
 *
 * 为什么自己写：本地版不引用 archiver/jszip，导出包只需要「把几段 UTF-8 文本
 * 原样装进去」，STORE 方式体积略大但实现 60 行、可审计、不会有原生依赖。
 *
 * 中文文件名处理：
 * - 文件名按 UTF-8 编码；
 * - 通用目的位 bit 11（0x0800，UTF-8 flag）在本地头与中央目录里都置位，
 *   这样 Windows 资源管理器 / PowerShell Expand-Archive / 7-Zip / macOS 归档工具
 *   都会按 UTF-8 解码，不会出现 GBK 乱码。
 *
 * 已知边界：单文件与总包均需 < 4 GiB（ZIP32 限制）；不支持加密、注释、目录条目。
 */
export interface ZipEntryInput {
  /** 归档内路径，统一用 `/` 分隔，如 `versions/v2.json` */
  name: string;
  data: string | Buffer | Uint8Array;
  /** 修改时间，默认当前时间（DOS 时间只有 2 秒精度） */
  date?: Date;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** 标准 CRC-32（IEEE 802.3，ZIP 用） */
export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** JS Date → MS-DOS 的 date/time 两个 16 位字段（按 UTC 取值，保证同一份数据可复现） */
function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.min(2107, Math.max(1980, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  return {
    time: (hours << 11) | (minutes << 5) | seconds,
    date: ((year - 1980) << 9) | (month << 5) | day,
  };
}

function normalizeName(name: string): string {
  const normalized = name.replace(/\\/g, '/').replace(/^\/+/, '');
  if (normalized === '') throw new Error('ZIP 条目名不能为空');
  if (Buffer.byteLength(normalized, 'utf8') > 0xffff) throw new Error(`ZIP 条目名过长: ${normalized}`);
  return normalized;
}

/** 生成 ZIP 二进制（STORE 模式，UTF-8 文件名） */
export function createZip(entries: ZipEntryInput[]): Buffer {
  if (entries.length > 0xffff) throw new Error('ZIP 条目数超过 65535');

  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  const seen = new Set<string>();
  let localOffset = 0;

  for (const entry of entries) {
    const name = normalizeName(entry.name);
    if (seen.has(name)) throw new Error(`ZIP 条目重复: ${name}`);
    seen.add(name);

    const nameBytes = Buffer.from(name, 'utf8');
    const data = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : Buffer.from(entry.data);
    if (data.length > 0xffffffff) throw new Error(`ZIP 条目超过 4 GiB: ${name}`);
    const crc = crc32(data);
    const { time, date } = dosDateTime(entry.date ?? new Date());

    // 本地文件头 30 字节 + 文件名 + 数据（STORE 无压缩数据）
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // 签名
    local.writeUInt16LE(20, 4); // 解压所需版本 2.0
    local.writeUInt16LE(0x0800, 6); // bit 11：文件名为 UTF-8
    local.writeUInt16LE(0, 8); // 压缩方法 0 = STORE
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); // 压缩后大小
    local.writeUInt32LE(data.length, 22); // 原始大小
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28); // extra 长度
    localChunks.push(local, nameBytes, data);

    // 中央目录记录 46 字节 + 文件名
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); // 签名
    central.writeUInt16LE(20, 4); // 生成版本 2.0（MS-DOS）
    central.writeUInt16LE(20, 6); // 解压所需版本 2.0
    central.writeUInt16LE(0x0800, 8); // bit 11：文件名为 UTF-8
    central.writeUInt16LE(0, 10); // 压缩方法 STORE
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20); // 压缩后大小
    central.writeUInt32LE(data.length, 24); // 原始大小
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // 起始磁盘
    central.writeUInt16LE(0, 36); // 内部属性
    central.writeUInt32LE(0, 38); // 外部属性
    central.writeUInt32LE(localOffset, 42); // 本地头偏移
    centralChunks.push(central, nameBytes);

    localOffset += local.length + nameBytes.length + data.length;
  }

  const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  if (localOffset > 0xffffffff) throw new Error('ZIP 包体超过 4 GiB');

  // 中央目录结束记录 22 字节
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // 签名
  eocd.writeUInt16LE(0, 4); // 当前磁盘号
  eocd.writeUInt16LE(0, 6); // 中央目录起始磁盘号
  eocd.writeUInt16LE(entries.length, 8); // 本磁盘条目数
  eocd.writeUInt16LE(entries.length, 10); // 总条目数
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(localOffset, 16); // 中央目录偏移
  eocd.writeUInt16LE(0, 20); // 注释长度

  return Buffer.concat([...localChunks, ...centralChunks, eocd]);
}

export interface ReadZipEntry {
  name: string;
  data: Buffer;
}

export interface ReadZipOptions {
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

const DEFAULT_MAX_ENTRIES = 10_000;
const DEFAULT_MAX_ENTRY_BYTES = 256 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 512 * 1024 * 1024;

/**
 * 解析 ZIP：从 EOCD 定位中央目录并按 local header 偏移提取数据，支持 STORE 与 DEFLATE。
 * 纯函数实现（无 Express/DB 副作用），供 backup 模块与测试共同复用。
 */
export function readZip(buf: Buffer, opts?: ReadZipOptions): ReadZipEntry[] {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('不是有效的 zip：文件太小');

  const maxEntries = opts?.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxEntryBytes = opts?.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
  const maxTotalBytes = opts?.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;

  let eocd = -1;
  const scanFrom = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= scanFrom; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是有效的 zip：找不到中央目录');

  const total = buf.readUInt16LE(eocd + 10);
  if (total > maxEntries) throw new Error(`zip 条目数超过上限（${maxEntries}）`);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > buf.length) throw new Error('zip 文件结构损坏（中央目录越界）');

  const entries: ReadZipEntry[] = [];
  let totalBytes = 0;
  let p = cdOffset;
  for (let i = 0; i < total; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) {
      throw new Error('zip 中央目录损坏');
    }
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const extAttr = buf.readUInt32LE(p + 38);
    const localOffset = buf.readUInt32LE(p + 42);

    if (p + 46 + nameLen + extraLen + commentLen > buf.length) {
      throw new Error('zip 中央目录越界');
    }

    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;

    if (!name || name.endsWith('/')) continue;
    // 跳过 Unix 符号链接条目（S_IFLNK = 0o120000）
    if (((extAttr >>> 16) & 0o170000) === 0o120000) continue;

    if (uncompSize > maxEntryBytes) {
      throw new Error(`zip 条目大小超过单文件上限（${maxEntryBytes} 字节）：${name}`);
    }
    const remaining = maxTotalBytes - totalBytes;
    if (uncompSize > remaining) {
      throw new Error(`zip 解压总大小超过上限（${maxTotalBytes} 字节）`);
    }

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`zip 条目损坏：${name}`);
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > buf.length) throw new Error(`zip 条目数据越界：${name}`);

    const raw = buf.subarray(dataStart, dataStart + compSize);
    const maxOutputLength = Math.min(maxEntryBytes, remaining);
    let data: Buffer;
    if (method === 0) {
      if (raw.length > maxOutputLength) {
        throw new Error(`zip 条目大小超过限制：${name}`);
      }
      data = Buffer.from(raw);
    } else if (method === 8) {
      try {
        data = zlib.inflateRawSync(raw, { maxOutputLength });
      } catch {
        throw new Error(`zip 条目解压失败或超过大小上限：${name}`);
      }
    } else {
      throw new Error(`不支持的 zip 压缩方式：${method}（仅支持 STORE / DEFLATE）`);
    }

    if (data.length !== uncompSize || crc32(data) !== crc) {
      throw new Error(`zip 条目校验失败（大小或 CRC 不匹配）：${name}`);
    }

    totalBytes += data.length;
    if (totalBytes > maxTotalBytes) {
      throw new Error(`zip 解压总大小超过上限（${maxTotalBytes} 字节）`);
    }

    entries.push({ name, data });
  }

  return entries;
}
