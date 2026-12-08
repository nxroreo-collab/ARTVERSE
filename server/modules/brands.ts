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

const BRAND_ROLES = new Set(['primary', 'secondary', 'accent', 'bg', 'ink']);

function validateBrandColors(raw: unknown): BrandColor[] {
  if (!Array.isArray(raw)) throw badRequest('colors 必须是数组');
  if (raw.length > 32) throw badRequest('colors 最多 32 项');
  return raw.map((item, idx) => {
    if (!item || typeof item !== 'object') throw badRequest(`colors[${idx}] 必须是对象`);
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    const hex = typeof obj.hex === 'string' ? obj.hex.trim() : '';
    const role = typeof obj.role === 'string' ? obj.role.trim() : '';
    if (!name || name.length > 60) throw badRequest(`colors[${idx}].name 不能为空且不超过 60 字符`);
    if (!/^#[0-9a-fA-F]{3,8}$/.test(hex)) throw badRequest(`colors[${idx}].hex 必须是合法的十六进制色值`);
    if (!BRAND_ROLES.has(role)) throw badRequest(`colors[${idx}].role 必须为 primary / secondary / accent / bg / ink`);
    return { name, hex, role: role as BrandColor['role'] };
  });
}

function validateBrandFonts(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw badRequest('fonts 必须是数组');
  if (raw.length > 20) throw badRequest('fonts 最多 20 项');
  return raw.map((item, idx) => {
    if (typeof item !== 'string' || !item.trim() || item.trim().length > 120) {
      throw badRequest(`fonts[${idx}] 必须是非空字符串且不超过 120 字符`);
    }
    return item.trim();
  });
}

function validateLogoSrc(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') throw badRequest('logoSrc 必须是字符串或 null');
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > 300_000) throw badRequest('logoSrc 长度不能超过 300KB');
  if (!trimmed.startsWith('/') && !trimmed.startsWith('data:image/')) {
    throw badRequest('logoSrc 仅允许 / 开头路径或 data:image/ DataURL');
  }
  return trimmed;
}

function validateSafeMargin(raw: unknown, fallback: number): number {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 500) {
    throw badRequest('safeMargin 必须是 [0, 500] 范围内的有限数字');
  }
  return raw;
}

function seedDefaultBrands(): void {
  const row = db.prepare('SELECT 1 FROM brands LIMIT 1').get();
  if (row) return;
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
    const colors = body.colors !== undefined ? validateBrandColors(body.colors) : [];
    const fonts = body.fonts !== undefined ? validateBrandFonts(body.fonts) : ['"Microsoft YaHei", sans-serif'];
    const logoSrc = validateLogoSrc(body.logoSrc);
    const safeMargin = validateSafeMargin(body.safeMargin, 10);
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
      logoSrc,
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
    const colors = body.colors !== undefined ? JSON.stringify(validateBrandColors(body.colors)) : existing.colors;
    const fonts = body.fonts !== undefined ? JSON.stringify(validateBrandFonts(body.fonts)) : existing.fonts;
    const logoAssetId = body.logoAssetId !== undefined ? (optionalString(body, 'logoAssetId', 120) ?? null) : existing.logo_asset_id;
    const logoSrc = body.logoSrc !== undefined ? validateLogoSrc(body.logoSrc) : existing.logo_src;
    const safeMargin = validateSafeMargin(body.safeMargin, existing.safe_margin);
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
