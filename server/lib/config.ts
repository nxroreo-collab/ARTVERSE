/**
 * 工作区运行配置加载器（零外部依赖）。
 *
 * 约定：
 * - 非测试态（NODE_ENV !== 'test'）时自动加载 <cwd>/.env；
 * - 命令行 / 父进程已显式传入的环境变量优先级最高，不会被 .env 覆盖；
 * - API 集成测试以临时目录作为 cwd，E2E 测试带 NODE_ENV=test，因此两者均完全隔离，不受仓库 .env 影响。
 */
import fs from 'node:fs';
import path from 'node:path';

export interface EnvLoadResult {
  loaded: boolean;
  file: string;
  keys: string[];
}

const ENV_LINE_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/;

export function parseEnvContent(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = rawLine.match(ENV_LINE_RE);
    if (!match) continue;
    const key = match[1];
    let val = match[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    } else {
      // 去掉未加引号时的行尾注释（要求 # 前有空白）
      const hashIdx = val.search(/\s+#/);
      if (hashIdx >= 0) val = val.slice(0, hashIdx).trim();
    }
    out[key] = val;
  }
  return out;
}

/** 启动早期加载当前工作目录下的 .env（不覆盖已存在的环境变量） */
export function loadWorkspaceEnv(cwd = process.cwd()): EnvLoadResult {
  const file = path.join(cwd, '.env');
  if (process.env.NODE_ENV === 'test' || !fs.existsSync(file)) {
    return { loaded: false, file, keys: [] };
  }
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return { loaded: false, file, keys: [] };
  }
  const parsed = parseEnvContent(raw);
  const loadedKeys: string[] = [];
  for (const [k, v] of Object.entries(parsed)) {
    if (process.env[k] === undefined) {
      process.env[k] = v;
      loadedKeys.push(k);
    }
  }
  return { loaded: true, file, keys: loadedKeys };
}

function formatEnvValue(value: string): string {
  if (/[\s#"'`]/.test(value)) {
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return value;
}

/** 原子更新工作区 .env 中的指定键值（保留原有注释与未提及的配置项） */
export function upsertWorkspaceEnv(updates: Record<string, string>, cwd = process.cwd()): string {
  const file = path.join(cwd, '.env');
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const lines = existing ? existing.split(/\r?\n/) : ['# 绘界 ARTVERSE · 工作区运行配置'];
  const remaining = new Map<string, string>(Object.entries(updates));

  const nextLines = lines.map((line) => {
    const match = line.match(ENV_LINE_RE);
    if (!match) return line;
    const key = match[1];
    if (!remaining.has(key)) return line;
    const nextVal = remaining.get(key)!;
    remaining.delete(key);
    return `${key}=${formatEnvValue(nextVal)}`;
  });

  if (remaining.size > 0) {
    if (nextLines.length > 0 && nextLines[nextLines.length - 1].trim() !== '') {
      nextLines.push('');
    }
    for (const [k, v] of remaining.entries()) {
      nextLines.push(`${k}=${formatEnvValue(v)}`);
    }
  }

  const content = `${nextLines.join('\n').replace(/\n+$/, '')}\n`;
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

/* ------------------------------------------------------------------ 字段归一化 */

export function normalizeBaseUrl(raw: string | undefined | null): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('对外基础地址必须是合法的 http:// 或 https:// 网址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('对外基础地址仅支持 http:// 或 https:// 协议');
  }
  return `${parsed.origin}${parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '')}`;
}

export type TrustProxyValue = boolean | number | string;

export function parseTrustProxy(raw: string | boolean | number | undefined | null): TrustProxyValue {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return Math.floor(raw);
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s || s === 'false' || s === '0' || s === 'off' || s === 'no') return false;
  if (s === 'true' || s === 'on' || s === 'yes') return true;
  if (/^\d+$/.test(s)) return Number(s);
  return s; // 如 'loopback' / 'uniquelocal' / '127.0.0.1'
}

export function serializeTrustProxy(v: TrustProxyValue): string {
  if (v === false) return 'false';
  if (v === true) return 'true';
  return String(v);
}

export function parseCorsOrigins(raw: string | string[] | undefined | null): string[] {
  const parts = Array.isArray(raw) ? raw : String(raw ?? '').split(/[\s,，]+/);
  const out: string[] = [];
  for (const part of parts) {
    const s = part.trim();
    if (!s) continue;
    if (s === '*') {
      out.push('*');
      continue;
    }
    try {
      const u = new URL(s);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        out.push(u.origin);
      }
    } catch {
      /* 忽略非法项 */
    }
  }
  return [...new Set(out)];
}

export function parsePositiveInt(raw: unknown, fallback: number, min = 1, max = 100_000): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}
