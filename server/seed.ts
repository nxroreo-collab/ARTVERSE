/**
 * 首次启动时写入内置模板，让空数据库也有可用内容。
 * 只在表为空时执行，不覆盖用户数据。
 * 注：旧的静态素材种子已清空并迁移至前端 Canva 风格可编辑矢量元素库。
 */
import { outdoorSignTemplate, signTemplateId } from './outdoor-sign.ts';
import { createEmptyDocument } from '../src/shared/design-schema.ts';
import type { DesignDocument, EllipseNode, LineNode, RectNode, SceneNode, TextNode } from '../src/shared/design-schema.ts';
import { db, nowIso, runInTransaction } from './db.ts';

const FONT = '"Microsoft YaHei", "PingFang SC", "Source Han Sans SC", sans-serif';

function R(id: string, x: number, y: number, w: number, h: number, color: string, radius = 0, opacity = 1): RectNode {
  return { id, type: 'rect', x, y, width: w, height: h, fill: { kind: 'solid', color }, cornerRadius: radius, opacity };
}
function E(id: string, x: number, y: number, w: number, h: number, color: string, opacity = 1): EllipseNode {
  return { id, type: 'ellipse', x, y, width: w, height: h, fill: { kind: 'solid', color }, opacity };
}
function L(id: string, x: number, y: number, w: number, color: string, t = 1): LineNode {
  return { id, type: 'line', x, y, width: w, height: 0.5, stroke: { color, width: t }, dir: 'tlbr' };
}
function T(
  id: string,
  x: number,
  y: number,
  w: number,
  h: number,
  text: string,
  size: number,
  color: string,
  o: { weight?: number; align?: 'left' | 'center' | 'right'; lineHeight?: number } = {},
): TextNode {
  return {
    id,
    type: 'text',
    x,
    y,
    width: w,
    height: h,
    text,
    fontSize: size,
    fontFamily: FONT,
    fontWeight: o.weight ?? 700,
    color,
    align: o.align ?? 'center',
    lineHeight: o.lineHeight ?? 1.3,
  };
}

function build(w: number, h: number, bg: string, nodes: SceneNode[], unit: 'mm' | 'px' = 'mm'): DesignDocument {
  const doc = createEmptyDocument({ width: w, height: h, unit, background: bg });
  doc.pages[0].background = { kind: 'solid', color: bg };
  doc.pages[0].nodes = nodes;
  doc.pages[0].name = '第 1 页';
  return doc;
}

/* ------------------------------------------------------------------ 模板 */

interface SeedTemplate {
  id: string;
  name: string;
  category: string;
  tags: string[];
  w: number;
  h: number;
  unit: 'mm' | 'px';
  doc: DesignDocument;
}

function templateSeeds(): SeedTemplate[] {
  const t1 = build(
    600,
    900,
    '#FFF7ED',
    [
      R('t1_1', 0, 0, 600, 280, '#C62828'),
      R('t1_2', 0, 280, 600, 8, '#F9A825'),
      T('t1_3', 40, 66, 520, 100, '开业大吉', 78, '#FFFFFF', { weight: 900 }),
      T('t1_4', 40, 182, 520, 40, 'GRAND OPENING', 22, '#FFE0B2', { weight: 500 }),
      T('t1_5', 40, 330, 520, 56, '全场 8 折', 44, '#C62828', { weight: 900 }),
      T('t1_6', 40, 400, 520, 44, '第二杯半价 · 充值送好礼', 26, '#6D4C41', { weight: 500 }),
      E('t1_7', 250, 480, 100, 100, '#F9A825', 0.35),
      T('t1_8', 250, 512, 100, 36, '限时', 22, '#8D6E63', { weight: 700 }),
      L('t1_9', 150, 626, 300, '#D7CCC8', 1.2),
      T('t1_10', 60, 660, 480, 40, '10.01 — 10.07　城南万达广场 1F', 20, '#6D4C41', { weight: 500 }),
      T('t1_11', 60, 706, 480, 46, '400-800-8888', 28, '#C62828', { weight: 800 }),
      R('t1_12', 0, 800, 600, 100, '#C62828'),
      T('t1_13', 40, 832, 520, 40, '进店扫码 · 立减 10 元', 24, '#FFFFFF', { weight: 600 }),
    ],
  );

  const t2 = build(
    600,
    900,
    '#0F172A',
    [
      R('t2_1', 0, 0, 600, 340, '#1E3A8A'),
      T('t2_2', 40, 60, 520, 34, 'NEW ARRIVAL', 20, '#93C5FD', { weight: 500 }),
      T('t2_3', 40, 100, 520, 110, '秋季新品', 86, '#FFFFFF', { weight: 900 }),
      T('t2_4', 40, 228, 520, 44, '轻盈 · 保暖 · 三色可选', 24, '#CBD5E1', { weight: 400 }),
      E('t2_5', 170, 376, 260, 260, '#F59E0B', 0.9),
      E('t2_6', 220, 426, 160, 160, '#FBBF24', 0.85),
      T('t2_7', 40, 676, 520, 60, '限时 8 折', 46, '#FBBF24', { weight: 800 }),
      T('t2_8', 40, 746, 520, 40, '10.15 起　全国门店同步上市', 20, '#94A3B8', { weight: 400 }),
      L('t2_9', 200, 810, 200, '#334155', 1.2),
    ],
  );

  const t3 = build(
    900,
    2000,
    '#F8FAFC',
    [
      R('t3_1', 0, 0, 900, 560, '#2563EB'),
      T('t3_2', 70, 120, 760, 130, '品牌升级', 104, '#FFFFFF', { weight: 900 }),
      T('t3_3', 70, 280, 760, 50, '门店焕新 · 服务升级', 34, '#DBEAFE', { weight: 400 }),
      T('t3_4', 70, 660, 760, 90, '三大升级', 62, '#1E3A8A', { weight: 800 }),
      R('t3_5', 70, 800, 8, 120, '#2563EB'),
      T('t3_6', 100, 800, 700, 50, '01　全新门店空间', 34, '#1E3A8A', { weight: 700, align: 'left' }),
      T('t3_7', 100, 858, 700, 40, '更舒适的体验动线，更清晰的品类分区', 22, '#64748B', { weight: 400, align: 'left' }),
      R('t3_8', 70, 980, 8, 120, '#2563EB'),
      T('t3_9', 100, 980, 700, 50, '02　会员权益升级', 34, '#1E3A8A', { weight: 700, align: 'left' }),
      T('t3_10', 100, 1038, 700, 40, '积分翻倍、专属折扣、生日礼遇', 22, '#64748B', { weight: 400, align: 'left' }),
      R('t3_11', 70, 1160, 8, 120, '#2563EB'),
      T('t3_12', 100, 1160, 700, 50, '03　全渠道服务', 34, '#1E3A8A', { weight: 700, align: 'left' }),
      T('t3_13', 100, 1218, 700, 40, '线上下单、门店自提、同城配送', 22, '#64748B', { weight: 400, align: 'left' }),
      R('t3_14', 0, 1700, 900, 300, '#1E3A8A'),
      T('t3_15', 70, 1770, 760, 60, '咨询热线 400-800-8888', 34, '#FFFFFF', { weight: 700 }),
      T('t3_16', 70, 1850, 760, 44, '周一至周日 9:00 - 21:00', 22, '#BFDBFE', { weight: 400 }),
    ],
  );

  const t4 = build(
    90,
    54,
    '#FFFFFF',
    [
      R('t4_1', 0, 0, 4, 54, '#1D4ED8'),
      T('t4_2', 12, 6, 68, 9, '绘界设计', 5.2, '#0F172A', { weight: 800, align: 'left' }),
      T('t4_3', 12, 17, 68, 10, '陈一鸣', 6.4, '#0F172A', { weight: 700, align: 'left' }),
      T('t4_4', 12, 27, 68, 6, '创意总监 / Creative Director', 2.9, '#64748B', { weight: 400, align: 'left' }),
      L('t4_5', 12, 34.5, 66, '#E2E8F0', 0.3),
      T('t4_6', 12, 37, 68, 6, '138-0000-8888', 3, '#334155', { weight: 500, align: 'left' }),
      T('t4_7', 12, 44, 68, 6, 'hello@artverse.cn', 3, '#334155', { weight: 500, align: 'left' }),
    ],
  );

  const t5 = build(
    210,
    297,
    '#FFFFFF',
    [
      R('t5_1', 0, 0, 210, 76, '#0F766E'),
      T('t5_2', 16, 12, 178, 34, '招 聘', 30, '#FFFFFF', { weight: 900 }),
      T('t5_3', 16, 50, 178, 16, '平面设计师 / 广告执行 / 印前校对', 9, '#CCFBF1', { weight: 400 }),
      T('t5_4', 16, 96, 178, 14, '我们在找什么样的人', 14, '#0F766E', { weight: 800, align: 'left' }),
      T('t5_5', 16, 118, 178, 48, '能独立完成海报、画册、门头等广告物料\n的设计与完稿；熟悉出血、色彩与字体\n规范；有门店类客户经验优先。', 8.4, '#334155', { weight: 400, align: 'left', lineHeight: 1.7 }),
      T('t5_6', 16, 174, 178, 14, '你将获得', 14, '#0F766E', { weight: 800, align: 'left' }),
      T('t5_7', 16, 194, 178, 48, '行业内有竞争力的薪资 + 项目提成；\n配备专业工作站与正版字库；\n每年两次外部培训。', 8.4, '#334155', { weight: 400, align: 'left', lineHeight: 1.7 }),
      L('t5_8', 16, 250, 178, '#E2E8F0', 0.3),
      T('t5_9', 16, 256, 178, 12, '简历投递　hr@artverse.cn　·　138-0000-8888', 8, '#475569', { weight: 500, align: 'left' }),
      R('t5_10', 0, 274, 210, 23, '#0F766E'),
      T('t5_11', 16, 280, 178, 12, '绘界 ARTVERSE　·　让每一张广告都印得出来', 7.4, '#FFFFFF', { weight: 500, align: 'center' }),
    ],
  );

  const t6 = build(
    1080,
    1080,
    '#FEF3C7',
    [
      R('t6_1', 0, 0, 1080, 130, '#B91C1C'),
      T('t6_2', 60, 30, 960, 80, '限时秒杀', 68, '#FFFFFF', { weight: 900 }),
      E('t6_3', 300, 200, 480, 480, '#FDBA74'),
      E('t6_4', 390, 290, 300, 300, '#FFFFFF', 0.75),
      T('t6_5', 60, 720, 960, 90, '到手价 ¥99', 78, '#B91C1C', { weight: 900 }),
      T('t6_6', 60, 820, 960, 50, '原价 ¥199　·　立省 100', 34, '#78716C', { weight: 500 }),
      R('t6_7', 340, 900, 400, 90, '#B91C1C', 45),
      T('t6_8', 340, 922, 400, 50, '立即抢购', 34, '#FFFFFF', { weight: 800 }),
    ],
    'px',
  );

  return [
    { id: 'tpl_poster_open', name: '开业大吉 · 促销海报', category: '海报', tags: ['开业', '促销', '餐饮'], w: 600, h: 900, unit: 'mm', doc: t1 },
    { id: 'tpl_poster_new', name: '新品上市 · 深色海报', category: '海报', tags: ['新品', '零售', '深色'], w: 600, h: 900, unit: 'mm', doc: t2 },
    { id: 'tpl_rollup_brand', name: '品牌升级 · 易拉宝', category: '易拉宝', tags: ['品牌', '门店', '展架'], w: 900, h: 2000, unit: 'mm', doc: t3 },
    { id: 'tpl_card_light', name: '简洁名片 · 蓝色侧条', category: '名片', tags: ['名片', '商务', '极简'], w: 90, h: 54, unit: 'mm', doc: t4 },
    { id: 'tpl_flyer_hire', name: '招聘启事 · A4 宣传单', category: '宣传单', tags: ['招聘', '企业', 'A4'], w: 210, h: 297, unit: 'mm', doc: t5 },
    { id: 'tpl_ecom_flash', name: '限时秒杀 · 电商主图', category: '电商', tags: ['电商', '秒杀', '主图'], w: 1080, h: 1080, unit: 'px', doc: t6 },
  ];
}

/* ------------------------------------------------------------------ 执行 */

export function seedIfEmpty(): { seededTemplates: number; seededAssets: number } {
  const now = nowIso();
  let seededTemplates = 0;
  const seededAssets = 0;

  runInTransaction(() => {
    const tplCount = db.prepare('SELECT COUNT(*) AS c FROM templates').get() as { c: number };
    const fresh = Number(tplCount.c) === 0;
    if (fresh || !db.prepare('SELECT 1 FROM templates WHERE id = ?').get(signTemplateId)) {
      const insert = db.prepare(
        `INSERT OR IGNORE INTO templates (id, name, category, tags, width, height, unit, document, thumbnail, built_in, usage_count, created_at, updated_at, source_design_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, 0, ?, ?, NULL)`,
      );
      for (const t of [...(fresh ? templateSeeds() : []), outdoorSignTemplate()]) {
        const info = insert.run(t.id, t.name, t.category, JSON.stringify(t.tags), t.w, t.h, t.unit, JSON.stringify(t.doc), now, now) as {
          changes?: number;
        };
        if (Number(info.changes ?? 0) > 0) seededTemplates++;
      }
    }
  });

  return { seededTemplates, seededAssets };
}

/**
 * 历史兼容导出：已迁移至前端 Canva 风格可编辑矢量元素库，不再向本地上传素材表灌入旧静态 SVG。
 */
export function seedIconsIfMissing(): { seededIcons: number; seededStickers: number } {
  return { seededIcons: 0, seededStickers: 0 };
}
