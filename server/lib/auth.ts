/**
 * 工作区访问口令与会话管理（为局域网团队保护与后续上外网做好认证底座）。
 *
 * 设计原则：
 * - 口令使用 Node 内置 crypto.scryptSync + 16 字节随机盐落库（system_settings），绝不明文存储；
 * - 会话令牌 32 字节随机，数据库（auth_sessions）只存 sha256 哈希，通过 HttpOnly Cookie 下发；
 * - 免登录分享看稿接口（/api/shared/*）、健康探活（/api/health）与开放平台（/api/v1/*）始终不受阻断；
 * - 支持多端在线会话查看与一键注销全部设备。
 */
import crypto from 'node:crypto';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { db, getSystemSetting, nowIso, setSystemSetting } from '../db.ts';
import { parsePositiveInt } from './config.ts';
import { asRecord, badRequest, handler, HttpError, ok, optionalString, requireString } from './http.ts';
import { createRateLimiter } from './security.ts';

export type AuthMode = 'off' | 'passcode';

export const SESSION_COOKIE_NAME = 'artverse_session';
const SETTING_AUTH_MODE = 'auth.mode';
const SETTING_PASSCODE_HASH = 'auth.passcode_hash';
const SESSION_TTL_MS = 7 * 24 * 3_600_000; // 7 天

export interface AuthSessionRow {
  id: string;
  token_hash: string;
  label: string;
  ip: string;
  user_agent: string;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
}

export interface AuthSessionDto {
  id: string;
  label: string;
  ip: string;
  userAgent: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  current: boolean;
}

/* ------------------------------------------------------------------ 口令哈希与校验 */

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

function scryptAsync(password: string, salt: string, keylen: number, options?: crypto.ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const cb = (err: Error | null, derivedKey: Buffer) => {
      if (err) reject(err);
      else resolve(derivedKey);
    };
    if (options) {
      crypto.scrypt(password, salt, keylen, options, cb);
    } else {
      crypto.scrypt(password, salt, keylen, cb);
    }
  });
}

function parseScryptHash(stored: string): { salt: string; expectedHex: string; options?: crypto.ScryptOptions } | null {
  const parts = stored.split('$');
  if (parts[0] !== 'scrypt') return null;
  if (parts.length === 3) {
    const [, salt, expectedHex] = parts;
    if (!salt || !expectedHex) return null;
    return { salt, expectedHex };
  }
  if (parts.length === 6) {
    const [, nStr, rStr, pStr, salt, expectedHex] = parts;
    const N = Number(nStr);
    const r = Number(rStr);
    const p = Number(pStr);
    if (!Number.isInteger(N) || N < 1024 || N > 131072 || !Number.isInteger(r) || r < 1 || r > 32 || !Number.isInteger(p) || p < 1 || p > 16) {
      return null;
    }
    if (!salt || !expectedHex) return null;
    return { salt, expectedHex, options: { N, r, p, maxmem: 64 * 1024 * 1024 } };
  }
  return null;
}

export function hashPasscode(passcode: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, SCRYPT_KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }).toString('hex');
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived}`;
}

export async function hashPasscodeAsync(passcode: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(passcode, salt, SCRYPT_KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P })).toString('hex');
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived}`;
}

export function verifyPasscodeHash(passcode: string, stored: string): boolean {
  const parsed = parseScryptHash(stored);
  if (!parsed) return false;
  try {
    const actual = parsed.options
      ? crypto.scryptSync(passcode, parsed.salt, SCRYPT_KEYLEN, parsed.options)
      : crypto.scryptSync(passcode, parsed.salt, SCRYPT_KEYLEN);
    const expected = Buffer.from(parsed.expectedHex, 'hex');
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export async function verifyPasscodeHashAsync(passcode: string, stored: string): Promise<boolean> {
  const parsed = parseScryptHash(stored);
  if (!parsed) return false;
  try {
    const actual = await scryptAsync(passcode, parsed.salt, SCRYPT_KEYLEN, parsed.options);
    const expected = Buffer.from(parsed.expectedHex, 'hex');
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function getAuthMode(): AuthMode {
  const raw = getSystemSetting(SETTING_AUTH_MODE);
  return raw === 'passcode' ? 'passcode' : 'off';
}

export function hasPasscodeConfigured(): boolean {
  const stored = getSystemSetting(SETTING_PASSCODE_HASH);
  return Boolean(stored && stored.startsWith('scrypt$'));
}

export function setAuthPasscode(passcode: string): void {
  const trimmed = passcode.trim();
  if (trimmed.length < 6) throw badRequest('访问口令至少需要 6 个字符');
  if (trimmed.length > 128) throw badRequest('访问口令不能超过 128 个字符');
  setSystemSetting(SETTING_PASSCODE_HASH, hashPasscode(trimmed));
}

export function setAuthMode(mode: AuthMode): void {
  if (mode === 'passcode' && !hasPasscodeConfigured()) {
    throw badRequest('开启口令保护前请先设置访问口令（至少 6 位）');
  }
  setSystemSetting(SETTING_AUTH_MODE, mode);
}

/** 启动时按环境变量初始化访问口令（不覆盖已有数据库设置，除非尚未设置口令） */
export function bootstrapAuthFromEnv(): void {
  const envPass = process.env.ACCESS_PASSCODE?.trim();
  const envMode = process.env.AUTH_MODE?.trim().toLowerCase();
  if (envPass && envPass.length >= 6 && !hasPasscodeConfigured()) {
    setSystemSetting(SETTING_PASSCODE_HASH, hashPasscode(envPass));
    if (envMode !== 'off') {
      setSystemSetting(SETTING_AUTH_MODE, 'passcode');
    }
  } else if (envMode === 'passcode' && hasPasscodeConfigured() && getSystemSetting(SETTING_AUTH_MODE) === null) {
    setSystemSetting(SETTING_AUTH_MODE, 'passcode');
  }
}

/* ------------------------------------------------------------------ Cookie 与会话 */

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function extractSessionToken(req: Request): string {
  const headerToken = req.header('x-artverse-session')?.trim();
  if (headerToken) return headerToken;
  const cookies = parseCookies(req.header('cookie'));
  return (cookies[SESSION_COOKIE_NAME] ?? '').trim();
}

function summarizeDevice(userAgent: string): string {
  const ua = userAgent.toLowerCase();
  const os = ua.includes('windows')
    ? 'Windows'
    : ua.includes('mac os') || ua.includes('macintosh')
      ? 'macOS'
      : ua.includes('iphone') || ua.includes('ipad')
        ? 'iOS'
        : ua.includes('android')
          ? 'Android'
          : ua.includes('linux')
            ? 'Linux'
            : '设备';
  const browser = ua.includes('edg/')
    ? 'Edge'
    : ua.includes('chrome/')
      ? 'Chrome'
      : ua.includes('firefox/')
        ? 'Firefox'
        : ua.includes('safari/')
          ? 'Safari'
          : '客户端';
  return `${os} · ${browser}`;
}

export function clientIpOf(req: Request): string {
  const raw = req.ip || req.socket.remoteAddress || '';
  return raw.replace(/^::ffff:/, '');
}

export function pruneExpiredSessions(): void {
  db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(nowIso());
}

export function createAuthSession(req: Request, customLabel?: string): { token: string; row: AuthSessionRow } {
  pruneExpiredSessions();
  const token = crypto.randomBytes(32).toString('base64url');
  const id = `ses_${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}`;
  const now = nowIso();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  const userAgent = (req.header('user-agent') ?? '').slice(0, 240);
  const label = (customLabel?.trim() || summarizeDevice(userAgent)).slice(0, 80);
  const ip = clientIpOf(req).slice(0, 80);

  db.prepare(
    `INSERT INTO auth_sessions (id, token_hash, label, ip, user_agent, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, sha256(token), label, ip, userAgent, now, now, expiresAt);

  const row = db.prepare('SELECT * FROM auth_sessions WHERE id = ?').get(id) as AuthSessionRow;
  return { token, row };
}

export function setSessionCookie(res: Response, req: Request, token: string): void {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (req.secure) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res: Response, req: Request): void {
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (req.secure) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

export function getAuthenticatedSession(req: Request): AuthSessionRow | null {
  const cached = req.res?.locals?.authSession as AuthSessionRow | undefined;
  if (cached) return cached;
  const token = extractSessionToken(req);
  if (!token) return null;
  const row = db.prepare('SELECT * FROM auth_sessions WHERE token_hash = ?').get(sha256(token)) as AuthSessionRow | undefined;
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM auth_sessions WHERE id = ?').run(row.id);
    return null;
  }
  // 节流刷新活跃时间（60 秒内不重复写盘）
  if (Date.now() - new Date(row.last_seen_at).getTime() > 60_000) {
    db.prepare('UPDATE auth_sessions SET last_seen_at = ?, ip = ? WHERE id = ?').run(nowIso(), clientIpOf(req).slice(0, 80), row.id);
  }
  return row;
}

export function countActiveSessions(): number {
  pruneExpiredSessions();
  const row = db.prepare('SELECT COUNT(*) AS c FROM auth_sessions').get() as { c: number };
  return Number(row?.c ?? 0);
}

export function listActiveSessions(currentSessionId?: string | null): AuthSessionDto[] {
  pruneExpiredSessions();
  const rows = db.prepare('SELECT * FROM auth_sessions ORDER BY last_seen_at DESC LIMIT 100').all() as AuthSessionRow[];
  return rows.map((r) => ({
    id: r.id,
    label: r.label,
    ip: r.ip,
    userAgent: r.user_agent,
    createdAt: r.created_at,
    lastSeenAt: r.last_seen_at,
    expiresAt: r.expires_at,
    current: Boolean(currentSessionId && r.id === currentSessionId),
  }));
}

export function revokeAllSessions(keepSessionId?: string | null): number {
  const before = countActiveSessions();
  if (keepSessionId) {
    db.prepare('DELETE FROM auth_sessions WHERE id <> ?').run(keepSessionId);
  } else {
    db.prepare('DELETE FROM auth_sessions').run();
  }
  const after = countActiveSessions();
  return Math.max(0, before - after);
}

/* ------------------------------------------------------------------ 鉴权中间件 */

function isPublicApiPath(apiPath: string): boolean {
  const p = apiPath.toLowerCase();
  if (p === '/health') return true;
  if (p === '/auth' || p.startsWith('/auth/')) return true;
  if (p.startsWith('/shared/')) return true;
  if (p === '/v1' || p.startsWith('/v1/')) return true;
  return false;
}

/** 挂载在 /api 下：仅当开启口令模式时拦截非白名单接口 */
export const authMiddleware: RequestHandler = (req, res, next) => {
  if (req.method === 'OPTIONS') {
    next();
    return;
  }
  const session = getAuthenticatedSession(req);
  if (session) {
    res.locals.authSession = session;
  }
  if (getAuthMode() === 'off') {
    next();
    return;
  }
  if (isPublicApiPath(req.path)) {
    next();
    return;
  }
  if (!session) {
    next(new HttpError(401, 'UNAUTHORIZED', '当前工作区已开启访问口令保护，请先验证登录'));
    return;
  }
  next();
};

/* ------------------------------------------------------------------ 路由 /api/auth */

export const authRouter = Router();

const loginLimiter = createRateLimiter({
  windowMs: 60_000,
  max: parsePositiveInt(process.env.RATE_LIMIT_LOGIN_RPM, 10, 3, 200),
  message: '口令尝试次数过多，请 1 分钟后再试',
});

authRouter.get(
  '/status',
  handler((req, res) => {
    const mode = getAuthMode();
    const session = getAuthenticatedSession(req);
    ok(res, {
      mode,
      hasPasscode: hasPasscodeConfigured(),
      authenticated: mode === 'off' || Boolean(session),
      session: session
        ? {
            id: session.id,
            label: session.label,
            ip: session.ip,
            createdAt: session.created_at,
            expiresAt: session.expires_at,
          }
        : null,
    });
  }),
);

authRouter.post(
  '/login',
  loginLimiter,
  handler(async (req, res) => {
    const mode = getAuthMode();
    const body = asRecord(req.body);
    const passcode = requireString(body, 'passcode', 128);
    const label = optionalString(body, 'label', 80);

    if (mode === 'off') {
      ok(res, { authenticated: true, mode, session: null });
      return;
    }

    const stored = getSystemSetting(SETTING_PASSCODE_HASH);
    if (!stored || !(await verifyPasscodeHashAsync(passcode, stored))) {
      throw new HttpError(401, 'UNAUTHORIZED', '访问口令不正确');
    }

    const { token, row } = createAuthSession(req, label);
    setSessionCookie(res, req, token);
    ok(res, {
      authenticated: true,
      mode,
      session: {
        id: row.id,
        label: row.label,
        ip: row.ip,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
      },
    });
  }),
);

authRouter.post(
  '/logout',
  handler((req, res) => {
    const session = getAuthenticatedSession(req);
    if (session) {
      db.prepare('DELETE FROM auth_sessions WHERE id = ?').run(session.id);
    }
    clearSessionCookie(res, req);
    ok(res, { ok: true });
  }),
);

authRouter.get(
  '/sessions',
  handler((req, res) => {
    const session = getAuthenticatedSession(req);
    if (getAuthMode() === 'passcode' && !session) {
      throw new HttpError(401, 'UNAUTHORIZED', '请先登录');
    }
    ok(res, listActiveSessions(session?.id));
  }),
);

authRouter.post(
  '/sessions/revoke-all',
  handler((req, res) => {
    const session = getAuthenticatedSession(req);
    if (getAuthMode() === 'passcode' && !session) {
      throw new HttpError(401, 'UNAUTHORIZED', '请先登录');
    }
    const body = asRecord(req.body);
    const keepCurrent = body.keepCurrent === true;
    const revoked = revokeAllSessions(keepCurrent ? session?.id : null);
    if (!keepCurrent) {
      clearSessionCookie(res, req);
    }
    ok(res, { revoked, keepCurrent });
  }),
);
