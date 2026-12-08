/**
 * 外部 SVG 双向导入解析器（SVG String → Editable SceneNode[]）：
 * - 纯 TypeScript 实现（不强依赖 DOMParser，Node 单测与浏览器环境均可无缝运行）
 * - 支持 <rect> <circle> <ellipse> <line> <polyline> <polygon> <path> <text> <g>
 * - 支持样式继承（fill / stroke / stroke-width / opacity / font-size）与基础 transform（translate / scale）
 * - 自动按 viewBox 缩放并居中放置到目标画板区域
 */
import svgpath from 'svgpath';
import type { Paint, PathNode, Rect, SceneNode, Stroke } from '../shared/design-schema.ts';
import { newId, scaleNode, translateNode, unionBounds } from '../shared/design-schema.ts';

const r2 = (v: number) => Math.round(v * 100) / 100;
const MAX_SVG_DEPTH = 8;
const MAX_SVG_NODES = 10_000;

interface InheritedStyle {
  fill: string;
  stroke: string;
  strokeWidth: number;
  opacity: number;
  fontSize: number;
  fontFamily: string;
  tx: number;
  ty: number;
  sx: number;
  sy: number;
}

const DEFAULT_STYLE: InheritedStyle = {
  fill: '#0f172a',
  stroke: 'none',
  strokeWidth: 1,
  opacity: 1,
  fontSize: 18,
  fontFamily: 'sans-serif',
  tx: 0,
  ty: 0,
  sx: 1,
  sy: 1,
};

interface XmlEl {
  tag: string;
  attrs: Record<string, string>;
  children: XmlEl[];
  text: string;
}

/** 轻量安全 SVG XML 解析器（自动剥离 script/style/defs，Node & 浏览器通用） */
function parseSimpleSvgXml(raw: string): XmlEl | null {
  const cleaned = raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<defs[\s\S]*?<\/defs>/gi, '');

  const root: XmlEl = { tag: '__root__', attrs: {}, children: [], text: '' };
  const stack: XmlEl[] = [root];
  const tokenRe = /<(\/?)([a-zA-Z0-9:_-]+)([^>]*?)(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  let parsedCount = 0;

  while ((m = tokenRe.exec(cleaned))) {
    const [, closing, tagRaw, attrStr, selfClose, textContent] = m;
    const top = stack[stack.length - 1];
    if (textContent !== undefined) {
      const trimmed = textContent.trim();
      if (trimmed) top.text += (top.text ? ' ' : '') + decodeEntities(trimmed);
      continue;
    }
    const tag = tagRaw.toLowerCase().replace(/^svg:/, '');
    if (closing) {
      while (stack.length > 1) {
        const popped = stack.pop()!;
        if (popped.tag === tag) break;
      }
      continue;
    }
    if (parsedCount >= MAX_SVG_NODES) break;
    parsedCount += 1;
    const attrs = parseAttrs(attrStr || '');
    const el: XmlEl = { tag, attrs, children: [], text: '' };
    // 解析嵌套深度超过 MAX_SVG_DEPTH 时展平到当前允许的最深容器，避免深层递归爆栈
    const parent = stack.length > MAX_SVG_DEPTH + 1 ? stack[MAX_SVG_DEPTH + 1] : top;
    parent.children.push(el);
    if (!selfClose && stack.length <= MAX_SVG_DEPTH + 1) stack.push(el);
  }
  return root.children.find((c) => c.tag === 'svg') ?? root.children[0] ?? null;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseAttrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    out[m[1].toLowerCase()] = m[2] ?? m[3] ?? '';
  }
  // 展开内联 style="fill:#f00;stroke-width:2"
  if (out.style) {
    for (const part of out.style.split(';')) {
      const idx = part.indexOf(':');
      if (idx > 0) {
        const k = part.slice(0, idx).trim().toLowerCase();
        const v = part.slice(idx + 1).trim();
        if (k && v && !(k in out)) out[k] = v;
      }
    }
  }
  return out;
}

function numAttr(attrs: Record<string, string>, key: string, fallback = 0): number {
  const raw = attrs[key];
  if (!raw) return fallback;
  const v = parseFloat(raw);
  return Number.isFinite(v) ? v : fallback;
}

function parseTransform(tf: string | undefined, parent: InheritedStyle): Pick<InheritedStyle, 'tx' | 'ty' | 'sx' | 'sy'> {
  let { tx, ty, sx, sy } = parent;
  if (!tf) return { tx, ty, sx, sy };
  const re = /(translate|scale|matrix)\s*\(([^)]+)\)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tf))) {
    const fn = m[1].toLowerCase();
    const nums = m[2]
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter(Number.isFinite);
    if (fn === 'translate' && nums.length >= 1) {
      tx += nums[0] * sx;
      ty += (nums[1] ?? 0) * sy;
    } else if (fn === 'scale' && nums.length >= 1) {
      sx *= nums[0];
      sy *= nums[1] ?? nums[0];
    } else if (fn === 'matrix' && nums.length >= 6) {
      sx *= nums[0] || 1;
      sy *= nums[3] || 1;
      tx += nums[4];
      ty += nums[5];
    }
  }
  return { tx, ty, sx, sy };
}

function toPaint(raw: string): Paint {
  const c = raw.trim();
  if (!c || c === 'none' || c === 'transparent' || c.startsWith('url(')) return { kind: 'none' };
  return { kind: 'solid', color: c };
}

function toStroke(color: string, width: number): Stroke | undefined {
  const c = color.trim();
  if (!c || c === 'none' || c === 'transparent' || width <= 0) return undefined;
  return { color: c, width: Math.max(0.5, r2(width)) };
}

function pathBBox(absD: string): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const hit = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  svgpath(absD)
    .abs()
    .unshort()
    .unarc()
    .iterate((seg, _i, x, y) => {
      switch (seg[0]) {
        case 'M':
        case 'L':
          hit(seg[1], seg[2]);
          break;
        case 'H':
          hit(seg[1], y);
          break;
        case 'V':
          hit(x, seg[1]);
          break;
        case 'C':
          hit(seg[1], seg[2]);
          hit(seg[3], seg[4]);
          hit(seg[5], seg[6]);
          break;
        case 'Q':
          hit(seg[1], seg[2]);
          hit(seg[3], seg[4]);
          break;
      }
    });
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 10, height: 10 };
  return { x: r2(minX), y: r2(minY), width: Math.max(0.5, r2(maxX - minX)), height: Math.max(0.5, r2(maxY - minY)) };
}

function normalizePathToNode(
  rawD: string,
  style: InheritedStyle,
  name: string,
): PathNode | null {
  try {
    const transformed = svgpath(rawD).abs().unshort().unarc().scale(style.sx, style.sy).translate(style.tx, style.ty);
    const absD = transformed.round(2).toString();
    const box = pathBBox(absD);
    const localD = svgpath(absD).translate(-box.x, -box.y).round(2).toString();
    const stroke = toStroke(style.stroke, style.strokeWidth * Math.abs(style.sx));
    return {
      id: newId('path'),
      type: 'path',
      name,
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      d: localD,
      fill: toPaint(style.fill),
      ...(stroke ? { stroke } : {}),
      ...(style.opacity < 1 ? { opacity: r2(style.opacity) } : {}),
      closed: /[Zz]\s*$/.test(rawD.trim()),
    };
  } catch {
    return null;
  }
}

interface ConvertCtx {
  depth: number;
  count: number;
}

function applyUnwrappedOpacity(nodes: SceneNode[], groupOpacity: number): SceneNode[] {
  if (groupOpacity >= 1) return nodes;
  return nodes.map((n) => ({
    ...n,
    opacity: r2((n.opacity ?? 1) * groupOpacity),
  }));
}

function convertElement(el: XmlEl, parent: InheritedStyle, ctx: ConvertCtx): SceneNode[] {
  if (ctx.count >= MAX_SVG_NODES) return [];

  const tf = parseTransform(el.attrs.transform, parent);
  const selfOpacity = el.attrs.opacity ? Math.max(0, Math.min(1, numAttr(el.attrs, 'opacity', 1))) : 1;
  const style: InheritedStyle = {
    fill: el.attrs.fill ?? parent.fill,
    stroke: el.attrs.stroke ?? parent.stroke,
    strokeWidth: el.attrs['stroke-width'] ? numAttr(el.attrs, 'stroke-width', parent.strokeWidth) : parent.strokeWidth,
    opacity: parent.opacity * selfOpacity,
    fontSize: el.attrs['font-size'] ? numAttr(el.attrs, 'font-size', parent.fontSize) : parent.fontSize,
    fontFamily: el.attrs['font-family'] ?? parent.fontFamily,
    ...tf,
  };

  const name = el.attrs.id || el.tag;
  const stroke = toStroke(style.stroke, style.strokeWidth * Math.abs(style.sx));
  const opacity = style.opacity < 1 ? { opacity: r2(style.opacity) } : {};

  if (el.tag === 'svg' || el.tag === 'g') {
    const childStyle: InheritedStyle = { ...style, opacity: 1 };
    const nextDepth = el.tag === 'g' ? ctx.depth + 1 : ctx.depth;
    const children: SceneNode[] = [];
    for (const c of el.children) {
      if (ctx.count >= MAX_SVG_NODES) break;
      children.push(...convertElement(c, childStyle, { ...ctx, depth: nextDepth }));
    }
    if (el.tag === 'g' && children.length >= 2 && ctx.depth < MAX_SVG_DEPTH) {
      ctx.count += 1;
      const b = unionBounds(children) ?? { x: 0, y: 0, width: 10, height: 10 };
      return [
        {
          id: newId('group'),
          type: 'group',
          name: el.attrs.id || 'SVG 编组',
          x: b.x,
          y: b.y,
          width: b.width,
          height: b.height,
          children,
          ...opacity,
        },
      ];
    }
    return applyUnwrappedOpacity(children, style.opacity);
  }

  if (el.tag === 'rect') {
    const w = numAttr(el.attrs, 'width') * Math.abs(style.sx);
    const h = numAttr(el.attrs, 'height') * Math.abs(style.sy);
    if (w <= 0 || h <= 0) return [];
    ctx.count += 1;
    const rx = numAttr(el.attrs, 'rx') * Math.abs(style.sx);
    return [
      {
        id: newId('rect'),
        type: 'rect',
        name,
        x: r2(numAttr(el.attrs, 'x') * style.sx + style.tx),
        y: r2(numAttr(el.attrs, 'y') * style.sy + style.ty),
        width: r2(w),
        height: r2(h),
        fill: toPaint(style.fill),
        ...(stroke ? { stroke } : {}),
        ...(rx > 0 ? { cornerRadius: r2(rx) } : {}),
        ...opacity,
      },
    ];
  }

  if (el.tag === 'circle' || el.tag === 'ellipse') {
    const rx = (el.tag === 'circle' ? numAttr(el.attrs, 'r') : numAttr(el.attrs, 'rx')) * Math.abs(style.sx);
    const ry = (el.tag === 'circle' ? numAttr(el.attrs, 'r') : numAttr(el.attrs, 'ry')) * Math.abs(style.sy);
    if (rx <= 0 || ry <= 0) return [];
    ctx.count += 1;
    const cx = numAttr(el.attrs, 'cx') * style.sx + style.tx;
    const cy = numAttr(el.attrs, 'cy') * style.sy + style.ty;
    return [
      {
        id: newId('ellipse'),
        type: 'ellipse',
        name,
        x: r2(cx - rx),
        y: r2(cy - ry),
        width: r2(rx * 2),
        height: r2(ry * 2),
        fill: toPaint(style.fill),
        ...(stroke ? { stroke } : {}),
        ...opacity,
      },
    ];
  }

  if (el.tag === 'line') {
    const x1 = numAttr(el.attrs, 'x1') * style.sx + style.tx;
    const y1 = numAttr(el.attrs, 'y1') * style.sy + style.ty;
    const x2 = numAttr(el.attrs, 'x2') * style.sx + style.tx;
    const y2 = numAttr(el.attrs, 'y2') * style.sy + style.ty;
    const w = r2(Math.abs(x2 - x1));
    const h = r2(Math.abs(y2 - y1));
    if (w === 0 && h === 0) return [];
    ctx.count += 1;
    const left = Math.min(x1, x2);
    const top = Math.min(y1, y2);
    const dir = (x2 - x1) * (y2 - y1) < 0 ? 'trbl' : 'tlbr';
    return [
      {
        id: newId('line'),
        type: 'line',
        name,
        x: r2(left),
        y: r2(top),
        width: w,
        height: h,
        dir,
        stroke: stroke ?? { color: style.fill !== 'none' ? style.fill : '#0f172a', width: 1.5 },
        ...opacity,
      },
    ];
  }

  if (el.tag === 'polygon' || el.tag === 'polyline') {
    const nums = (el.attrs.points || '').match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi)?.map(Number) ?? [];
    if (nums.length < 4) return [];
    const cmds: string[] = [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
      cmds.push(`${i === 0 ? 'M' : 'L'} ${nums[i]} ${nums[i + 1]}`);
    }
    const rawD = el.tag === 'polygon' ? `${cmds.join(' ')} Z` : cmds.join(' ');
    const node = normalizePathToNode(rawD, style, name);
    if (node) ctx.count += 1;
    return node ? [node] : [];
  }

  if (el.tag === 'path' && el.attrs.d) {
    const node = normalizePathToNode(el.attrs.d, style, name);
    if (node) ctx.count += 1;
    return node ? [node] : [];
  }

  if (el.tag === 'text') {
    const text = el.text || el.children.map((c) => c.text).join(' ').trim();
    if (!text) return [];
    ctx.count += 1;
    const fs = Math.max(8, r2(style.fontSize * Math.abs(style.sy)));
    const x = r2(numAttr(el.attrs, 'x') * style.sx + style.tx);
    const y = r2(numAttr(el.attrs, 'y') * style.sy + style.ty - fs);
    return [
      {
        id: newId('text'),
        type: 'text',
        name: text.slice(0, 16),
        x,
        y,
        width: Math.max(40, r2(text.length * fs * 0.95)),
        height: Math.max(fs * 1.4, 24),
        text,
        fontSize: fs,
        fontFamily: style.fontFamily,
        fontWeight: el.attrs['font-weight'] === 'bold' ? 700 : 400,
        color: style.fill === 'none' ? '#0f172a' : style.fill,
        align: el.attrs['text-anchor'] === 'middle' ? 'center' : el.attrs['text-anchor'] === 'end' ? 'right' : 'left',
        lineHeight: 1.35,
        wrap: false,
        ...opacity,
      },
    ];
  }

  return [];
}

/**
 * 解析 SVG 文本为可编辑的 SceneNode 列表，并自动缩放居中到目标区域内。
 */
export function importSvgToNodes(
  svgText: string,
  targetBox?: Rect,
): { nodes: SceneNode[]; count: number } {
  const root = parseSimpleSvgXml(svgText);
  if (!root) return { nodes: [], count: 0 };

  let nodes = convertElement(root, DEFAULT_STYLE, { depth: 0, count: 0 });
  if (nodes.length === 0) return { nodes: [], count: 0 };

  if (targetBox) {
    const b = unionBounds(nodes);
    if (b && b.width > 0 && b.height > 0) {
      const maxW = targetBox.width * 0.65;
      const maxH = targetBox.height * 0.65;
      const s = Math.min(maxW / b.width, maxH / b.height, 4);
      const origin = { x: b.x, y: b.y };
      nodes = nodes.map((n) => scaleNode(n, origin, s, s));
      const nb = unionBounds(nodes)!;
      const dx = r2(targetBox.x + (targetBox.width - nb.width) / 2 - nb.x);
      const dy = r2(targetBox.y + (targetBox.height - nb.height) / 2 - nb.y);
      nodes = nodes.map((n) => translateNode(n, dx, dy));
    }
  }
  return { nodes, count: nodes.length };
}
