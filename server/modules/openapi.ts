/**
 * 开放平台模块（API Key 管理 + /api/v1 鉴权对外接口）：
 * - /api/openapi/keys：本地单机管理 API Key（仅存 sha256 哈希，明文只在创建时返回一次）
 * - /api/v1/*：校验 X-API-Key 或 Authorization: Bearer，向 ERP/CRM/自动化脚本开放设计/模板/品牌接口
 */
import crypto from 'node:crypto';
import { Router } from 'express';
import { db, nowIso } from '../db.ts';
import { asRecord, badRequest, handler, HttpError, notFound, ok, requireString } from '../lib/http.ts';

interface ApiKeyRow {
  id: string;
  name: string;
  key_hash: string;
  key_prefix: string;
  scopes: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

function sha256(s: string): string {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function toKeyDto(r: ApiKeyRow) {
  let scopes: string[] = ['read', 'write'];
  try {
    scopes = JSON.parse(r.scopes) as string[];
  } catch {
    scopes = ['read'];
  }
  return {
    id: r.id,
    name: r.name,
    prefix: r.key_prefix,
    scopes,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
    revokedAt: r.revoked_at,
    active: !r.revoked_at,
  };
}

export const openapiManageRouter = Router();

openapiManageRouter.get(
  '/keys',
  handler((_req, res) => {
    const rows = db.prepare('SELECT * FROM api_keys ORDER BY created_at DESC').all() as ApiKeyRow[];
    ok(res, rows.map(toKeyDto), { total: rows.length });
  }),
);

openapiManageRouter.post(
  '/keys',
  handler((req, res) => {
    const body = asRecord(req.body);
    const name = requireString(body, 'name', 80);
    const scopes = Array.isArray(body.scopes) ? body.scopes.map(String).filter(Boolean) : ['read', 'write'];
    const rawKey = `avk_${crypto.randomBytes(20).toString('hex')}`;
    const prefix = `${rawKey.slice(0, 12)}...${rawKey.slice(-4)}`;
    const id = `key_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const now = nowIso();
    db.prepare(
      `INSERT INTO api_keys (id, name, key_hash, key_prefix, scopes, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, name, sha256(rawKey), prefix, JSON.stringify(scopes), now);
    const created = db.prepare('SELECT * FROM api_keys WHERE id = ?').get(id) as ApiKeyRow;
    res.status(201);
    ok(res, { ...toKeyDto(created), secret: rawKey });
  }),
);

openapiManageRouter.post(
  '/keys/:id/revoke',
  handler((req, res) => {
    const row = db.prepare('SELECT * FROM api_keys WHERE id = ?').get(req.params.id) as ApiKeyRow | undefined;
    if (!row) throw notFound('API Key');
    if (row.revoked_at) throw badRequest('该 API Key 已被吊销');
    const now = nowIso();
    db.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ?').run(now, req.params.id);
    const updated = db.prepare('SELECT * FROM api_keys WHERE id = ?').get(req.params.id) as ApiKeyRow;
    ok(res, toKeyDto(updated));
  }),
);

/* ------------------------------------------------------------------ /api/v1 鉴权对外网关 */

export const v1Router = Router();

v1Router.use((req, _res, next) => {
  try {
    const auth = req.header('authorization') ?? '';
    const headerKey = req.header('x-api-key') ?? (auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '');
    if (!headerKey) throw new HttpError(401, 'VALIDATION_FAILED', '缺少 X-API-Key 或 Bearer Token');
    const row = db.prepare('SELECT * FROM api_keys WHERE key_hash = ?').get(sha256(headerKey)) as ApiKeyRow | undefined;
    if (!row || row.revoked_at) throw new HttpError(401, 'FORBIDDEN', 'API Key 无效或已吊销');
    db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(nowIso(), row.id);
    next();
  } catch (err) {
    next(err);
  }
});

v1Router.get(
  '/status',
  handler((_req, res) => {
    const counts = {
      projects: (db.prepare('SELECT COUNT(*) AS c FROM projects').get() as { c: number }).c,
      designs: (db.prepare('SELECT COUNT(*) AS c FROM designs').get() as { c: number }).c,
      templates: (db.prepare('SELECT COUNT(*) AS c FROM templates').get() as { c: number }).c,
      brands: (db.prepare('SELECT COUNT(*) AS c FROM brands').get() as { c: number }).c,
    };
    ok(res, { ok: true, apiVersion: 'v1', counts });
  }),
);

v1Router.get(
  '/designs',
  handler((_req, res) => {
    const rows = db.prepare('SELECT id, name, width, height, unit, node_count, version_no, updated_at FROM designs ORDER BY updated_at DESC LIMIT 100').all();
    ok(res, rows, { total: rows.length });
  }),
);

v1Router.get(
  '/brands',
  handler((_req, res) => {
    const rows = db.prepare('SELECT id, name, description, colors, fonts, updated_at FROM brands ORDER BY updated_at DESC').all();
    ok(res, rows, { total: rows.length });
  }),
);
