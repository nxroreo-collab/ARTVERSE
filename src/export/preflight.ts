/**
 * 印前检查（导出前自动运行）。
 *
 * 覆盖清单要求的 6 类问题：
 * 1. 位图有效 DPI 不足（图片自然像素宽 / 显示物理宽度英寸；<150 警告、<72 错误）
 * 2. 文字越出画板边界（按导出序列化器的同一套换行/测量逻辑估算文本框）
 * 3. 使用出血但内容未延伸到出血线
 * 4. 字体族不在白名单（无法真正检测系统字体，只能做常见中文字体白名单提示）
 * 5. 颜色模式：文档为 RGB，胶印需外部转 CMYK/ICC
 * 6. 输出像素过大（会触发画布降采样 / 耗时提示）
 *
 * 返回结构化 issue，UI 负责分组与「定位到元素」。
 */
import type { DesignDocument, Page, SceneNode, TextNode } from '../shared/design-schema.ts';
import { unionBounds, walkNodes } from '../shared/design-schema.ts';
import { measureTextBlock, textWidth, wrapLines } from '../render/svg.ts';
import {
  checkFontCoverageViaServer,
  listFonts,
  suggestFontEntry,
  suggestReplacementFonts,
} from '../fonts/outline.ts';
import type { FontCoverageReport, ServerFontListEntry } from '../fonts/outline.ts';
import type { ExportFormat, ExportRange } from './types.ts';
import {
  RASTER_MAX_PIXELS,
  RASTER_MAX_SIDE,
  RASTER_WARN_PIXELS,
  computeExportSize,
  pageTitle,
} from './types.ts';

export type PreflightLevel = 'error' | 'warn' | 'info';

export interface FontReplacementOption {
  name: string;
  fontFamily: string;
  format?: 'ttf' | 'ttc' | 'otf';
  hasKerning?: boolean;
}

export interface PreflightFontFix {
  /** 节点当前声明的 fontFamily */
  currentFamily: string;
  /** 本机实际匹配到的字体名（若已装但缺字） */
  matchedFont?: string;
  /** 缺失字符列表（仅缺字问题有） */
  missingChars?: string[];
  /** 可一键替换的本机已装推荐字体 */
  suggestedFonts: FontReplacementOption[];
}

export interface PreflightIssue {
  level: PreflightLevel;
  code: string;
  message: string;
  /** 可定位的节点 id（仅元素级问题才有） */
  nodeId?: string;
  /** 字体类问题的一键修复建议（供 PreflightPanel 渲染替换按钮） */
  fontFix?: PreflightFontFix;
}

export interface PreflightFontAuditProvider {
  listFonts: () => Promise<ServerFontListEntry[]>;
  checkCoverage: (opts: { file: string; text: string; faceIndex?: number }) => Promise<FontCoverageReport | null>;
}

export interface PreflightOptions {
  format: ExportFormat;
  range: ExportRange;
  /** 参与检查的画板下标（选中导出时是临时文档的 [0]） */
  pageIndices: number[];
  /** 实际是否输出出血（裁切线会隐含出血） */
  withBleed: boolean;
  dpi: number;
  scale: number;
  /** 是否开启了导出文字转曲（开启时缺字会升格为 error） */
  outlineText?: boolean;
  /** 是否调用服务端做本机字体存在性与缺字检查（浏览器环境默认 true，离线自动回落白名单） */
  checkFonts?: boolean;
  /** 可注入的字体校验实现（单测零网络验证用） */
  fontAuditProvider?: PreflightFontAuditProvider;
}

export interface PreflightResult {
  issues: PreflightIssue[];
  counts: { error: number; warn: number; info: number };
  /** 实际检查的元素数（图片/文本/页面） */
  checked: number;
}

/* ------------------------------------------------------------------ 字体白名单 */

const GENERIC_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
  'emoji',
  'math',
  'fangsong',
  'inherit',
  'initial',
]);

/** 常见中文字体 + 常见西文字体；带引号/大小写不敏感匹配 */
export const FONT_WHITELIST: string[] = [
  'microsoft yahei',
  '微软雅黑',
  'msyh',
  'pingfang sc',
  '苹方',
  'hiragino sans gb',
  'heiti sc',
  'stheiti',
  'simsun',
  '宋体',
  'nsimsun',
  'simhei',
  '黑体',
  'kaiti',
  '楷体',
  'fangsong',
  '仿宋',
  'dengxian',
  '等线',
  'source han sans',
  'source han serif',
  '思源黑体',
  '思源宋体',
  'noto sans sc',
  'noto serif sc',
  'noto sans cjk',
  'wenquanyi',
  'arial',
  'helvetica',
  'segoe ui',
  'tahoma',
  'verdana',
  'georgia',
  'times new roman',
  'courier new',
  'consolas',
  'cascadia code',
  'inter',
  'roboto',
  'open sans',
  'lato',
  'montserrat',
  'source sans',
  '-apple-system',
];

function parseFamilies(fontFamily: string): string[] {
  return (fontFamily ?? '')
    .split(',')
    .map((part) => part.trim().replace(/^["']|["']$/g, '').toLowerCase())
    .filter(Boolean);
}

function isWhitelistedFamily(family: string): boolean {
  return FONT_WHITELIST.some((entry) => family === entry || family.includes(entry));
}

/** 找出第一个「非通用族且不在白名单」的字体族 */
function firstUnlistedFamily(fontFamily: string): string | null {
  const concrete = parseFamilies(fontFamily).filter((family) => !GENERIC_FAMILIES.has(family));
  if (concrete.length === 0) return null;
  if (concrete.some(isWhitelistedFamily)) return null;
  return concrete[0];
}

/* ------------------------------------------------------------------ 图片像素尺寸探测 */

const IMAGE_SIZE_CACHE_MAX = 100;
const imageSizeCache = new Map<string, Promise<{ width: number; height: number } | null>>();

function imageCacheKey(src: string): string {
  if (src.length <= 256 || !src.startsWith('data:')) return src;
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < src.length; i += 1) {
    const c = src.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x01000193) >>> 0;
  }
  return `data:${src.length}:${h1.toString(36)}:${h2.toString(36)}`;
}

function probeImageSize(src: string): Promise<{ width: number; height: number } | null> {
  const key = imageCacheKey(src);
  const cached = imageSizeCache.get(key);
  if (cached) {
    imageSizeCache.delete(key);
    imageSizeCache.set(key, cached);
    return cached;
  }
  const pending = new Promise<{ width: number; height: number } | null>((resolve) => {
    if (typeof Image === 'undefined') {
      resolve(null);
      return;
    }
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || img.width, height: img.naturalHeight || img.height });
    img.onerror = () => resolve(null);
    try {
      img.src = src;
    } catch {
      resolve(null);
    }
  }).then((res) => {
    if (!res) imageSizeCache.delete(key);
    return res;
  });
  if (imageSizeCache.size >= IMAGE_SIZE_CACHE_MAX) {
    const oldest = imageSizeCache.keys().next().value;
    if (oldest !== undefined) imageSizeCache.delete(oldest);
  }
  imageSizeCache.set(key, pending);
  return pending;
}

/* ------------------------------------------------------------------ 主流程 */

function issue(
  level: PreflightLevel,
  code: string,
  message: string,
  nodeId?: string,
  fontFix?: PreflightFontFix,
): PreflightIssue {
  return {
    level,
    code,
    message,
    ...(nodeId ? { nodeId } : {}),
    ...(fontFix ? { fontFix } : {}),
  };
}

function nodeLabel(node: SceneNode, fallback: string): string {
  if (node.name?.trim()) return node.name.trim();
  if (node.type === 'text') {
    const snippet = (node as TextNode).text.replace(/\s+/g, ' ').trim().slice(0, 12);
    if (snippet) return `「${snippet}${(node as TextNode).text.length > 12 ? '…' : ''}」`;
  }
  return `${fallback}(${node.id})`;
}

function docUnitToInch(value: number, unit: DesignDocument['canvas']['unit']): number {
  switch (unit) {
    case 'mm':
      return value / 25.4;
    case 'cm':
      return (value * 10) / 25.4;
    case 'm':
      return (value * 1000) / 25.4;
    case 'px':
      return value / 96;
  }
}

interface CheckContext {
  doc: DesignDocument;
  opts: PreflightOptions;
  issues: PreflightIssue[];
  checked: number;
  /** 收集可见文本节点，待页面遍历完成后统一做本机字体存在性与缺字检查 */
  textNodes: TextNode[];
}

async function checkPageImagesAndText(ctx: CheckContext, page: Page, pageIndex: number): Promise<void> {
  const pending: Promise<void>[] = [];
  walkNodes(page.nodes, (node) => {
    if (node.visible === false) return;
    if (node.type === 'image') {
      ctx.checked += 1;
      if (!node.src) {
        ctx.issues.push(issue('error', 'image-missing', `图片「${nodeLabel(node, '图片')}」没有素材地址，导出后会缺失。`, node.id));
        return;
      }
      pending.push(
        probeImageSize(node.src).then((natural) => {
          if (!natural || natural.width <= 0 || natural.height <= 0) {
            ctx.issues.push(
              issue('warn', 'image-unreadable', `图片「${nodeLabel(node, '图片')}」像素尺寸读取失败，无法校验有效 DPI。`, node.id),
            );
            return;
          }
          const displayInch = docUnitToInch(node.width, ctx.doc.canvas.unit);
          if (displayInch <= 0.01) return;
          reportImageDpi(ctx, node, natural.width / displayInch, natural.width, node.width);
        }),
      );
      return;
    }
    if (node.type === 'raster') {
      ctx.checked += 1;
      const displayInch = docUnitToInch(node.width, ctx.doc.canvas.unit);
      if (displayInch > 0.01) {
        if (node.pixelWidth > 0) {
          reportImageDpi(ctx, node, node.pixelWidth / displayInch, node.pixelWidth, node.width);
        } else if (node.src) {
          pending.push(
            probeImageSize(node.src).then((natural) => {
              if (!natural || natural.width <= 0) return;
              reportImageDpi(ctx, node, natural.width / displayInch, natural.width, node.width);
            }),
          );
        }
      }
      return;
    }
    if (node.type === 'table') {
      const allText = node.cells
        .flat()
        .filter((c) => c && !c.mergedInto && c.text?.trim())
        .map((c) => c.text)
        .join('');
      if (allText) {
        ctx.checked += 1;
        ctx.textNodes.push({
          id: node.id,
          type: 'text',
          name: node.name || '表格',
          x: node.x,
          y: node.y,
          width: node.width,
          height: node.height,
          text: allText,
          fontSize: node.fontSize ?? 14,
          fontFamily: node.fontFamily ?? 'sans-serif',
          fontWeight: 400,
          color: node.cellColor ?? '#0f172a',
          align: 'left',
          lineHeight: 1.4,
          wrap: true,
        });
      }
      return;
    }
    if (node.type === 'text') {
      ctx.checked += 1;
      checkText(ctx, node, page, pageIndex);
      ctx.textNodes.push(node);
      return;
    }
    if ('fill' in node && node.fill.kind === 'image') {
      ctx.checked += 1;
      const src = node.fill.src;
      const displayWidth = node.width;
      pending.push(
        probeImageSize(src).then((natural) => {
          if (!natural || natural.width <= 0) {
            ctx.issues.push(
              issue('warn', 'image-unreadable', `图片填充「${nodeLabel(node, '对象')}」像素尺寸读取失败，无法校验有效 DPI。`, node.id),
            );
            return;
          }
          const displayInch = docUnitToInch(displayWidth, ctx.doc.canvas.unit);
          if (displayInch <= 0.01) return;
          reportImageDpi(ctx, node, natural.width / displayInch, natural.width, displayWidth);
        }),
      );
    }
  });
  await Promise.all(pending);
}

function reportImageDpi(
  ctx: CheckContext,
  node: SceneNode,
  effectiveDpi: number,
  naturalWidth: number,
  displayWidth: number,
): void {
  if (!Number.isFinite(effectiveDpi) || effectiveDpi <= 0) return;
  const rounded = Math.round(effectiveDpi);
  if (effectiveDpi < 72) {
    ctx.issues.push(
      issue(
        'error',
        'image-dpi-critical',
        `图片「${nodeLabel(node, '图片')}」有效 DPI 仅约 ${rounded}（原图宽 ${naturalWidth}px，显示宽 ${Math.round(displayWidth)} 单位），低于 72 DPI，印刷会明显糊。`,
        node.id,
      ),
    );
    return;
  }
  if (effectiveDpi < 150) {
    ctx.issues.push(
      issue(
        'warn',
        'image-dpi-low',
        `图片「${nodeLabel(node, '图片')}」有效 DPI 约 ${rounded}（原图宽 ${naturalWidth}px），低于 150 DPI，建议换更大的原图。`,
        node.id,
      ),
    );
  }
}

function checkText(ctx: CheckContext, node: TextNode, page: Page, pageIndex: number): void {
  const fontSize = node.fontSize > 0 ? node.fontSize : 1;
  const lineHeight = node.lineHeight > 0 ? node.lineHeight : 1.2;
  const text = node.text ?? '';
  if (!text.trim()) return;

  let left: number;
  let right: number;
  let top: number;
  let bottom: number;

  if (node.direction === 'vertical') {
    const pad = Math.max(0, node.padding ?? 0);
    const innerH = Math.max(1, node.height - pad * 2);
    const stepY = fontSize * lineHeight + (node.letterSpacing ?? 0);
    const colW = fontSize * 1.25;
    const maxPerCol = node.wrap !== false && innerH > stepY ? Math.max(1, Math.floor(innerH / stepY)) : Infinity;
    let totalCols = 0;
    let maxColLen = 1;
    for (const para of text.split('\n')) {
      const len = Array.from(para).length;
      if (len === 0) {
        totalCols += 1;
        continue;
      }
      if (maxPerCol === Infinity) {
        totalCols += 1;
        if (len > maxColLen) maxColLen = len;
      } else {
        totalCols += Math.ceil(len / maxPerCol);
        maxColLen = Math.max(maxColLen, Math.min(maxPerCol, len));
      }
    }
    totalCols = Math.max(1, totalCols);
    const totalW = totalCols * colW;
    const textHeight = Math.max(fontSize, maxColLen * stepY);
    left =
      node.align === 'center'
        ? node.x + node.width / 2 - totalW / 2
        : node.align === 'right'
          ? node.x + node.width - pad - totalW
          : node.x + pad;
    right = left + totalW;
    top = node.y + pad;
    bottom = top + textHeight;
  } else {
    let lines: string[];
    let maxWidth: number;
    try {
      lines = node.wrap === false ? text.split('\n') : wrapLines(text, node.width, fontSize, node.fontWeight, node.fontFamily);
      maxWidth = lines.reduce((max, line) => Math.max(max, textWidth(line, fontSize, node.fontWeight, node.fontFamily)), 0);
    } catch {
      lines = text.split('\n');
      maxWidth = node.width;
    }
    const textHeight = Math.max(fontSize, lines.length * fontSize * lineHeight);
    // 对齐方式影响水平起点，统一换算回绝对坐标后再比较
    left =
      node.align === 'center'
        ? node.x + node.width / 2 - maxWidth / 2
        : node.align === 'right'
          ? node.x + node.width - maxWidth
          : node.x;
    right = left + maxWidth;
    top = node.y;
    bottom = node.y + textHeight;
  }

  const tol = Math.max(1, page.width * 0.002);
  const outside: string[] = [];  if (left < page.x - tol) outside.push('左');
  if (right > page.x + page.width + tol) outside.push('右');
  if (top < page.y - tol) outside.push('上');
  if (bottom > page.y + page.height + tol) outside.push('下');
  if (outside.length > 0) {
    ctx.issues.push(
      issue(
        'warn',
        'text-outside-artboard',
        `文本「${nodeLabel(node, '文本')}」超出${pageTitle(page, pageIndex)}的${outside.join('/')}边界约 ${Math.round(
          Math.max(0, page.x - left, right - (page.x + page.width), page.y - top, bottom - (page.y + page.height)),
        )} 单位，导出会被裁掉。`,
        node.id,
      ),
    );
  }

  // 文字超出自身文本框高度 → 渲染器不裁剪文本，会直接压到下方元素
  const measured = measureTextBlock(node);
  const boxTol = Math.max(2, fontSize * 0.15);
  if (measured.overflow > boxTol) {
    ctx.issues.push(
      issue(
        'warn',
        'text-box-overflow',
        `文本「${nodeLabel(node, '文本')}」超出文本框高度约 ${Math.round(measured.overflow)} 单位（内容 ${measured.height} / 框高 ${Math.round(
          node.height,
        )}），会压到下方元素。`,
        node.id,
      ),
    );
  }
}

function checkBleed(ctx: CheckContext, page: Page, pageIndex: number): void {
  const bleed = Math.max(0, ctx.doc.canvas.bleed ?? 0);
  if (ctx.opts.withBleed && bleed <= 0) {
    ctx.issues.push(issue('info', 'bleed-zero', '已勾选包含出血，但文档出血值为 0；可在画板属性里设置出血后再导出。'));
    return;
  }
  if (!ctx.opts.withBleed || bleed <= 0) return;

  const visibleNodes = page.nodes.filter((node) => node.visible !== false);
  const content = unionBounds(visibleNodes);
  const bleedRect = {
    x: page.x - bleed,
    y: page.y - bleed,
    width: page.width + bleed * 2,
    height: page.height + bleed * 2,
  };
  const missing: string[] = [];
  if (!content) {
    missing.push('全部方向');
  } else {
    if (content.x > bleedRect.x + 1) missing.push('左');
    if (content.y > bleedRect.y + 1) missing.push('上');
    if (content.x + content.width < bleedRect.x + bleedRect.width - 1) missing.push('右');
    if (content.y + content.height < bleedRect.y + bleedRect.height - 1) missing.push('下');
  }
  if (missing.length > 0) {
    ctx.issues.push(
      issue(
        'warn',
        'bleed-not-covered',
        `${pageTitle(page, pageIndex)}已启用出血（${bleed} 单位），但内容未延伸到出血线：${missing.join(
          '、',
        )}侧会被裁成白边/透明边。请把底图或背景延伸到出血线以外。`,
      ),
    );
  }
}

function checkOutputSize(ctx: CheckContext, pageIndex: number): void {
  if (ctx.opts.format === 'svg') return;
  const size = computeExportSize(ctx.doc, pageIndex, {
    dpi: ctx.opts.dpi,
    scale: ctx.opts.scale,
    withBleed: ctx.opts.withBleed,
    cropMarks: ctx.opts.withBleed,
  });
  const pixels = size.width * size.height;
  if (size.width > RASTER_MAX_SIDE || size.height > RASTER_MAX_SIDE || pixels > RASTER_MAX_PIXELS) {
    ctx.issues.push(
      issue(
        'warn',
        'export-size-clamped',
        `输出像素 ${size.width}×${size.height}（约 ${(pixels / 1_000_000).toFixed(1)} MP）超出浏览器画布上限，导出时会被自动降采样；需要更高精度请降低 DPI 或倍率。`,
      ),
    );
  } else if (pixels > RASTER_WARN_PIXELS) {
    ctx.issues.push(
      issue(
        'warn',
        'export-size-large',
        `输出像素 ${size.width}×${size.height}（约 ${(pixels / 1_000_000).toFixed(
          1,
        )} MP）较大，导出可能较慢并占用较多内存。`,
      ),
    );
  }
}

/** 同类问题最多列 20 条，其余汇总，避免弹窗被刷屏 */
function capIssues(issues: PreflightIssue[]): PreflightIssue[] {
  const byCode = new Map<string, number>();
  const kept: PreflightIssue[] = [];
  const overflow = new Map<string, number>();
  for (const item of issues) {
    const count = byCode.get(item.code) ?? 0;
    byCode.set(item.code, count + 1);
    if (count < 20) kept.push(item);
    else overflow.set(item.code, (overflow.get(item.code) ?? 0) + 1);
  }
  const summaries = [...overflow.entries()].map(([code, count]) =>
    issue('info', `${code}-more`, `同类问题（${code}）另有 ${count} 项未列出。`),
  );
  return [...kept, ...summaries];
}

function sortIssues(issues: PreflightIssue[]): PreflightIssue[] {
  const order: Record<PreflightLevel, number> = { error: 0, warn: 1, info: 2 };
  return [...issues].sort((a, b) => order[a.level] - order[b.level]);
}

/**
 * 真实本机字体验证与缺字探测：
 * - 浏览器环境或注入了 fontAuditProvider 时，查询本机已安装字体清单并通过 /api/fonts/check 检测实际字形覆盖率；
 * - 离线或纯 Node 单测环境下静默回落到常见字体白名单检查，不产生额外错误。
 */
async function checkFontsAndGlyphs(ctx: CheckContext): Promise<void> {
  if (ctx.textNodes.length === 0) return;

  const allowRemote =
    ctx.opts.checkFonts !== false &&
    (Boolean(ctx.opts.fontAuditProvider) || typeof window !== 'undefined');

  const provider: PreflightFontAuditProvider | null = allowRemote
    ? (ctx.opts.fontAuditProvider ?? {
        listFonts,
        checkCoverage: checkFontCoverageViaServer,
      })
    : null;

  let installedFonts: ServerFontListEntry[] | null = null;
  if (provider) {
    try {
      const list = await provider.listFonts();
      if (list.length > 0) installedFonts = list;
    } catch {
      installedFonts = null;
    }
  }

  // 服务端不可用时，回落到原有白名单提示
  if (!installedFonts || !provider) {
    for (const node of ctx.textNodes) {
      const unlisted = firstUnlistedFamily(node.fontFamily);
      if (unlisted) {
        ctx.issues.push(
          issue(
            'warn',
            'font-whitelist',
            `文本「${nodeLabel(node, '文本')}」使用的字体族「${unlisted}」不在常见字体白名单内，导出环境可能回退字体导致跑版。`,
            node.id,
          ),
        );
      }
    }
    return;
  }

  // 逐文本节点做真实匹配与缺字检测（同字体+同字符集由 provider 内部缓存，毫秒级完成）
  const strictGlyphs = Boolean(ctx.opts.outlineText) || ctx.opts.format === 'dxf';
  const tasks = ctx.textNodes.map(async (node) => {
    const concreteFamilies = parseFamilies(node.fontFamily).filter((family) => !GENERIC_FAMILIES.has(family));
    const suggested = suggestFontEntry(installedFonts, node);
    const excludeFile = suggested?.matchedFamily ? suggested.entry.file : undefined;
    const replacements = suggestReplacementFonts(installedFonts, node, excludeFile, 5).map((item) => ({
      name: item.name,
      fontFamily: item.fontFamily,
      format: item.format,
      hasKerning: item.hasKerning,
    }));

    // 1. 声明了具体字体族，但在本机已装字体中未命中任何对应文件
    if (concreteFamilies.length > 0 && (!suggested || !suggested.matchedFamily)) {
      const declared = node.fontFamily.split(',')[0].trim().replace(/^["']|["']$/g, '') || concreteFamilies[0];
      ctx.issues.push(
        issue(
          'warn',
          'font-not-installed',
          `文本「${nodeLabel(node, '文本')}」使用的字体「${declared}」在本机未找到对应字体文件，转曲或跨设备导出可能回退导致跑版。`,
          node.id,
          {
            currentFamily: node.fontFamily,
            suggestedFonts: replacements,
          },
        ),
      );
      return;
    }

    // 2. 已命中本机字体 → 调用 /api/fonts/check 检测文本是否有缺字
    if (!suggested || !node.text.trim()) return;
    const report = await provider.checkCoverage({
      file: suggested.entry.file,
      faceIndex: suggested.entry.faceIndex ?? 0,
      text: node.text,
    });
    if (!report || report.missing.length === 0) return;

    const preview =
      report.missing.slice(0, 8).join('、') +
      (report.missing.length > 8 ? ` 等 ${report.missing.length} 个` : '');
    const fmtTag = report.format ? report.format.toUpperCase() : '';
    ctx.issues.push(
      issue(
        strictGlyphs ? 'error' : 'warn',
        'font-missing-glyphs',
        `文本「${nodeLabel(node, '文本')}」在字体「${report.fontName}${fmtTag ? ` (${fmtTag})` : ''}」中缺少 ${report.missing.length} 个字形（${preview}），${
          strictGlyphs ? '转曲或矢量导出将丢失字符' : '导出可能出现回退混排或豆腐块'
        }。`,
        node.id,
        {
          currentFamily: node.fontFamily,
          matchedFont: report.fontName,
          missingChars: report.missing,
          suggestedFonts: replacements,
        },
      ),
    );
  });

  await Promise.all(tasks);
}

export async function runPreflight(doc: DesignDocument, opts: PreflightOptions): Promise<PreflightResult> {
  const ctx: CheckContext = { doc, opts, issues: [], checked: 0, textNodes: [] };
  const pageIndices = opts.pageIndices.length > 0 ? opts.pageIndices : [0];

  for (const pageIndex of pageIndices) {
    const page = doc.pages[pageIndex];
    if (!page) continue;
    await checkPageImagesAndText(ctx, page, pageIndex);
    checkBleed(ctx, page, pageIndex);
    checkOutputSize(ctx, pageIndex);
  }
  await checkFontsAndGlyphs(ctx);

  ctx.issues.push(
    issue(
      'info',
      'color-mode-rgb',
      '文档为 RGB 色彩空间。本工具不做 CMYK 色彩空间/ICC 转换；若用于胶印，请在排版软件或印厂侧转换并打样。',
    ),
  );

  const deduped: PreflightIssue[] = [];
  const seen = new Set<string>();
  for (const item of ctx.issues) {
    const key = `${item.level}|${item.code}|${item.nodeId ?? ''}|${item.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }

  const issues = sortIssues(capIssues(deduped));
  const counts = {
    error: issues.filter((item) => item.level === 'error').length,
    warn: issues.filter((item) => item.level === 'warn').length,
    info: issues.filter((item) => item.level === 'info').length,
  };
  return { issues, counts, checked: ctx.checked };
}
