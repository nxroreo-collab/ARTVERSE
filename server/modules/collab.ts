/**
 * 协作与版本（五）：批注 / 审阅 / 分享链接 / 活动流 / 版本恢复 / 交付包导出。
 *
 * 挂载方式（由 server/index.ts 负责）：
 *   app.use('/api', collabRouter);
 * 因此本文件里的路由都是 /api 之后的路径，例如 /designs/:id/comments。
 *
 * 安全约定：
 * - 分享链接 token 32 字节随机，库里只存 sha256 hex；明文只在创建响应返回一次。
 * - 任何 id 不存在 / 不属于该设计（版本、审阅、批注、分享链接）一律 404，
 *   不用 403 区分「存在但无权」，避免泄漏存在性。
 * - 分享链接的「批注权限」是明确的业务能力开关（链接本身有效且权限已知），
 *   没开批注时返回 403 FORBIDDEN，页面据此隐藏入口。
 */
import { Router } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensureDocumentDefaults, validateDocument, walkNodes } from '../../src/shared/design-schema.ts';
import type { DesignDocument, SceneNode } from '../../src/shared/design-schema.ts';
import type {
  ActivityLogEntry,
  CollabComment,
  CommentRole,
  CommentStatus,
  CreatedShareLink,
  ReviewRecord,
  ShareLinkInfo,
  SharePermission,
  SharedView,
  VersionDetail,
} from '../../src/api-collab.ts';
import type { DesignRow, VersionRow } from '../db.ts';
import { RASTER_DIR, UPLOAD_DIR, db, nowIso, runInTransaction } from '../db.ts';
import { asRecord, badRequest, handler, HttpError, notFound, ok, optionalString, qInt, qString, requireString } from '../lib/http.ts';
import { toDesign, toVersion } from '../lib/mappers.ts';
import { decodeVersionDocument, encodeVersionDocument } from '../lib/version-codec.ts';
import { createZip } from '../lib/zip.ts';

export const collabRouter = Router();

/* ------------------------------------------------------------------ 常量 */

const COMMENT_STATUSES = ['open', 'resolved'] as const;
const COMMENT_ROLES = ['owner', 'designer', 'reviewer', 'client', 'guest'] as const;
const SHARE_PERMISSION_VALUES = ['view', 'comment'] as const;

const DEFAULT_AUTHOR = '本机用户';
const DEFAULT_GUEST_AUTHOR = '访客';
const DEFAULT_ROLE: CommentRole = 'designer';

/* ------------------------------------------------------------------ 行类型 */

interface CommentRow {
  id: string;
  design_id: string;
  page_id: string | null;
  node_id: string | null;
  x: number | null;
  y: number | null;
  author: string;
  role: string;
  content: string;
  status: string;
  created_at: string;
  updated_at: string;
}

interface ShareLinkRow {
  id: string;
  design_id: string;
  token: string;
  permissions: string;
  expires_at: string | null;
  created_at: string;
  revoked_at: string | null;
}

interface ReviewRow {
  id: string;
  design_id: string;
  version_id: string | null;
  version_no: number;
  status: string;
  requester: string;
  reviewer: string;
  comment: string;
  created_at: string;
  decided_at: string | null;
}

interface ActivityRow {
  id: string;
  design_id: string;
  action: string;
  detail: string;
  actor: string;
  created_at: string;
}

/* ------------------------------------------------------------------ 小工具 */

function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function parsePermissions(raw: string): SharePermission[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return ['view'];
    const list = parsed
      .map((x) => String(x))
      .filter((x): x is SharePermission => (SHARE_PERMISSION_VALUES as readonly string[]).includes(x));
    return list.length ? [...new Set(list)] : ['view'];
  } catch {
    return ['view'];
  }
}

function parseStoredDocument(raw: string, what: string): DesignDocument {
  try {
    return ensureDocumentDefaults(JSON.parse(decodeVersionDocument(raw)) as DesignDocument);
  } catch {
    throw new HttpError(500, 'INTERNAL_ERROR', `${what}数据损坏，无法解析`);
  }
}

/** 与 designs 模块保持同一口径：设计稿的 node_count 统计顶层元素（含编组） */
function countTopLevelNodes(doc: DesignDocument): number {
  return doc.pages.reduce((sum, page) => sum + page.nodes.length, 0);
}

/** 记录一条活动（导出给 designs 保存设计时调用） */
export function logActivity(designId: string, action: string, detail = '', actor = DEFAULT_AUTHOR): void {
  db.prepare('INSERT INTO activity_logs (id, design_id, action, detail, actor, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    newId('act'),
    designId,
    action,
    detail,
    actor,
    nowIso(),
  );
}

/* ------------------------------------------------------------------ 行读取（统一 404） */

function getDesignRow(id: string): DesignRow {
  const row = db.prepare('SELECT * FROM designs WHERE id = ?').get(id) as DesignRow | undefined;
  if (!row) throw notFound('设计');
  return row;
}

function getCommentRow(id: string): CommentRow {
  const row = db.prepare('SELECT * FROM comments WHERE id = ?').get(id) as CommentRow | undefined;
  if (!row) throw notFound('批注');
  return row;
}

function getReviewRow(id: string): ReviewRow {
  const row = db.prepare('SELECT * FROM reviews WHERE id = ?').get(id) as ReviewRow | undefined;
  if (!row) throw notFound('审阅');
  return row;
}

function getShareRow(id: string): ShareLinkRow {
  const row = db.prepare('SELECT * FROM share_links WHERE id = ?').get(id) as ShareLinkRow | undefined;
  if (!row) throw notFound('分享链接');
  return row;
}

/** 版本必须属于该设计，否则按不存在处理 */
function getVersionRow(designId: string, versionId: string): VersionRow {
  const row = db.prepare('SELECT * FROM design_versions WHERE id = ? AND design_id = ?').get(versionId, designId) as VersionRow | undefined;
  if (!row) throw notFound('版本');
  return row;
}

/** 用 token 反查分享链接：不存在 / 已撤销 / 已过期 一律 404 */
function getShareByToken(token: string): ShareLinkRow {
  const plain = typeof token === 'string' ? token.trim() : '';
  if (!plain) throw notFound('分享链接');
  const row = db.prepare('SELECT * FROM share_links WHERE token = ?').get(sha256(plain)) as ShareLinkRow | undefined;
  if (!row) throw notFound('分享链接');
  if (row.revoked_at) throw notFound('分享链接');
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) throw notFound('分享链接');
  return row;
}

/* ------------------------------------------------------------------ 行 → DTO */

function toComment(r: CommentRow): CollabComment {
  return {
    id: r.id,
    designId: r.design_id,
    pageId: r.page_id,
    nodeId: r.node_id,
    x: r.x === null ? null : Number(r.x),
    y: r.y === null ? null : Number(r.y),
    author: r.author,
    role: (COMMENT_ROLES as readonly string[]).includes(r.role) ? (r.role as CommentRole) : 'guest',
    content: r.content,
    status: (COMMENT_STATUSES as readonly string[]).includes(r.status) ? (r.status as CommentStatus) : 'open',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function toActivity(r: ActivityRow): ActivityLogEntry {
  return { id: r.id, designId: r.design_id, action: r.action, detail: r.detail, actor: r.actor, createdAt: r.created_at };
}

function toReview(r: ReviewRow): ReviewRecord {
  const status = r.status === 'approved' || r.status === 'rejected' ? r.status : 'pending';
  return {
    id: r.id,
    designId: r.design_id,
    versionId: r.version_id,
    versionNo: Number(r.version_no),
    status,
    requester: r.requester,
    reviewer: r.reviewer,
    comment: r.comment,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
  };
}

/** 分享链接列表 DTO：绝不返回 token / token hash */
function toShareInfo(r: ShareLinkRow): ShareLinkInfo {
  return {
    id: r.id,
    designId: r.design_id,
    permissions: parsePermissions(r.permissions),
    expiresAt: r.expires_at,
    createdAt: r.created_at,
    revokedAt: r.revoked_at,
  };
}

/* ------------------------------------------------------------------ 参数解析 */

function readFiniteNumber(value: unknown, key: string): number | null {
  if (value === undefined || value === null) return null;
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  if (!Number.isFinite(n)) throw badRequest(`字段 ${key} 必须是有限数字`);
  return n;
}

function readRole(value: unknown, fallback: CommentRole): CommentRole {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string') throw badRequest('字段 role 必须是字符串');
  const role = value.trim();
  if (role === '') return fallback;
  if (!(COMMENT_ROLES as readonly string[]).includes(role)) throw badRequest(`字段 role 不合法（可选：${COMMENT_ROLES.join('/')}）`);
  return role as CommentRole;
}

function readStatusFilter(value: unknown): CommentStatus | undefined {
  const status = qString(value);
  if (!status) return undefined;
  if (!(COMMENT_STATUSES as readonly string[]).includes(status)) throw badRequest('status 只能是 open 或 resolved');
  return status as CommentStatus;
}

function readCommentStatus(value: unknown): CommentStatus {
  if (typeof value !== 'string' || !(COMMENT_STATUSES as readonly string[]).includes(value.trim())) {
    throw badRequest('status 只能是 open 或 resolved');
  }
  return value.trim() as CommentStatus;
}

/** 分享权限：默认 view；comment 必然附带 view；顺序固定为 view → comment */
function readPermissions(value: unknown): SharePermission[] {
  if (value === undefined || value === null) return ['view'];
  if (!Array.isArray(value)) throw badRequest('字段 permissions 必须是字符串数组');
  const raw = value.map((x) => String(x).trim()).filter(Boolean);
  const invalid = raw.find((x) => !(SHARE_PERMISSION_VALUES as readonly string[]).includes(x));
  if (invalid) throw badRequest(`不支持的分享权限: ${invalid}（可选：view/comment）`);
  const wanted = new Set(raw);
  const result: SharePermission[] = ['view'];
  if (wanted.has('comment')) result.push('comment');
  return result;
}

function snippet(text: string, max = 60): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/* ------------------------------------------------------------------ 批注 */

collabRouter.get(
  '/designs/:id/comments',
  handler(async (req, res) => {
    const design = getDesignRow(req.params.id);
    const status = readStatusFilter(req.query.status);
    const rows = (
      status
        ? db.prepare('SELECT * FROM comments WHERE design_id = ? AND status = ? ORDER BY created_at DESC').all(design.id, status)
        : db.prepare('SELECT * FROM comments WHERE design_id = ? ORDER BY created_at DESC').all(design.id)
    ) as CommentRow[];
    ok(res, rows.map(toComment));
  }),
);

collabRouter.post(
  '/designs/:id/comments',
  handler(async (req, res) => {
    const design = getDesignRow(req.params.id);
    const body = asRecord(req.body);
    const content = requireString(body, 'content', 2000);
    const pageId = optionalString(body, 'pageId', 64) ?? null;
    const nodeId = optionalString(body, 'nodeId', 64) ?? null;
    const x = readFiniteNumber(body.x, 'x');
    const y = readFiniteNumber(body.y, 'y');
    const author = optionalString(body, 'author', 60) || DEFAULT_AUTHOR;
    const role = readRole(body.role, DEFAULT_ROLE);

    const id = newId('cm');
    const now = nowIso();
    db.prepare(
      `INSERT INTO comments (id, design_id, page_id, node_id, x, y, author, role, content, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
    ).run(id, design.id, pageId, nodeId, x, y, author, role, content, now, now);
    logActivity(design.id, 'comment.created', snippet(content), author);
    ok(res, toComment(getCommentRow(id)));
  }),
);

collabRouter.patch(
  '/comments/:id',
  handler(async (req, res) => {
    const row = getCommentRow(req.params.id);
    const body = asRecord(req.body);
    const content = optionalString(body, 'content', 2000);
    const status = body.status === undefined || body.status === null ? undefined : readCommentStatus(body.status);
    if (content === undefined && status === undefined) throw badRequest('至少提供 content 或 status');

    const nextContent = content === undefined ? row.content : content;
    if (nextContent === '') throw badRequest('字段 content 不能为空');
    const nextStatus = status ?? toComment(row).status;
    const now = nowIso();
    db.prepare('UPDATE comments SET content = ?, status = ?, updated_at = ? WHERE id = ?').run(nextContent, nextStatus, now, row.id);

    if (status !== undefined && status !== toComment(row).status) {
      logActivity(row.design_id, status === 'resolved' ? 'comment.resolved' : 'comment.reopened', snippet(row.content), DEFAULT_AUTHOR);
    } else if (content !== undefined) {
      logActivity(row.design_id, 'comment.updated', snippet(nextContent), DEFAULT_AUTHOR);
    }
    ok(res, toComment(getCommentRow(row.id)));
  }),
);

collabRouter.delete(
  '/comments/:id',
  handler(async (req, res) => {
    const row = getCommentRow(req.params.id);
    db.prepare('DELETE FROM comments WHERE id = ?').run(row.id);
    logActivity(row.design_id, 'comment.deleted', snippet(row.content), DEFAULT_AUTHOR);
    res.status(204).end();
  }),
);

/* ------------------------------------------------------------------ 活动流 */

collabRouter.get(
  '/designs/:id/activity',
  handler(async (req, res) => {
    const design = getDesignRow(req.params.id);
    const limit = Math.min(qInt(req.query.limit, 100), 200);
    const rows = db.prepare('SELECT * FROM activity_logs WHERE design_id = ? ORDER BY created_at DESC LIMIT ?').all(design.id, limit) as ActivityRow[];
    ok(res, rows.map(toActivity));
  }),
);

/* ------------------------------------------------------------------ 审阅 */

collabRouter.get(
  '/designs/:id/reviews',
  handler(async (req, res) => {
    const design = getDesignRow(req.params.id);
    const rows = db.prepare('SELECT * FROM reviews WHERE design_id = ? ORDER BY created_at DESC').all(design.id) as ReviewRow[];
    ok(res, rows.map(toReview));
  }),
);

collabRouter.post(
  '/designs/:id/reviews',
  handler(async (req, res) => {
    const design = getDesignRow(req.params.id);
    const body = asRecord(req.body);
    const versionId = optionalString(body, 'versionId', 64) ?? null;
    const requester = optionalString(body, 'requester', 60) || DEFAULT_AUTHOR;
    const comment = optionalString(body, 'comment', 2000) ?? '';

    let resolvedVersionId: string | null = null;
    let versionNo = design.version_no;
    if (versionId) {
      const version = getVersionRow(design.id, versionId);
      resolvedVersionId = version.id;
      versionNo = Number(version.version_no);
    } else {
      // 未指定版本时送审当前最新版本
      const latest = db
        .prepare('SELECT * FROM design_versions WHERE design_id = ? ORDER BY version_no DESC LIMIT 1')
        .get(design.id) as VersionRow | undefined;
      if (latest) {
        resolvedVersionId = latest.id;
        versionNo = Number(latest.version_no);
      }
    }

    const id = newId('rv');
    const now = nowIso();
    db.prepare(
      `INSERT INTO reviews (id, design_id, version_id, version_no, status, requester, reviewer, comment, created_at, decided_at)
       VALUES (?, ?, ?, ?, 'pending', ?, '', ?, ?, NULL)`,
    ).run(id, design.id, resolvedVersionId, versionNo, requester, comment, now);
    logActivity(design.id, 'review.requested', `v${versionNo}${comment ? `：${snippet(comment)}` : ''}`, requester);
    ok(res, toReview(getReviewRow(id)));
  }),
);

collabRouter.post(
  '/reviews/:id/decision',
  handler(async (req, res) => {
    const body = asRecord(req.body);
    const decision = optionalString(body, 'decision', 20);
    if (decision !== 'approved' && decision !== 'rejected') throw badRequest('decision 只能是 approved 或 rejected');

    const reviewer = optionalString(body, 'reviewer', 60) || DEFAULT_AUTHOR;
    const explicitComment = optionalString(body, 'comment', 2000);
    // 业务规则：驳回必须说明原因
    if (decision === 'rejected' && !explicitComment?.trim()) {
      throw badRequest('驳回必须填写意见');
    }

    const updated = runInTransaction(() => {
      const review = getReviewRow(req.params.id);
      if (review.status !== 'pending') throw new HttpError(409, 'CONFLICT', '该审阅已处理，不能重复决策');

      const comment = explicitComment ?? review.comment;
      const now = nowIso();
      const result = db
        .prepare("UPDATE reviews SET status = ?, reviewer = ?, comment = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
        .run(decision, reviewer, comment, now, review.id) as { changes?: number };
      if (result.changes !== 1) {
        throw new HttpError(409, 'CONFLICT', '该审阅已处理，不能重复决策');
      }

      logActivity(review.design_id, decision === 'approved' ? 'review.approved' : 'review.rejected', snippet(comment), reviewer);

      // 审阅通过 → 生成一条待确认交付物（确认流程留给后续版本）
      if (decision === 'approved') {
        db.prepare('INSERT INTO deliverables (id, design_id, version_no, status, confirmed_by, confirmed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
          newId('dl'),
          review.design_id,
          Number(review.version_no),
          'pending',
          '',
          null,
          now,
        );
      }
      return getReviewRow(review.id);
    });
    ok(res, toReview(updated));
  }),
);

/* ------------------------------------------------------------------ 分享链接 */

collabRouter.post(
  '/share-links',
  handler(async (req, res) => {
    const body = asRecord(req.body);
    const designId = requireString(body, 'designId', 64);
    const design = getDesignRow(designId);
    const permissions = readPermissions(body.permissions);

    let expiresAt: string | null = null;
    if (body.expiresInHours !== undefined && body.expiresInHours !== null) {
      const hours = typeof body.expiresInHours === 'number' ? body.expiresInHours : Number(body.expiresInHours);
      if (!Number.isFinite(hours) || hours <= 0) throw badRequest('expiresInHours 必须是正数');
      if (hours > 24 * 365) throw badRequest('expiresInHours 不能超过 8760（一年）');
      expiresAt = new Date(Date.now() + hours * 3_600_000).toISOString();
    }

    // 32 字节随机 token：明文只出现在本次响应里，库里只落 sha256
    const token = randomBytes(32).toString('base64url');
    const id = newId('sh');
    const now = nowIso();
    db.prepare('INSERT INTO share_links (id, design_id, token, permissions, expires_at, created_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, NULL)').run(
      id,
      design.id,
      sha256(token),
      JSON.stringify(permissions),
      expiresAt,
      now,
    );
    logActivity(design.id, 'share.created', permissions.join('+'), DEFAULT_AUTHOR);

    const data: CreatedShareLink = {
      id,
      designId: design.id,
      permissions,
      expiresAt,
      createdAt: now,
      revokedAt: null,
      token,
      url: `/share/${token}`,
    };
    ok(res, data);
  }),
);

collabRouter.get(
  '/share-links',
  handler(async (req, res) => {
    const designId = qString(req.query.designId);
    if (!designId) throw badRequest('缺少 designId 查询参数');
    const design = getDesignRow(designId);
    const rows = db.prepare('SELECT * FROM share_links WHERE design_id = ? ORDER BY created_at DESC').all(design.id) as ShareLinkRow[];
    ok(res, rows.map(toShareInfo));
  }),
);

collabRouter.delete(
  '/share-links/:id',
  handler(async (req, res) => {
    const row = getShareRow(req.params.id);
    if (!row.revoked_at) {
      db.prepare('UPDATE share_links SET revoked_at = ? WHERE id = ?').run(nowIso(), row.id);
      logActivity(row.design_id, 'share.revoked', row.id, DEFAULT_AUTHOR);
    }
    res.status(204).end();
  }),
);

/* ------------------------------------------------------------------ 免登录分享视图 */

const RASTER_SRC_RE = /^\/api\/raster\/([a-zA-Z0-9_-]{3,80})(\?.*)?$/;
const SAFE_RASTER_ID = /^[a-zA-Z0-9_-]{3,80}$/;
const UPLOAD_SRC_RE = /^\/uploads\/([^/?#]+)(\?.*)?$/;
const SHARE_INLINE_UPLOAD_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.svg',
  '.avif',
  '.bmp',
  '.ttf',
  '.otf',
  '.woff',
  '.woff2',
]);

function isSafeUploadFilename(filename: string): boolean {
  if (!filename || filename === '.' || filename === '..') return false;
  if (filename.includes('/') || filename.includes('\\') || /[\x00-\x1f]/.test(filename)) return false;
  return true;
}

function extractReferencedRasterIds(doc: DesignDocument): Set<string> {
  const ids = new Set<string>();
  for (const page of doc.pages) {
    walkNodes(page.nodes, (node) => {
      if (node.type === 'raster' && SAFE_RASTER_ID.test(node.rasterId)) {
        ids.add(node.rasterId);
      }
      const src = 'src' in node && typeof node.src === 'string' ? node.src : '';
      const m = src.match(RASTER_SRC_RE);
      if (m) ids.add(m[1]);
    });
  }
  return ids;
}

function extractReferencedUploadFilenames(doc: DesignDocument): Set<string> {
  const names = new Set<string>();
  const collect = (src: unknown) => {
    if (typeof src !== 'string') return;
    const m = src.match(UPLOAD_SRC_RE);
    if (!m) return;
    try {
      const decoded = decodeURIComponent(m[1]);
      if (isSafeUploadFilename(decoded)) names.add(decoded);
    } catch {
      if (isSafeUploadFilename(m[1])) names.add(m[1]);
    }
  };
  for (const asset of doc.assets ?? []) {
    collect(asset.src);
  }
  for (const page of doc.pages) {
    walkNodes(page.nodes, (node) => {
      if ('src' in node) collect(node.src);
      if ('fill' in node && node.fill && typeof node.fill === 'object' && 'src' in node.fill) {
        collect((node.fill as { src?: unknown }).src);
      }
    });
  }
  return names;
}

function rewriteUploadSrcForShare(src: string, token: string): string {
  const m = src.match(UPLOAD_SRC_RE);
  if (!m) return src;
  const [, rawFilename, qs = ''] = m;
  let decoded = rawFilename;
  try {
    decoded = decodeURIComponent(rawFilename);
  } catch {
    /* 保持原样 */
  }
  if (!isSafeUploadFilename(decoded)) return src;
  return `/api/shared/${encodeURIComponent(token)}/uploads/${encodeURIComponent(decoded)}${qs}`;
}

function rewriteNodesForShare(nodes: SceneNode[], token: string): SceneNode[] {
  return nodes.map((node): SceneNode => {
    let next: SceneNode = node;
    if ('children' in next && Array.isArray(next.children)) {
      next = { ...next, children: rewriteNodesForShare(next.children, token) } as SceneNode;
    }
    if ('src' in next && typeof next.src === 'string') {
      const rasterMatch = next.src.match(RASTER_SRC_RE);
      if (rasterMatch) {
        const [, rasterId, qs = ''] = rasterMatch;
        next = {
          ...next,
          src: `/api/shared/${encodeURIComponent(token)}/raster/${encodeURIComponent(rasterId)}${qs}`,
        } as SceneNode;
      } else if (UPLOAD_SRC_RE.test(next.src)) {
        next = {
          ...next,
          src: rewriteUploadSrcForShare(next.src, token),
        } as SceneNode;
      }
    }
    if ('fill' in next && next.fill && typeof next.fill === 'object' && 'src' in next.fill) {
      const fillObj = next.fill as unknown as { src?: unknown };
      if (typeof fillObj.src === 'string' && UPLOAD_SRC_RE.test(fillObj.src)) {
        next = {
          ...next,
          fill: { ...next.fill, src: rewriteUploadSrcForShare(fillObj.src, token) },
        } as SceneNode;
      }
    }
    return next;
  });
}

function rewriteDocumentForShare(doc: DesignDocument, token: string): DesignDocument {
  return {
    ...doc,
    assets: (doc.assets ?? []).map((asset) =>
      typeof asset.src === 'string' && UPLOAD_SRC_RE.test(asset.src)
        ? { ...asset, src: rewriteUploadSrcForShare(asset.src, token) }
        : asset,
    ),
    pages: doc.pages.map((p) => ({
      ...p,
      nodes: rewriteNodesForShare(p.nodes, token),
    })),
  };
}

collabRouter.get(
  '/shared/:token',
  handler(async (req, res) => {
    const token = req.params.token;
    const link = getShareByToken(token);
    const design = getDesignRow(link.design_id); // 设计被删 → 404，不泄漏
    const comments = db.prepare('SELECT * FROM comments WHERE design_id = ? ORDER BY created_at DESC').all(design.id) as CommentRow[];
    const dto = toDesign(design);
    const data: SharedView = {
      design: {
        ...dto,
        document: rewriteDocumentForShare(dto.document, token),
      },
      comments: comments.map(toComment),
      permissions: parsePermissions(link.permissions),
      expiresAt: link.expires_at,
      linkId: link.id,
    };
    ok(res, data);
  }),
);

/** 免登录分享页专用上传文件代理：校验分享 token 且仅放行该设计文档实际引用的 /uploads 文件 */
collabRouter.get(
  '/shared/:token/uploads/:filename',
  handler(async (req, res) => {
    const link = getShareByToken(req.params.token);
    const filename = req.params.filename;
    if (!isSafeUploadFilename(filename)) throw badRequest('非法的文件名');

    const rootDir = path.resolve(UPLOAD_DIR);
    const full = path.resolve(rootDir, filename);
    if (!full.startsWith(rootDir + path.sep)) throw badRequest('非法的文件路径');

    const design = getDesignRow(link.design_id);
    const doc = ensureDocumentDefaults(JSON.parse(design.document) as DesignDocument);
    const allowed = extractReferencedUploadFilenames(doc);
    if (!allowed.has(filename)) throw notFound('文件');

    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      throw notFound('文件');
    }
    if (!stat.isFile()) throw notFound('文件');

    const ext = path.extname(filename).toLowerCase();
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=300');
    if (ext === '.svg') {
      res.setHeader('Content-Type', 'image/svg+xml');
    }
    if (!SHARE_INLINE_UPLOAD_EXTS.has(ext)) {
      res.setHeader('Content-Disposition', 'attachment');
    }
    res.sendFile(full);
  }),
);

/** 免登录分享页专用像素图层代理：校验分享 token 且仅放行该设计文档实际引用的 rasterId */
collabRouter.get(
  '/shared/:token/raster/:rasterId',
  handler(async (req, res) => {
    const link = getShareByToken(req.params.token);
    const rasterId = req.params.rasterId;
    if (!SAFE_RASTER_ID.test(rasterId)) throw badRequest('非法的像素图层 ID');
    const design = getDesignRow(link.design_id);
    const doc = ensureDocumentDefaults(JSON.parse(design.document) as DesignDocument);
    const allowed = extractReferencedRasterIds(doc);
    if (!allowed.has(rasterId)) throw notFound('像素图层');

    for (const ext of ['png', 'webp']) {
      const full = path.join(RASTER_DIR, `${rasterId}.${ext}`);
      if (fs.existsSync(full)) {
        res.setHeader('Content-Type', ext === 'webp' ? 'image/webp' : 'image/png');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.sendFile(full);
        return;
      }
    }
    throw notFound('像素图层');
  }),
);

collabRouter.post(
  '/shared/:token/comments',
  handler(async (req, res) => {
    const link = getShareByToken(req.params.token);
    const permissions = parsePermissions(link.permissions);
    if (!permissions.includes('comment')) throw new HttpError(403, 'FORBIDDEN', '该分享链接未开放批注权限');
    const design = getDesignRow(link.design_id);

    const body = asRecord(req.body);
    const content = requireString(body, 'content', 2000);
    const pageId = optionalString(body, 'pageId', 64) ?? null;
    const x = readFiniteNumber(body.x, 'x');
    const y = readFiniteNumber(body.y, 'y');
    const author = optionalString(body, 'author', 60) || DEFAULT_GUEST_AUTHOR;

    const id = newId('cm');
    const now = nowIso();
    db.prepare(
      `INSERT INTO comments (id, design_id, page_id, node_id, x, y, author, role, content, status, created_at, updated_at)
       VALUES (?, ?, ?, NULL, ?, ?, ?, 'guest', ?, 'open', ?, ?)`,
    ).run(id, design.id, pageId, x, y, author, content, now, now);
    logActivity(design.id, 'comment.created', `访客批注：${snippet(content)}`, author);
    ok(res, toComment(getCommentRow(id)));
  }),
);

/* ------------------------------------------------------------------ 版本：详情 / 恢复 */

collabRouter.get(
  '/designs/:id/versions/:versionId',
  handler(async (req, res) => {
    const design = getDesignRow(req.params.id);
    const version = getVersionRow(design.id, req.params.versionId);
    const data: VersionDetail = { ...toVersion(version), document: parseStoredDocument(version.document, '版本') };
    ok(res, data);
  }),
);

collabRouter.post(
  '/designs/:id/versions/:versionId/restore',
  handler(async (req, res) => {
    const design = getDesignRow(req.params.id);
    const version = getVersionRow(design.id, req.params.versionId);
    const parsed = validateDocument(parseStoredDocument(version.document, '版本'));
    if (!parsed.ok) throw new HttpError(400, 'SCHEMA_INVALID', '版本文档结构不合法，无法恢复', parsed.errors);

    const doc = parsed.document;
    const nodeCount = countTopLevelNodes(doc);
    const newVersionNo = design.version_no + 1;
    const now = nowIso();
    const newVersionId = newId('dv');
    const serialized = JSON.stringify(doc);
    runInTransaction(() => {
      db.prepare(
        `INSERT INTO design_versions (id, design_id, version_no, document, message, node_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(newVersionId, design.id, newVersionNo, encodeVersionDocument(serialized), `恢复到 v${version.version_no}`, nodeCount, now);

      // 恢复 = 把该版本文档写回设计本体，并联动画布尺寸，保证 designs 与 document 一致
      db.prepare('UPDATE designs SET document = ?, node_count = ?, version_no = ?, width = ?, height = ?, unit = ?, updated_at = ? WHERE id = ?').run(
        serialized,
        nodeCount,
        newVersionNo,
        doc.canvas.width,
        doc.canvas.height,
        doc.canvas.unit,
        now,
        design.id,
      );
    });
    logActivity(design.id, 'version.restored', `v${version.version_no} → v${newVersionNo}`, DEFAULT_AUTHOR);
    ok(res, toVersion(getVersionRow(design.id, newVersionId)));
  }),
);

/* ------------------------------------------------------------------ 交付包导出（ZIP） */

function buildReadme(design: DesignRow, versionCount: number, commentCount: number, activityCount: number): string {
  return [
    '绘界 ARTVERSE · 设计交付包',
    '====================================',
    '',
    `设计名称：${design.name}`,
    `设计 ID ：${design.id}`,
    `画布尺寸：${design.width} × ${design.height} ${design.unit}`,
    `当前版本：v${design.version_no}`,
    `元素数量：${design.node_count}`,
    `导出时间：${new Date().toLocaleString('zh-CN')}`,
    '',
    '包内文件：',
    '  design.json        设计稿完整数据（含 DesignDocument）',
    `  versions/*.json    历史版本，共 ${versionCount} 个`,
    `  comments.json      全部批注，共 ${commentCount} 条`,
    `  activity.json      变更历史，共 ${activityCount} 条`,
    '',
    '说明：',
    '  - versions/v{n}.json 的 document 字段可直接导入编辑器；',
    '  - 批注坐标 x/y 使用设计文档坐标系（与画布单位一致），可为空表示整稿批注；',
    '  - 本包由本地服务导出，不含字体文件，图片以 data URL / 素材地址形式保存在文档中。',
    '',
  ].join('\n');
}

collabRouter.get(
  '/designs/:id/package',
  handler(async (req, res) => {
    const design = getDesignRow(req.params.id);
    const versions = db.prepare('SELECT * FROM design_versions WHERE design_id = ? ORDER BY version_no ASC').all(design.id) as VersionRow[];
    const comments = db.prepare('SELECT * FROM comments WHERE design_id = ? ORDER BY created_at DESC').all(design.id) as CommentRow[];
    const activities = db.prepare('SELECT * FROM activity_logs WHERE design_id = ? ORDER BY created_at DESC').all(design.id) as ActivityRow[];

    const versionNoCounts = new Map<number, number>();
    for (const v of versions) {
      versionNoCounts.set(v.version_no, (versionNoCounts.get(v.version_no) ?? 0) + 1);
    }

    const files = [
      { name: 'design.json', data: JSON.stringify(toDesign(design), null, 2) },
      ...versions.map((v) => ({
        name: (versionNoCounts.get(v.version_no) ?? 0) > 1 ? `versions/v${v.version_no}-${v.id}.json` : `versions/v${v.version_no}.json`,
        data: JSON.stringify({ ...toVersion(v), document: parseStoredDocument(v.document, '版本') }, null, 2),
      })),
      { name: 'comments.json', data: JSON.stringify(comments.map(toComment), null, 2) },
      { name: 'activity.json', data: JSON.stringify(activities.map(toActivity), null, 2) },
      { name: 'README.txt', data: buildReadme(design, versions.length, comments.length, activities.length) },
    ];

    const zip = createZip(files);
    const safeTitle = design.name.replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 80) || 'design';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="artverse-${design.id}.zip"; filename*=UTF-8''${encodeURIComponent(`${safeTitle}-package.zip`)}`);
    res.setHeader('Content-Length', String(zip.length));
    logActivity(design.id, 'package.export', `${versions.length} 个版本 / ${comments.length} 条批注`, DEFAULT_AUTHOR);
    res.end(zip);
  }),
);
