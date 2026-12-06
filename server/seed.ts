/**
 * 首次启动时写入内置模板与示例素材，让空数据库也有可用内容。
 * 只在表为空时执行，不覆盖用户数据。
 */
import { outdoorSignTemplate, signTemplateId } from './outdoor-sign.ts';
import fs from 'node:fs';
import path from 'node:path';
import { createEmptyDocument } from '../src/shared/design-schema.ts';
import type { DesignDocument, EllipseNode, LineNode, RectNode, SceneNode, TextNode } from '../src/shared/design-schema.ts';
import { UPLOAD_DIR, db, nowIso } from './db.ts';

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

/* ------------------------------------------------------------------ 示例素材 */

interface SeedAsset {
  id: string;
  name: string;
  category: string;
  tags: string[];
  svg: string;
}

/* ------------------------------------------------- 内置图标 / 贴纸（纯 SVG） */

/**
 * 线性图标层：path 数据按 24×24 网格书写（lucide 风格），
 * 由 lineIcon 统一放大到 200×200 画布，导出即 200×200 的独立 SVG 素材。
 */
interface IconLayer {
  color: string;
  paths: string[];
  /** true = 实心填充（不描边），用于星星、心形等实心图形 */
  fill?: boolean;
}

function lineIcon(layers: IconLayer[]): string {
  const body = layers
    .map((layer) => {
      const attr = layer.fill
        ? `fill="${layer.color}" stroke="none"`
        : `fill="none" stroke="${layer.color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"`;
      const paths = layer.paths.map((d) => `    <path d="${d}"/>`).join('\n');
      return `  <g transform="scale(8.3333)" ${attr}>\n${paths}\n  </g>`;
    })
    .join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">\n${body}\n</svg>`;
}

function icon(id: string, name: string, tags: string[], layers: IconLayer[]): SeedAsset {
  return { id, name, category: '图标', tags, svg: lineIcon(layers) };
}

function sticker(id: string, name: string, tags: string[], svg: string): SeedAsset {
  return { id, name, category: '装饰', tags, svg };
}

/** 生成尖角星形多边形 points，用于爆炸贴 */
function starPolygon(cx: number, cy: number, spikes: number, outer: number, inner: number): string {
  const points: string[] = [];
  for (let i = 0; i < spikes * 2; i += 1) {
    const radius = i % 2 === 0 ? outer : inner;
    const angle = (Math.PI * i) / spikes - Math.PI / 2;
    points.push(`${(cx + radius * Math.cos(angle)).toFixed(1)},${(cy + radius * Math.sin(angle)).toFixed(1)}`);
  }
  return points.join(' ');
}

/** 24 个内置线性图标：全部 path 手写，不依赖任何外部图标库 */
function iconSeeds(): SeedAsset[] {
  const BLUE = '#2563EB';
  const INK = '#0F172A';
  const GOLD = '#F59E0B';
  return [
    icon('as_icon_phone', '电话', ['电话', '联系方式', '拨号'], [
      {
        color: BLUE,
        paths: [
          'M6.5 3.5A2.5 2.5 0 0 0 4 6c0 8.3 6.7 15 15 15a2.5 2.5 0 0 0 2.5-2.5v-3l-4.4-1.5-1.7 2.2a12.4 12.4 0 0 1-6.1-6.1l2.2-1.7z',
        ],
      },
    ]),
    icon('as_icon_address', '地址', ['地址', '定位', '门店'], [
      {
        color: BLUE,
        paths: [
          'M12 21c3.9-3.7 7-6.9 7-10.5a7 7 0 1 0-14 0C5 14.1 8.1 17.3 12 21z',
          'M12 12.6a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8z',
        ],
      },
    ]),
    icon('as_icon_time', '时间', ['时间', '营业时间', '日程'], [
      {
        color: BLUE,
        paths: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 7.2V12l3.4 2'],
      },
    ]),
    icon('as_icon_coupon', '优惠券', ['优惠券', '折扣', '促销'], [
      {
        color: GOLD,
        paths: [
          'M4 8.5A1.5 1.5 0 0 1 5.5 7h13A1.5 1.5 0 0 1 20 8.5v1.8a2.2 2.2 0 0 0 0 4.4v1.8A1.5 1.5 0 0 1 18.5 18h-13A1.5 1.5 0 0 1 4 16.5v-1.8a2.2 2.2 0 0 0 0-4.4z',
          'M14 9v1.2',
          'M14 11.4v1.2',
          'M14 13.8v1.2',
        ],
      },
    ]),
    icon('as_icon_qr', '二维码', ['二维码', '扫码', '支付'], [
      {
        color: INK,
        paths: ['M4 4h5.5v5.5H4z', 'M14.5 4H20v5.5h-5.5z', 'M4 14.5h5.5V20H4z'],
      },
      {
        color: INK,
        fill: true,
        paths: [
          'M6.1 6.1h1.3v1.3H6.1z',
          'M16.5 6.1h1.3v1.3h-1.3z',
          'M6.1 16.5h1.3v1.3H6.1z',
          'M13 11.2h1.6v1.6H13z',
          'M16.2 13h1.6v1.6h-1.6z',
          'M18.4 16.6h1.6v1.6h-1.6z',
          'M13 18.4h1.6v1.6H13z',
        ],
      },
    ]),
    icon('as_icon_wechat', '微信', ['微信', '社交', '公众号'], [
      {
        color: '#07C160',
        paths: [
          'M9.6 4.5c-3.6 0-6.6 2.4-6.6 5.4 0 1.7 1 3.2 2.5 4.2l-.8 2.4 2.7-1.3c.7.2 1.4.3 2.2.3.3 0 .6 0 .9-.1',
          'M15 9c-3.2 0-5.8 2.1-5.8 4.7s2.6 4.7 5.8 4.7c.6 0 1.3-.1 1.9-.2l2.4 1.1-.7-2.1c1.3-.8 2.1-2.1 2.1-3.5C20.7 11.1 18.1 9 15 9z',
        ],
      },
      {
        color: '#07C160',
        fill: true,
        paths: ['M7.4 7.5h.9v.9h-.9z', 'M11.1 7.5h.9v.9h-.9z', 'M13.2 11.6h.8v.8h-.8z', 'M16 11.6h.8v.8H16z'],
      },
    ]),
    icon('as_icon_alipay', '支付宝', ['支付宝', '支付', '收款'], [
      {
        color: '#1677FF',
        fill: true,
        paths: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z'],
      },
      {
        color: '#FFFFFF',
        paths: ['M7.2 9.2h9.6', 'M12 9.2v6.2', 'M8 12.6h7.4', 'M8.8 14.2c.5 2 2.2 3.2 4.3 3.4', 'M11.8 13.4c1.3 1.8 3.1 2.8 5.3 3.1'],
      },
    ]),
    icon('as_icon_arrow_right', '箭头-右', ['箭头', '方向', '向右'], [
      { color: INK, paths: ['M5 12h14', 'M13 6l6 6-6 6'] },
    ]),
    icon('as_icon_arrow_left', '箭头-左', ['箭头', '方向', '向左'], [
      { color: INK, paths: ['M19 12H5', 'M11 6l-6 6 6 6'] },
    ]),
    icon('as_icon_arrow_up', '箭头-上', ['箭头', '方向', '向上'], [
      { color: INK, paths: ['M12 19V5', 'M6 11l6-6 6 6'] },
    ]),
    icon('as_icon_arrow_down', '箭头-下', ['箭头', '方向', '向下'], [
      { color: INK, paths: ['M12 5v14', 'M6 13l6 6 6-6'] },
    ]),
    icon('as_icon_check', '勾选', ['勾选', '正确', '完成'], [
      { color: '#16A34A', paths: ['M4.5 12.5l5 5L20 6.5'] },
    ]),
    icon('as_icon_x', '叉号', ['叉号', '关闭', '错误'], [
      { color: '#DC2626', paths: ['M6 6l12 12', 'M18 6L6 18'] },
    ]),
    icon('as_icon_star', '星标', ['星标', '收藏', '评分'], [
      {
        color: GOLD,
        fill: true,
        paths: ['M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z'],
      },
    ]),
    icon('as_icon_heart', '爱心', ['爱心', '喜欢', '红心'], [
      {
        color: '#EF4444',
        fill: true,
        paths: ['M12 20.6S4.4 16 4.4 10.9A4.4 4.4 0 0 1 12 7.6a4.4 4.4 0 0 1 7.6 3.3c0 5.1-7.6 9.7-7.6 9.7z'],
      },
    ]),
    icon('as_icon_cart', '购物车', ['购物车', '购物', '电商'], [
      {
        color: BLUE,
        paths: [
          'M3 4h2l2.2 10.4a2 2 0 0 0 2 1.6h7.4a2 2 0 0 0 2-1.6L20.2 8H5.5',
          'M9.6 20.2a1.3 1.3 0 1 0 0-2.6 1.3 1.3 0 0 0 0 2.6z',
          'M17.1 20.2a1.3 1.3 0 1 0 0-2.6 1.3 1.3 0 0 0 0 2.6z',
        ],
      },
    ]),
    icon('as_icon_truck', '卡车', ['卡车', '物流', '配送'], [
      {
        color: BLUE,
        paths: [
          'M3 6.5h9.5v9H3z',
          'M12.5 9.5H17l3 3.2v2.8h-7.5z',
          'M7 19.4a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
          'M17.3 19.4a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
        ],
      },
    ]),
    icon('as_icon_flame', '火焰', ['火焰', '热门', '爆款'], [
      {
        color: '#EF4444',
        fill: true,
        paths: [
          'M12 2.8c.6 3 2.2 4.3 3.7 6 1.3 1.5 2.3 3.2 2.3 5.2 0 3.6-2.7 6.5-6 6.5s-6-2.9-6-6.5c0-1.9.9-3.5 2-4.8.1 1.4.7 2.5 1.7 3.1-.3-3.6.8-6.5 2.3-9.5z',
        ],
      },
    ]),
    icon('as_icon_medal', '奖牌', ['奖牌', '荣誉', '排名'], [
      {
        color: '#C9A227',
        paths: [
          'M7.6 3.2l2.6 6.4',
          'M16.4 3.2l-2.6 6.4',
          'M12 20.4a5.6 5.6 0 1 0 0-11.2 5.6 5.6 0 0 0 0 11.2z',
          'M12 12.2l.8 1.7 1.9.3-1.4 1.3.3 1.9-1.6-1-1.6 1 .3-1.9-1.4-1.3 1.9-.3z',
        ],
      },
    ]),
    icon('as_icon_megaphone', '喇叭', ['喇叭', '公告', '宣传'], [
      {
        color: '#C62828',
        paths: [
          'M3.5 10.5v3A1.2 1.2 0 0 0 4.7 14.7h1.8l4.3 3.4V5.9L6.5 9.3H4.7a1.2 1.2 0 0 0-1.2 1.2z',
          'M13 8.2a4.5 4.5 0 0 1 0 7.6',
          'M16 5.8a8.5 8.5 0 0 1 0 12.4',
        ],
      },
    ]),
    icon('as_icon_clock', '时钟', ['时钟', '闹钟', '提醒'], [
      {
        color: BLUE,
        paths: [
          'M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16z',
          'M12 9.4V13l2.6 1.6',
          'M4.8 4.2l2 2',
          'M19.2 4.2l-2 2',
        ],
      },
    ]),
    icon('as_icon_location', '定位', ['定位', '当前位置', '导航'], [
      {
        color: BLUE,
        paths: [
          'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17z',
          'M12 15.8a3.8 3.8 0 1 0 0-7.6 3.8 3.8 0 0 0 0 7.6z',
          'M12 2v2.4',
          'M12 19.6V22',
          'M2 12h2.4',
          'M19.6 12H22',
        ],
      },
    ]),
    icon('as_icon_mail', '邮件', ['邮件', '邮箱', '联系'], [
      {
        color: BLUE,
        paths: ['M3.5 6.5h17v11h-17z', 'M3.5 7.5l8.5 6 8.5-6'],
      },
    ]),
    icon('as_icon_search', '搜索', ['搜索', '查找', '放大镜'], [
      {
        color: BLUE,
        paths: ['M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z', 'M20 20l-4-4'],
      },
    ]),
  ];
}

/** 12 个内置装饰贴纸：200×200 viewBox，单色/双色几何图形 */
function stickerSeeds(): SeedAsset[] {
  const dotFrame = (() => {
    const dots: string[] = [];
    for (let i = 0; i < 9; i += 1) {
      const p = (22 + i * 19.5).toFixed(1);
      dots.push(`<circle cx="${p}" cy="22" r="5"/>`, `<circle cx="${p}" cy="178" r="5"/>`);
      if (i > 0 && i < 8) {
        dots.push(`<circle cx="22" cy="${p}" r="5"/>`, `<circle cx="178" cy="${p}" r="5"/>`);
      }
    }
    return dots.join('');
  })();

  return [
    sticker(
      'as_sticker_badge',
      '圆形徽章',
      ['徽章', '圆形', '认证'],
      `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <circle cx="100" cy="100" r="90" fill="#C9A227"/>
  <circle cx="100" cy="100" r="78" fill="#FFFBEB"/>
  <circle cx="100" cy="100" r="68" fill="none" stroke="#C9A227" stroke-width="3" stroke-dasharray="7 7"/>
  <path d="M100 52l13.2 26.8 29.6 4.3-21.4 20.9 5 29.5L100 119.9l-26.4 13.6 5-29.5-21.4-20.9 29.6-4.3z" fill="#C9A227"/>
</svg>`,
    ),
    sticker(
      'as_sticker_ribbon',
      '丝带',
      ['丝带', '横幅', '装饰'],
      `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <path d="M22 72h156l-24 28 24 28H22l24-28z" fill="#C62828"/>
  <path d="M46 84h108l-14 16 14 16H46l14-16z" fill="#FFFFFF" opacity="0.22"/>
</svg>`,
    ),
    sticker(
      'as_sticker_corner',
      '角标',
      ['角标', '三角形', '角落'],
      `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <path d="M0 0h196L0 118z" fill="#C62828"/>
  <path d="M0 0h140L0 84z" fill="#EF5350" opacity="0.45"/>
  <circle cx="48" cy="48" r="18" fill="#FFFBEB"/>
  <path d="M48 33l3.2 6.5 7.2 1-5.2 5.1 1.2 7.2-6.4-3.4-6.4 3.4 1.2-7.2-5.2-5.1 7.2-1z" fill="#C9A227"/>
</svg>`,
    ),
    sticker(
      'as_sticker_burst',
      '爆炸贴',
      ['爆炸贴', '促销', '吸睛'],
      `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <polygon points="${starPolygon(100, 100, 12, 92, 64)}" fill="#F9A825"/>
  <circle cx="100" cy="100" r="40" fill="#FFFBEB"/>
  <path d="M100 68l7.8 15.8 17.4 2.5-12.6 12.3 3 17.4L100 108.8l-15.6 8.2 3-17.4-12.6-12.3 17.4-2.5z" fill="#C62828"/>
</svg>`,
    ),
    sticker(
      'as_sticker_wave',
      '波浪条',
      ['波浪', '分隔', '装饰'],
      `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <path d="M0 84c17-16 33-16 50 0s33 16 50 0 33-16 50 0 33 16 50 0V118c-17 16-33 16-50 0s-33-16-50 0-33 16-50 0-33-16-50 0z" fill="#2563EB"/>
</svg>`,
    ),
    sticker(
      'as_sticker_dashed_box',
      '虚线框',
      ['虚线框', '边框', '简约'],
      `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <rect x="18" y="18" width="164" height="164" rx="20" fill="none" stroke="#C9A227" stroke-width="5" stroke-dasharray="16 12" stroke-linecap="round"/>
</svg>`,
    ),
    sticker(
      'as_sticker_dot_frame',
      '圆点框',
      ['圆点框', '边框', '波点'],
      `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <g fill="#2563EB">${dotFrame}</g>
</svg>`,
    ),
    sticker(
      'as_sticker_arrow_tag',
      '箭头标签',
      ['箭头标签', '指向', '标签'],
      `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <path d="M16 70h118l50 30-50 30H16z" fill="#2563EB"/>
  <path d="M44 100h58" stroke="#FFFFFF" stroke-width="10" stroke-linecap="round" fill="none"/>
  <path d="M86 84l16 16-16 16" stroke="#FFFFFF" stroke-width="10" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`,
    ),
    sticker(
      'as_sticker_price_tag',
      '价格签',
      ['价格签', '吊牌', '促销'],
      `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <path d="M36 100L96 40h70v120H96z" fill="#F9A825"/>
  <circle cx="78" cy="100" r="10" fill="#FFFBEB"/>
</svg>`,
    ),
    sticker(
      'as_sticker_sparkle',
      '闪耀星芒',
      ['星芒', '闪耀', '点缀'],
      `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <path d="M100 16C106 60 140 94 184 100C140 106 106 140 100 184C94 140 60 106 16 100C60 94 94 60 100 16Z" fill="#F9A825"/>
  <path d="M156 30C158 42 166 50 178 52C166 54 158 62 156 74C154 62 146 54 134 52C146 50 154 42 156 30Z" fill="#F59E0B"/>
</svg>`,
    ),
    sticker(
      'as_sticker_tape',
      '胶带标签',
      ['胶带', '标签', '手账'],
      `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <g transform="rotate(-7 100 100)">
    <rect x="16" y="76" width="168" height="48" rx="3" fill="#FDE68A"/>
    <rect x="16" y="76" width="168" height="48" rx="3" fill="none" stroke="#C9A227" stroke-width="2" opacity="0.5"/>
    <path d="M28 100h144" stroke="#C9A227" stroke-width="2" stroke-dasharray="8 8" opacity="0.55" fill="none"/>
  </g>
</svg>`,
    ),
    sticker(
      'as_sticker_bubble',
      '对话气泡',
      ['气泡', '对话', '评价'],
      `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <rect x="22" y="34" width="156" height="100" rx="36" fill="#2563EB"/>
  <path d="M70 126l-6 36 38-22z" fill="#2563EB"/>
  <circle cx="74" cy="84" r="8" fill="#FFFFFF"/>
  <circle cx="100" cy="84" r="8" fill="#FFFFFF"/>
  <circle cx="126" cy="84" r="8" fill="#FFFFFF"/>
</svg>`,
    ),
  ];
}

function assetSeeds(): SeedAsset[] {
  return [
    {
      id: 'as_gradient_warm',
      name: '暖色渐变背景',
      category: '背景',
      tags: ['渐变', '暖色', '背景'],
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#FFE4EC"/><stop offset="0.55" stop-color="#F8BBD0"/><stop offset="1" stop-color="#FFD8A8"/>
  </linearGradient></defs>
  <rect width="1600" height="900" fill="url(#g)"/>
  <circle cx="1320" cy="180" r="220" fill="#ffffff" opacity="0.22"/>
  <circle cx="240" cy="760" r="300" fill="#ffffff" opacity="0.16"/>
</svg>`,
    },
    {
      id: 'as_dots_pattern',
      name: '圆点纹理',
      category: '纹理',
      tags: ['圆点', '纹理', '平铺'],
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
  <rect width="600" height="600" fill="#0F172A"/>
  <g fill="#38BDF8" opacity="0.55">
    ${Array.from({ length: 12 }, (_, r) => Array.from({ length: 12 }, (_, c) => `<circle cx="${25 + c * 50}" cy="${25 + r * 50}" r="4"/>`).join('')).join('')}
  </g>
</svg>`,
    },
    {
      id: 'as_stripe_pattern',
      name: '斜纹装饰',
      category: '纹理',
      tags: ['斜纹', '线条', '装饰'],
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
  <rect width="600" height="600" fill="#FFFFFF"/>
  <g stroke="#F59E0B" stroke-width="14" opacity="0.8">
    ${Array.from({ length: 22 }, (_, i) => `<line x1="${-140 + i * 40}" y1="620" x2="${60 + i * 40}" y2="0"/>`).join('')}
  </g>
</svg>`,
    },
    {
      id: 'as_frame_gold',
      name: '金色边框装饰',
      category: '装饰',
      tags: ['边框', '金色', '节日'],
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">
  <rect width="800" height="600" fill="none"/>
  <rect x="24" y="24" width="752" height="552" fill="none" stroke="#C9A227" stroke-width="6"/>
  <rect x="44" y="44" width="712" height="512" fill="none" stroke="#C9A227" stroke-width="2" opacity="0.7"/>
  <g fill="#C9A227">
    <rect x="18" y="18" width="34" height="8"/><rect x="18" y="18" width="8" height="34"/>
    <rect x="748" y="18" width="34" height="8"/><rect x="774" y="18" width="8" height="34"/>
    <rect x="18" y="574" width="34" height="8"/><rect x="18" y="548" width="8" height="34"/>
    <rect x="748" y="574" width="34" height="8"/><rect x="774" y="548" width="8" height="34"/>
  </g>
</svg>`,
    },
    ...iconSeeds(),
    ...stickerSeeds(),
  ];
}

/* ------------------------------------------------------------------ 执行 */

export function seedIfEmpty(): { seededTemplates: number; seededAssets: number } {
  const now = nowIso();
  let seededTemplates = 0;
  let seededAssets = 0;

  const tplCount = db.prepare('SELECT COUNT(*) AS c FROM templates').get() as { c: number };
  const fresh = Number(tplCount.c) === 0;
  if (fresh || !db.prepare('SELECT 1 FROM templates WHERE id = ?').get(signTemplateId)) {
    const insert = db.prepare(
      `INSERT INTO templates (id, name, category, tags, width, height, unit, document, thumbnail, built_in, usage_count, created_at, updated_at, source_design_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, 0, ?, ?, NULL)`,
    );
    for (const t of [...(fresh ? templateSeeds() : []), outdoorSignTemplate()]) {
      insert.run(t.id, t.name, t.category, JSON.stringify(t.tags), t.w, t.h, t.unit, JSON.stringify(t.doc), now, now);
      seededTemplates++;
    }
  }

  const assetCount = db.prepare('SELECT COUNT(*) AS c FROM assets').get() as { c: number };
  if (Number(assetCount.c) === 0) {
    // 显式列出全部列：图标/贴纸/示例素材统一按「平台授权、未收藏、未使用、无颜色签名」入库
    const insert = db.prepare(
      `INSERT INTO assets (id, name, category, tags, mime_type, size, filename, created_at, favorite, used_at, license, signature)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, '平台', NULL)`,
    );
    for (const a of assetSeeds()) {
      const filename = `${a.id}.svg`;
      const filePath = path.join(UPLOAD_DIR, filename);
      fs.writeFileSync(filePath, a.svg, 'utf8');
      insert.run(a.id, a.name, a.category, JSON.stringify(a.tags), 'image/svg+xml', Buffer.byteLength(a.svg), filename, now);
      seededAssets++;
    }
  }

  return { seededTemplates, seededAssets };
}

/**
 * 幂等补齐内置图标 / 贴纸：按 id 检查，缺哪个补哪个。
 * seedIfEmpty 只在 assets 表为空时执行，旧库升级后需要调这个函数单独补内置内容。
 * 只处理内置图标（24）与贴纸（12），不碰用户上传的素材。
 */
export function seedIconsIfMissing(): { seededIcons: number; seededStickers: number } {
  const now = nowIso();
  const findById = db.prepare('SELECT id FROM assets WHERE id = ?');
  const insert = db.prepare(
    `INSERT INTO assets (id, name, category, tags, mime_type, size, filename, created_at, favorite, used_at, license, signature)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, '平台', NULL)`,
  );

  let seededIcons = 0;
  let seededStickers = 0;
  for (const a of [...iconSeeds(), ...stickerSeeds()]) {
    if (findById.get(a.id)) continue;
    const filename = `${a.id}.svg`;
    fs.writeFileSync(path.join(UPLOAD_DIR, filename), a.svg, 'utf8');
    insert.run(a.id, a.name, a.category, JSON.stringify(a.tags), 'image/svg+xml', Buffer.byteLength(a.svg), filename, now);
    if (a.category === '图标') seededIcons++;
    else seededStickers++;
  }
  return { seededIcons, seededStickers };
}
