/**
 * 参考图多模态复刻编译器（ReplicaPlan → 100% 矢量可编辑 DesignDocument）：
 * - 统一承接多模态视觉大模型（Gemini / OpenAI Vision / Ollama Vision）与纯本地离线视觉分析器的结构化输出
 * - 支持归一化自由坐标 (0~1)、渐变/圆角/描边、真文字描边（红字白边等）、竖排文字、防溢出自动缩字与半透明锁定对照底图
 */
import {
  createEmptyDocument,
  newId,
  type DesignDocument,
  type ImageNode,
  type Paint,
  type SceneNode,
  type TextNode,
} from '../shared/design-schema.ts';
import { fitOverflowText } from '../production/order.ts';

const r2 = (v: number) => Math.round(v * 100) / 100;

export interface ReplicaElement {
  kind: 'rect' | 'ellipse' | 'line' | 'text' | 'imageSlot';
  name?: string;
  /** 归一化坐标与尺寸（相对画板宽高的 0~1 比例） */
  x: number;
  y: number;
  w: number;
  h: number;
  rotation?: number;
  fill?: string;
  gradient?: { angle: number; from: string; to: string };
  stroke?: { color: string; widthPx: number };
  cornerRadiusPx?: number;
  opacity?: number;
  // 文字字段
  text?: string;
  fontSizeRatio?: number;
  fontWeight?: 400 | 600 | 700 | 800;
  align?: 'left' | 'center' | 'right';
  color?: string;
  textStroke?: { color: string; widthPx: number };
  vertical?: boolean;
}

export interface ReplicaPlan {
  title: string;
  aspectRatio: number;
  suggestedWidth: number;
  suggestedHeight: number;
  unit: 'px' | 'mm';
  background: string;
  palette: {
    primary: string;
    secondary: string;
    accent: string;
    bg: string;
    ink: string;
  };
  elements: ReplicaElement[];
  notes?: string[];
}

export interface CompileReplicaOptions {
  width?: number;
  height?: number;
  unit?: 'px' | 'mm';
  autoFitText?: boolean;
  referenceImage?: {
    src: string;
    assetId: string;
    mimeType?: string;
    opacity?: number;
  };
}

const HEX_RE = /^#[0-9a-fA-F]{3,8}$/;
const clamp01 = (v: unknown, fallback = 0): number => {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
};
const safeHex = (v: unknown, fallback: string): string =>
  typeof v === 'string' && HEX_RE.test(v.trim()) ? v.trim() : fallback;

/** 对外部视觉模型返回的任意 JSON 执行健壮清洗与越界防护 */
export function sanitizeReplicaPlan(raw: unknown, fallback: ReplicaPlan): ReplicaPlan {
  if (!raw || typeof raw !== 'object') return fallback;
  const obj = raw as Record<string, unknown>;

  const rawPal = (obj.palette && typeof obj.palette === 'object' ? obj.palette : {}) as Record<string, unknown>;
  const palette = {
    primary: safeHex(rawPal.primary, fallback.palette.primary),
    secondary: safeHex(rawPal.secondary, fallback.palette.secondary),
    accent: safeHex(rawPal.accent, fallback.palette.accent),
    bg: safeHex(rawPal.bg, fallback.palette.bg),
    ink: safeHex(rawPal.ink, fallback.palette.ink),
  };

  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 80) : fallback.title;
  const aspect =
    typeof obj.aspectRatio === 'number' && Number.isFinite(obj.aspectRatio) && obj.aspectRatio > 0.1 && obj.aspectRatio < 10
      ? obj.aspectRatio
      : fallback.aspectRatio;
  const unit: 'px' | 'mm' = obj.unit === 'mm' ? 'mm' : obj.unit === 'px' ? 'px' : fallback.unit;
  const suggestedWidth =
    typeof obj.suggestedWidth === 'number' && Number.isFinite(obj.suggestedWidth) && obj.suggestedWidth >= 50
      ? Math.round(obj.suggestedWidth)
      : fallback.suggestedWidth;
  const suggestedHeight =
    typeof obj.suggestedHeight === 'number' && Number.isFinite(obj.suggestedHeight) && obj.suggestedHeight >= 50
      ? Math.round(obj.suggestedHeight)
      : fallback.suggestedHeight;
  const background = safeHex(obj.background, palette.bg);

  const elements: ReplicaElement[] = [];
  if (Array.isArray(obj.elements)) {
    for (const item of obj.elements.slice(0, 120)) {
      if (!item || typeof item !== 'object') continue;
      const e = item as Record<string, unknown>;
      const kind = e.kind;
      if (kind !== 'rect' && kind !== 'ellipse' && kind !== 'line' && kind !== 'text' && kind !== 'imageSlot') continue;

      const x = clamp01(e.x, 0);
      const y = clamp01(e.y, 0);
      const w = Math.max(0.01, Math.min(1 - x, clamp01(e.w, 0.2)));
      const h = Math.max(0.01, Math.min(1 - y, clamp01(e.h, 0.1)));

      const clean: ReplicaElement = {
        kind,
        ...(typeof e.name === 'string' && e.name.trim() ? { name: e.name.trim().slice(0, 40) } : {}),
        x: r2(x),
        y: r2(y),
        w: r2(w),
        h: r2(h),
      };

      if (typeof e.rotation === 'number' && Number.isFinite(e.rotation) && Math.abs(e.rotation) > 0.1) {
        clean.rotation = Math.max(-360, Math.min(360, r2(e.rotation)));
      }
      if (typeof e.opacity === 'number' && Number.isFinite(e.opacity)) {
        clean.opacity = Math.max(0.05, Math.min(1, r2(e.opacity)));
      }
      if (e.fill === 'none') {
        clean.fill = 'none';
      } else if (typeof e.fill === 'string' && HEX_RE.test(e.fill.trim())) {
        clean.fill = e.fill.trim();
      }
      if (e.gradient && typeof e.gradient === 'object') {
        const g = e.gradient as Record<string, unknown>;
        const from = safeHex(g.from, '');
        const to = safeHex(g.to, '');
        if (from && to) {
          clean.gradient = {
            angle: typeof g.angle === 'number' && Number.isFinite(g.angle) ? r2(g.angle) : 135,
            from,
            to,
          };
        }
      }
      if (e.stroke && typeof e.stroke === 'object') {
        const s = e.stroke as Record<string, unknown>;
        const sc = safeHex(s.color, '');
        const sw = Number(s.widthPx);
        if (sc && Number.isFinite(sw) && sw > 0) {
          clean.stroke = { color: sc, widthPx: Math.max(0.5, Math.min(40, r2(sw))) };
        }
      }
      if (typeof e.cornerRadiusPx === 'number' && Number.isFinite(e.cornerRadiusPx) && e.cornerRadiusPx > 0) {
        clean.cornerRadiusPx = Math.min(200, r2(e.cornerRadiusPx));
      }

      if (kind === 'text') {
        const text = typeof e.text === 'string' ? e.text.trim() : '';
        if (!text) continue;
        clean.text = text.slice(0, 1000);
        const ratio = Number(e.fontSizeRatio);
        clean.fontSizeRatio = Number.isFinite(ratio) && ratio > 0.008 && ratio < 0.5 ? r2(ratio) : 0.04;
        const fw = Number(e.fontWeight);
        clean.fontWeight = fw >= 800 ? 800 : fw >= 700 ? 700 : fw >= 600 ? 600 : 400;
        clean.align = e.align === 'center' || e.align === 'right' ? e.align : 'left';
        clean.color = safeHex(e.color, palette.ink);
        if (e.textStroke && typeof e.textStroke === 'object') {
          const ts = e.textStroke as Record<string, unknown>;
          const tsc = safeHex(ts.color, '');
          const tsw = Number(ts.widthPx);
          if (tsc && Number.isFinite(tsw) && tsw > 0) {
            clean.textStroke = { color: tsc, widthPx: Math.max(0.5, Math.min(24, r2(tsw))) };
          }
        }
        if (e.vertical === true) clean.vertical = true;
      }

      elements.push(clean);
    }
  }

  const notes = Array.isArray(obj.notes)
    ? obj.notes.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 8)
    : fallback.notes;

  return {
    title,
    aspectRatio: aspect,
    suggestedWidth,
    suggestedHeight,
    unit,
    background,
    palette,
    elements: elements.length > 0 ? elements : fallback.elements,
    notes,
  };
}

/** 将结构化 ReplicaPlan 编译为 100% 合法可编辑的 DesignDocument */
export function compileReplicaPlanToDocument(
  plan: ReplicaPlan,
  opts: CompileReplicaOptions = {},
): DesignDocument {
  const unit = opts.unit ?? plan.unit ?? 'px';
  const width = Math.max(50, Math.round(opts.width ?? plan.suggestedWidth ?? 1080));
  const height = Math.max(50, Math.round(opts.height ?? plan.suggestedHeight ?? Math.round(width / Math.max(0.2, plan.aspectRatio || 1))));
  const autoFitText = opts.autoFitText !== false;
  const pxScale = Math.min(width, height) / 1000;

  const doc = createEmptyDocument({ width, height, unit, title: plan.title || '参考图复刻稿' });
  doc.pages[0].background = { kind: 'solid', color: safeHex(plan.background, '#ffffff') };
  doc.styles = {
    colors: {
      'replica-primary': plan.palette.primary,
      'replica-secondary': plan.palette.secondary,
      'replica-accent': plan.palette.accent,
      'replica-bg': plan.palette.bg,
      'replica-ink': plan.palette.ink,
    },
  };

  const nodes: SceneNode[] = [];

  // 可选：底层半透明锁定参考底图，方便 1:1 叠图精修，定稿前一键隐藏或删除
  if (opts.referenceImage?.src && opts.referenceImage.assetId) {
    doc.assets.push({
      id: opts.referenceImage.assetId,
      kind: 'image',
      src: opts.referenceImage.src,
      name: '参考底图',
      mimeType: opts.referenceImage.mimeType ?? 'image/png',
    });
    const refNode: ImageNode = {
      id: newId('ref'),
      type: 'image',
      name: '参考底图（对照用·可隐藏）',
      x: 0,
      y: 0,
      width,
      height,
      src: opts.referenceImage.src,
      assetId: opts.referenceImage.assetId,
      fit: 'contain',
      opacity: Math.max(0.08, Math.min(0.85, opts.referenceImage.opacity ?? 0.3)),
      locked: true,
    };
    nodes.push(refNode);
  }

  for (const el of plan.elements) {
    const x = r2(el.x * width);
    const y = r2(el.y * height);
    const w = Math.max(2, r2(el.w * width));
    const h = Math.max(2, r2(el.h * height));

    const resolvePaint = (fallbackColor: string): Paint => {
      if (el.gradient) {
        return {
          kind: 'linear',
          angle: el.gradient.angle,
          stops: [
            { offset: 0, color: el.gradient.from },
            { offset: 1, color: el.gradient.to },
          ],
        };
      }
      if (el.fill === 'none') return { kind: 'none' };
      return { kind: 'solid', color: safeHex(el.fill, fallbackColor) };
    };

    const stroke = el.stroke
      ? { color: el.stroke.color, width: Math.max(0.5, r2(el.stroke.widthPx * Math.max(0.4, pxScale))) }
      : undefined;

    if (el.kind === 'rect') {
      nodes.push({
        id: newId('rep'),
        type: 'rect',
        name: el.name || '色块容器',
        x,
        y,
        width: w,
        height: h,
        fill: resolvePaint(plan.palette.primary),
        ...(stroke ? { stroke } : {}),
        ...(el.cornerRadiusPx ? { cornerRadius: Math.min(w / 2, h / 2, r2(el.cornerRadiusPx * Math.max(0.4, pxScale))) } : {}),
        ...(el.opacity !== undefined ? { opacity: el.opacity } : {}),
        ...(el.rotation ? { rotation: el.rotation } : {}),
      });
      continue;
    }

    if (el.kind === 'ellipse') {
      nodes.push({
        id: newId('rep'),
        type: 'ellipse',
        name: el.name || '装饰图形',
        x,
        y,
        width: w,
        height: h,
        fill: resolvePaint(plan.palette.accent),
        ...(stroke ? { stroke } : {}),
        ...(el.opacity !== undefined ? { opacity: el.opacity } : {}),
        ...(el.rotation ? { rotation: el.rotation } : {}),
      });
      continue;
    }

    if (el.kind === 'line') {
      nodes.push({
        id: newId('rep'),
        type: 'line',
        name: el.name || '分割线',
        x,
        y,
        width: w,
        height: Math.max(1, h),
        dir: 'tlbr',
        stroke: stroke ?? { color: safeHex(el.fill, plan.palette.accent), width: Math.max(1, r2(2 * pxScale)) },
        ...(el.opacity !== undefined ? { opacity: el.opacity } : {}),
      });
      continue;
    }

    if (el.kind === 'imageSlot') {
      // 装饰插图/主图占位框，方便设计师直接拖入素材替换
      nodes.push({
        id: newId('slot'),
        type: 'rect',
        name: el.name || '视觉配图占位框',
        x,
        y,
        width: w,
        height: h,
        fill: { kind: 'solid', color: plan.palette.secondary, opacity: 0.14 },
        stroke: { color: plan.palette.secondary, width: Math.max(1, r2(1.5 * pxScale)), dash: [6, 4] },
        cornerRadius: Math.min(w / 4, h / 4, r2(12 * Math.max(0.4, pxScale))),
      });
      continue;
    }

    if (el.kind === 'text' && el.text) {
      const rawFontSize = Math.max(unit === 'mm' ? 3 : 10, r2((el.fontSizeRatio ?? 0.04) * height));
      let textNode: TextNode = {
        id: newId('txt'),
        type: 'text',
        name: el.name || el.text.slice(0, 12),
        x,
        y,
        width: w,
        height: h,
        text: el.text,
        fontSize: rawFontSize,
        fontFamily: '"Microsoft YaHei", "PingFang SC", sans-serif',
        fontWeight: el.fontWeight ?? 600,
        align: el.align ?? 'left',
        lineHeight: 1.28,
        color: safeHex(el.color, plan.palette.ink),
        wrap: true,
        ...(el.vertical ? { writingMode: 'vertical-rl' as const } : {}),
        ...(el.textStroke
          ? {
              stroke: {
                color: el.textStroke.color,
                width: Math.max(0.5, r2(el.textStroke.widthPx * Math.max(0.4, pxScale))),
              },
            }
          : {}),
        ...(el.opacity !== undefined ? { opacity: el.opacity } : {}),
        ...(el.rotation ? { rotation: el.rotation } : {}),
      };
      if (autoFitText && !el.vertical) {
        textNode = fitOverflowText(textNode, unit === 'mm' ? 3 : 10);
      }
      nodes.push(textNode);
    }
  }

  doc.pages[0].nodes = nodes;
  doc.metadata = {
    ...doc.metadata,
    title: plan.title || '参考图复刻稿',
    replicatedFromReference: true,
    replicaNotes: plan.notes ?? [],
  };
  return doc;
}
