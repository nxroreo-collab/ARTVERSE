/**
 * SVG 导出：包一层「导出用的文档预处理」再调用唯一序列化器 pageToSvgString。
 *
 * 处理内容：
 * - 透明背景：把目标画板 background 临时改为 none
 * - 图片素材内联：把 http(s)/blob 的图片 src 抓成 data URL，保证 SVG/位图导出是自包含的
 *   （浏览器把 SVG 当 <img> 渲染时不会加载外部资源，不内联的话位图里图片会缺）
 * - 缩放：按 DPI 与倍率算出的 pxPerUnit 传给序列化器
 */
import { pageToSvgString } from '../render/svg.ts';
import type { DesignDocument, Paint, SceneNode } from '../shared/design-schema.ts';
import { computeExportSize } from './types.ts';

/* ------------------------------------------------------------------ 图片内联 */

/** 模块级缓存：同一素材在队列里只抓一次 */
const inlineCache = new Map<string, Promise<string | null>>();

function isInlineable(src: string): boolean {
  return Boolean(src) && !/^(data|blob):/i.test(src);
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(reader.error ?? new Error('读取素材失败'));
      reader.readAsDataURL(blob);
    } catch (err) {
      reject(err instanceof Error ? err : new Error('读取素材失败'));
    }
  });
}

async function fetchAsDataUrl(src: string): Promise<string | null> {
  try {
    const res = await fetch(src, { credentials: 'same-origin' });
    if (!res.ok) return null;
    const blob = await res.blob();
    const dataUrl = await blobToDataUrl(blob);
    return dataUrl.startsWith('data:') ? dataUrl : null;
  } catch {
    return null;
  }
}

function inlineSrc(src: string): Promise<string | null> {
  let pending = inlineCache.get(src);
  if (!pending) {
    pending = fetchAsDataUrl(src).then(result => {
      if (!result) inlineCache.delete(src);
      return result;
    });
    inlineCache.set(src, pending);
  }
  return pending;
}

function replacePaintSrc(paint: Paint, map: Map<string, string>): Paint {
  if (paint.kind === 'image' || paint.kind === 'pattern') {
    const replaced = map.get(paint.src);
    if (replaced) return { ...paint, src: replaced };
  }
  return paint;
}

function replaceNodeSrc(node: SceneNode, map: Map<string, string>): SceneNode {
  let out: SceneNode = node;
  if ('fill' in node) {
    const fill = replacePaintSrc(node.fill, map);
    if (fill !== node.fill) out = { ...out, fill } as SceneNode;
  }
  if ((node.type === 'image' || node.type === 'raster') && node.src && map.has(node.src)) {
    out = { ...out, src: map.get(node.src) as string } as SceneNode;
  }
  const current = out;
  if (current.type === 'group' || current.type === 'bool') {
    const baseChildren = current.children;
    const children = baseChildren.map((child) => replaceNodeSrc(child, map));
    if (children.some((child, i) => child !== baseChildren[i])) {
      out = { ...current, children };
    }
  }
  return out;
}

export interface InlineResult {
  doc: DesignDocument;
  warnings: string[];
  inlined: number;
}

function collectSources(doc: DesignDocument): Set<string> {
  const sources = new Set<string>();
  const pushPaint = (paint: Paint) => {
    if ((paint.kind === 'image' || paint.kind === 'pattern') && isInlineable(paint.src)) sources.add(paint.src);
  };
  const visit = (node: SceneNode) => {
    if ((node.type === 'image' || node.type === 'raster') && node.src && isInlineable(node.src)) sources.add(node.src);
    if ('fill' in node) pushPaint(node.fill);
    if (node.type === 'group' || node.type === 'bool') node.children.forEach(visit);
  };
  for (const page of doc.pages) {
    pushPaint(page.background);
    page.nodes.forEach(visit);
  }
  return sources;
}

/** 把文档里所有远程图片素材抓成 data URL；失败的保持原样并回报 warning */
export async function inlineDocumentImages(doc: DesignDocument): Promise<InlineResult> {
  const sources = collectSources(doc);
  if (sources.size === 0) return { doc, warnings: [], inlined: 0 };

  const map = new Map<string, string>();
  const failed: string[] = [];
  await Promise.all(
    [...sources].map(async (src) => {
      const dataUrl = await inlineSrc(src);
      if (dataUrl) map.set(src, dataUrl);
      else failed.push(src);
    }),
  );

  if (map.size === 0) {
    return {
      doc,
      inlined: 0,
      warnings: failed.slice(0, 5).map((src) => `图片素材内联失败：${shortSrc(src)}，位图导出中该图片可能缺失`),
    };
  }

  const pages = doc.pages.map((page) => {
    let changed = false;
    const background = replacePaintSrc(page.background, map);
    if (background !== page.background) changed = true;
    const nodes = page.nodes.map((node) => {
      const next = replaceNodeSrc(node, map);
      if (next !== node) changed = true;
      return next;
    });
    return changed ? { ...page, background, nodes } : page;
  });

  return {
    doc: pages.some((page, i) => page !== doc.pages[i]) ? { ...doc, pages } : doc,
    inlined: map.size,
    warnings: failed.slice(0, 5).map((src) => `图片素材内联失败：${shortSrc(src)}，位图导出中该图片可能缺失`),
  };
}

function shortSrc(src: string): string {
  if (src.length <= 64) return src;
  return `${src.slice(0, 48)}…${src.slice(-12)}`;
}

/* ------------------------------------------------------------------ 构建 SVG */

export interface SvgBuildOptions {
  pageIndex: number;
  dpi: number;
  scale: number;
  withBleed: boolean;
  cropMarks: boolean;
  transparent: boolean;
  /** 默认 true；图片内联失败也不阻断导出 */
  inlineImages?: boolean;
}

export interface SvgBuildResult {
  svg: string;
  /** 输出像素（含出血），与 SVG 的 width/height 一致 */
  width: number;
  height: number;
  warnings: string[];
}

function withTransparentPage(doc: DesignDocument, pageIndex: number): DesignDocument {
  const pages = doc.pages.map((page, i) => (i === pageIndex ? { ...page, background: { kind: 'none' } as Paint } : page));
  return { ...doc, pages };
}

/** 组装导出 SVG 字符串（含 XML 声明），返回实际像素尺寸供 raster 使用 */
export async function buildExportSvg(doc: DesignDocument, opts: SvgBuildOptions): Promise<SvgBuildResult> {
  const pageIndex = Math.min(Math.max(0, opts.pageIndex), Math.max(0, doc.pages.length - 1));
  let prepared: InlineResult;
  if (opts.inlineImages === false) {
    prepared = { doc, warnings: [], inlined: 0 };
  } else {
    prepared = await inlineDocumentImages(doc);
  }

  const withBleed = opts.withBleed || opts.cropMarks;
  const size = computeExportSize(prepared.doc, pageIndex, {
    dpi: opts.dpi,
    scale: opts.scale,
    withBleed,
    cropMarks: opts.cropMarks,
  });
  const exportDoc = opts.transparent ? withTransparentPage(prepared.doc, pageIndex) : prepared.doc;
  const inner = pageToSvgString(exportDoc, {
    pageIndex,
    scale: size.pxPerUnit,
    withBleed,
    cropMarks: opts.cropMarks,
  });
  return {
    svg: `<?xml version="1.0" encoding="UTF-8"?>\n${inner}`,
    width: size.width,
    height: size.height,
    warnings: prepared.warnings,
  };
}

/* ------------------------------------------------------------------ data URL / Blob */

function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** SVG 字符串 → data URL（用 base64，避免 encodeURIComponent 体积膨胀） */
export function svgToDataUrl(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  return `data:image/svg+xml;base64,${bytesToBase64(bytes)}`;
}

export function svgToBlob(svg: string): Blob {
  return new Blob([svg], { type: 'image/svg+xml' });
}
