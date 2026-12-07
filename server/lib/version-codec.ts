/**
 * 版本快照压缩编解码与保留策略（零外部依赖，使用 Node 内置 zlib）：
 * - 大于 4KB 的 DesignDocument JSON 使用 gzip + base64 落库（加 `gz:` 前缀），典型压缩率 80%–90%；
 * - 小文档直接明文存储，读取时 100% 向后兼容历史未压缩版本；
 * - 版本保留策略：保留最近 N 个普通版本，并永久保留用户自定义命名的里程碑版本，防止 SQLite 体积无限膨胀。
 */
import zlib from 'node:zlib';

const GZ_PREFIX = 'gz:';
const COMPRESS_THRESHOLD_BYTES = 4096;
const DEFAULT_ROUTINE_MESSAGES = new Set(['', '保存', '创建', '自动保存']);

/** 编码版本文档文本：超过阈值时透明 gzip 压缩 */
export function encodeVersionDocument(jsonText: string): string {
  if (Buffer.byteLength(jsonText, 'utf8') < COMPRESS_THRESHOLD_BYTES) {
    return jsonText;
  }
  const gz = zlib.gzipSync(Buffer.from(jsonText, 'utf8'), { level: 6 });
  const encoded = `${GZ_PREFIX}${gz.toString('base64')}`;
  return encoded.length < jsonText.length ? encoded : jsonText;
}

/** 解码版本文档文本：自动识别 gz: 压缩前缀或历史纯 JSON */
export function decodeVersionDocument(stored: string): string {
  if (!stored.startsWith(GZ_PREFIX)) return stored;
  const raw = Buffer.from(stored.slice(GZ_PREFIX.length), 'base64');
  return zlib.gunzipSync(raw).toString('utf8');
}

export interface VersionRetentionRow {
  id: string;
  version_no: number;
  message: string;
}

/**
 * 计算应清理的冗余旧版本 ID（纯函数，便于单测）：
 * - 永远保留最新 keepRecent 个版本（默认 50）
 * - 永远保留带有自定义说明的里程碑版本（message 不在默认例行文案集合中）
 * - 仅清理超出 keepRecent 且属于例行「保存」的历史版本
 */
export function selectVersionsToPrune(rowsDesc: VersionRetentionRow[], keepRecent = 50): string[] {
  const cap = Math.max(5, Math.floor(keepRecent));
  if (rowsDesc.length <= cap) return [];
  const toDelete: string[] = [];
  for (let i = cap; i < rowsDesc.length; i += 1) {
    const row = rowsDesc[i];
    const msg = (row.message ?? '').trim();
    if (DEFAULT_ROUTINE_MESSAGES.has(msg)) {
      toDelete.push(row.id);
    }
  }
  return toDelete;
}
