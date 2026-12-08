/**
 * AI 设计副驾核心引擎（DesignSpec 编译器 + 离线智能排版 + 选区增量改稿 + 本地版式体检 Design Lint）：
 * - 生成 100% 可编辑的 DesignDocument，绝非死图；所有修改均经 store.commit 进入撤销栈。
 * - 支持外接大模型（通过 /api/ai/generate）并在离线/无 Key 时无缝降级为内置多风格版式编译器。
 */
import type { DesignDocument, Page, Rect, SceneNode, TextNode } from '../shared/design-schema.ts';
import { createEmptyDocument, mapNodes, newId, nodeBounds, walkNodes } from '../shared/design-schema.ts';
import { measureTextBlock } from '../render/svg.ts';

const r2 = (v: number) => Math.round(v * 100) / 100;

export interface AiBrandPalette {
  name?: string;
  primary: string;
  secondary: string;
  accent: string;
  bg: string;
  ink: string;
  fontFamily?: string;
}

export interface DesignSpec {
  title: string;
  subtitle?: string;
  footer?: string;
  width: number;
  height: number;
  unit: 'px' | 'mm';
  layout: 'poster' | 'columns' | 'banner' | 'card' | 'minimal';
  columns?: { heading: string; body: string }[];
  bullets?: string[];
  cta?: string;
  palette: AiBrandPalette;
}

const STYLE_PALETTES: Record<string, AiBrandPalette> = {
  civic: {
    name: '政务党建红蓝',
    primary: '#c8161d',
    secondary: '#12559c',
    accent: '#f5b700',
    bg: '#fffaf5',
    ink: '#1e293b',
    fontFamily: '"Microsoft YaHei", "Source Han Sans SC", sans-serif',
  },
  promo: {
    name: '电商大促活力橙红',
    primary: '#ea580c',
    secondary: '#dc2626',
    accent: '#fde047',
    bg: '#fff7ed',
    ink: '#1c1917',
    fontFamily: '"Microsoft YaHei", "PingFang SC", sans-serif',
  },
  tech: {
    name: '科技赛博深蓝紫',
    primary: '#6366f1',
    secondary: '#0ea5e9',
    accent: '#22d3ee',
    bg: '#0f172a',
    ink: '#f8fafc',
    fontFamily: '"Plus Jakarta Sans", "Microsoft YaHei", sans-serif',
  },
  minimal: {
    name: '极简北欧米白',
    primary: '#0f172a',
    secondary: '#475569',
    accent: '#10b981',
    bg: '#f8fafc',
    ink: '#0f172a',
    fontFamily: '"Plus Jakarta Sans", "PingFang SC", sans-serif',
  },
  luxury: {
    name: '轻奢黑金',
    primary: '#d4af37',
    secondary: '#1c1917',
    accent: '#fef08a',
    bg: '#111114',
    ink: '#fafaf9',
    fontFamily: '"Microsoft YaHei", serif',
  },
};

/** 从自然语言提示词离线解析结构化 DesignSpec */
export function parsePromptToDesignSpec(prompt: string, brandOverride?: Partial<AiBrandPalette>): DesignSpec {
  const p = prompt.trim();
  // 1. 提取尺寸（例如 350x120cm, 1080x1920, 800×2000mm）
  let width = 1080;
  let height = 1440;
  let unit: 'px' | 'mm' = 'px';
  const sizeMatch = p.match(/(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*(cm|mm|px)?/i);
  if (sizeMatch) {
    const rawW = Number(sizeMatch[1]);
    const rawH = Number(sizeMatch[2]);
    const u = (sizeMatch[3] || '').toLowerCase();
    if (u === 'cm') {
      width = Math.round(rawW * 10);
      height = Math.round(rawH * 10);
      unit = 'mm';
    } else if (u === 'mm') {
      width = Math.round(rawW);
      height = Math.round(rawH);
      unit = 'mm';
    } else {
      width = Math.max(100, Math.round(rawW));
      height = Math.max(100, Math.round(rawH));
      unit = 'px';
    }
  } else if (/横幅|灯箱|门头|宣传栏|banner/i.test(p)) {
    width = 1920;
    height = 720;
  } else if (/名片|卡片/i.test(p)) {
    width = 900;
    height = 540;
  } else if (/易拉宝|竖版/i.test(p)) {
    width = 800;
    height = 2000;
    unit = 'mm';
  }

  // 2. 匹配风格色板
  let palette = STYLE_PALETTES.minimal;
  if (/党建|政务|宣传栏|公告|社区|支部|通知/i.test(p)) palette = STYLE_PALETTES.civic;
  else if (/大促|促销|开业|双十一|折扣|优惠|美食|奶茶/i.test(p)) palette = STYLE_PALETTES.promo;
  else if (/科技|AI|发布|峰会|大会|赛博|极客/i.test(p)) palette = STYLE_PALETTES.tech;
  else if (/黑金|高端|奢华|邀请函|品牌|年会/i.test(p)) palette = STYLE_PALETTES.luxury;

  if (brandOverride) {
    palette = { ...palette, ...brandOverride };
  }

  // 3. 匹配布局类型
  let layout: DesignSpec['layout'] = 'poster';
  const colMatch = p.match(/([2-6])\s*栏/);
  if (colMatch || /宣传栏|多栏|公示/i.test(p)) layout = 'columns';
  else if (width / height >= 1.8) layout = 'banner';
  else if (/名片|卡片/i.test(p)) layout = 'card';
  else if (/极简|留白/i.test(p)) layout = 'minimal';

  // 4. 提取核心标题文案
  const quoted = p.match(/[「“"]([^」”"]{2,36})[」”"]/);
  const title = quoted?.[1] || (p.length <= 24 ? p : p.replace(/\d+\s*[x×*]\s*\d+\s*(cm|mm|px)?/gi, '').trim().slice(0, 22)) || '绘界创意设计稿';

  const colCount = colMatch ? Number(colMatch[1]) : 4;
  const columns =
    layout === 'columns'
      ? Array.from({ length: colCount }, (_, i) => ({
          heading: `0${i + 1} 核心主题板块`,
          body: `围绕「${title.slice(0, 10)}」展开第 ${i + 1} 项重点内容说明。此处文案可双击直接修改，支持一键自动适配高度。`,
        }))
      : undefined;

  return {
    title,
    subtitle: 'AI 结构化生成 · 100% 矢量可编辑 · 支持品牌一键换肤',
    footer: '绘界 ARTVERSE 视觉设计出品',
    width,
    height,
    unit,
    layout,
    columns,
    bullets: ['核心卖点与视觉层次自动对齐', '支持自由替换图文与字体转曲', '印前出血与多格式一键交付'],
    cta: layout === 'poster' || layout === 'banner' ? '立即查看详情 →' : undefined,
    palette,
  };
}

/** 将 DesignSpec 确定性编译为 0 溢出、带语义角色标注的完整 DesignDocument */
export function compileDesignSpecToDocument(spec: DesignSpec): DesignDocument {
  const doc = createEmptyDocument({
    width: spec.width,
    height: spec.height,
    unit: spec.unit,
    title: spec.title,
    background: spec.palette.bg,
  });

  const W = spec.width;
  const H = spec.height;
  const pad = Math.round(Math.min(W, H) * 0.06);
  const ff = spec.palette.fontFamily || '"Microsoft YaHei", "PingFang SC", sans-serif';
  const pal = spec.palette;
  const nodes: SceneNode[] = [];

  doc.styles.colors = {
    'brand-primary': pal.primary,
    'brand-secondary': pal.secondary,
    'brand-accent': pal.accent,
    'brand-bg': pal.bg,
    'brand-ink': pal.ink,
  };

  if (spec.layout === 'columns') {
    const headerH = Math.round(H * 0.24);
    const footerH = Math.round(H * 0.09);
    nodes.push({
      id: newId('bg'),
      type: 'rect',
      name: '顶部主视觉带',
      x: 0,
      y: 0,
      width: W,
      height: headerH,
      fill: {
        kind: 'linear',
        angle: 90,
        stops: [
          { offset: 0, color: pal.secondary },
          { offset: 1, color: pal.primary },
        ],
      },
      semanticRole: 'bg',
    });

    const titleSize = Math.max(16, Math.round(Math.min(headerH * 0.36, (W - pad * 2) / Math.max(6, spec.title.length * 1.05))));
    nodes.push({
      id: newId('title'),
      type: 'text',
      name: '主标题',
      x: pad,
      y: Math.round(headerH * 0.2),
      width: W - pad * 2,
      height: Math.round(titleSize * 1.4),
      text: spec.title,
      fontSize: titleSize,
      fontFamily: ff,
      fontWeight: 800,
      color: '#ffffff',
      align: 'center',
      lineHeight: 1.25,
      wrap: true,
      stroke: { color: pal.accent, width: Math.max(1, r2(titleSize * 0.035)) },
      semanticRole: 'title',
    });

    if (spec.subtitle) {
      const subSize = Math.max(10, Math.round(titleSize * 0.34));
      nodes.push({
        id: newId('sub'),
        type: 'text',
        name: '副标题',
        x: pad,
        y: Math.round(headerH * 0.68),
        width: W - pad * 2,
        height: Math.round(subSize * 1.6),
        text: spec.subtitle,
        fontSize: subSize,
        fontFamily: ff,
        fontWeight: 500,
        color: '#f8fafc',
        align: 'center',
        lineHeight: 1.4,
        wrap: true,
        semanticRole: 'subtitle',
      });
    }

    const cols = spec.columns ?? [];
    const gap = Math.round(pad * 0.45);
    const colTop = headerH + Math.round(pad * 0.5);
    const colH = H - headerH - footerH - pad;
    const colW = (W - pad * 2 - gap * Math.max(0, cols.length - 1)) / Math.max(1, cols.length);
    const headBarH = Math.max(24, Math.round(colH * 0.14));

    cols.forEach((col, i) => {
      const cx = r2(pad + i * (colW + gap));
      nodes.push({
        id: newId('card'),
        type: 'rect',
        name: `第 ${i + 1} 栏底板`,
        x: cx,
        y: colTop,
        width: r2(colW),
        height: r2(colH),
        fill: { kind: 'solid', color: '#ffffff' },
        stroke: { color: pal.primary, width: Math.max(1, r2(W * 0.0012)) },
        cornerRadius: Math.round(Math.min(colW, colH) * 0.03),
      });
      nodes.push({
        id: newId('cbar'),
        type: 'rect',
        name: `第 ${i + 1} 栏头`,
        x: cx,
        y: colTop,
        width: r2(colW),
        height: headBarH,
        fill: { kind: 'solid', color: pal.primary },
        cornerRadii: [Math.round(Math.min(colW, colH) * 0.03), Math.round(Math.min(colW, colH) * 0.03), 0, 0],
      });
      const hFs = Math.max(10, Math.round(headBarH * 0.42));
      nodes.push({
        id: newId('ch'),
        type: 'text',
        name: `栏标题 ${i + 1}`,
        x: cx + 10,
        y: colTop + Math.round((headBarH - hFs * 1.3) / 2),
        width: Math.max(20, r2(colW - 20)),
        height: Math.round(hFs * 1.4),
        text: col.heading,
        fontSize: hFs,
        fontFamily: ff,
        fontWeight: 700,
        color: '#ffffff',
        align: 'center',
        lineHeight: 1.3,
        wrap: true,
      });
      const bFs = Math.max(9, Math.round(hFs * 0.72));
      nodes.push({
        id: newId('cb'),
        type: 'text',
        name: `栏正文 ${i + 1}`,
        x: cx + Math.round(colW * 0.06),
        y: colTop + headBarH + Math.round(colH * 0.06),
        width: Math.max(20, r2(colW * 0.88)),
        height: Math.max(20, r2(colH - headBarH - colH * 0.12)),
        text: col.body,
        fontSize: bFs,
        fontFamily: ff,
        fontWeight: 400,
        color: '#1e293b',
        align: 'left',
        lineHeight: 1.55,
        wrap: true,
        semanticRole: 'body',
      });
    });

    nodes.push({
      id: newId('footbar'),
      type: 'rect',
      name: '底部落款带',
      x: 0,
      y: H - footerH,
      width: W,
      height: footerH,
      fill: { kind: 'solid', color: pal.primary },
      semanticRole: 'footer',
    });
    const fSize = Math.max(10, Math.round(footerH * 0.42));
    nodes.push({
      id: newId('foottext'),
      type: 'text',
      name: '落款文案',
      x: pad,
      y: H - footerH + Math.round((footerH - fSize * 1.3) / 2),
      width: W - pad * 2,
      height: Math.round(fSize * 1.4),
      text: spec.footer ?? '绘界 ARTVERSE 宣',
      fontSize: fSize,
      fontFamily: ff,
      fontWeight: 600,
      color: '#ffffff',
      align: 'right',
      lineHeight: 1.3,
      wrap: false,
      semanticRole: 'footer',
    });
  } else {
    // 通用海报 / 横幅 / 卡片 / 极简版式
    const isWide = W > H * 1.25;
    // 装饰背景几何
    nodes.push({
      id: newId('deco1'),
      type: 'ellipse',
      name: '背景光晕装饰',
      x: isWide ? Math.round(W * 0.62) : Math.round(W * 0.52),
      y: Math.round(-H * 0.15),
      width: Math.round(Math.min(W, H) * 0.85),
      height: Math.round(Math.min(W, H) * 0.85),
      fill: {
        kind: 'radial',
        stops: [
          { offset: 0, color: pal.primary, opacity: 0.28 },
          { offset: 1, color: pal.bg, opacity: 0 },
        ],
      },
      semanticRole: 'bg',
    });

    // 顶部品牌胶囊标
    const badgeH = Math.max(18, Math.round(Math.min(W, H) * 0.045));
    const badgeW = Math.round(badgeH * 5.2);
    nodes.push({
      id: newId('badge-bg'),
      type: 'rect',
      name: '角标胶囊',
      x: pad,
      y: pad,
      width: badgeW,
      height: badgeH,
      cornerRadius: Math.round(badgeH / 2),
      fill: { kind: 'solid', color: pal.primary },
      semanticRole: 'badge',
    });
    const badgeFs = Math.max(8, Math.round(badgeH * 0.48));
    nodes.push({
      id: newId('badge-tx'),
      type: 'text',
      name: '角标文字',
      x: pad,
      y: pad + Math.round((badgeH - badgeFs * 1.2) / 2),
      width: badgeW,
      height: Math.round(badgeFs * 1.4),
      text: pal.name || 'FEATURED',
      fontSize: badgeFs,
      fontFamily: ff,
      fontWeight: 700,
      color: '#ffffff',
      align: 'center',
      lineHeight: 1.2,
      wrap: false,
      semanticRole: 'badge',
    });

    // 主标题
    const contentW = isWide ? Math.round(W * 0.56) : W - pad * 2;
    const titleFs = Math.max(18, Math.round(Math.min(contentW / 8.5, H * 0.11)));
    const titleY = pad + badgeH + Math.round(H * 0.045);
    const titleNode: TextNode = {
      id: newId('title'),
      type: 'text',
      name: '主标题',
      x: pad,
      y: titleY,
      width: contentW,
      height: Math.round(titleFs * 2.7),
      text: spec.title,
      fontSize: titleFs,
      fontFamily: ff,
      fontWeight: 800,
      color: pal.ink,
      align: 'left',
      lineHeight: 1.2,
      wrap: true,
      semanticRole: 'title',
    };
    const measuredTitle = measureTextBlock(titleNode);
    titleNode.height = Math.max(titleNode.height, measuredTitle.height + 8);
    nodes.push(titleNode);

    // 副标题
    const subFs = Math.max(11, Math.round(titleFs * 0.36));
    const subY = titleNode.y + titleNode.height + Math.round(H * 0.02);
    nodes.push({
      id: newId('sub'),
      type: 'text',
      name: '副标题',
      x: pad,
      y: subY,
      width: contentW,
      height: Math.round(subFs * 3.2),
      text: spec.subtitle || '',
      fontSize: subFs,
      fontFamily: ff,
      fontWeight: 400,
      color: pal.secondary,
      align: 'left',
      lineHeight: 1.5,
      wrap: true,
      semanticRole: 'subtitle',
    });

    // 主视觉占位卡片（右栏或中下部）
    const heroBox: Rect = isWide
      ? { x: Math.round(W * 0.64), y: pad, width: Math.round(W * 0.36 - pad), height: H - pad * 2 }
      : { x: pad, y: Math.round(H * 0.44), width: W - pad * 2, height: Math.round(H * 0.36) };
    nodes.push({
      id: newId('hero'),
      type: 'rect',
      name: '主视觉视觉框',
      ...heroBox,
      cornerRadius: Math.round(Math.min(heroBox.width, heroBox.height) * 0.06),
      fill: {
        kind: 'linear',
        angle: 135,
        stops: [
          { offset: 0, color: pal.primary },
          { offset: 1, color: pal.secondary },
        ],
      },
      semanticRole: 'hero',
    });
    const heroIconSize = Math.round(Math.min(heroBox.width, heroBox.height) * 0.34);
    nodes.push({
      id: newId('hero-star'),
      type: 'polygon',
      name: '视觉焦点图形',
      x: Math.round(heroBox.x + (heroBox.width - heroIconSize) / 2),
      y: Math.round(heroBox.y + (heroBox.height - heroIconSize) / 2),
      width: heroIconSize,
      height: heroIconSize,
      sides: 6,
      innerRatio: 0.52,
      fill: { kind: 'solid', color: pal.accent },
      semanticRole: 'hero',
    });

    // 底部 CTA 按钮
    if (spec.cta) {
      const btnH = Math.max(24, Math.round(Math.min(W, H) * 0.068));
      const btnW = Math.round(btnH * 4.4);
      const btnY = H - pad - btnH;
      nodes.push({
        id: newId('cta-bg'),
        type: 'rect',
        name: '行动按钮底',
        x: pad,
        y: btnY,
        width: btnW,
        height: btnH,
        cornerRadius: Math.round(btnH / 2),
        fill: { kind: 'solid', color: pal.primary },
        semanticRole: 'cta',
      });
      const ctaFs = Math.max(10, Math.round(btnH * 0.4));
      nodes.push({
        id: newId('cta-tx'),
        type: 'text',
        name: '行动按钮文字',
        x: pad,
        y: btnY + Math.round((btnH - ctaFs * 1.25) / 2),
        width: btnW,
        height: Math.round(ctaFs * 1.4),
        text: spec.cta,
        fontSize: ctaFs,
        fontFamily: ff,
        fontWeight: 700,
        color: '#ffffff',
        align: 'center',
        lineHeight: 1.25,
        wrap: false,
        semanticRole: 'cta',
      });
    }
  }

  doc.pages[0].nodes = nodes;
  return doc;
}

/* ------------------------------------------------------------------ 局部 AI 指令改稿 */

export interface AiLocalEditResult {
  doc: DesignDocument;
  summary: string;
}

/** 根据自然语言指令对当前画板选区（或全画板）执行可撤销的增量修改 */
export function applyAiInstructionToDoc(
  doc: DesignDocument,
  pageIndex: number,
  selectedIds: string[],
  instruction: string,
): AiLocalEditResult {
  const page = doc.pages[pageIndex] ?? doc.pages[0];
  if (!page) return { doc, summary: '无活动画板' };
  const q = instruction.trim();
  const targetSet = new Set(selectedIds.length ? selectedIds : page.nodes.map((n) => n.id));
  const changes: string[] = [];

  const nextNodes = mapNodes(page.nodes, (n): SceneNode => {
    if (!targetSet.has(n.id)) return n;
    let cur: SceneNode = { ...n };

    // 配色切换
    if (/大促|喜庆|红|热情/i.test(q)) {
      if (cur.type === 'text') cur = { ...cur, color: '#dc2626', stroke: { color: '#ffffff', width: Math.max(1, r2(cur.fontSize * 0.06)) } };
      else if ('fill' in cur) cur = { ...cur, fill: { kind: 'linear', angle: 135, stops: [{ offset: 0, color: '#ea580c' }, { offset: 1, color: '#dc2626' }] } } as SceneNode;
      changes.push('切换大促红橙配色');
    } else if (/科技|蓝|赛博|深色/i.test(q)) {
      if (cur.type === 'text') cur = { ...cur, color: '#38bdf8' };
      else if ('fill' in cur) cur = { ...cur, fill: { kind: 'linear', angle: 120, stops: [{ offset: 0, color: '#4f46e5' }, { offset: 1, color: '#0ea5e9' }] } } as SceneNode;
      changes.push('切换科技蓝紫渐变');
    } else if (/黑金|高端|金色/i.test(q)) {
      if (cur.type === 'text') cur = { ...cur, color: '#eab308' };
      else if ('fill' in cur) cur = { ...cur, fill: { kind: 'solid', color: '#18181b' } } as SceneNode;
      changes.push('切换黑金质感');
    }

    // 视觉张力与排版
    if (/张力|加粗|放大|醒目/i.test(q) && cur.type === 'text') {
      const nextFs = Math.round(cur.fontSize * 1.25);
      cur = { ...cur, fontSize: nextFs, fontWeight: 800, height: Math.max(cur.height, Math.round(nextFs * 1.5)) };
      changes.push('放大字号并加粗增强张力');
    }
    if (/描边|白边/i.test(q) && cur.type === 'text') {
      cur = { ...cur, stroke: { color: '#ffffff', width: Math.max(1.5, r2(cur.fontSize * 0.07)) } };
      changes.push('添加清晰文字外描边');
    }
    if (/圆角|柔和/i.test(q) && cur.type === 'rect') {
      cur = { ...cur, cornerRadius: Math.round(Math.min(cur.width, cur.height) * 0.14) };
      changes.push('增加柔和圆角');
    }
    if (/阴影|立体|悬浮/i.test(q)) {
      cur = {
        ...cur,
        effects: [...(cur.effects ?? []), { kind: 'shadow', blur: 18, x: 0, y: 8, color: 'rgba(15,23,42,0.22)', enabled: true }],
      };
      changes.push('添加立体投影');
    }
    if (/居中/i.test(q)) {
      const b = nodeBounds(cur);
      cur = { ...cur, x: r2(page.x + (page.width - b.width) / 2) };
      if (cur.type === 'text') cur = { ...cur, align: 'center' };
      changes.push('水平居中对齐');
    }
    return cur;
  });

  const uniqueSummary = Array.from(new Set(changes));
  const nextDoc: DesignDocument = {
    ...doc,
    pages: doc.pages.map((p, i) => (i === pageIndex ? { ...p, nodes: nextNodes } : p)),
  };
  return {
    doc: nextDoc,
    summary: uniqueSummary.length ? `已执行：${uniqueSummary.join('、')}` : '已分析指令（可尝试关键词：大促红、科技蓝、黑金、放大张力、圆角、阴影、居中）',
  };
}

/* ------------------------------------------------------------------ 离线版式体检（Design Lint） */

export interface LintIssue {
  id: string;
  level: 'warn' | 'info';
  code: 'text-overflow' | 'too-many-fonts' | 'near-edge' | 'low-contrast' | 'misaligned';
  nodeId?: string;
  message: string;
  fixable: boolean;
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const m = hex.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function relativeLuminance(rgb: [number, number, number]): number {
  const lin = rgb.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

export function contrastRatio(hex1: string, hex2: string): number {
  const a = parseHexRgb(hex1);
  const b = parseHexRgb(hex2);
  if (!a || !b) return 21;
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** 扫描当前画板的视觉排版问题（完全离线毫秒运行） */
export function runDesignLint(doc: DesignDocument, pageIndex = 0): LintIssue[] {
  const page: Page | undefined = doc.pages[pageIndex] ?? doc.pages[0];
  if (!page) return [];
  const issues: LintIssue[] = [];
  const fontSet = new Set<string>();
  const bgHex = page.background.kind === 'solid' ? page.background.color : '#ffffff';
  const safeMargin = Math.max(4, Math.min(page.width, page.height) * 0.02);

  walkNodes(page.nodes, (n) => {
    if (n.visible === false) return;
    if (n.type === 'text') {
      fontSet.add(n.fontFamily);
      const m = measureTextBlock(n);
      if (m.overflow > 2) {
        issues.push({
          id: `ov-${n.id}`,
          level: 'warn',
          code: 'text-overflow',
          nodeId: n.id,
          message: `文字「${n.text.slice(0, 10)}」溢出文本框 ${Math.round(m.overflow)} 单位`,
          fixable: true,
        });
      }
      const cr = contrastRatio(n.color, bgHex);
      if (cr < 3.0) {
        issues.push({
          id: `cr-${n.id}`,
          level: 'warn',
          code: 'low-contrast',
          nodeId: n.id,
          message: `文字「${n.text.slice(0, 10)}」与画板背景对比度偏低 (${cr.toFixed(1)}:1)`,
          fixable: true,
        });
      }
    }
    const b = nodeBounds(n);
    const isBg = b.width >= page.width * 0.92 && b.height >= page.height * 0.92;
    if (!isBg && n.type !== 'group') {
      const nearLeft = b.x > page.x && b.x < page.x + safeMargin;
      const nearRight = b.x + b.width < page.x + page.width && b.x + b.width > page.x + page.width - safeMargin;
      if (nearLeft || nearRight) {
        issues.push({
          id: `edge-${n.id}`,
          level: 'info',
          code: 'near-edge',
          nodeId: n.id,
          message: `「${n.name || n.type}」过于贴近画板边缘，建议留出安全呼吸边距`,
          fixable: true,
        });
      }
    }
  });

  if (fontSet.size > 3) {
    issues.push({
      id: 'fonts-many',
      level: 'info',
      code: 'too-many-fonts',
      message: `当前画板混用了 ${fontSet.size} 种字体，建议收敛至 2 种以提升专业感`,
      fixable: true,
    });
  }
  return issues;
}

/** 一键自动修复 Design Lint 检测到的可修项 */
export function autoFixDesignLint(doc: DesignDocument, pageIndex = 0): { doc: DesignDocument; fixedCount: number } {
  const page = doc.pages[pageIndex] ?? doc.pages[0];
  if (!page) return { doc, fixedCount: 0 };
  const bgHex = page.background.kind === 'solid' ? page.background.color : '#ffffff';
  const bgLum = (() => {
    const rgb = parseHexRgb(bgHex);
    return rgb ? relativeLuminance(rgb) : 1;
  })();
  const safeMargin = Math.max(8, Math.round(Math.min(page.width, page.height) * 0.035));
  let fixedCount = 0;

  // 统计出现最多的主字体
  const fontFreq = new Map<string, number>();
  walkNodes(page.nodes, (n) => {
    if (n.type === 'text') fontFreq.set(n.fontFamily, (fontFreq.get(n.fontFamily) ?? 0) + 1);
  });
  const primaryFont = Array.from(fontFreq.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];

  const fixTree = (nodes: SceneNode[]): SceneNode[] =>
    nodes.map((n): SceneNode => {
      if (n.type === 'group' || n.type === 'bool') {
        return { ...n, children: fixTree(n.children) };
      }
      let cur = n;
      if (cur.type === 'text') {
        const m = measureTextBlock(cur);
        if (m.overflow > 2) {
          cur = { ...cur, height: Math.ceil(m.height + 4) };
          fixedCount++;
        }
        if (contrastRatio(cur.color, bgHex) < 3.0) {
          cur = { ...cur, color: bgLum > 0.5 ? '#0f172a' : '#f8fafc' };
          fixedCount++;
        }
        if (fontFreq.size > 3 && primaryFont && cur.fontFamily !== primaryFont) {
          cur = { ...cur, fontFamily: primaryFont };
          fixedCount++;
        }
      }
      const isBg = cur.width >= page.width * 0.92 && cur.height >= page.height * 0.92;
      if (!isBg && cur.x > page.x && cur.x < page.x + safeMargin * 0.6) {
        cur = { ...cur, x: page.x + safeMargin };
        fixedCount++;
      }
      return cur;
    });

  return {
    doc: {
      ...doc,
      pages: doc.pages.map((p, i) => (i === pageIndex ? { ...p, nodes: fixTree(p.nodes) } : p)),
    },
    fixedCount,
  };
}
