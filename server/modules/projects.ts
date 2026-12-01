/** 项目模块：项目 CRUD、状态维护、项目下的设计列表 */
import { Router } from 'express';
import type { ProjectStatus } from '../../src/shared/api-types.ts';
import { PROJECT_STATUSES } from '../../src/shared/api-types.ts';
import type { DesignRow, ProjectRow } from '../db.ts';
import { db, like, nowIso } from '../db.ts';
import { badRequest, handler, notFound, ok, optionalString, qCategory, qString, asRecord, requireString } from '../lib/http.ts';
import { toDesign, toProject } from '../lib/mappers.ts';

export const projectsRouter = Router();

const SELECT_WITH_COUNT = `
  SELECT p.*, (SELECT COUNT(*) FROM designs d WHERE d.project_id = p.id) AS design_count
  FROM projects p
`;

function getProjectRow(id: string): ProjectRow {
  const row = db.prepare(`${SELECT_WITH_COUNT} WHERE p.id = ?`).get(id) as ProjectRow | undefined;
  if (!row) throw notFound('项目');
  return row;
}

function parseStatus(v: unknown, fallback: ProjectStatus): ProjectStatus {
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v !== 'string' || !(PROJECT_STATUSES as readonly string[]).includes(v)) {
    throw badRequest(`status 必须是 ${PROJECT_STATUSES.join(' / ')} 之一`);
  }
  return v as ProjectStatus;
}

projectsRouter.get(
  '/',
  handler(async (req, res) => {
    const status = qCategory(req.query.status);
    const q = qString(req.query.q);
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (status) {
      clauses.push('p.status = ?');
      params.push(status);
    } else {
      clauses.push("p.status <> 'archived'");
    }
    if (q) {
      clauses.push('(p.name LIKE ? ESCAPE \'\\\' OR p.customer LIKE ? ESCAPE \'\\\' OR p.description LIKE ? ESCAPE \'\\\')');
      params.push(like(q), like(q), like(q));
    }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    const rows = db.prepare(`${SELECT_WITH_COUNT}${where} ORDER BY p.updated_at DESC`).all(...params) as ProjectRow[];
    ok(res, rows.map(toProject), { total: rows.length });
  }),
);

projectsRouter.post(
  '/',
  handler(async (req, res) => {
    const body = asRecord(req.body);
    const name = requireString(body, 'name', 120);
    const status = parseStatus(body.status, 'planning');
    const id = `pj_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    const now = nowIso();
    db.prepare(
      `INSERT INTO projects (id, name, customer, status, description, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      name,
      optionalString(body, 'customer', 120) ?? '',
      status,
      optionalString(body, 'description', 1000) ?? '',
      optionalString(body, 'color', 20) ?? '#3b82f6',
      now,
      now,
    );
    res.status(201);
    ok(res, toProject(getProjectRow(id)));
  }),
);

projectsRouter.get(
  '/:id',
  handler(async (req, res) => {
    ok(res, toProject(getProjectRow(req.params.id)));
  }),
);

projectsRouter.patch(
  '/:id',
  handler(async (req, res) => {
    const row = getProjectRow(req.params.id);
    const body = asRecord(req.body);
    const status = body.status === undefined ? row.status : parseStatus(body.status, row.status as ProjectStatus);
    db.prepare(`UPDATE projects SET name = ?, customer = ?, status = ?, description = ?, color = ?, updated_at = ? WHERE id = ?`).run(
      optionalString(body, 'name', 120) ?? row.name,
      optionalString(body, 'customer', 120) ?? row.customer,
      status,
      optionalString(body, 'description', 1000) ?? row.description,
      optionalString(body, 'color', 20) ?? row.color,
      nowIso(),
      row.id,
    );
    ok(res, toProject(getProjectRow(row.id)));
  }),
);

projectsRouter.delete(
  '/:id',
  handler(async (req, res) => {
    getProjectRow(req.params.id);
    // 设计不级联删除，只解除项目归属，避免误删作品
    db.prepare('UPDATE designs SET project_id = NULL WHERE project_id = ?').run(req.params.id);
    db.prepare('DELETE FROM projects WHERE id = ?').run(req.params.id);
    res.status(204).end();
  }),
);

projectsRouter.get(
  '/:id/designs',
  handler(async (req, res) => {
    getProjectRow(req.params.id);
    const rows = db
      .prepare('SELECT * FROM designs WHERE project_id = ? ORDER BY updated_at DESC')
      .all(req.params.id) as DesignRow[];
    ok(res, rows.map(toDesign));
  }),
);
