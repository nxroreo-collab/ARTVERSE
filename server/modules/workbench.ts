/** 工作台聚合：首页需要的统计与最近内容，一次请求拿全 */
import { Router } from 'express';
import type { WorkbenchData } from '../../src/shared/api-types.ts';
import type { AssetRow, DesignRow, ProjectRow, TemplateRow } from '../db.ts';
import { db } from '../db.ts';
import { handler, ok } from '../lib/http.ts';
import { toAsset, toDesign, toProject, toTemplateDetail } from '../lib/mappers.ts';

export const workbenchRouter = Router();

function count(table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number };
  return Number(row.c);
}

workbenchRouter.get(
  '/',
  handler(async (_req, res) => {
    const projects = db
      .prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM designs d WHERE d.project_id = p.id) AS design_count
         FROM projects p WHERE p.status <> 'archived' ORDER BY p.updated_at DESC LIMIT 5`,
      )
      .all() as ProjectRow[];

    const designs = db.prepare('SELECT * FROM designs ORDER BY updated_at DESC LIMIT 6').all() as DesignRow[];
    const templates = db.prepare('SELECT * FROM templates ORDER BY usage_count DESC, created_at DESC LIMIT 6').all() as TemplateRow[];
    const assets = db.prepare('SELECT * FROM assets ORDER BY created_at DESC LIMIT 8').all() as AssetRow[];

    const payload: WorkbenchData = {
      stats: {
        projects: count('projects'),
        designs: count('designs'),
        templates: count('templates'),
        assets: count('assets'),
      },
      recentProjects: projects.map(toProject),
      recentDesigns: designs.map(toDesign),
      featuredTemplates: templates.map(toTemplateDetail),
      recentAssets: assets.map(toAsset),
    };
    ok(res, payload);
  }),
);
