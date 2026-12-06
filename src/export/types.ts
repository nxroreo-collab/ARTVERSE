/**
 * 导出管线共享类型与纯函数工具。
 *
 * 设计原则：本文件不依赖浏览器 API，便于在 Node（类型检查/单元测试）与浏览器中共用；
 * 真正需要 canvas / Image 的逻辑放在 raster.ts / pdf.ts。
 */
import type { DesignDocument, Page, Unit } from '../shared/design-schema.ts';
import { unitToPxAtDpi } from '../shared/design-schema.ts';

/* ------------------------------------------------------------------ 格式与范围 */

export type ExportFormat = 'svg' | 'png' | 'jpg' | 'pdf' | 'dxf';

/** 当前画板 / 全部画板 / 仅选中对象 */
export type ExportRange = 'page' | 'all' | 'selection';

export interface ExportOptions {
  format: ExportFormat;
  range: ExportRange;
  /** 「当前画板」对应的画板下标（0 起） */
  pageIndex: number;
  /** 倍率 1x / 2x / 3x（在 DPI 换算出的像素基础上再乘） */
  scale: number;
  /** 输出 DPI（物理尺寸换算用），72–600 */
  dpi: number;
  /** 包含出血 */
  withBleed: boolean;
  /** 绘制裁切线（隐含包含出血区） */
  cropMarks: boolean;
  /** 透明背景（仅 PNG / SVG 有效；JPG / PDF 自动铺白底） */
  transparent: boolean;
}

export const DPI_MIN = 72;
export const DPI_MAX = 600;
export const SCALE_OPTIONS = [1, 2, 3] as const;

/** 浏览器 canvas 的安全上限，超过后自动降采样并在报告里提示 */
export const RASTER_MAX_PIXELS = 48_000_000;
export const RASTER_MAX_SIDE = 20_000;
/** 超过该像素量时印前检查给出「体积/耗时」提醒 */
export const RASTER_WARN_PIXELS = 40_000_000;

export interface FormatMeta {
  label: string;
  shortLabel: string;
  ext: string;
  mime: string;
  vector: boolean;
  hint: string;
}

export const FORMAT_META: Record<ExportFormat, FormatMeta> = {
  svg: {
    label: 'SVG 矢量',
    shortLabel: 'SVG',
    ext: 'svg',
    mime: 'image/svg+xml',
    vector: true,
    hint: '矢量源文件，可在其他设计软件里继续编辑；文字依赖打开环境的字体。',
  },
  png: {
    label: 'PNG 位图',
    shortLabel: 'PNG',
    ext: 'png',
    mime: 'image/png',
    vector: false,
    hint: '无损位图，支持透明背景；适合作品交付、电商主图、线上投放。',
  },
  jpg: {
    label: 'JPG 位图',
    shortLabel: 'JPG',
    ext: 'jpg',
    mime: 'image/jpeg',
    vector: false,
    hint: '有损压缩，体积更小；JPG 不支持透明，透明区域会填充为白色。',
  },
  pdf: {
    label: 'PDF 印刷',
    shortLabel: 'PDF',
    ext: 'pdf',
    mime: 'application/pdf',
    vector: false,
    hint: '支持「真矢量 PDF」（可缩放印刷路径）或「高分位图 PDF」（支持 DeviceCMYK 与复杂滤镜）。',
  },
  dxf: {
    label: 'DXF 切割/雕刻',
    shortLabel: 'DXF',
    ext: 'dxf',
    mime: 'application/dxf',
    vector: true,
    hint: '工业 CAD R12 矢量轮廓（单位 mm），自动分离 CUTCONTOUR 刀版层与 ARTWORK 图层，直连刻字机与激光切割机。',
  },
};

export function formatMeta(format: ExportFormat): FormatMeta {
  return FORMAT_META[format] ?? FORMAT_META.png;
}

export function extensionFor(format: ExportFormat): string {
  return formatMeta(format).ext;
}

export function mimeFor(format: ExportFormat): string {
  return formatMeta(format).mime;
}

export function clampDpi(value: number): number {
  if (!Number.isFinite(value)) return 300;
  return Math.min(DPI_MAX, Math.max(DPI_MIN, Math.round(value)));
}

export function clampScale(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(4, Math.max(0.25, value));
}

/* ------------------------------------------------------------------ 尺寸计算 */

export interface ExportSize {
  unit: Unit;
  /** 成品画板尺寸（文档单位） */
  pageWidth: number;
  pageHeight: number;
  /** 出血值（文档单位） */
  bleed: number;
  /** 是否把出血算进输出 */
  withBleed: boolean;
  /** 每个文档单位对应的输出像素（= unitToPxAtDpi(unit, dpi) * 倍率） */
  pxPerUnit: number;
  /** 含出血的输出像素 */
  width: number;
  height: number;
  /** 不含出血的成品像素 */
  innerWidth: number;
  innerHeight: number;
  /** 含出血的物理尺寸（mm） */
  mmWidth: number;
  mmHeight: number;
  /** PDF 页面尺寸（pt）；mm → pt = mm * 72 / 25.4，px → pt = px * 72 / 96 */
  widthPt: number;
  heightPt: number;
}

export function unitToMm(value: number, unit: Unit): number {
  switch (unit) {
    case 'mm':
      return value;
    case 'cm':
      return value * 10;
    case 'm':
      return value * 1000;
    case 'px':
      return (value / 96) * 25.4;
  }
}

export function unitToPt(value: number, unit: Unit): number {
  return (unitToMm(value, unit) / 25.4) * 72;
}

export function computeExportSize(
  doc: DesignDocument,
  pageIndex: number,
  opts: Pick<ExportOptions, 'dpi' | 'scale' | 'withBleed' | 'cropMarks'>,
): ExportSize {
  const page = doc.pages[pageIndex] ?? doc.pages[0];
  const unit = doc.canvas.unit;
  const bleedUnits = opts.withBleed || opts.cropMarks ? Math.max(0, doc.canvas.bleed ?? 0) : 0;
  const pxPerUnit = unitToPxAtDpi(unit, clampDpi(opts.dpi)) * clampScale(opts.scale);
  const outerW = page.width + bleedUnits * 2;
  const outerH = page.height + bleedUnits * 2;
  return {
    unit,
    pageWidth: page.width,
    pageHeight: page.height,
    bleed: bleedUnits,
    withBleed: bleedUnits > 0,
    pxPerUnit,
    width: Math.max(1, Math.round(outerW * pxPerUnit)),
    height: Math.max(1, Math.round(outerH * pxPerUnit)),
    innerWidth: Math.max(1, Math.round(page.width * pxPerUnit)),
    innerHeight: Math.max(1, Math.round(page.height * pxPerUnit)),
    mmWidth: unitToMm(outerW, unit),
    mmHeight: unitToMm(outerH, unit),
    widthPt: unitToPt(outerW, unit),
    heightPt: unitToPt(outerH, unit),
  };
}

/** 粗略文件体积预估（只用于 UI 提示，格式不同系数差异很大） */
/**
 * 体积预估区间。
 * 单点估算不可靠：同一张稿，10938×3750 实测 0.276 B/px，3500×1200 实测 0.432 B/px
 * （小图冗余少、大图冗余多）。所以对外给区间，不给假精度的单值。
 */
export function estimateBytesRange(format: ExportFormat, width: number, height: number, nodeCount = 0): { min: number; max: number } {
  const px = Math.max(1, width) * Math.max(1, height);
  switch (format) {
    case 'png':
      return { min: Math.round(px * 0.18 + 4096), max: Math.round(px * 0.55 + 4096) };
    case 'jpg':
      return { min: Math.round(px * 0.03 + 4096), max: Math.round(px * 0.2 + 4096) };
    case 'pdf':
      return { min: Math.round(px * 0.25 + 8192), max: Math.round(px * 0.65 + 8192) };
    case 'svg': {
      const base = 2048 + nodeCount * 220;
      return { min: Math.round(base * 0.7), max: Math.round(base * 1.6) };
    }
    case 'dxf': {
      const base = 1536 + nodeCount * 360;
      return { min: Math.round(base * 0.7), max: Math.round(base * 1.5) };
    }
    default:
      return { min: Math.round(px * 0.5), max: Math.round(px) };
  }
}

export function estimateBytes(format: ExportFormat, width: number, height: number, nodeCount = 0): number {
  const px = Math.max(1, width) * Math.max(1, height);
  switch (format) {
    case 'png':
      // 实测校准：3500×1200 设计稿导出 10938×3750 实得 11.1MB（≈0.27 B/px），
      // 大色块+渐变的稿子压缩率明显好于照片，取 0.27 而非 0.35。
      return Math.round(px * 0.27 + 4096);
    case 'jpg':
      return Math.round(px * 0.09 + 4096);
    case 'pdf':
      // 无损 RGB + Flate，通常略高于 PNG
      return Math.round(px * 0.34 + 8192);
    case 'svg':
      return Math.round(2048 + nodeCount * 220);
    default:
      return Math.round(px);
  }
}

/* ------------------------------------------------------------------ 文件与命名 */

const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Windows/macOS 通用安全文件名；保留中文 */
export function sanitizeFileName(input: string, fallback = 'export'): string {
  let out = (input ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '');
  out = out.slice(0, 120);
  if (!out) out = fallback;
  if (RESERVED_NAMES.test(out)) out = `${out}_`;
  return out;
}

/** 去掉扩展名（用于拼导出文件名） */
export function stripExtension(filename: string): string {
  return filename.replace(/\.[a-z0-9]{2,5}$/i, '');
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/* ------------------------------------------------------------------ 二进制小工具 */

/**
 * 把 Uint8Array 复制成独立的 ArrayBuffer。
 * TS 5.7+ 的 lib 把 Uint8Array 的 buffer 泛化为 ArrayBufferLike，直接塞给 Blob 会报类型错；
 * 统一走这里拿到确定的 ArrayBuffer，避免到处 as 断言。
 */
export function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

export function bytesToBlob(bytes: Uint8Array, mime: string): Blob {
  return new Blob([bytesToArrayBuffer(bytes)], { type: mime });
}

/* ------------------------------------------------------------------ 预设 */

export interface ExportPreset {
  id: string;
  name: string;
  options: ExportOptions;
  createdAt: string;
}

/* ------------------------------------------------------------------ 产物 */

export interface ExportArtifact {
  /** 带扩展名的导出文件名 */
  filename: string;
  mime: string;
  blob: Blob;
  bytes: number;
  /** 输出像素（含出血） */
  width?: number;
  height?: number;
  /** 导出过程中的非致命提示（素材内联失败、尺寸被限制等） */
  warnings?: string[];
}

/** 单次导出任务计划（UI 队列的粒度就是它） */
export interface ExportJob {
  id: string;
  /** 队列里展示的名称，如「海报 · 画板 1」 */
  label: string;
  /** 文件名主干（不含扩展名） */
  baseName: string;
  /** 数据来源文档（选中导出时是临时文档） */
  doc: DesignDocument;
  /** 画板下标 */
  pageIndex: number;
  /** 仅选中导出时携带 */
  selectionNodes?: import('../shared/design-schema.ts').SceneNode[];
  designName: string;
  pageName: string;
  /** 该任务对应的范围（用于命名/提示） */
  range: ExportRange;
}

/** 供 UI 展示「输出哪些文件」的轻量描述 */
export interface PlannedArtifact {
  filename: string;
  label: string;
  width: number;
  height: number;
  estimatedBytes: number;
  /** 预估区间（体积受内容复杂度影响，UI 用区间展示而不是假精度的单值） */
  estimatedMin: number;
  estimatedMax: number;
}

export function pageTitle(page: Page | undefined, index: number): string {
  return page?.name?.trim() || `画板 ${index + 1}`;
}
