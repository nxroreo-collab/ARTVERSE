/**
 * 本地数据层：Node 内置 node:sqlite，零外部依赖，无需 Docker。
 * 数据文件落在 data/artverse.db，上传文件落在 data/uploads/。
 *
 * 设计说明（对应 docs/03-数据库设计.md 的收敛版）：
 * - 设计内容整体存 designs.document 的 JSON 文本，不做元素行级拆表；
 * - design_versions 存显式保存的历史快照，与设计本体的 version_no 联动；
 * - 首版单人使用，所有表不带 org_id；多租户字段的扩展位在 api-types 层预留。
 */
import './lib/env-bootstrap.ts';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
// 允许测试把数据目录指向临时路径（cwd 仍需留在仓库根，才能找到 dist/）
export const DATA_DIR = process.env.ARTVERSE_DATA_DIR ? path.resolve(process.env.ARTVERSE_DATA_DIR) : path.join(ROOT, 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
export const RASTER_DIR = path.join(DATA_DIR, 'raster');
export const TMP_DIR = path.join(DATA_DIR, 'tmp');
export const BACKUP_DIR = path.join(DATA_DIR, 'backups');
export const LOG_DIR = path.join(DATA_DIR, 'logs');

for (const dir of [DATA_DIR, UPLOAD_DIR, RASTER_DIR, TMP_DIR, BACKUP_DIR, LOG_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

export const DB_FILE = process.env.ARTVERSE_DB ?? path.join(DATA_DIR, 'artverse.db');

const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS projects (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  customer    TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'planning',
  description TEXT NOT NULL DEFAULT '',
  color       TEXT NOT NULL DEFAULT '#3b82f6',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS designs (
  id           TEXT PRIMARY KEY,
  project_id   TEXT REFERENCES projects(id) ON DELETE SET NULL,
  name         TEXT NOT NULL,
  template_id  TEXT,
  width        REAL NOT NULL,
  height       REAL NOT NULL,
  unit         TEXT NOT NULL DEFAULT 'mm',
  document     TEXT NOT NULL,
  thumbnail    TEXT,
  node_count   INTEGER NOT NULL DEFAULT 0,
  version_no   INTEGER NOT NULL DEFAULT 1,
  draft_revision INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS design_versions (
  id         TEXT PRIMARY KEY,
  design_id  TEXT NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL,
  document   TEXT NOT NULL,
  message    TEXT NOT NULL DEFAULT '',
  node_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS templates (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  category    TEXT NOT NULL,
  tags        TEXT NOT NULL DEFAULT '[]',
  width       REAL NOT NULL,
  height      REAL NOT NULL,
  unit        TEXT NOT NULL DEFAULT 'mm',
  document    TEXT NOT NULL,
  thumbnail   TEXT,
  built_in    INTEGER NOT NULL DEFAULT 0,
  usage_count INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assets (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  category   TEXT NOT NULL DEFAULT '图片',
  tags       TEXT NOT NULL DEFAULT '[]',
  mime_type  TEXT NOT NULL,
  size       INTEGER NOT NULL DEFAULT 0,
  filename   TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_designs_project ON designs(project_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_designs_updated ON designs(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_versions_design ON design_versions(design_id, version_no DESC);
CREATE INDEX IF NOT EXISTS idx_templates_category ON templates(category, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_assets_category ON assets(category, created_at DESC);

/* ---------------------------------------------------------- 协作与版本（五） */

-- 批注：挂在「设计 × 画板 × 节点」上；x/y 是设计文档坐标系里的点，可为空（整稿批注）
CREATE TABLE IF NOT EXISTS comments (
  id         TEXT PRIMARY KEY,
  design_id  TEXT NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
  page_id    TEXT,
  node_id    TEXT,
  x          REAL,
  y          REAL,
  author     TEXT NOT NULL DEFAULT '匿名',
  role       TEXT NOT NULL DEFAULT 'designer',
  content    TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 分享链接：只存 token 的 sha256 hex，明文只在创建响应里返回一次
CREATE TABLE IF NOT EXISTS share_links (
  id          TEXT PRIMARY KEY,
  design_id   TEXT NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
  token       TEXT NOT NULL,
  permissions TEXT NOT NULL DEFAULT '["view"]',
  expires_at  TEXT,
  created_at  TEXT NOT NULL,
  revoked_at  TEXT
);

-- 审阅：一次送审一条，version_no 冗余存一份方便时间线展示
CREATE TABLE IF NOT EXISTS reviews (
  id         TEXT PRIMARY KEY,
  design_id  TEXT NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
  version_id TEXT,
  version_no INTEGER NOT NULL DEFAULT 0,
  status     TEXT NOT NULL DEFAULT 'pending',
  requester  TEXT NOT NULL DEFAULT '',
  reviewer   TEXT NOT NULL DEFAULT '',
  comment    TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  decided_at TEXT
);

-- 活动流：只追加，保存设计、批注、审阅、分享、恢复等动作
CREATE TABLE IF NOT EXISTS activity_logs (
  id         TEXT PRIMARY KEY,
  design_id  TEXT NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
  action     TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',
  actor      TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

-- 交付物：审阅通过后生成待确认记录，确认流程留给后续版本
CREATE TABLE IF NOT EXISTS deliverables (
  id           TEXT PRIMARY KEY,
  design_id    TEXT NOT NULL REFERENCES designs(id) ON DELETE CASCADE,
  version_no   INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'pending',
  confirmed_by TEXT NOT NULL DEFAULT '',
  confirmed_at TEXT,
  created_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_comments_design ON comments(design_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_comments_status ON comments(design_id, status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_share_token ON share_links(token);
CREATE INDEX IF NOT EXISTS idx_share_design ON share_links(design_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reviews_design ON reviews(design_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_design ON activity_logs(design_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_deliverables_design ON deliverables(design_id, created_at DESC);

/* ---------------------------------------------------------- 品牌中心 / AI / 开放平台 */

CREATE TABLE IF NOT EXISTS brands (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  colors       TEXT NOT NULL DEFAULT '[]',
  fonts        TEXT NOT NULL DEFAULT '[]',
  logo_asset_id TEXT,
  logo_src     TEXT,
  safe_margin  REAL NOT NULL DEFAULT 10,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_settings (
  id          TEXT PRIMARY KEY,
  provider    TEXT NOT NULL DEFAULT 'offline',
  endpoint    TEXT NOT NULL DEFAULT '',
  model       TEXT NOT NULL DEFAULT '',
  api_key     TEXT NOT NULL DEFAULT '',
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  key_hash     TEXT NOT NULL,
  key_prefix   TEXT NOT NULL,
  scopes       TEXT NOT NULL DEFAULT '["read","write"]',
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at   TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_api_keys_hash ON api_keys(key_hash);

/* ---------------------------------------------------------- 系统运行配置与访问会话 */

CREATE TABLE IF NOT EXISTS system_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id           TEXT PRIMARY KEY,
  token_hash   TEXT NOT NULL,
  label        TEXT NOT NULL DEFAULT '',
  ip           TEXT NOT NULL DEFAULT '',
  user_agent   TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at   TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_sessions_token ON auth_sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);
`;

/* ------------------------------------------------------------------ 连接与迁移 */

/**
 * 幂等加列迁移：只 ADD COLUMN，不重建表，老库数据原样保留。
 * 新列必须可空或带默认值，这样 seed.ts 与历史 INSERT 不用改也能跑。
 */
function ensureColumn(conn: DatabaseSync, table: string, column: string, ddl: string): void {
  const columns = conn.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (columns.some((c) => c.name === column)) return;
  conn.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}

export function initDatabase(conn: DatabaseSync): void {
  conn.exec(SCHEMA_SQL);
  ensureColumn(conn, 'designs', 'draft_revision', 'draft_revision INTEGER NOT NULL DEFAULT 0');
  conn.exec(`
    CREATE TRIGGER IF NOT EXISTS designs_track_draft_revision
    AFTER UPDATE OF document, version_no ON designs
    WHEN NEW.document IS NOT OLD.document OR NEW.version_no <> OLD.version_no
    BEGIN
      UPDATE designs SET draft_revision = CASE WHEN NEW.version_no <> OLD.version_no THEN 0 ELSE OLD.draft_revision + 1 END
      WHERE id = NEW.id;
    END;
  `);
  ensureColumn(conn, 'templates', 'source_design_id', 'source_design_id TEXT');
  ensureColumn(conn, 'templates', 'updated_at', "updated_at TEXT NOT NULL DEFAULT ''");
  conn.exec(`UPDATE templates SET updated_at = created_at WHERE updated_at IS NULL OR updated_at = ''`);
  ensureColumn(conn, 'assets', 'favorite', 'favorite INTEGER NOT NULL DEFAULT 0');
  ensureColumn(conn, 'assets', 'used_at', 'used_at TEXT');
  ensureColumn(conn, 'assets', 'license', "license TEXT NOT NULL DEFAULT '自有'");
  ensureColumn(conn, 'assets', 'signature', 'signature TEXT');
  ensureColumn(conn, 'assets', 'scope', "scope TEXT NOT NULL DEFAULT 'library'");
  conn.exec('CREATE INDEX IF NOT EXISTS idx_assets_scope ON assets(scope, category, created_at DESC)');
}

let raw: DatabaseSync = new DatabaseSync(DB_FILE);
let dbClosed = false;
initDatabase(raw);

/** 安全关闭当前 SQLite 连接（供备份恢复/重置在原子替换文件前释放 Windows 文件句柄） */
export function closeDatabase(): void {
  systemSettingsCache.clear();
  if (dbClosed) return;
  try {
    raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    /* 忽略关闭前 checkpoint 异常 */
  }
  raw.close();
  dbClosed = true;
  txDepth = 0;
}

/** 重新打开 SQLite 连接并执行幂等迁移（恢复旧版本备份后自动补齐新表/新列） */
export function reopenDatabase(): void {
  systemSettingsCache.clear();
  if (!dbClosed) {
    closeDatabase();
  }
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  const conn = new DatabaseSync(DB_FILE);
  try {
    initDatabase(conn);
  } catch (e) {
    try {
      conn.close();
    } catch {
      /* 忽略关闭异常 */
    }
    throw e;
  }
  raw = conn;
  dbClosed = false;
  txDepth = 0;
}

/**
 * 类型适配层：node:sqlite 的返回值是 Record<string, SQLOutputValue>，
 * 与我们的行类型不构成结构重叠，因此在这里统一收口。
 * 业务代码保持 `db.prepare(sql).all(...)` 的写法，行类型由调用方断言。
 */
interface CompatStatement {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): unknown;
}

export const db = {
  prepare(sql: string): CompatStatement {
    return raw.prepare(sql) as unknown as CompatStatement;
  },
  exec(sql: string): void {
    raw.exec(sql);
  },
};

/**
 * 同步事务包裹器：确保 designs + design_versions 等多表写入原子落库。
 * 支持嵌套调用：外层使用 BEGIN IMMEDIATE / COMMIT / ROLLBACK，内层使用 SAVEPOINT 支持部分回滚。
 */
let txDepth = 0;
export function runInTransaction<T>(fn: () => T): T {
  const depth = txDepth;
  const isOuter = depth === 0;
  const savepoint = `sp_${depth}`;
  if (isOuter) {
    raw.exec('BEGIN IMMEDIATE');
  } else {
    raw.exec(`SAVEPOINT ${savepoint}`);
  }
  txDepth = depth + 1;
  try {
    const result = fn();
    if (isOuter) {
      raw.exec('COMMIT');
    } else {
      raw.exec(`RELEASE SAVEPOINT ${savepoint}`);
    }
    return result;
  } catch (err) {
    if (isOuter) {
      try {
        raw.exec('ROLLBACK');
      } catch {
        /* 忽略回滚失败 */
      }
    } else {
      try {
        raw.exec(`ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`);
      } catch {
        /* 忽略嵌套回滚失败 */
      }
    }
    throw err;
  } finally {
    txDepth = depth;
  }
}

/* ------------------------------------------------------------------ 行类型 */

export interface ProjectRow {
  id: string;
  name: string;
  customer: string;
  status: string;
  description: string;
  color: string;
  created_at: string;
  updated_at: string;
  design_count?: number;
}

export interface DesignRow {
  id: string;
  project_id: string | null;
  name: string;
  template_id: string | null;
  width: number;
  height: number;
  unit: string;
  document: string;
  thumbnail: string | null;
  node_count: number;
  version_no: number;
  draft_revision: number;
  created_at: string;
  updated_at: string;
}

export interface VersionRow {
  id: string;
  design_id: string;
  version_no: number;
  document: string;
  message: string;
  node_count: number;
  created_at: string;
}

export interface TemplateRow {
  id: string;
  name: string;
  category: string;
  tags: string;
  width: number;
  height: number;
  unit: string;
  document: string;
  thumbnail: string | null;
  built_in: number;
  usage_count: number;
  source_design_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface AssetRow {
  id: string;
  name: string;
  category: string;
  tags: string;
  mime_type: string;
  size: number;
  filename: string;
  created_at: string;
  /** 1 = 收藏，0 = 未收藏 */
  favorite: number;
  /** 最近一次被插入画布的时间（ISO），从未使用为 NULL */
  used_at: string | null;
  /** 授权类型：自有 / 平台 / CC0 / 商用已购 / 仅内部 */
  license: string;
  /** 颜色签名 JSON 字符串：{ c: [r,g,b, r,g,b, r,g,b], ar: 宽高比 } */
  signature: string | null;
}

/* ------------------------------------------------------------------ 小工具 */

export function nowIso(): string {
  return new Date().toISOString();
}

export function parseTags(raw2: string): string[] {
  try {
    const v = JSON.parse(raw2);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function like(q: string): string {
  return `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

const systemSettingsCache = new Map<string, string | null>();

export function getSystemSetting(key: string): string | null {
  if (systemSettingsCache.has(key)) {
    return systemSettingsCache.get(key) ?? null;
  }
  const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as { value: string } | undefined;
  const val = row ? row.value : null;
  systemSettingsCache.set(key, val);
  return val;
}

export function getSystemSettingCached(key: string): string | null {
  return getSystemSetting(key);
}

export function setSystemSetting(key: string, value: string): void {
  const now = nowIso();
  db.prepare(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, now);
  systemSettingsCache.set(key, value);
}

export function deleteSystemSetting(key: string): void {
  db.prepare('DELETE FROM system_settings WHERE key = ?').run(key);
  systemSettingsCache.set(key, null);
}
