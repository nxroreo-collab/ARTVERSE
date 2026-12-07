/** 设计模块：设计本身的增删改查与版本快照 */
import { Router } from 'express';
import { newOrder } from '../../src/production/order.ts';
import { createEmptyDocument, validateDocument } from '../../src/shared/design-schema.ts';
import type { DesignDocument, Unit } from '../../src/shared/design-schema.ts';
import type { DesignRow, TemplateRow, VersionRow } from '../db.ts';
import { db, nowIso, runInTransaction } from '../db.ts';
import { handler, HttpError, notFound, ok, optionalString, qInt, qString, asRecord, requireString } from '../lib/http.ts';
import { toDesign, toDesignSummary, toVersion } from '../lib/mappers.ts';
import { encodeVersionDocument, selectVersionsToPrune, type VersionRetentionRow } from '../lib/version-codec.ts';
import { logActivity } from './collab.ts';

function pruneExcessVersions(designId: string): void {
  const rows = db
    .prepare('SELECT id, version_no, message FROM design_versions WHERE design_id = ? ORDER BY version_no DESC')
    .all(designId) as VersionRetentionRow[];
  const ids = selectVersionsToPrune(rows, 50);
  if (ids.length === 0) return;
  const del = db.prepare('DELETE FROM design_versions WHERE id = ?');
  for (const id of ids) del.run(id);
}

export const designsRouter = Router();

function countNodes(doc: DesignDocument): number {
  return doc.pages.reduce((sum, p) => sum + p.nodes.length, 0);
}

function getDesignRow(id: string): DesignRow {
  const row = db.prepare('SELECT * FROM designs WHERE id = ?').get(id) as DesignRow | undefined;
  if (!row) throw notFound('设计');
  return row;
}

function getTemplateRow(id: string): TemplateRow | undefined {
  return db.prepare('SELECT * FROM templates WHERE id = ?').get(id) as TemplateRow | undefined;
}

/** 供 projects / templates 模块复用：创建一个设计记录 */
export function insertDesign(opts: {
  id: string;
  name: string;
  projectId?: string | null;
  templateId?: string | null;
  document: DesignDocument;
}): DesignRow {
  const now = nowIso();
  const doc = opts.document;
  const serialized = JSON.stringify(doc);
  const nodes = countNodes(doc);
  runInTransaction(() => {
    db.prepare(
      `INSERT INTO designs (id, project_id, name, template_id, width, height, unit, document, thumbnail, node_count, version_no, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?)`,
    ).run(
      opts.id,
      opts.projectId ?? null,
      opts.name,
      opts.templateId ?? null,
      doc.canvas.width,
      doc.canvas.height,
      doc.canvas.unit,
      serialized,
      nodes,
      now,
      now,
    );
    db.prepare(
      `INSERT INTO design_versions (id, design_id, version_no, document, message, node_count, created_at)
       VALUES (?, ?, 1, ?, '创建', ?, ?)`,
    ).run(`${opts.id}_v1`, opts.id, encodeVersionDocument(serialized), nodes, now);
  });
  return getDesignRow(opts.id);
}

/** 基于模板文档派生一份新文档（深拷贝 + 重写标题与所属项目，节点 id 保持不变） */
export function documentFromTemplate(templateId: string, title: string, projectId: string | null): { doc: DesignDocument; template: TemplateRow } {
  const tpl = getTemplateRow(templateId);
  if (!tpl) throw notFound('模板');
  const doc = JSON.parse(tpl.document) as DesignDocument;
  doc.metadata = { ...doc.metadata, title, projectId };
  return { doc, template: tpl };
}

/* ------------------------------------------------------------------ 路由 */

const DESIGN_SUMMARY_COLS =
  'id, project_id, name, template_id, width, height, unit, thumbnail, node_count, version_no, created_at, updated_at';

designsRouter.get(
  '/',
  handler(async (req, res) => {
    const projectId = qString(req.query.project_id);
    const includeDocument = req.query.includeDocument === '1' || req.query.includeDocument === 'true';
    const limit = Math.min(Math.max(1, qInt(req.query.limit, 50)), 100);
    const page = Math.max(1, qInt(req.query.page, 1));
    const offset = (page - 1) * limit;

    const total = (
      projectId
        ? db.prepare('SELECT COUNT(*) AS c FROM designs WHERE project_id = ?').get(projectId)
        : db.prepare('SELECT COUNT(*) AS c FROM designs').get()
    ) as { c: number };
    const cols = includeDocument ? '*' : DESIGN_SUMMARY_COLS;
    const rows = (
      projectId
        ? db.prepare(`SELECT ${cols} FROM designs WHERE project_id = ? ORDER BY updated_at DESC LIMIT ? OFFSET ?`).all(projectId, limit, offset)
        : db.prepare(`SELECT ${cols} FROM designs ORDER BY updated_at DESC LIMIT ? OFFSET ?`).all(limit, offset)
    ) as DesignRow[];
    const items = includeDocument ? rows.map(toDesign) : rows.map(toDesignSummary);
    ok(res, items, { total: Number(total.c), page, limit, hasMore: offset + rows.length < Number(total.c) });
  }),
);

designsRouter.post(
  '/',
  handler(async (req, res) => {
    const body = asRecord(req.body);
    const name = requireString(body, 'name', 120);
    const projectId = optionalString(body, 'projectId', 64) ?? null;
    const templateId = optionalString(body, 'templateId', 64) ?? null;

    let doc: DesignDocument;
    if (body.kind === 'door-order') {
      doc = newOrder(name);
      doc.metadata.projectId = projectId;
    } else if (templateId) {
      doc = documentFromTemplate(templateId, name, projectId).doc;
    } else {
      const unit: Unit = body.unit === 'px' || body.unit === 'cm' || body.unit === 'm' ? body.unit : 'mm';
      const width = Number(body.width) > 0 ? Number(body.width) : unit === 'px' ? 1440 : 210;
      const height = Number(body.height) > 0 ? Number(body.height) : unit === 'px' ? 900 : 297;
      doc = createEmptyDocument({ width, height, unit, title: name, projectId, showArtboard: body.kind !== 'free' });
      if (body.kind === 'boards') {
        const base = doc.pages[0];
        base.name = '结构总图';
        doc.pages.push(
          { ...base, id: base.id + '_print', name: '宣传画面', x: width + 100, width: 2400, height: 1200, nodes: [] },
          { ...base, id: base.id + '_detail', name: '工艺详图', x: width + 2600, width: 420, height: 297, nodes: [] },
        );
      }
    }

    if (projectId) {
      const exists = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
      if (!exists) throw notFound('项目');
    }

    const id = `d_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    const row = insertDesign({ id, name, projectId, templateId, document: doc });
    ok(res, toDesign(row));
  }),
);

designsRouter.get('/door-orders', handler(async (_req, res) => {
  const orders = db.prepare("SELECT id,name FROM designs WHERE json_type(document,'$.metadata.doorOrder')='object' ORDER BY updated_at DESC").all();
  ok(res, orders);
}));

designsRouter.get(
  '/:id',
  handler(async (req, res) => {
    ok(res, toDesign(getDesignRow(req.params.id)));
  }),
);

designsRouter.post(
  '/:id/autosave',
  handler(async (req, res) => {
    const body = asRecord(req.body);
    const row = getDesignRow(req.params.id);
    const result = validateDocument(body.document);
    if (!result.ok) throw new HttpError(400, 'SCHEMA_INVALID', '设计文档结构不合法', result.errors);
    const doc = result.document;

    // 乐观并发：客户端带上它读到的版本号，若服务端已前进则让客户端重新加载
    const baseRaw = body.base_version_id;
    if (baseRaw !== undefined && baseRaw !== null) {
      const base = Number(baseRaw);
      if (Number.isFinite(base) && base !== row.version_no) {
        throw new HttpError(409, 'CONFLICT', '设计稿已被更新，请刷新后再保存', { serverVersionNo: row.version_no });
      }
    }

    const now = nowIso();
    const nodeCount = countNodes(doc);
    db.prepare('UPDATE designs SET document = ?, node_count = ?, width = ?, height = ?, unit = ?, updated_at = ? WHERE id = ?').run(
      JSON.stringify(doc),
      nodeCount,
      doc.canvas.width,
      doc.canvas.height,
      doc.canvas.unit,
      now,
      row.id,
    );
    ok(res, { savedAt: now, versionNo: row.version_no, nodeCount, clientSeq: body.client_seq ?? null });
  }),
);

designsRouter.patch(
  '/:id',
  handler(async (req, res) => {
    const body = asRecord(req.body);
    const row = getDesignRow(req.params.id);
    const now = nowIso();

    // 可选乐观并发校验：客户端携带上次读取的 baseVersionNo 时，若服务端版本已被其他局域网设备推进则 409
    const baseVersionRaw = body.baseVersionNo ?? body.base_version_no;
    if (baseVersionRaw !== undefined && baseVersionRaw !== null) {
      const baseVersion = Number(baseVersionRaw);
      if (Number.isFinite(baseVersion) && baseVersion !== row.version_no) {
        throw new HttpError(
          409,
          'CONFLICT',
          `设计稿已被其他设备更新至 v${row.version_no}，请刷新获取最新稿件后再保存`,
          { serverVersionNo: row.version_no, updatedAt: row.updated_at },
        );
      }
    }

    let document = row.document;
    let nodeCount = row.node_count;
    let versionNo = row.version_no;
    let width = row.width;
    let height = row.height;
    let unit = row.unit;

    if (body.document !== undefined) {
      const result = validateDocument(body.document);
      if (!result.ok) {
        throw new HttpError(400, 'SCHEMA_INVALID', '设计文档结构不合法', result.errors);
      }
      const doc = result.document;
      document = JSON.stringify(doc);
      nodeCount = countNodes(doc);
      width = doc.canvas.width;
      height = doc.canvas.height;
      unit = doc.canvas.unit;
      if (body.saveVersion === true) versionNo = row.version_no + 1;
    }
    // 版本号递增必须放在 document 分支外：否则「只要求另存一个版本」会写出重复版本号
    if (body.saveVersion === true) versionNo = row.version_no + 1;

    const name = optionalString(body, 'name', 120) ?? row.name;
    const thumbnail = body.thumbnail === null ? null : typeof body.thumbnail === 'string' ? body.thumbnail : row.thumbnail;

    const versionMessage = optionalString(body, 'message', 200) ?? '保存';
    runInTransaction(() => {
      db.prepare(
        `UPDATE designs SET name = ?, document = ?, thumbnail = ?, node_count = ?, version_no = ?, width = ?, height = ?, unit = ?, updated_at = ? WHERE id = ?`,
      ).run(name, document, thumbnail, nodeCount, versionNo, width, height, unit, now, row.id);

      if (body.saveVersion === true) {
        db.prepare(
          `INSERT INTO design_versions (id, design_id, version_no, document, message, node_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          `dv_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
          row.id,
          versionNo,
          encodeVersionDocument(document),
          versionMessage,
          nodeCount,
          now,
        );
        pruneExcessVersions(row.id);
      }
    });

    if (body.saveVersion === true) {
      try {
        logActivity(row.id, 'version.created', `v${versionNo} · ${versionMessage}`);
      } catch {
        /* 日志失败不影响保存 */
      }
    }

    ok(res, toDesign(getDesignRow(row.id)));
  }),
);

designsRouter.delete(
  '/:id',
  handler(async (req, res) => {
    getDesignRow(req.params.id);
    db.prepare('DELETE FROM designs WHERE id = ?').run(req.params.id);
    res.status(204).end();
  }),
);

designsRouter.get(
  '/:id/versions',
  handler(async (req, res) => {
    getDesignRow(req.params.id);
    const rows = db.prepare('SELECT * FROM design_versions WHERE design_id = ? ORDER BY version_no DESC').all(req.params.id) as VersionRow[];
    ok(res, rows.map(toVersion));
  }),
);

designsRouter.post(
  '/:id/versions',
  handler(async (req, res) => {
    const row = getDesignRow(req.params.id);
    const body = asRecord(req.body);
    const versionNo = row.version_no + 1;
    const now = nowIso();
    runInTransaction(() => {
      db.prepare(
        `INSERT INTO design_versions (id, design_id, version_no, document, message, node_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        `dv_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
        row.id,
        versionNo,
        encodeVersionDocument(row.document),
        optionalString(body, 'message', 200) ?? '手动快照',
        row.node_count,
        now,
      );
      db.prepare('UPDATE designs SET version_no = ?, updated_at = ? WHERE id = ?').run(versionNo, now, row.id);
      pruneExcessVersions(row.id);
    });
    ok(res, toDesignSummary(getDesignRow(row.id)));
  }),
);

export { getDesignRow };
