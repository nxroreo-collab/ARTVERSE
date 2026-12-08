/**
 * 工作区运行配置加载器（零外部依赖）。
 *
 * 约定：
 * - 非测试态（NODE_ENV !== 'test'）时自动加载 <cwd>/.env；
 * - 命令行 / 父进程已显式传入的环境变量优先级最高，不会被 .env 覆盖；
 * - API 集成测试以临时目录作为 cwd，E2E 测试带 NODE_ENV=test，因此两者均完全隔离，不受仓库 .env 影响。
 */
import fs from 'node:fs';
import { isIP } from 'node:net';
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
  if (/[\r\n\0]/.test(value)) {
    throw new Error('环境变量值不能包含换行符或空字符');
  }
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
  const tmpFile = path.join(cwd, `.env.tmp.${process.pid}.${Date.now()}`);
  fs.writeFileSync(tmpFile, content, 'utf8');
  fs.renameSync(tmpFile, file);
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

const TRUST_PROXY_PRESETS = new Set(['loopback', 'linklocal', 'uniquelocal']);

function isValidIpOrCidr(entry: string): boolean {
  if (!entry) return false;
  const slashIdx = entry.indexOf('/');
  if (slashIdx === -1) {
    return isIP(entry) !== 0;
  }
  const ipPart = entry.slice(0, slashIdx);
  const prefixPart = entry.slice(slashIdx + 1);
  if (!/^\d{1,3}$/.test(prefixPart)) return false;
  const ver = isIP(ipPart);
  if (ver === 0) return false;
  const prefix = Number(prefixPart);
  return ver === 4 ? prefix >= 0 && prefix <= 32 : prefix >= 0 && prefix <= 128;
}

export function validateTrustProxyInput(
  raw: unknown,
): { ok: true; value: TrustProxyValue } | { ok: false; reason: string } {
  if (typeof raw === 'boolean') {
    if (raw === false) return { ok: true, value: false };
    return {
      ok: false,
      reason: '出于安全考虑禁止将 trustProxy 设为无界 true，请指定跳数（0-5）、预设名称或 IP/CIDR 白名单',
    };
  }
  if (typeof raw === 'number') {
    if (Number.isInteger(raw) && raw >= 0 && raw <= 5) {
      return { ok: true, value: raw };
    }
    return { ok: false, reason: 'trustProxy 跳数必须是 0 到 5 之间的整数' };
  }
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'trustProxy 参数类型不合法' };
  }
  if (/[\r\n\0]/.test(raw)) {
    return { ok: false, reason: 'trustProxy 包含非法换行或控制字符' };
  }
  const s = raw.trim().toLowerCase();
  if (!s || s === 'false' || s === '0') {
    return { ok: true, value: false };
  }
  if (s === 'true' || s === 'on' || s === 'yes') {
    return {
      ok: false,
      reason: '出于安全考虑禁止将 trustProxy 设为无界 true，请指定跳数（0-5）、预设名称或 IP/CIDR 白名单',
    };
  }
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    if (n >= 0 && n <= 5) return { ok: true, value: n };
    return { ok: false, reason: 'trustProxy 跳数必须是 0 到 5 之间的整数' };
  }
  if (TRUST_PROXY_PRESETS.has(s)) {
    return { ok: true, value: s };
  }
  const parts = s.split(',').map((p) => p.trim());
  if (parts.length === 0 || parts.some((p) => !isValidIpOrCidr(p))) {
    return {
      ok: false,
      reason: 'trustProxy 格式不合法，仅允许 false、0-5 整数、loopback/linklocal/uniquelocal 或逗号分隔的 IP/CIDR',
    };
  }
  return { ok: true, value: parts.join(',') };
}

export function parseTrustProxy(raw: string | boolean | number | undefined | null): TrustProxyValue {
  if (raw === undefined || raw === null) return false;
  const checked = validateTrustProxyInput(raw);
  return checked.ok ? checked.value : false;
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
