/** 品牌中心模块：品牌规范 CRUD（标准色板、字体白名单、LOGO、安全边距） */
import { Router } from 'express';
import { db, nowIso } from '../db.ts';
import { asRecord, badRequest, handler, notFound, ok, optionalString, requireString } from '../lib/http.ts';

export interface BrandColor {
  name: string;
  hex: string;
  role: 'primary' | 'secondary' | 'accent' | 'bg' | 'ink';
}

export interface BrandKit {
  id: string;
  name: string;
  description: string;
  colors: BrandColor[];
  fonts: string[];
  logoAssetId: string | null;
  logoSrc: string | null;
  safeMargin: number;
  createdAt: string;
  updatedAt: string;
}

interface BrandRow {
  id: string;
  name: string;
  description: string;
  colors: string;
  fonts: string;
  logo_asset_id: string | null;
  logo_src: string | null;
  safe_margin: number;
  created_at: string;
  updated_at: string;
}

function toBrand(row: BrandRow): BrandKit {
  let colors: BrandColor[] = [];
  let fonts: string[] = [];
  try {
    colors = JSON.parse(row.colors) as BrandColor[];
  } catch {
    colors = [];
  }
  try {
    fonts = JSON.parse(row.fonts) as string[];
  } catch {
    fonts = [];
  }
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    colors,
    fonts,
    logoAssetId: row.logo_asset_id,
    logoSrc: row.logo_src,
    safeMargin: row.safe_margin,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function seedDefaultBrands(): void {
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM brands').get() as { cnt: number };
  if (row.cnt > 0) return;
  const now = nowIso();
  const defaults: Omit<BrandKit, 'createdAt' | 'updatedAt'>[] = [
    {
      id: 'brand_artverse_default',
      name: '绘界紫青品牌规范',
      description: '现代科技与创意设计标准规范，适用于官网海报、社媒宣传与产品发布。',
      colors: [
        { name: '品牌主紫', hex: '#7c3aed', role: 'primary' },
        { name: '能量青', hex: '#06b6d4', role: 'secondary' },
        { name: '活力亮黄', hex: '#f59e0b', role: 'accent' },
        { name: '白纸底', hex: '#f8fafc', role: 'bg' },
        { name: '炭黑正文字', hex: '#0f172a', role: 'ink' },
      ],
      fonts: ['"Plus Jakarta Sans", "Microsoft YaHei", sans-serif', '"Microsoft YaHei", sans-serif'],
      logoAssetId: null,
      logoSrc: '/artverse-mark.svg',
      safeMargin: 12,
    },
    {
      id: 'brand_civic_signage',
      name: '政务党建标识规范',
      description: '面向党群服务中心、社区宣传栏与红蓝灯布制作的红金标准色规范。',
      colors: [
        { name: '政务中国红', hex: '#c8161d', role: 'primary' },
        { name: '深海蓝', hex: '#12559c', role: 'secondary' },
        { name: '荣誉金', hex: '#f5b700', role: 'accent' },
        { name: '宣纸米白', hex: '#fffaf5', role: 'bg' },
        { name: '沉稳深灰', hex: '#1e293b', role: 'ink' },
      ],
      fonts: ['"Microsoft YaHei", "Source Han Sans SC", sans-serif', '"SimHei", sans-serif'],
      logoAssetId: null,
      logoSrc: null,
      safeMargin: 15,
    },
  ];
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO brands (id, name, description, colors, fonts, logo_asset_id, logo_src, safe_margin, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const b of defaults) {
    stmt.run(b.id, b.name, b.description, JSON.stringify(b.colors), JSON.stringify(b.fonts), b.logoAssetId, b.logoSrc, b.safeMargin, now, now);
  }
}

export const brandsRouter = Router();

brandsRouter.get(
  '/',
  handler((_req, res) => {
    seedDefaultBrands();
    const rows = db.prepare('SELECT * FROM brands ORDER BY updated_at DESC').all() as BrandRow[];
    ok(res, rows.map(toBrand), { total: rows.length });
  }),
);

brandsRouter.get(
  '/:id',
  handler((req, res) => {
    seedDefaultBrands();
    const row = db.prepare('SELECT * FROM brands WHERE id = ?').get(req.params.id) as BrandRow | undefined;
    if (!row) throw notFound('品牌规范');
    ok(res, toBrand(row));
  }),
);

brandsRouter.post(
  '/',
  handler((req, res) => {
    const body = asRecord(req.body);
    const name = requireString(body, 'name', 120);
    const colors = Array.isArray(body.colors) ? body.colors : [];
    const fonts = Array.isArray(body.fonts) ? body.fonts.map(String).filter(Boolean) : ['"Microsoft YaHei", sans-serif'];
    const safeMargin = typeof body.safeMargin === 'number' && body.safeMargin >= 0 ? body.safeMargin : 10;
    const id = `brand_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const now = nowIso();
    db.prepare(
      `INSERT INTO brands (id, name, description, colors, fonts, logo_asset_id, logo_src, safe_margin, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      name,
      optionalString(body, 'description', 500) ?? '',
      JSON.stringify(colors),
      JSON.stringify(fonts),
      optionalString(body, 'logoAssetId', 120) ?? null,
      optionalString(body, 'logoSrc', 500) ?? null,
      safeMargin,
      now,
      now,
    );
    const created = db.prepare('SELECT * FROM brands WHERE id = ?').get(id) as BrandRow;
    res.status(201);
    ok(res, toBrand(created));
  }),
);

brandsRouter.patch(
  '/:id',
  handler((req, res) => {
    const existing = db.prepare('SELECT * FROM brands WHERE id = ?').get(req.params.id) as BrandRow | undefined;
    if (!existing) throw notFound('品牌规范');
    const body = asRecord(req.body);
    const name = body.name !== undefined ? requireString(body, 'name', 120) : existing.name;
    const description = body.description !== undefined ? (optionalString(body, 'description', 500) ?? '') : existing.description;
    const colors = Array.isArray(body.colors) ? JSON.stringify(body.colors) : existing.colors;
    const fonts = Array.isArray(body.fonts) ? JSON.stringify(body.fonts.map(String).filter(Boolean)) : existing.fonts;
    const logoAssetId = body.logoAssetId !== undefined ? (optionalString(body, 'logoAssetId', 120) ?? null) : existing.logo_asset_id;
    const logoSrc = body.logoSrc !== undefined ? (optionalString(body, 'logoSrc', 500) ?? null) : existing.logo_src;
    const safeMargin =
      typeof body.safeMargin === 'number' && Number.isFinite(body.safeMargin) && body.safeMargin >= 0
        ? body.safeMargin
        : existing.safe_margin;
    const now = nowIso();
    db.prepare(
      `UPDATE brands SET name=?, description=?, colors=?, fonts=?, logo_asset_id=?, logo_src=?, safe_margin=?, updated_at=? WHERE id=?`,
    ).run(name, description, colors, fonts, logoAssetId, logoSrc, safeMargin, now, req.params.id);
    const updated = db.prepare('SELECT * FROM brands WHERE id = ?').get(req.params.id) as BrandRow;
    ok(res, toBrand(updated));
  }),
);

brandsRouter.delete(
  '/:id',
  handler((req, res) => {
    const existing = db.prepare('SELECT id FROM brands WHERE id = ?').get(req.params.id);
    if (!existing) throw notFound('品牌规范');
    if (req.params.id === 'brand_artverse_default') throw badRequest('默认内置品牌规范不可删除');
    db.prepare('DELETE FROM brands WHERE id = ?').run(req.params.id);
    ok(res, { deleted: true, id: req.params.id });
  }),
);
