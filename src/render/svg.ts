/**
 * 唯一的 SVG 序列化器。
 *
 * 编辑器画布、缩略图、导出文件全部复用这一份实现 —— 屏幕上看到的和导出的是同一段 SVG，
 * 不存在「预览一套、导出另一套」的偏差。
 *
 * 文本测量依赖浏览器 canvas，因此本模块只在浏览器环境使用。
 */
import type {
  DesignDocument,
  Effect,
  Page,
  Paint,
  SceneNode,
  TextNode,
} from '../shared/design-schema.ts';
import { nodeBounds, unitToPxAtDpi } from '../shared/design-schema.ts';

/* ------------------------------------------------------------------ 基础 */

export function escapeXml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c] as string);
}

const num = (v: number): string => (Math.round(v * 1000) / 1000).toString();

const safeFontWeight = (v: unknown): string => {
  const n = Number(v);
  return num(Number.isFinite(n) && n > 0 ? n : 400);
};

const sanitizeIdPrefix = (s: string): string => s.replace(/[^a-zA-Z0-9_-]/g, '');

const ALLOWED_BLEND_MODES = new Set([
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
]);

const ALLOWED_CAPS = new Set(['butt', 'round', 'square']);
const ALLOWED_JOINS = new Set(['miter', 'round', 'bevel']);

/** 校验图片 href，仅允许安全的相对路径、http(s)/blob URL 或常见位图/SVG base64 Data URL */
export function safeImageHref(src: string): string {
  const trimmed = src.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif|avif|bmp|svg\+xml);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'blob:') {
      return trimmed;
    }
  } catch {
    // 非法 URL（含 javascript:、vbscript:、data:text/* 等）
  }
  return '';
}

/* ------------------------------------------------------------------ 文本测量与换行 */

let measureCtx: CanvasRenderingContext2D | null | undefined;

function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (measureCtx !== undefined) return measureCtx;
  try {
    const c = document.createElement('canvas');
    measureCtx = c.getContext('2d');
  } catch {
    measureCtx = null;
  }
  return measureCtx;
}

export function textWidth(text: string, fontSize: number, fontWeight: number, fontFamily: string): number {
  const ctx = getMeasureCtx();
  if (!ctx) return text.length * fontSize * 0.9;
  ctx.font = `${fontWeight} 100px ${fontFamily}`;
  return (ctx.measureText(text).width / 100) * fontSize;
}

const NO_LINE_START = /^[，。、；：！？》）】」』”’.,;:!?)\]]$/;

export interface WrappedLine {
  text: string;
  start: number;
  end: number;
}

/** 按宽度断行并保留每行在原文中的起止索引 */
export function wrapLinesWithRanges(
  text: string,
  maxWidth: number,
  fontSize: number,
  fontWeight: number,
  fontFamily: string,
): WrappedLine[] {
  const out: WrappedLine[] = [];
  let paraStart = 0;
  while (paraStart <= text.length) {
    const nl = text.indexOf('\n', paraStart);
    const paraEnd = nl === -1 ? text.length : nl;
    const paragraph = text.slice(paraStart, paraEnd);

    if (maxWidth <= 0) {
      out.push({ text: paragraph, start: paraStart, end: paraEnd });
    } else {
      let line = '';
      let lineStart = paraStart;
      let lineW = 0;
      let cursor = paraStart;

      const flush = () => {
        out.push({ text: line, start: lineStart, end: cursor });
        line = '';
        lineStart = cursor;
        lineW = 0;
      };

      for (const ch of paragraph) {
        const chLen = ch.length;
        const w = textWidth(ch, fontSize, fontWeight, fontFamily);
        if (lineW + w > maxWidth && line !== '') {
          // 中文避头标点禁则：标点不单独落在下一行行首
          if (NO_LINE_START.test(ch)) {
            if (lineW + w <= maxWidth + fontSize * 0.65) {
              line += ch;
              cursor += chLen;
              flush();
              continue;
            }
            const chars = Array.from(line);
            if (chars.length >= 2) {
              const carried = chars.pop()!;
              const cutEnd = cursor - carried.length;
              out.push({ text: chars.join(''), start: lineStart, end: cutEnd });
              line = carried + ch;
              lineStart = cutEnd;
              cursor += chLen;
              lineW = textWidth(line, fontSize, fontWeight, fontFamily);
              continue;
            }
          }
          // 拉丁词优先在空格处断
          const lastSpace = line.lastIndexOf(' ');
          if (lastSpace > 0 && /[A-Za-z0-9]/.test(ch)) {
            const cutEnd = lineStart + lastSpace;
            out.push({ text: line.slice(0, lastSpace), start: lineStart, end: cutEnd });
            line = line.slice(lastSpace + 1);
            lineStart = cutEnd + 1;
            lineW = textWidth(line, fontSize, fontWeight, fontFamily);
          } else {
            flush();
          }
        }
        line += ch;
        cursor += chLen;
        lineW += w;
      }
      out.push({ text: line, start: lineStart, end: cursor });
    }

    if (nl === -1) break;
    paraStart = nl + 1;
  }
  return out.length ? out : [{ text: '', start: 0, end: 0 }];
}

/** 按宽度断行：CJK 逐字断 + 中文行首避头标点禁则，拉丁按空格优先，超长单词硬断 */
export function wrapLines(text: string, maxWidth: number, fontSize: number, fontWeight: number, fontFamily: string): string[] {
  return wrapLinesWithRanges(text, maxWidth, fontSize, fontWeight, fontFamily).map((l) => l.text);
}

function splitLinesWithRanges(text: string): WrappedLine[] {
  const out: WrappedLine[] = [];
  let start = 0;
  while (start <= text.length) {
    const nl = text.indexOf('\n', start);
    const end = nl === -1 ? text.length : nl;
    out.push({ text: text.slice(start, end), start, end });
    if (nl === -1) break;
    start = nl + 1;
  }
  return out;
}

/* ------------------------------------------------------------------ 画笔 → defs */

interface RenderCtx {
  doc: DesignDocument;
  defs: string[];
  seq: number;
  mode: 'screen' | 'export';
  /** 同一次渲染里多个画板会共用一段 SVG，必须给 id 加前缀避免冲突 */
  prefix: string;
  /** 正在内联编辑中的节点 id（编辑态跳过 SVG 渲染，避免重影） */
  hiddenNodeId?: string | null;
}

function nextId(ctx: RenderCtx, prefix: string): string {
  ctx.seq += 1;
  return `${ctx.prefix}${sanitizeIdPrefix(prefix)}${ctx.seq}`;
}

function resolveToken(ctx: RenderCtx, token: string): string {
  return ctx.doc.styles.colors[token] ?? '#000000';
}

function stopsMarkup(paint: Extract<Paint, { kind: 'linear' | 'radial' }>): string {
  return paint.stops
    .map((s) => `<stop offset="${num(s.offset)}" stop-color="${escapeXml(s.color)}"${s.opacity !== undefined ? ` stop-opacity="${num(s.opacity)}"` : ''}/>`)
    .join('');
}

/** 返回可直接用于 fill 的值（颜色或 url(#id)），并把需要的 defs 压栈 */
function paintValue(paint: Paint | undefined, ctx: RenderCtx, bbox: { width: number; height: number }): string {
  if (!paint || paint.kind === 'none') return 'none';
  if (paint.kind === 'solid') return escapeXml(paint.color);
  if (paint.kind === 'token') return escapeXml(resolveToken(ctx, paint.token));
  if (paint.kind === 'linear') {
    const id = nextId(ctx, 'lg');
    // 角度换算成两端点（objectBoundingBox 0..1）
    const rad = ((paint.angle - 90) * Math.PI) / 180;
    const dx = Math.cos(rad) / 2;
    const dy = Math.sin(rad) / 2;
    ctx.defs.push(
      `<linearGradient id="${id}" x1="${num(0.5 - dx)}" y1="${num(0.5 - dy)}" x2="${num(0.5 + dx)}" y2="${num(0.5 + dy)}">${stopsMarkup(paint)}</linearGradient>`,
    );
    return `url(#${id})`;
  }
  if (paint.kind === 'radial') {
    const id = nextId(ctx, 'rg');
    ctx.defs.push(`<radialGradient id="${id}" cx="0.5" cy="0.5" r="0.5">${stopsMarkup(paint)}</radialGradient>`);
    return `url(#${id})`;
  }
  if (paint.kind === 'image' || paint.kind === 'pattern') {
    const id = nextId(ctx, 'pt');
    const repeat = paint.kind === 'pattern' || paint.fit === 'repeat';
    const scale = paint.kind === 'pattern' ? paint.scale || 1 : 1;
    const w = Math.max(1, bbox.width * scale);
    const h = Math.max(1, bbox.height * scale);
    const safeSrc = escapeXml(safeImageHref(paint.src));
    const tile = repeat
      ? `<pattern id="${id}" width="${num(w)}" height="${num(h)}" patternUnits="userSpaceOnUse"><image href="${safeSrc}" width="${num(w)}" height="${num(h)}" preserveAspectRatio="xMidYMid slice"/></pattern>`
      : `<pattern id="${id}" width="1" height="1" patternContentUnits="objectBoundingBox"><image href="${safeSrc}" width="1" height="1" preserveAspectRatio="xMidYMid slice"/></pattern>`;
    ctx.defs.push(tile);
    return `url(#${id})`;
  }
  return 'none';
}

/* ------------------------------------------------------------------ 效果 → filter */

function effectsMarkup(node: SceneNode, ctx: RenderCtx): string | undefined {
  const list = (node.effects ?? []).filter((e) => e.enabled !== false);
  if (list.length === 0) return undefined;
  const id = nextId(ctx, 'fx');
  const parts = list.map((e: Effect) => {
    if (e.kind === 'blur') return `<feGaussianBlur stdDeviation="${num(e.blur / 2)}"/>`;
    if (e.kind === 'shadow') {
      return `<feDropShadow dx="${num(e.x ?? 0)}" dy="${num(e.y ?? 2)}" stdDeviation="${num(e.blur / 2)}" flood-color="${escapeXml(e.color ?? 'rgba(15,23,42,0.35)')}"/>`;
    }
    if (e.kind === 'glow') {
      return `<feDropShadow dx="0" dy="0" stdDeviation="${num(e.blur / 2)}" flood-color="${escapeXml(e.color ?? '#38bdf8')}"/>`;
    }
    // innerShadow：近似实现
    return `<feOffset dx="${num(e.x ?? 0)}" dy="${num(e.y ?? 2)}" result="is-off"/><feFlood flood-color="${escapeXml(e.color ?? 'rgba(15,23,42,0.4)')}" result="is-c"/><feComposite in="is-c" in2="is-off" operator="in" result="is-s"/><feComposite in="is-s" in2="SourceAlpha" operator="in"/>`;
  });
  ctx.defs.push(`<filter id="${id}" x="-30%" y="-30%" width="160%" height="160%">${parts.join('')}</filter>`);
  return `url(#${id})`;
}

/* ------------------------------------------------------------------ 文本 */

interface LineSeg {
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  color: string;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  highlight?: string;
  script?: 'sub' | 'sup';
}

function segmentsForLine(node: TextNode, lineStart: number, lineEnd: number): LineSeg[] {
  const base: LineSeg = {
    text: '',
    fontFamily: node.fontFamily,
    fontSize: node.fontSize,
    fontWeight: node.fontWeight,
    color: node.color,
    italic: node.italic,
    underline: node.underline,
    strikethrough: node.strikethrough,
  };
  const runs = node.runs ?? [];
  if (runs.length === 0) return [{ ...base, text: node.text.slice(lineStart, lineEnd) }];

  const segs: LineSeg[] = [];
  let cursor = lineStart;
  while (cursor < lineEnd) {
    const active = runs.filter((r) => cursor >= r.start && cursor < r.end);
    let nextBoundary = lineEnd;
    for (const r of runs) {
      if (r.start > cursor && r.start < nextBoundary) nextBoundary = r.start;
      if (r.end > cursor && r.end < nextBoundary) nextBoundary = r.end;
    }
    const text = node.text.slice(cursor, nextBoundary);
    if (text) {
      const merged: LineSeg = { ...base, text };
      for (const r of active) {
        if (r.style.fontFamily !== undefined) merged.fontFamily = r.style.fontFamily;
        if (r.style.fontSize !== undefined) merged.fontSize = r.style.fontSize;
        if (r.style.fontWeight !== undefined) merged.fontWeight = r.style.fontWeight;
        if (r.style.color !== undefined) merged.color = r.style.color;
        if (r.style.italic !== undefined) merged.italic = r.style.italic;
        if (r.style.underline !== undefined) merged.underline = r.style.underline;
        if (r.style.strikethrough !== undefined) merged.strikethrough = r.style.strikethrough;
        if (r.style.highlight !== undefined) merged.highlight = r.style.highlight;
        if (r.style.script !== undefined) merged.script = r.style.script;
      }
      segs.push(merged);
    }
    cursor = nextBoundary;
  }
  return segs;
}

function textDecorationAttr(underline?: boolean, strikethrough?: boolean): string {
  const list: string[] = [];
  if (underline) list.push('underline');
  if (strikethrough) list.push('line-through');
  return list.length ? `text-decoration="${list.join(' ')}"` : '';
}

function renderText(node: TextNode, _ctx: RenderCtx): string {
  const pad = Math.max(0, node.padding ?? 0);
  const innerX = node.x + pad;
  const innerY = node.y + pad;
  const innerW = Math.max(1, node.width - pad * 2);
  const innerH = Math.max(1, node.height - pad * 2);
  const anchor = node.align === 'center' ? 'middle' : node.align === 'right' ? 'end' : 'start';
  const tx = node.align === 'center' ? innerX + innerW / 2 : node.align === 'right' ? innerX + innerW : innerX;
  const letterSpacing = node.letterSpacing ? ` letter-spacing="${num(node.letterSpacing)}"` : '';
  const bgMarkup =
    node.backgroundColor && node.backgroundColor !== 'transparent'
      ? `<rect x="${num(node.x)}" y="${num(node.y)}" width="${num(node.width)}" height="${num(node.height)}" fill="${escapeXml(node.backgroundColor)}" rx="${num(Math.min(4, pad))}"/>`
      : '';

  // 沿路径
  if (node.pathId) {
    const href = `#${node.pathId}`;
    return `${bgMarkup}<text fill="${escapeXml(node.color)}" font-size="${num(node.fontSize)}" font-family="${escapeXml(node.fontFamily)}" font-weight="${safeFontWeight(node.fontWeight)}"${letterSpacing}${node.italic ? ' font-style="italic"' : ''}><textPath href="${escapeXml(href)}" startOffset="${num(node.pathOffset ?? 0)}%">${escapeXml(node.text)}</textPath></text>`;
  }

  // 原生竖排文字（自上而下、从右向左分列，精确逐字定位，100% 兼容 SVG/PNG/PDF 导出）
  if (node.direction === 'vertical') {
    const stepY = node.fontSize * node.lineHeight + (node.letterSpacing ?? 0);
    const colW = node.fontSize * 1.25;
    const wrap = node.wrap !== false;
    const maxPerCol = wrap && innerH > stepY ? Math.max(1, Math.floor(innerH / stepY)) : Infinity;
    const cols: string[][] = [];
    for (const para of node.text.split('\n')) {
      const chars = Array.from(para);
      if (chars.length === 0) {
        cols.push([' ']);
        continue;
      }
      for (let i = 0; i < chars.length; i += maxPerCol) {
        cols.push(chars.slice(i, i + maxPerCol));
      }
    }
    const totalCols = Math.max(1, cols.length);
    const startRightX =
      node.align === 'center'
        ? innerX + innerW / 2 + ((totalCols - 1) * colW) / 2
        : node.align === 'left'
          ? innerX + colW / 2 + (totalCols - 1) * colW
          : innerX + innerW - colW / 2;
    const vSpans: string[] = [];
    cols.forEach((col, ci) => {
      const cx = startRightX - ci * colW;
      col.forEach((ch, ri) => {
        const cy = innerY + node.fontSize * 0.88 + ri * stepY;
        vSpans.push(`<tspan x="${num(cx)}" y="${num(cy)}">${escapeXml(ch)}</tspan>`);
      });
    });
    const fill = node.outlineOnly ? 'none' : escapeXml(node.color);
    const strokeAttr = node.outlineOnly
      ? ` stroke="${escapeXml(node.color)}" stroke-width="${num(node.fontSize * 0.05)}"`
      : node.stroke
        ? ` stroke="${escapeXml(node.stroke.color)}" stroke-width="${num(node.stroke.width)}" stroke-linejoin="round" paint-order="stroke fill"`
        : '';
    return `${bgMarkup}<text fill="${fill}"${strokeAttr} font-size="${num(node.fontSize)}" font-family="${escapeXml(node.fontFamily)}" font-weight="${safeFontWeight(node.fontWeight)}" text-anchor="middle" xml:space="preserve">${vSpans.join('')}</text>`;
  }

  const wrap = node.wrap !== false;
  const listStyle = node.listStyle ?? 'none';
  const listPrefixW = listStyle === 'none' ? 0 : node.fontSize * 1.45;
  const firstIndent = Math.max(0, node.textIndent ?? 0);
  const effectiveWrapW = Math.max(node.fontSize, innerW - listPrefixW);
  const lines = wrap
    ? wrapLinesWithRanges(node.text, effectiveWrapW, node.fontSize, node.fontWeight, node.fontFamily)
    : splitLinesWithRanges(node.text);
  const lineH = node.fontSize * node.lineHeight;
  const para = node.paragraphSpacing ?? 0;

  // 垂直对齐偏移
  const totalParaBreaks = Math.max(0, node.text.split('\n').length - 1);
  const contentH = lines.length * lineH + totalParaBreaks * para;
  const vOffset =
    node.verticalAlign === 'middle'
      ? Math.max(0, (innerH - contentH) / 2)
      : node.verticalAlign === 'bottom'
        ? Math.max(0, innerH - contentH)
        : 0;

  const tspans: string[] = [];
  const highlights: string[] = [];
  let lastParaIndex = -1;
  lines.forEach((lineItem, i) => {
    const { text: line, start, end } = lineItem;
    const segs = segmentsForLine(node, start, end);
    const paraIndex = node.text.slice(0, start).split('\n').length - 1;
    const isParaStart = paraIndex !== lastParaIndex;
    lastParaIndex = paraIndex;

    const indentX = isParaStart && node.align === 'left' ? firstIndent : 0;
    const lineStartX =
      node.align === 'center'
        ? tx
        : node.align === 'right'
          ? tx
          : innerX + listPrefixW + indentX;
    const y = innerY + vOffset + node.fontSize * 0.86 + i * lineH + paraIndex * para;

    // 列表符号 / 编号（仅段落首行）
    if (isParaStart && listStyle !== 'none') {
      const marker = listStyle === 'bullet' ? '•' : `${paraIndex + 1}.`;
      const mx = node.align === 'right' ? innerX + innerW - listPrefixW : innerX;
      tspans.push(`<tspan x="${num(mx)}" y="${num(y)}" fill="${escapeXml(node.color)}" font-weight="${safeFontWeight(node.fontWeight)}">${escapeXml(marker)}</tspan>`);
    }

    // 计算整行渲染宽，用于渲染高亮底块（左/中/右对齐精确对位）
    const segWidths = segs.map((s) => {
      const fs = s.script ? s.fontSize * 0.68 : s.fontSize;
      return textWidth(s.text, fs, s.fontWeight, s.fontFamily);
    });
    const totalLineW = segWidths.reduce((a, b) => a + b, 0);
    let hlCursorX =
      node.align === 'center'
        ? lineStartX - totalLineW / 2
        : node.align === 'right'
          ? lineStartX - totalLineW
          : lineStartX;

    // 两端对齐（非段落末行且行宽未满时展开 textLength）
    const isEndOfPara = end >= node.text.length || node.text[end] === '\n';
    const justifyAttr =
      node.align === 'justify' && !isEndOfPara && line.trim().length > 1 && totalLineW > effectiveWrapW * 0.45 && totalLineW < effectiveWrapW
        ? ` textLength="${num(effectiveWrapW - indentX)}" lengthAdjust="spacing"`
        : '';

    const inner = segs.length
      ? segs
          .map((s, si) => {
            const fs = s.script ? s.fontSize * 0.68 : s.fontSize;
            const sw = segWidths[si];
            if (s.highlight && s.highlight !== 'transparent' && sw > 0) {
              highlights.push(
                `<rect x="${num(hlCursorX)}" y="${num(y - s.fontSize * 0.84)}" width="${num(sw)}" height="${num(s.fontSize * 1.12)}" rx="${num(Math.max(1, s.fontSize * 0.08))}" fill="${escapeXml(s.highlight)}"/>`,
              );
            }
            hlCursorX += sw;
            const baselineDy = s.script === 'sup' ? -s.fontSize * 0.28 : s.script === 'sub' ? s.fontSize * 0.18 : 0;
            const attrs = [
              si === 0 ? `x="${num(lineStartX)}"` : '',
              si === 0 ? `y="${num(y + baselineDy)}"` : baselineDy !== 0 ? `y="${num(y + baselineDy)}"` : '',
              si === 0 && justifyAttr ? justifyAttr.trim() : '',
              s.fontFamily !== node.fontFamily ? `font-family="${escapeXml(s.fontFamily)}"` : '',
              fs !== node.fontSize ? `font-size="${num(fs)}"` : '',
              s.fontWeight !== node.fontWeight ? `font-weight="${safeFontWeight(s.fontWeight)}"` : '',
              s.color !== node.color ? `fill="${escapeXml(s.color)}"` : '',
              s.italic ? 'font-style="italic"' : '',
              textDecorationAttr(s.underline, s.strikethrough),
            ]
              .filter(Boolean)
              .join(' ');
            return `<tspan ${attrs}>${escapeXml(s.text)}</tspan>`;
          })
          .join('')
      : `<tspan x="${num(lineStartX)}" y="${num(y)}"> </tspan>`;
    tspans.push(inner);
  });

  const fill = node.outlineOnly ? 'none' : escapeXml(node.color);
  const strokeAttr = node.outlineOnly
    ? ` stroke="${escapeXml(node.color)}" stroke-width="${num(node.fontSize * 0.05)}"`
    : node.stroke
      ? ` stroke="${escapeXml(node.stroke.color)}" stroke-width="${num(node.stroke.width)}" stroke-linejoin="round" paint-order="stroke fill"`
      : '';
  const textMarkup = `<text fill="${fill}"${strokeAttr} font-size="${num(node.fontSize)}" font-family="${escapeXml(node.fontFamily)}" font-weight="${safeFontWeight(node.fontWeight)}"${letterSpacing} text-anchor="${anchor}" xml:space="preserve">${tspans.join('')}</text>`;
  return `${bgMarkup}${highlights.join('')}${textMarkup}`;
}

/**
 * 量出文字排版后的实际行数与高度（与 renderText 的换行/段距规则一致）。
 * 用于「文字溢出文本框」检测与「按内容调整高度」。
 */
export function measureTextBlock(node: TextNode): { lines: number; height: number; overflow: number } {
  const pad = Math.max(0, node.padding ?? 0);
  if (node.direction === 'vertical') {
    const stepY = node.fontSize * node.lineHeight + (node.letterSpacing ?? 0);
    const innerH = Math.max(1, node.height - pad * 2);
    const wrap = node.wrap !== false;
    const maxPerCol = wrap && innerH > stepY ? Math.max(1, Math.floor(innerH / stepY)) : Infinity;
    const cols: number[] = [];
    for (const para of node.text.split('\n')) {
      const len = Array.from(para).length;
      if (len === 0) {
        cols.push(1);
        continue;
      }
      if (maxPerCol === Infinity) {
        cols.push(len);
      } else {
        for (let i = 0; i < len; i += maxPerCol) {
          cols.push(Math.min(maxPerCol, len - i));
        }
      }
    }
    const maxColLen = Math.max(1, ...cols);
    const height = Math.ceil(maxColLen * stepY + pad * 2);
    return { lines: Math.max(1, cols.length), height, overflow: height - node.height };
  }
  const innerW = Math.max(1, node.width - pad * 2);
  const listStyle = node.listStyle ?? 'none';
  const listPrefixW = listStyle === 'none' ? 0 : node.fontSize * 1.45;
  const effectiveWrapW = Math.max(node.fontSize, innerW - listPrefixW);
  const wrap = node.wrap !== false;
  const lines = wrap
    ? wrapLines(node.text, effectiveWrapW, node.fontSize, node.fontWeight, node.fontFamily)
    : node.text.split('\n');
  const lineH = node.fontSize * node.lineHeight;
  const paraBreaks = Math.max(0, node.text.split('\n').length - 1);
  const height = Math.ceil(lines.length * lineH + paraBreaks * (node.paragraphSpacing ?? 0) + pad * 2);
  return { lines: lines.length, height, overflow: height - node.height };
}

/* ------------------------------------------------------------------ 节点 */

function nodeTransform(node: SceneNode): string {
  const ops: string[] = [];
  const b = nodeBounds(node);
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  if (node.rotation) ops.push(`rotate(${num(node.rotation)} ${num(cx)} ${num(cy)})`);
  if (node.skewX) ops.push(`translate(${num(cx)} ${num(cy)}) skewX(${num(node.skewX)}) translate(${num(-cx)} ${num(-cy)})`);
  if (node.skewY) ops.push(`translate(${num(cx)} ${num(cy)}) skewY(${num(node.skewY)}) translate(${num(-cx)} ${num(-cy)})`);
  return ops.length ? ` transform="${ops.join(' ')}"` : '';
}

function nodeCommonAttrs(node: SceneNode, ctx: RenderCtx, includeRotation = true): string {
  const parts: string[] = [];
  if (node.opacity !== undefined && node.opacity !== 1) parts.push(`opacity="${num(node.opacity)}"`);
  if (node.blendMode && node.blendMode !== 'normal' && ALLOWED_BLEND_MODES.has(node.blendMode)) {
    parts.push(`style="mix-blend-mode:${escapeXml(node.blendMode)}"`);
  }
  const fx = effectsMarkup(node, ctx);
  if (fx) parts.push(`filter="${fx}"`);
  if (includeRotation) parts.push(nodeTransform(node));
  return parts.filter(Boolean).join(' ');
}

function strokeAttrs(node: { stroke?: { color: string; width: number; dash?: number[]; cap?: string; join?: string } }): string {
  if (!node.stroke || node.stroke.width <= 0) return '';
  const s = node.stroke;
  return [
    `stroke="${escapeXml(s.color)}"`,
    `stroke-width="${num(s.width)}"`,
    s.dash && s.dash.length ? `stroke-dasharray="${s.dash.map(num).join(' ')}"` : '',
    s.cap && ALLOWED_CAPS.has(s.cap) ? `stroke-linecap="${s.cap}"` : '',
    s.join && ALLOWED_JOINS.has(s.join) ? `stroke-linejoin="${s.join}"` : '',
    'fill-rule="evenodd"',
  ]
    .filter(Boolean)
    .join(' ');
}

function rectCornerPathD(x: number, y: number, w: number, h: number, radii: readonly number[]): string {
  const maxR = Math.min(w, h) / 2;
  const [tl, tr, br, bl] = radii.map((r) => Math.max(0, Math.min(maxR, r)));
  return [
    `M ${num(x + tl)} ${num(y)}`,
    `H ${num(x + w - tr)}`,
    tr > 0 ? `A ${num(tr)} ${num(tr)} 0 0 1 ${num(x + w)} ${num(y + tr)}` : '',
    `V ${num(y + h - br)}`,
    br > 0 ? `A ${num(br)} ${num(br)} 0 0 1 ${num(x + w - br)} ${num(y + h)}` : '',
    `H ${num(x + bl)}`,
    bl > 0 ? `A ${num(bl)} ${num(bl)} 0 0 1 ${num(x)} ${num(y + h - bl)}` : '',
    `V ${num(y + tl)}`,
    tl > 0 ? `A ${num(tl)} ${num(tl)} 0 0 1 ${num(x + tl)} ${num(y)}` : '',
    'Z',
  ]
    .filter(Boolean)
    .join(' ');
}

function polygonPoints(node: { x: number; y: number; width: number; height: number; sides: number; innerRatio?: number }): string {
  const cx = node.x + node.width / 2;
  const cy = node.y + node.height / 2;
  const rx = node.width / 2;
  const ry = node.height / 2;
  const sides = Math.max(3, node.sides);
  const inner = node.innerRatio ?? 1;
  const pts: string[] = [];
  const total = inner >= 0.999 ? sides : sides * 2;
  for (let i = 0; i < total; i++) {
    const isInner = inner < 0.999 && i % 2 === 1;
    const r = isInner ? inner : 1;
    const angle = (Math.PI * 2 * i) / total - Math.PI / 2;
    pts.push(`${num(cx + Math.cos(angle) * rx * r)},${num(cy + Math.sin(angle) * ry * r)}`);
  }
  return pts.join(' ');
}

function localPathTransform(node: { x: number; y: number; width: number; height: number; rotation?: number; skewX?: number; skewY?: number }): string {
  const cx = node.width / 2;
  const cy = node.height / 2;
  const ops = [`translate(${num(node.x)} ${num(node.y)})`];
  if (node.rotation) ops.push(`rotate(${num(node.rotation)} ${num(cx)} ${num(cy)})`);
  if (node.skewX) ops.push(`translate(${num(cx)} ${num(cy)}) skewX(${num(node.skewX)}) translate(${num(-cx)} ${num(-cy)})`);
  if (node.skewY) ops.push(`translate(${num(cx)} ${num(cy)}) skewY(${num(node.skewY)}) translate(${num(-cx)} ${num(-cy)})`);
  return ops.join(' ');
}

/** 为 <clipPath> / <mask> 输出纯几何形状（不带重复 id，且不被 <g> 包裹） */
function renderClipGeometry(node: SceneNode): string {
  if (node.visible === false) return '';
  switch (node.type) {
    case 'rect': {
      const w = Math.max(0, node.width);
      const h = Math.max(0, node.height);
      const radii = node.cornerRadii;
      if (radii && radii.some((r) => r !== radii[0])) {
        return `<path d="${rectCornerPathD(node.x, node.y, w, h, radii)}"${nodeTransform(node)}/>`;
      }
      const rx = radii ? radii[0] : (node.cornerRadius ?? 0);
      return `<rect x="${num(node.x)}" y="${num(node.y)}" width="${num(w)}" height="${num(h)}" rx="${num(rx)}"${nodeTransform(node)}/>`;
    }
    case 'ellipse':
      return `<ellipse cx="${num(node.x + node.width / 2)}" cy="${num(node.y + node.height / 2)}" rx="${num(Math.abs(node.width) / 2)}" ry="${num(Math.abs(node.height) / 2)}"${nodeTransform(node)}/>`;
    case 'polygon':
      return `<polygon points="${polygonPoints(node)}"${nodeTransform(node)}/>`;
    case 'path':
      return `<path d="${escapeXml(node.d)}" transform="${localPathTransform(node)}"/>`;
    case 'brushPath':
      return `<path d="${escapeXml(node.outlineD || node.d)}" transform="${localPathTransform(node)}"/>`;
    case 'group':
    case 'bool':
      return node.children.map(renderClipGeometry).join('');
    default: {
      const b = nodeBounds(node);
      return `<rect x="${num(b.x)}" y="${num(b.y)}" width="${num(Math.max(0, b.width))}" height="${num(Math.max(0, b.height))}"${nodeTransform(node)}/>`;
    }
  }
}

function renderNode(node: SceneNode, ctx: RenderCtx): string {
  if (node.visible === false) return '';
  if (ctx.hiddenNodeId && node.id === ctx.hiddenNodeId) return '';

  switch (node.type) {
    case 'rect': {
      const fill = paintValue(node.fill, ctx, { width: node.width, height: node.height });
      const w = Math.max(0, node.width);
      const h = Math.max(0, node.height);
      const radii = node.cornerRadii;
      if (radii && radii.some((r) => r !== radii[0])) {
        return `<path d="${rectCornerPathD(node.x, node.y, w, h, radii)}" fill="${fill}" ${strokeAttrs(node)} ${nodeCommonAttrs(node, ctx)}/>`;
      }
      const rx = radii ? radii[0] : (node.cornerRadius ?? 0);
      return `<rect x="${num(node.x)}" y="${num(node.y)}" width="${num(w)}" height="${num(h)}" rx="${num(rx)}" fill="${fill}" ${strokeAttrs(node)} ${nodeCommonAttrs(node, ctx)}/>`;
    }
    case 'ellipse': {
      const fill = paintValue(node.fill, ctx, { width: node.width, height: node.height });
      return `<ellipse cx="${num(node.x + node.width / 2)}" cy="${num(node.y + node.height / 2)}" rx="${num(Math.abs(node.width) / 2)}" ry="${num(Math.abs(node.height) / 2)}" fill="${fill}" ${strokeAttrs(node)} ${nodeCommonAttrs(node, ctx)}/>`;
    }
    case 'line': {
      const y1 = node.dir === 'trbl' ? node.y + node.height : node.y;
      const y2 = node.dir === 'trbl' ? node.y : node.y + node.height;
      return `<line x1="${num(node.x)}" y1="${num(y1)}" x2="${num(node.x + node.width)}" y2="${num(y2)}" ${strokeAttrs(node)} stroke-linecap="round" ${nodeCommonAttrs(node, ctx)}/>`;
    }
    case 'polygon': {
      const fill = paintValue(node.fill, ctx, { width: node.width, height: node.height });
      return `<polygon points="${polygonPoints(node)}" fill="${fill}" ${strokeAttrs(node)} ${nodeCommonAttrs(node, ctx)}/>`;
    }
    case 'path': {
      const fill = paintValue(node.fill, ctx, { width: node.width, height: node.height });
      // 路径记录在自身坐标系里，通过 translate 落到页面位置。
      // id 必须输出：沿路径文字用 `href="#<pathId>"` 引用它，缺 id 会导致引用断链。
      return `<path id="${escapeXml(node.id)}" d="${escapeXml(node.d)}" transform="${localPathTransform(node)}" fill="${fill}" ${strokeAttrs(node)} ${nodeCommonAttrs(node, ctx, false)}/>`;
    }
    case 'brushPath': {
      const fill = paintValue(node.fill, ctx, { width: node.width, height: node.height });
      const drawD = node.outlineD || node.d;
      const tf = localPathTransform(node);
      if (node.outlineD) {
        return `<path id="${escapeXml(node.id)}" d="${escapeXml(drawD)}" transform="${tf}" fill="${fill}" ${strokeAttrs(node)} ${nodeCommonAttrs(node, ctx, false)}/>`;
      }
      return `<path id="${escapeXml(node.id)}" d="${escapeXml(node.d)}" transform="${tf}" fill="none" stroke="${fill}" stroke-width="${num(node.baseWidth)}" stroke-linecap="round" stroke-linejoin="round" ${nodeCommonAttrs(node, ctx, false)}/>`;
    }
    case 'raster': {
      if (!node.src) {
        return `<rect x="${num(node.x)}" y="${num(node.y)}" width="${num(node.width)}" height="${num(node.height)}" fill="none" stroke="#94a3b8" stroke-dasharray="4 4" ${nodeCommonAttrs(node, ctx)}/>`;
      }
      const adj = node.adjustments;
      const filterStyle = adj
        ? ` style="filter:${[
            adj.brightness !== undefined ? `brightness(${num(adj.brightness)})` : '',
            adj.contrast !== undefined ? `contrast(${num(adj.contrast)})` : '',
            adj.saturation !== undefined ? `saturate(${num(adj.saturation)})` : '',
            adj.blur !== undefined ? `blur(${num(adj.blur)})` : '',
            adj.tint !== undefined ? `hue-rotate(${num(adj.tint)}deg)` : '',
          ]
            .filter(Boolean)
            .join(' ')}"`
        : '';
      return `<g ${nodeCommonAttrs(node, ctx)}><image x="${num(node.x)}" y="${num(node.y)}" width="${num(node.width)}" height="${num(node.height)}" href="${escapeXml(safeImageHref(node.src))}" preserveAspectRatio="none"${filterStyle}/></g>`;
    }
    case 'table': {
      const colWidths = node.colWidths;
      const rowHeights = node.rowHeights;
      const borderColor = escapeXml(node.borderColor ?? '#cbd5e1');
      const borderWidth = node.borderWidth ?? 1;
      const baseFontSize = node.fontSize ?? 14;
      const fontFamily = escapeXml(node.fontFamily ?? 'sans-serif');
      const headerFill = escapeXml(node.headerFill ?? '#1e293b');
      const headerColor = escapeXml(node.headerColor ?? '#ffffff');
      const cellColor = escapeXml(node.cellColor ?? '#0f172a');
      const colOffsets: number[] = [];
      let accX = node.x;
      for (const cw of colWidths) {
        colOffsets.push(accX);
        accX += cw;
      }
      const rowOffsets: number[] = [];
      let accY = node.y;
      for (const rh of rowHeights) {
        rowOffsets.push(accY);
        accY += rh;
      }
      const parts: string[] = [];
      rowHeights.forEach((_, rIdx) => {
        const isHeader = Boolean(node.headerRow && rIdx === 0);
        const isStripe = Boolean(node.striped && !isHeader && rIdx % 2 === 0);
        colWidths.forEach((__, cIdx) => {
          const cell = node.cells[rIdx]?.[cIdx] ?? { text: '' };
          if (cell.mergedInto) return;
          const rSpan = Math.max(1, Math.min(rowHeights.length - rIdx, cell.rowSpan ?? 1));
          const cSpan = Math.max(1, Math.min(colWidths.length - cIdx, cell.colSpan ?? 1));
          const cx = colOffsets[cIdx];
          const cy = rowOffsets[rIdx];
          let cw = 0;
          for (let k = 0; k < cSpan; k++) cw += colWidths[cIdx + k] ?? 0;
          let rh = 0;
          for (let k = 0; k < rSpan; k++) rh += rowHeights[rIdx + k] ?? 0;
          const bg = cell.fill ? escapeXml(cell.fill) : isHeader ? headerFill : isStripe ? '#f8fafc' : '#ffffff';
          const tc = cell.color ? escapeXml(cell.color) : isHeader ? headerColor : cellColor;
          const fs = cell.fontSize ?? baseFontSize;
          parts.push(
            `<rect x="${num(cx)}" y="${num(cy)}" width="${num(cw)}" height="${num(rh)}" fill="${bg}"${borderWidth > 0 ? ` stroke="${borderColor}" stroke-width="${num(borderWidth)}"` : ''}/>`,
          );
          if (cell.text) {
            const align = cell.align ?? (isHeader ? 'center' : 'left');
            const vAlign = cell.vAlign ?? 'middle';
            const anchor = align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start';
            const pad = Math.min(cw * 0.12, fs * 0.6);
            const tx = align === 'center' ? cx + cw / 2 : align === 'right' ? cx + cw - pad : cx + pad;
            const ty =
              vAlign === 'top'
                ? cy + pad + fs * 0.85
                : vAlign === 'bottom'
                  ? cy + rh - pad - fs * 0.15
                  : cy + rh / 2 + fs * 0.35;
            const fw = cell.bold || isHeader ? 700 : 400;
            const clipId = nextId(ctx, 'tc');
            ctx.defs.push(`<clipPath id="${clipId}"><rect x="${num(cx + 1)}" y="${num(cy + 1)}" width="${num(Math.max(0.5, cw - 2))}" height="${num(Math.max(0.5, rh - 2))}"/></clipPath>`);
            const italicAttr = cell.italic ? ' font-style="italic"' : '';
            const underlineAttr = cell.underline ? ' text-decoration="underline"' : '';
            parts.push(
              `<text clip-path="url(#${clipId})" x="${num(tx)}" y="${num(ty)}" fill="${tc}" font-size="${num(fs)}" font-family="${fontFamily}" font-weight="${fw}"${italicAttr}${underlineAttr} text-anchor="${anchor}">${escapeXml(cell.text)}</text>`,
            );
          }
        });
      });
      return `<g ${nodeCommonAttrs(node, ctx)}>${parts.join('')}</g>`;
    }
    case 'bool': {
      const first = node.children[0];
      if (!first) return '';
      const rest = node.children.slice(1);
      if (rest.length === 0 || node.op === 'union') {
        const kids = node.children.map((c) => renderNode(c, ctx)).join('');
        return `<g ${nodeCommonAttrs(node, ctx)}>${kids}</g>`;
      }
      if (node.op === 'intersect') {
        const clipId = nextId(ctx, 'bi');
        ctx.defs.push(`<clipPath id="${clipId}">${rest.map(renderClipGeometry).join('')}</clipPath>`);
        return `<g ${nodeCommonAttrs(node, ctx)}><g clip-path="url(#${clipId})">${renderNode(first, ctx)}</g></g>`;
      }
      if (node.op === 'subtract') {
        const maskId = nextId(ctx, 'bs');
        const holes = rest.map((c) => `<g fill="black" stroke="black">${renderClipGeometry(c)}</g>`).join('');
        ctx.defs.push(
          `<mask id="${maskId}" maskUnits="userSpaceOnUse"><rect x="-100000" y="-100000" width="200000" height="200000" fill="white"/>${holes}</mask>`,
        );
        return `<g ${nodeCommonAttrs(node, ctx)}><g mask="url(#${maskId})">${renderNode(first, ctx)}</g></g>`;
      }
      // exclude：双向差集（A\B 与 B\A 组合）
      const maskFirstId = nextId(ctx, 'be1');
      const maskRestId = nextId(ctx, 'be2');
      const restHoles = rest.map((c) => `<g fill="black" stroke="black">${renderClipGeometry(c)}</g>`).join('');
      const firstHole = `<g fill="black" stroke="black">${renderClipGeometry(first)}</g>`;
      ctx.defs.push(
        `<mask id="${maskFirstId}" maskUnits="userSpaceOnUse"><rect x="-100000" y="-100000" width="200000" height="200000" fill="white"/>${restHoles}</mask>`,
        `<mask id="${maskRestId}" maskUnits="userSpaceOnUse"><rect x="-100000" y="-100000" width="200000" height="200000" fill="white"/>${firstHole}</mask>`,
      );
      return `<g ${nodeCommonAttrs(node, ctx)}><g mask="url(#${maskFirstId})">${renderNode(first, ctx)}</g><g mask="url(#${maskRestId})">${rest.map((c) => renderNode(c, ctx)).join('')}</g></g>`;
    }
    case 'text':
      return `<g ${nodeCommonAttrs(node, ctx)}>${renderText(node, ctx)}</g>`;
    case 'image': {
      const clipId = nextId(ctx, 'ic');
      const crop = node.crop;
      const adj = node.adjustments;
      const filterStyle = adj
        ? ` style="filter:${[
            adj.brightness !== undefined ? `brightness(${num(adj.brightness)})` : '',
            adj.contrast !== undefined ? `contrast(${num(adj.contrast)})` : '',
            adj.saturation !== undefined ? `saturate(${num(adj.saturation)})` : '',
            adj.blur !== undefined ? `blur(${num(adj.blur)})` : '',
          ]
            .filter(Boolean)
            .join(' ')}"`
        : '';
      const par = node.fit === 'cover' ? 'xMidYMid slice' : node.fit === 'contain' ? 'xMidYMid meet' : 'none';

      let imageMarkup: string;
      const safeHref = escapeXml(safeImageHref(node.src));
      if (crop) {
        // 裁剪：把整图按裁剪比例放大并偏移
        const w = node.width / Math.max(0.01, crop.width);
        const h = node.height / Math.max(0.01, crop.height);
        imageMarkup = `<image x="${num(node.x - crop.x * w)}" y="${num(node.y - crop.y * h)}" width="${num(w)}" height="${num(h)}" href="${safeHref}" preserveAspectRatio="${par}"${filterStyle}/>`;
      } else {
        imageMarkup = `<image x="${num(node.x)}" y="${num(node.y)}" width="${num(node.width)}" height="${num(node.height)}" href="${safeHref}" preserveAspectRatio="${par}"${filterStyle}/>`;
      }

      const needsClip = crop || (node.cornerRadius ?? 0) > 0;
      if (!needsClip) return `<g ${nodeCommonAttrs(node, ctx)}>${imageMarkup}</g>`;
      ctx.defs.push(
        `<clipPath id="${clipId}"><rect x="${num(node.x)}" y="${num(node.y)}" width="${num(Math.max(0, node.width))}" height="${num(Math.max(0, node.height))}" rx="${num(node.cornerRadius ?? 0)}"/></clipPath>`,
      );
      return `<g ${nodeCommonAttrs(node, ctx)}><g clip-path="url(#${clipId})">${imageMarkup}</g></g>`;
    }
    case 'group': {
      let clip = '';
      if (node.clip && node.children.length >= 2) {
        // 专业剪贴蒙版（对齐 CDR PowerClip / AI Clipping Mask）：以底层容器节点（children[0]）精确裁剪上层内容
        const clipId = nextId(ctx, 'gc');
        const maskNode = node.children[0];
        ctx.defs.push(`<clipPath id="${clipId}">${renderClipGeometry(maskNode)}</clipPath>`);
        const baseMarkup = renderNode(maskNode, ctx);
        const clippedKids = node.children
          .slice(1)
          .map((c) => renderNode(c, ctx))
          .join('');
        return `<g ${nodeCommonAttrs(node, ctx)}>${baseMarkup}<g clip-path="url(#${clipId})">${clippedKids}</g></g>`;
      }
      const inner = node.children.map((c) => renderNode(c, ctx)).join('');
      if (node.clip) {
        const clipId = nextId(ctx, 'gc');
        const b = nodeBounds(node);
        ctx.defs.push(`<clipPath id="${clipId}"><rect x="${num(b.x)}" y="${num(b.y)}" width="${num(b.width)}" height="${num(b.height)}"/></clipPath>`);
        clip = ` clip-path="url(#${clipId})"`;
      }
      return `<g${clip} ${nodeCommonAttrs(node, ctx)}>${inner}</g>`;
    }
    default:
      return '';
  }
}

/* ------------------------------------------------------------------ 页面与文档 */

export function pageToSvgInner(
  page: Page,
  doc: DesignDocument,
  mode: 'screen' | 'export' = 'screen',
  idPrefix = '',
  hiddenNodeId?: string | null,
): { inner: string; defs: string[] } {
  const ctx: RenderCtx = { doc, defs: [], seq: 0, mode, prefix: sanitizeIdPrefix(idPrefix), hiddenNodeId };
  const bg = page.background;
  const bgMarkup =
    bg.kind === 'none'
      ? ''
      : `<rect x="${num(page.x)}" y="${num(page.y)}" width="${num(page.width)}" height="${num(page.height)}" fill="${paintValue(bg, ctx, { width: page.width, height: page.height })}"/>`;
  const body = page.nodes.map((n) => renderNode(n, ctx)).join('');
  return { inner: `${bgMarkup}${body}`, defs: ctx.defs };
}

export interface SvgExportOptions {
  pageIndex?: number;
  /** 每 1 个文档单位对应的输出像素数 */
  scale?: number;
  withBleed?: boolean;
  cropMarks?: boolean;
}

/** 把一个画板导出成独立的 SVG 字符串 */
export function pageToSvgString(doc: DesignDocument, opts: SvgExportOptions = {}): string {
  const { pageIndex = 0, scale = 1, withBleed = false, cropMarks = false } = opts;
  const page = doc.pages[pageIndex] ?? doc.pages[0];
  const bleed = withBleed ? doc.canvas.bleed : 0;
  const vbX = page.x - bleed;
  const vbY = page.y - bleed;
  const vbW = page.width + bleed * 2;
  const vbH = page.height + bleed * 2;

  const { inner, defs } = pageToSvgInner(page, doc, 'export', 'x');
  const marks = cropMarks ? cropMarksMarkup(page, bleed) : '';
  const pxW = Math.max(1, Math.round(vbW * scale));
  const pxH = Math.max(1, Math.round(vbH * scale));

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${pxW}" height="${pxH}" viewBox="${num(vbX)} ${num(vbY)} ${num(vbW)} ${num(vbH)}"><defs>${defs.join('')}</defs>${inner}${marks}</svg>`;
}

function cropMarksMarkup(page: Page, bleed: number): string {
  const len = Math.max(page.width, page.height) * 0.03;
  const gap = bleed;
  const s = `stroke="#000" stroke-width="${num(Math.max(page.width, page.height) * 0.0015)}"`;
  const marks: string[] = [];
  const corners: [number, number][] = [
    [page.x, page.y],
    [page.x + page.width, page.y],
    [page.x, page.y + page.height],
    [page.x + page.width, page.y + page.height],
  ];
  for (const [cx, cy] of corners) {
    const sx = cx === page.x ? -1 : 1;
    const sy = cy === page.y ? -1 : 1;
    marks.push(`<line x1="${num(cx + sx * gap)}" y1="${num(cy)}" x2="${num(cx + sx * (gap + len))}" y2="${num(cy)}" ${s}/>`);
    marks.push(`<line x1="${num(cx)}" y1="${num(cy + sy * gap)}" x2="${num(cx)}" y2="${num(cy + sy * gap + len)}" ${s}/>`);
  }
  return `<g>${marks.join('')}</g>`;
}

/** 导出用：画板尺寸在给定 DPI 下的像素数 */
export function pagePixelSize(doc: DesignDocument, pageIndex = 0, dpi?: number): { width: number; height: number } {
  const page = doc.pages[pageIndex] ?? doc.pages[0];
  const scale = unitToPxAtDpi(doc.canvas.unit, dpi ?? doc.canvas.dpi);
  return { width: Math.round(page.width * scale), height: Math.round(page.height * scale) };
}
