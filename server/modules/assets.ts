/** 素材模块：上传、分类、检索、元信息维护、收藏/最近使用、颜色签名以图搜图 */
import { Router } from 'express';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { ASSET_CATEGORIES, ASSET_LICENSES } from '../../src/shared/api-types.ts';
import { ensureDocumentDefaults, walkNodes, type DesignDocument } from '../../src/shared/design-schema.ts';
import type { AssetRow } from '../db.ts';
import { UPLOAD_DIR, db, like, nowIso, parseTags, runInTransaction } from '../db.ts';
import { badRequest, handler, HttpError, notFound, ok, optionalString, optionalTags, qCategory, qString, asRecord, requireString } from '../lib/http.ts';
import { assetUrl, toAsset } from '../lib/mappers.ts';
import { sanitizeSvg } from '../lib/svg-sanitize.ts';
export { sanitizeSvg };

export const assetsRouter = Router();

const MAX_UPLOAD = 25 * 1024 * 1024;
const DEFAULT_LICENSE = '自有';

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
};

function getAssetRow(id: string): AssetRow {
  const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as AssetRow | undefined;
  if (!row) throw notFound('素材');
  return row;
}

function isLicense(value: unknown): value is (typeof ASSET_LICENSES)[number] {
  return typeof value === 'string' && (ASSET_LICENSES as readonly string[]).includes(value);
}

/** URL 查询串里的开关参数：favorite=1 / recent=1（兼容 true/yes） */
function qFlag(v: unknown): boolean {
  const s = qString(v);
  return s === '1' || s === 'true' || s === 'yes';
}

/**
 * Express 已经把查询串解码过一次；这里再容错解码一层，
 * 保证 license（中文）与 signature（URL-encoded 的 JSON）两种调用姿势都能还原。
 */
function decodeParam(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.trim() === '') return undefined;
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

/* ------------------------------------------------------- 颜色签名（以图搜图） */

/** 前端 computeAssetSignature 产出的签名：3 段主色 + 宽高比 */
interface ColorSignature {
  /** [r1,g1,b1, r2,g2,b2, r3,g3,b3]，每段 0~255 */
  c: number[];
  /** 宽 / 高 */
  ar: number;
}

function parseSignature(raw: string | null | undefined): ColorSignature | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as { c?: unknown; ar?: unknown } | null;
    if (!value || typeof value !== 'object') return null;
    const c = value.c;
    const ar = value.ar;
    if (!Array.isArray(c) || c.length !== 9) return null;
    if (!c.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
    if (typeof ar !== 'number' || !Number.isFinite(ar) || ar <= 0) return null;
    return { c: c as number[], ar };
  } catch {
    return null;
  }
}

/**
 * 颜色签名距离（0~1，越小越像）：
 * - 颜色项：3 段 RGB 分别求欧氏距离，除以理论最大值 √(3×255²) 归一化到 0~1；
 *   桶 0 通常对应画面占比最大的主色，权重略高，三段权重和为 1；
 * - 比例项：宽高比按 |ln(arA / arB)| / ln4 衡量，4 倍以内的差异线性映射到 0~1；
 * - 总分 = 0.8 × 颜色项 + 0.2 × 比例项，score = 1 - 总分。
 */
const COLOR_WEIGHTS = [0.5, 0.3, 0.2] as const;
const MAX_RGB_DISTANCE = Math.sqrt(3 * 255 * 255);

function signatureDistance(a: ColorSignature, b: ColorSignature): number {
  let color = 0;
  for (let i = 0; i < 3; i += 1) {
    const dr = a.c[i * 3] - b.c[i * 3];
    const dg = a.c[i * 3 + 1] - b.c[i * 3 + 1];
    const dbv = a.c[i * 3 + 2] - b.c[i * 3 + 2];
    color += COLOR_WEIGHTS[i] * (Math.sqrt(dr * dr + dg * dg + dbv * dbv) / MAX_RGB_DISTANCE);
  }
  const ratioDiff = Math.min(1, Math.abs(Math.log(a.ar / b.ar)) / Math.log(4));
  return 0.8 * color + 0.2 * ratioDiff;
}

function hasAssetsScopeColumn(): boolean {
  const cols = db.prepare('PRAGMA table_info(assets)').all() as { name: string }[];
  return cols.some((c) => c.name === 'scope');
}

/* ------------------------------------------------------------------ 路由 */

assetsRouter.get(
  '/',
  handler(async (req, res) => {
    const category = qCategory(req.query.category);
    const q = qString(req.query.q);
    const favoriteOnly = qFlag(req.query.favorite);
    const recentOnly = qFlag(req.query.recent);
    const license = decodeParam(req.query.license);
    const scopeParam = qString(req.query.scope);

    const clauses: string[] = [];
    const params: unknown[] = [];
    if (hasAssetsScopeColumn()) {
      if (!scopeParam) {
        clauses.push("scope = 'library'");
      } else if (scopeParam !== 'all') {
        clauses.push('scope = ?');
        params.push(scopeParam);
      }
    }
    if (category) {
      clauses.push('category = ?');
      params.push(category);
    }
    if (q) {
      clauses.push('(name LIKE ? ESCAPE \'\\\' OR tags LIKE ? ESCAPE \'\\\')');
      params.push(like(q), like(q));
    }
    if (favoriteOnly) clauses.push('favorite = 1');
    if (license) {
      clauses.push('license = ?');
      params.push(license);
    }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    // 默认：收藏优先，其次按「最近使用 / 创建时间」倒序；
    // 最近使用：used_at 有值的排前面（used_at IS NULL 升序让 NULL 落在最后），再按创建时间倒序。
    const orderBy = recentOnly
      ? 'ORDER BY (used_at IS NULL) ASC, used_at DESC, created_at DESC'
      : 'ORDER BY favorite DESC, COALESCE(used_at, created_at) DESC';

    const rawLimit = typeof req.query.limit === 'string' && req.query.limit.trim() !== '' ? Number(req.query.limit) : null;
    if (rawLimit !== null && Number.isFinite(rawLimit) && rawLimit > 0) {
      const limit = Math.min(Math.max(1, Math.floor(rawLimit)), 200);
      const rawPage = typeof req.query.page === 'string' ? Number(req.query.page) : 1;
      const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
      const offset = (page - 1) * limit;
      const countRow = db.prepare(`SELECT COUNT(*) AS c FROM assets${where}`).get(...params) as { c: number };
      const total = Number(countRow.c);
      const rows = db.prepare(`SELECT * FROM assets${where} ${orderBy} LIMIT ? OFFSET ?`).all(...params, limit, offset) as AssetRow[];
      ok(res, rows.map(toAsset), { total, page, limit, hasMore: offset + rows.length < total });
      return;
    }

    const rows = db.prepare(`SELECT * FROM assets${where} ${orderBy}`).all(...params) as AssetRow[];
    ok(res, rows.map(toAsset), { total: rows.length });
  }),
);

assetsRouter.get(
  '/categories',
  handler(async (_req, res) => {
    const scopeFilter = hasAssetsScopeColumn() ? " WHERE scope = 'library'" : '';
    const rows = db.prepare(`SELECT category, COUNT(*) AS c FROM assets${scopeFilter} GROUP BY category`).all() as {
      category: string;
      c: number;
    }[];
    const counts = new Map(rows.map((r) => [r.category, Number(r.c)]));
    const ordered = ASSET_CATEGORIES.map((name) => ({ name, count: counts.get(name) ?? 0 }));
    const extra = rows.filter((r) => !(ASSET_CATEGORIES as readonly string[]).includes(r.category));
    ok(res, [...ordered, ...extra.map((r) => ({ name: r.category, count: Number(r.c) }))]);
  }),
);

/**
 * 以图搜图：用颜色签名做近似度排序，返回最相近的 12 个其它素材。
 * 前端 Asset 类型里没有 score，这里多带一个字段（JSON 多字段不影响前端类型）。
 */
assetsRouter.get(
  '/similar',
  handler(async (req, res) => {
    const assetId = qString(req.query.assetId);
    if (!assetId) throw badRequest('缺少 assetId 参数');

    const target = getAssetRow(assetId);
    const targetSignature = parseSignature(target.signature);
    if (!targetSignature) throw badRequest('该素材没有颜色签名');

    const rows = db
      .prepare('SELECT * FROM assets WHERE signature IS NOT NULL AND id <> ?')
      .all(assetId) as AssetRow[];

    const scored: { asset: ReturnType<typeof toAsset>; score: number; distance: number }[] = [];
    for (const row of rows) {
      const signature = parseSignature(row.signature);
      if (!signature) continue;
      const distance = signatureDistance(targetSignature, signature);
      scored.push({
        asset: toAsset(row),
        score: Math.round(Math.max(0, Math.min(1, 1 - distance)) * 1000) / 1000,
        distance,
      });
    }
    scored.sort((a, b) => a.distance - b.distance);
    const top = scored.slice(0, 12);
    ok(
      res,
      top.map(({ asset, score }) => ({ ...asset, score })),
      { total: top.length },
    );
  }),
);

/** 上传：raw body + Content-Type 决定类型，避免额外引入 multipart 解析依赖 */
assetsRouter.post(
  '/upload',
  express.raw({ type: '*/*', limit: MAX_UPLOAD }),
  handler(async (req, res) => {
    const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (buffer.length === 0) throw badRequest('没有收到文件内容');

    const mime = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    const ext = MIME_EXT[mime];
    if (!ext) throw badRequest(`不支持的格式：${mime || '(未知)'}。请上传 PNG / JPG / WEBP / GIF / SVG`);

    const rawName = decodeParam(req.query.name) ?? `素材-${Date.now()}`;
    const name = rawName.replace(/[\\/:*?"<>|]/g, '').slice(0, 120) || '未命名素材';
    const category = qCategory(req.query.category) ?? '图片';
    const tagsRaw = decodeParam(req.query.tags);
    const tags = tagsRaw ? optionalTags({ tags: tagsRaw }) ?? [] : [];

    const license = decodeParam(req.query.license) ?? DEFAULT_LICENSE;
    if (!isLicense(license)) {
      throw badRequest(`授权类型不合法，可选：${ASSET_LICENSES.join(' / ')}`);
    }

    const signatureRaw = decodeParam(req.query.signature);
    let signature: string | null = null;
    if (signatureRaw) {
      const parsed = parseSignature(signatureRaw);
      if (!parsed) throw badRequest('颜色签名格式不正确');
      signature = JSON.stringify({ c: parsed.c, ar: parsed.ar });
    }

    const id = `as_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    const filename = `${id}.${ext}`;
    const target = path.join(UPLOAD_DIR, filename);

    const payload = ext === 'svg' ? Buffer.from(sanitizeSvg(buffer.toString('utf8')), 'utf8') : buffer;
    fs.writeFileSync(target, payload);

    const createdAt = nowIso();
    const rawLibrary = qString(req.query.library)?.toLowerCase();
    const saveToLibrary = rawLibrary !== '0' && rawLibrary !== 'false' && rawLibrary !== 'no';
    const scope = saveToLibrary ? 'library' : 'canvas';

    try {
      if (hasAssetsScopeColumn()) {
        db.prepare(
          `INSERT INTO assets (id, name, category, tags, mime_type, size, filename, created_at, favorite, used_at, license, signature, scope)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?)`,
        ).run(id, name, category, JSON.stringify(tags), mime, payload.length, filename, createdAt, license, signature, scope);
      } else {
        db.prepare(
          `INSERT INTO assets (id, name, category, tags, mime_type, size, filename, created_at, favorite, used_at, license, signature)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
        ).run(id, name, category, JSON.stringify(tags), mime, payload.length, filename, createdAt, license, signature);
      }
    } catch (err) {
      try {
        if (fs.existsSync(target)) fs.unlinkSync(target);
      } catch {
        // 忽略回滚删盘失败
      }
      throw err;
    }

    res.status(201);
    ok(res, toAsset(getAssetRow(id)));
  }),
);

/** 元信息维护：name / category / tags / license 可改，favorite 走布尔开关 */
assetsRouter.patch(
  '/:id',
  handler(async (req, res) => {
    const row = getAssetRow(req.params.id);
    const body = asRecord(req.body);

    let favorite = Number(row.favorite) === 1;
    if (body.favorite !== undefined) {
      if (typeof body.favorite !== 'boolean') throw badRequest('字段 favorite 必须是布尔值');
      favorite = body.favorite;
    }

    let license = row.license || DEFAULT_LICENSE;
    if (body.license !== undefined) {
      if (!isLicense(body.license)) throw badRequest(`授权类型不合法，可选：${ASSET_LICENSES.join(' / ')}`);
      license = body.license;
    }

    const nextName = body.name !== undefined ? requireString(body, 'name', 120) : row.name;

    db.prepare('UPDATE assets SET name = ?, category = ?, tags = ?, favorite = ?, license = ? WHERE id = ?').run(
      nextName,
      optionalString(body, 'category', 40) ?? row.category,
      JSON.stringify(optionalTags(body) ?? parseTags(row.tags)),
      favorite ? 1 : 0,
      license,
      row.id,
    );
    ok(res, toAsset(getAssetRow(row.id)));
  }),
);

/** 插入画布时由前端调用：把 used_at 刷成当前时间，供「最近使用」排序 */
assetsRouter.post(
  '/:id/use',
  handler(async (req, res) => {
    const row = getAssetRow(req.params.id);
    db.prepare('UPDATE assets SET used_at = ? WHERE id = ?').run(nowIso(), row.id);
    ok(res, toAsset(getAssetRow(row.id)));
  }),
);

function documentReferencesAsset(rawDoc: string, assetId: string, filename: string): boolean {
  const uploadPath = `/uploads/${filename}`;
  if (!rawDoc.includes(assetId) && !rawDoc.includes(uploadPath)) return false;
  try {
    const doc = ensureDocumentDefaults(JSON.parse(rawDoc) as DesignDocument);
    let found = false;
    for (const page of doc.pages) {
      walkNodes(page.nodes, (node) => {
        if (found) return;
        if ('assetId' in node && node.assetId === assetId) found = true;
        if ('src' in node && typeof node.src === 'string' && node.src.includes(uploadPath)) found = true;
        if ('fill' in node && node.fill && typeof node.fill === 'object') {
          if ('assetId' in node.fill && node.fill.assetId === assetId) found = true;
          if ('src' in node.fill && typeof node.fill.src === 'string' && node.fill.src.includes(uploadPath)) found = true;
        }
      });
      if (found) return true;
    }
    return false;
  } catch {
    return rawDoc.includes(assetId) || rawDoc.includes(uploadPath);
  }
}

function findAssetReferences(assetId: string, filename: string): { id: string; name: string; kind: 'design' | 'template' }[] {
  const refs: { id: string; name: string; kind: 'design' | 'template' }[] = [];
  const idPattern = like(assetId);
  const pathPattern = like(`/uploads/${filename}`);
  const designs = db
    .prepare("SELECT id, name, document FROM designs WHERE document LIKE ? ESCAPE '\\' OR document LIKE ? ESCAPE '\\'")
    .all(idPattern, pathPattern) as { id: string; name: string; document: string }[];
  for (const d of designs) {
    if (documentReferencesAsset(d.document, assetId, filename)) {
      refs.push({ id: d.id, name: d.name, kind: 'design' });
    }
  }
  const templates = db
    .prepare("SELECT id, name, document FROM templates WHERE built_in = 0 AND (document LIKE ? ESCAPE '\\' OR document LIKE ? ESCAPE '\\')")
    .all(idPattern, pathPattern) as {
    id: string;
    name: string;
    document: string;
  }[];
  for (const t of templates) {
    if (documentReferencesAsset(t.document, assetId, filename)) {
      refs.push({ id: t.id, name: t.name, kind: 'template' });
    }
  }
  return refs;
}

function safeUploadPath(filename: string): string | null {
  if (!filename || filename.includes('\0') || filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
    return null;
  }
  const root = path.resolve(UPLOAD_DIR);
  const target = path.resolve(root, filename);
  if (target === root || !target.startsWith(root + path.sep)) return null;
  return target;
}

assetsRouter.delete(
  '/',
  handler(async (req, res) => {
    const force = qFlag(req.query.force);
    const rows = db.prepare('SELECT id, name, filename FROM assets').all() as {
      id: string;
      name: string;
      filename: string;
    }[];

    if (!force && rows.length > 0) {
      const designs = db.prepare('SELECT id, name, document FROM designs').all() as {
        id: string;
        name: string;
        document: string;
      }[];
      const templates = db.prepare('SELECT id, name, document FROM templates WHERE built_in = 0').all() as {
        id: string;
        name: string;
        document: string;
      }[];
      const referencedAssets: {
        assetId: string;
        assetName: string;
        referencedBy: { id: string; name: string; kind: 'design' | 'template' }[];
      }[] = [];

      for (const row of rows) {
        const refs: { id: string; name: string; kind: 'design' | 'template' }[] = [];
        for (const d of designs) {
          if (documentReferencesAsset(d.document, row.id, row.filename)) {
            refs.push({ id: d.id, name: d.name, kind: 'design' });
          }
        }
        for (const t of templates) {
          if (documentReferencesAsset(t.document, row.id, row.filename)) {
            refs.push({ id: t.id, name: t.name, kind: 'template' });
          }
        }
        if (refs.length > 0) {
          referencedAssets.push({ assetId: row.id, assetName: row.name, referencedBy: refs });
        }
      }

      if (referencedAssets.length > 0) {
        const preview = referencedAssets
          .slice(0, 3)
          .map((r) => `「${r.assetName}」`)
          .join('、');
        const more = referencedAssets.length > 3 ? ` 等 ${referencedAssets.length} 个素材` : '';
        throw new HttpError(
          409,
          'CONFLICT',
          `${preview}${more}仍被设计稿或模板引用，清空会导致画面图片失效；请先移除引用，或确认强制清空`,
          { referencedAssets },
        );
      }
    }

    const deleted = runInTransaction(() => {
      let count = 0;
      const del = db.prepare('DELETE FROM assets WHERE id = ?');
      for (const row of rows) {
        const info = del.run(row.id) as { changes?: number };
        count += Number(info.changes ?? 0);
      }
      return count;
    });

    for (const row of rows) {
      const filePath = safeUploadPath(row.filename);
      if (filePath && fs.existsSync(filePath)) fs.rmSync(filePath, { force: true });
    }
    ok(res, { deleted });
  }),
);

assetsRouter.delete(
  '/:id',
  handler(async (req, res) => {
    const row = getAssetRow(req.params.id);
    const force = qFlag(req.query.force);
    if (!force) {
      const refs = findAssetReferences(row.id, row.filename);
      if (refs.length > 0) {
        const preview = refs
          .slice(0, 3)
          .map((r) => `「${r.name}」`)
          .join('、');
        const more = refs.length > 3 ? ` 等 ${refs.length} 项` : '';
        throw new HttpError(
          409,
          'CONFLICT',
          `该素材仍被 ${preview}${more}引用，删除会导致画面图片失效；请先移除引用，或确认强制删除`,
          { referencedBy: refs },
        );
      }
    }
    db.prepare('DELETE FROM assets WHERE id = ?').run(row.id);
    const filePath = safeUploadPath(row.filename);
    if (filePath && fs.existsSync(filePath)) fs.rmSync(filePath, { force: true });
    res.status(204).end();
  }),
);

assetsRouter.get(
  '/:id/download',
  handler(async (req, res) => {
    const row = getAssetRow(req.params.id);
    res.redirect(assetUrl(row.filename));
  }),
);
