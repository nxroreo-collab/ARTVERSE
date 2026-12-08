/**
 * 开放平台模块（API Key 管理 + /api/v1 鉴权对外接口）：
 * - /api/openapi/keys：本地单机管理 API Key（仅存 sha256 哈希，明文只在创建时返回一次）
 * - /api/v1/*：校验 X-API-Key 或 Authorization: Bearer 及 scopes（read / write），向 ERP/CRM/自动化脚本开放设计/模板/品牌/批量流水线接口
 */
import crypto from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import { db, nowIso, runInTransaction } from '../db.ts';
import { asRecord, badRequest, handler, HttpError, notFound, ok, optionalString, requireString } from '../lib/http.ts';
import { parsePositiveInt } from '../lib/config.ts';
import { createRateLimiter } from '../lib/security.ts';
import { encodeVersionDocument } from '../lib/version-codec.ts';
import { extractTemplateVariables, mergeTemplateWithRows } from '../../src/batch/data-merge.ts';
import { countNodes, ensureDocumentDefaults, validateDocument, type DesignDocument } from '../../src/shared/design-schema.ts';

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

function parseScopes(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? [...new Set(parsed.map(String).filter(Boolean))] : ['read'];
  } catch {
    return ['read'];
  }
}

function toKeyDto(r: ApiKeyRow) {
  return {
    id: r.id,
    name: r.name,
    prefix: r.key_prefix,
    scopes: parseScopes(r.scopes),
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
    revokedAt: r.revoked_at,
    active: !r.revoked_at,
  };
}

function newEntityId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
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
    const scopes = Array.isArray(body.scopes)
      ? [...new Set(body.scopes.map(String).filter((s) => s === 'read' || s === 'write'))]
      : ['read', 'write'];
    if (scopes.length === 0) throw badRequest('scopes 至少需要包含 read 或 write');
    const rawKey = `avk_${crypto.randomBytes(20).toString('hex')}`;
    const prefix = `${rawKey.slice(0, 12)}...${rawKey.slice(-4)}`;
    const id = newEntityId('key');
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

const v1Limiter = createRateLimiter({
  windowMs: 60_000,
  max: parsePositiveInt(process.env.RATE_LIMIT_V1_RPM, 120, 10, 2000),
  message: '开放平台 API 请求过于频繁，请稍后再试',
});

const v1BatchMergeLimiter = createRateLimiter({
  windowMs: 60_000,
  max: parsePositiveInt(process.env.RATE_LIMIT_V1_BATCH_RPM, 20, 2, 500),
  message: '批量合并请求过于频繁，请稍后再试',
});

v1Router.use(v1Limiter);

v1Router.use((req, res, next) => {
  try {
    const auth = req.header('authorization') ?? '';
    const headerKey = (req.header('x-api-key') ?? (auth.toLowerCase().startsWith('bearer ') ? auth.slice(7) : '')).trim();
    if (!headerKey) throw new HttpError(401, 'UNAUTHORIZED', '缺少 X-API-Key 或 Bearer Token');
    const row = db.prepare('SELECT * FROM api_keys WHERE key_hash = ?').get(sha256(headerKey)) as ApiKeyRow | undefined;
    if (!row || row.revoked_at) throw new HttpError(401, 'UNAUTHORIZED', 'API Key 无效或已吊销');
    if (!row.last_used_at || Date.now() - new Date(row.last_used_at).getTime() > 60_000) {
      db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(nowIso(), row.id);
    }
    res.locals.apiKeyId = row.id;
    res.locals.apiKeyName = row.name;
    res.locals.apiKeyScopes = parseScopes(row.scopes);
    next();
  } catch (err) {
    next(err);
  }
});

function requireScope(scope: 'read' | 'write'): RequestHandler {
  return (_req, res, next) => {
    const scopes = (res.locals.apiKeyScopes as string[] | undefined) ?? [];
    if (!scopes.includes(scope)) {
      next(new HttpError(403, 'FORBIDDEN', `当前 API Key 缺少 ${scope} 权限`));
      return;
    }
    next();
  };
}

function insertDesignRecord(input: {
  name: string;
  projectId: string | null;
  templateId: string | null;
  document: DesignDocument;
  message: string;
}) {
  const checked = validateDocument(ensureDocumentDefaults(input.document));
  if (!checked.ok) {
    throw badRequest('生成的文档未通过校验：' + checked.errors.slice(0, 3).join('；'));
  }
  const doc = checked.document;
  const id = newEntityId('des');
  const versionId = newEntityId('ver');
  const now = nowIso();
  const nodeCount = countNodes(doc);
  const jsonText = JSON.stringify(doc);

  runInTransaction(() => {
    db.prepare(
      `INSERT INTO designs (id, project_id, name, template_id, width, height, unit, document, thumbnail, node_count, version_no, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?)`,
    ).run(id, input.projectId, input.name, input.templateId, doc.canvas.width, doc.canvas.height, doc.canvas.unit, jsonText, nodeCount, now, now);

    db.prepare(
      `INSERT INTO design_versions (id, design_id, version_no, document, message, node_count, created_at)
       VALUES (?, ?, 1, ?, ?, ?, ?)`,
    ).run(versionId, id, encodeVersionDocument(jsonText), input.message, nodeCount, now);
  });

  return {
    id,
    name: input.name,
    width: doc.canvas.width,
    height: doc.canvas.height,
    unit: doc.canvas.unit,
    pageCount: doc.pages.length,
    nodeCount,
    versionNo: 1,
    editorUrl: `/editor/${id}`,
    createdAt: now,
  };
}

v1Router.get(
  '/status',
  requireScope('read'),
  handler((_req, res) => {
    const counts = {
      projects: (db.prepare('SELECT COUNT(*) AS c FROM projects').get() as { c: number }).c,
      designs: (db.prepare('SELECT COUNT(*) AS c FROM designs').get() as { c: number }).c,
      templates: (db.prepare('SELECT COUNT(*) AS c FROM templates').get() as { c: number }).c,
      brands: (db.prepare('SELECT COUNT(*) AS c FROM brands').get() as { c: number }).c,
    };
    ok(res, { ok: true, apiVersion: 'v1', scopes: res.locals.apiKeyScopes, counts });
  }),
);

v1Router.get(
  '/designs',
  requireScope('read'),
  handler((_req, res) => {
    const rows = db.prepare('SELECT id, name, width, height, unit, node_count, version_no, updated_at FROM designs ORDER BY updated_at DESC LIMIT 100').all();
    ok(res, rows, { total: rows.length });
  }),
);

v1Router.get(
  '/designs/:id',
  requireScope('read'),
  handler((req, res) => {
    const row = db
      .prepare('SELECT id, name, project_id, template_id, width, height, unit, document, node_count, version_no, created_at, updated_at FROM designs WHERE id = ?')
      .get(req.params.id) as Record<string, unknown> | undefined;
    if (!row) throw notFound('设计稿');
    ok(res, {
      ...row,
      document: ensureDocumentDefaults(JSON.parse(String(row.document))),
    });
  }),
);

v1Router.get(
  '/templates',
  requireScope('read'),
  handler((_req, res) => {
    const rows = db
      .prepare('SELECT id, name, category, width, height, unit, document, built_in, usage_count FROM templates ORDER BY built_in DESC, created_at DESC LIMIT 100')
      .all() as {
      id: string;
      name: string;
      category: string;
      width: number;
      height: number;
      unit: string;
      document: string;
      built_in: number;
      usage_count: number;
    }[];
    const items = rows.map((r) => {
      let variables: string[] = [];
      try {
        variables = extractTemplateVariables(ensureDocumentDefaults(JSON.parse(r.document)));
      } catch {
        variables = [];
      }
      return {
        id: r.id,
        name: r.name,
        category: r.category,
        width: r.width,
        height: r.height,
        unit: r.unit,
        builtIn: Boolean(r.built_in),
        usageCount: r.usage_count,
        variables,
      };
    });
    ok(res, items, { total: items.length });
  }),
);

v1Router.get(
  '/brands',
  requireScope('read'),
  handler((_req, res) => {
    const rows = db.prepare('SELECT id, name, description, colors, fonts, updated_at FROM brands ORDER BY updated_at DESC').all();
    ok(res, rows, { total: rows.length });
  }),
);

v1Router.post(
  '/designs/from-template',
  requireScope('write'),
  handler((req, res) => {
    const body = asRecord(req.body);
    const templateId = requireString(body, 'templateId', 80);
    const tpl = db.prepare('SELECT id, name, document FROM templates WHERE id = ?').get(templateId) as
      | { id: string; name: string; document: string }
      | undefined;
    if (!tpl) throw notFound('模板');

    const name = optionalString(body, 'name', 120) || `${tpl.name}（API 派生）`;
    const projectId = optionalString(body, 'projectId', 80) || null;
    if (projectId) {
      const proj = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
      if (!proj) throw notFound('项目');
    }

    let doc = ensureDocumentDefaults(JSON.parse(tpl.document));
    if (body.variables && typeof body.variables === 'object' && !Array.isArray(body.variables)) {
      const row: Record<string, string> = {};
      for (const [k, v] of Object.entries(body.variables as Record<string, unknown>)) {
        row[k] = String(v ?? '');
      }
      doc = mergeTemplateWithRows(doc, [row]);
    }

    const created = runInTransaction(() => {
      const rec = insertDesignRecord({
        name,
        projectId,
        templateId,
        document: doc,
        message: `开放平台 /api/v1 从模板「${tpl.name}」创建`,
      });
      db.prepare('UPDATE templates SET usage_count = usage_count + 1 WHERE id = ?').run(templateId);
      return rec;
    });
    res.status(201);
    ok(res, created);
  }),
);

v1Router.post(
  '/batch/merge',
  v1BatchMergeLimiter,
  requireScope('write'),
  handler((req, res) => {
    const body = asRecord(req.body);
    const templateId = optionalString(body, 'templateId', 80);
    const designId = optionalString(body, 'designId', 80);
    if (!templateId && !designId) throw badRequest('请提供 templateId 或 designId 作为母版来源');

    if (!Array.isArray(body.rows) || body.rows.length === 0) {
      throw badRequest('rows 必须为非空对象数组');
    }
    if (body.rows.length > 200) {
      throw badRequest('单次批量合并最多支持 200 条记录');
    }

    let sourceDoc: DesignDocument;
    let defaultName = '批量合并稿';
    if (templateId) {
      const tpl = db.prepare('SELECT id, name, document FROM templates WHERE id = ?').get(templateId) as
        | { id: string; name: string; document: string }
        | undefined;
      if (!tpl) throw notFound('模板');
      sourceDoc = ensureDocumentDefaults(JSON.parse(tpl.document));
      defaultName = `${tpl.name} · 批量 ×${body.rows.length}`;
    } else {
      const des = db.prepare('SELECT id, name, document FROM designs WHERE id = ?').get(designId) as
        | { id: string; name: string; document: string }
        | undefined;
      if (!des) throw notFound('设计稿');
      sourceDoc = ensureDocumentDefaults(JSON.parse(des.document));
      defaultName = `${des.name} · 批量 ×${body.rows.length}`;
    }

    const rows: Record<string, string>[] = body.rows.map((item) => {
      const out: Record<string, string> = {};
      if (item && typeof item === 'object') {
        for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
          out[k] = String(v ?? '');
        }
      }
      return out;
    });

    const merged = mergeTemplateWithRows(sourceDoc, rows);
    const name = optionalString(body, 'name', 120) || defaultName;
    const projectId = optionalString(body, 'projectId', 80) || null;
    if (projectId) {
      const proj = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
      if (!proj) throw notFound('项目');
    }

    const created = insertDesignRecord({
      name,
      projectId,
      templateId: templateId ?? null,
      document: merged,
      message: `开放平台 /api/v1 批量合并 ×${rows.length} 条`,
    });
    res.status(201);
    ok(res, created);
  }),
);
