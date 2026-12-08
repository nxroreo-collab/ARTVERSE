/**
 * 模板模块：浏览、分类计数、详情、调用（派生设计），以及自定义模板的增删改。
 *
 * 模板分两类：
 * - 内置模板（built_in = 1）：随 seed 写入，只读，可用于派生设计；
 * - 自定义模板（built_in = 0）：用户从设计稿存成、或直接提交文档创建，可改元信息/删除。
 */
import { Router } from 'express';
import { TEMPLATE_CATEGORIES } from '../../src/shared/api-types.ts';
import type { DesignDocument } from '../../src/shared/design-schema.ts';
import { validateDocument } from '../../src/shared/design-schema.ts';
import type { DesignRow, TemplateRow } from '../db.ts';
import { db, like, nowIso, parseTags, runInTransaction } from '../db.ts';
import {
  asRecord,
  badRequest,
  handler,
  HttpError,
  notFound,
  ok,
  optionalString,
  optionalTags,
  qCategory,
  qString,
  requireString,
} from '../lib/http.ts';
import { toDesign, toTemplateDetail } from '../lib/mappers.ts';
import { insertDesign } from './designs.ts';

export const templatesRouter = Router();

/** 列表范围过滤 */
type TemplateScope = 'all' | 'custom' | 'builtin';

function qScope(v: unknown): TemplateScope {
  const s = qString(v);
  return s === 'custom' || s === 'builtin' ? s : 'all';
}

/** 403：内置模板只读 */
const forbidden = (message: string): HttpError => new HttpError(403, 'FORBIDDEN', message);

function getTemplateRow(id: string): TemplateRow {
  const row = db.prepare('SELECT * FROM templates WHERE id = ?').get(id) as TemplateRow | undefined;
  if (!row) throw notFound('模板');
  return row;
}

/* ------------------------------------------------------------------ 查询 */

templatesRouter.get(
  '/',
  handler(async (req, res) => {
    const category = qCategory(req.query.category);
    const q = qString(req.query.q);
    const scope = qScope(req.query.scope);

    const clauses: string[] = [];
    const params: unknown[] = [];
    if (category) {
      clauses.push('category = ?');
      params.push(category);
    }
    if (q) {
      clauses.push('(name LIKE ? ESCAPE \'\\\' OR tags LIKE ? ESCAPE \'\\\')');
      params.push(like(q), like(q));
    }
    if (scope === 'custom') clauses.push('built_in = 0');
    else if (scope === 'builtin') clauses.push('built_in = 1');

    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    const rows = db.prepare(`SELECT * FROM templates${where} ORDER BY usage_count DESC, created_at DESC`).all(...params) as TemplateRow[];
    // 列表一并返回 document，前端用同一套渲染器画预览，避免逐条再请求
    ok(res, rows.map(toTemplateDetail), { total: rows.length });
  }),
);

/**
 * 分类计数：[{ name, count }]。
 * TEMPLATE_CATEGORIES 是产品预设顺序（即使暂时没有模板也保留，方便筛选），
 * 用户自定义分类按数量从多到少追加在后面，不会被吞掉。
 */
templatesRouter.get(
  '/categories',
  handler(async (_req, res) => {
    const rows = db.prepare('SELECT category, COUNT(*) AS c FROM templates GROUP BY category').all() as {
      category: string;
      c: number;
    }[];
    const counts = new Map(rows.map((r) => [r.category, Number(r.c)]));
    const preset = new Set<string>(TEMPLATE_CATEGORIES);
    const ordered = TEMPLATE_CATEGORIES.map((name) => ({ name, count: counts.get(name) ?? 0 }));
    const extra = rows
      .filter((r) => !preset.has(r.category))
      .map((r) => ({ name: r.category, count: Number(r.c) }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hans-CN'));
    ok(res, [...ordered, ...extra]);
  }),
);

templatesRouter.get(
  '/:id',
  handler(async (req, res) => {
    ok(res, toTemplateDetail(getTemplateRow(req.params.id)));
  }),
);

/* ------------------------------------------------------------------ 调用 */

/** 调用模板：生成一份新的设计（可指定项目），并累加使用次数 */
templatesRouter.post(
  '/:id/use',
  handler(async (req, res) => {
    const tpl = getTemplateRow(req.params.id);
    const body = asRecord(req.body);
    const projectId = optionalString(body, 'projectId', 64) ?? null;
    const name = optionalString(body, 'name', 120) ?? tpl.name;

    if (projectId) {
      const exists = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
      if (!exists) throw notFound('项目');
    }

    const doc = JSON.parse(tpl.document) as DesignDocument;
    doc.metadata = { ...doc.metadata, title: name, projectId };
    const id = `d_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    const row = runInTransaction(() => {
      const created = insertDesign({ id, name, projectId, templateId: tpl.id, document: doc });
      db.prepare('UPDATE templates SET usage_count = usage_count + 1 WHERE id = ?').run(tpl.id);
      return created;
    });
    res.status(201);
    ok(res, toDesign(row));
  }),
);

/* ------------------------------------------------------------------ 创建 */

templatesRouter.post(
  '/',
  handler(async (req, res) => {
    const body = asRecord(req.body);
    const name = requireString(body, 'name', 80);
    const category = requireString(body, 'category', 20);
    const tags = optionalTags(body) ?? [];
    const designId = optionalString(body, 'designId', 64);

    let doc: DesignDocument;
    let sourceDesignId: string | null = null;
    let designDocument: DesignDocument | null = null;

    if (designId) {
      // 来源设计稿必须存在；只给 designId 时复制它服务端存档的文档
      const design = db.prepare('SELECT * FROM designs WHERE id = ?').get(designId) as DesignRow | undefined;
      if (!design) throw notFound('设计');
      sourceDesignId = design.id;
      designDocument = JSON.parse(design.document) as DesignDocument;
    }

    if (body.document !== undefined) {
      // 编辑器「存为模板」直接提交当前画布：必须过完整的结构与引用校验。
      // 同时给了 designId 时，以提交的文档为准（含未保存改动），但记录来源设计稿。
      const result = validateDocument(body.document);
      if (!result.ok) throw new HttpError(400, 'SCHEMA_INVALID', '模板文档结构不合法', result.errors);
      doc = result.document;
    } else if (designDocument) {
      doc = designDocument;
    } else {
      throw badRequest('必须提供 designId 或 document 之一');
    }

    // 宽高与单位一律以文档画布为准
    const now = nowIso();
    const id = `tpl_c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    db.prepare(
      `INSERT INTO templates (id, name, category, tags, width, height, unit, document, thumbnail, built_in, usage_count, source_design_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 0, ?, ?, ?)`,
    ).run(
      id,
      name,
      category,
      JSON.stringify(tags),
      doc.canvas.width,
      doc.canvas.height,
      doc.canvas.unit,
      JSON.stringify(doc),
      sourceDesignId,
      now,
      now,
    );

    res.status(201);
    ok(res, toTemplateDetail(getTemplateRow(id)));
  }),
);

/* ------------------------------------------------------------------ 更新 */

templatesRouter.patch(
  '/:id',
  handler(async (req, res) => {
    const row = getTemplateRow(req.params.id);
    if (Number(row.built_in) === 1) throw forbidden('内置模板不可修改');

    const body = asRecord(req.body);
    // 只允许改元信息：name / category / tags，document 不允许通过 PATCH 篡改
    const name = body.name !== undefined ? requireString(body, 'name', 80) : row.name;
    const category = body.category !== undefined ? requireString(body, 'category', 20) : row.category;
    const tags = optionalTags(body) ?? parseTags(row.tags);
    const now = nowIso();

    db.prepare('UPDATE templates SET name = ?, category = ?, tags = ?, updated_at = ? WHERE id = ?').run(
      name,
      category,
      JSON.stringify(tags),
      now,
      row.id,
    );
    ok(res, toTemplateDetail(getTemplateRow(row.id)));
  }),
);

/* ------------------------------------------------------------------ 删除 */

templatesRouter.delete(
  '/:id',
  handler(async (req, res) => {
    const row = getTemplateRow(req.params.id);
    if (Number(row.built_in) === 1) throw forbidden('内置模板不可删除');
    db.prepare('DELETE FROM templates WHERE id = ?').run(row.id);
    res.status(204).end();
  }),
);
