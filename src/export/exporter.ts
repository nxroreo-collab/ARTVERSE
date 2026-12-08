/**
 * 导出执行器：把「选项 + 文档」变成任务列表，逐个渲染成文件产物，并按需打包。
 *
 * 这里不碰 React，ExportDialog 只负责调用与展示；测试脚本也可以直接调用本模块。
 */
import type { DesignDocument, Page, SceneNode } from '../shared/design-schema.ts';
import { translateNode, unionBounds, walkNodes } from '../shared/design-schema.ts';
import { pdfFromCanvas } from './pdf.ts';
import type { PdfColorSpace } from './pdf.ts';
import { buildDxfFromDocument, type DxfVersion } from './dxf.ts';
import { documentWithOutlinedText } from '../fonts/outline.ts';
import { canvasToBlob, rasterizeSvg } from './raster.ts';
import { buildExportSvg } from './svg-file.ts';
import type { ExportArtifact, ExportFormat, ExportJob, ExportOptions, PlannedArtifact } from './types.ts';
import {
  bytesToBlob,
  computeExportSize,
  estimateBytes,
  estimateBytesRange,
  extensionFor,
  mimeFor,
  pageTitle,
  sanitizeFileName,
  unitToMm,
} from './types.ts';
import { zipArtifacts } from './zip.ts';

/* ------------------------------------------------------------------ 任务收集 */

export interface JobDesign {
  id: string;
  name: string;
  doc: DesignDocument;
}

export interface CollectJobsArgs {
  doc: DesignDocument;
  designName: string;
  options: ExportOptions;
  selectedNodes?: SceneNode[];
  batchDesigns?: JobDesign[];
  /** true 时只导出 batchDesigns 里的设计稿（当前设计不参与） */
  batchEnabled?: boolean;
}

function clampPageIndex(doc: DesignDocument, index: number): number {
  if (doc.pages.length === 0) return 0;
  return Math.min(Math.max(0, Math.floor(index)), doc.pages.length - 1);
}

function translateAll(nodes: SceneNode[], dx: number, dy: number): SceneNode[] {
  return nodes.map((node) => translateNode(node, dx, dy));
}

/**
 * 仅选中对象导出：构造只含选中节点的临时文档。
 * 画板尺寸 = 选中内容包围盒向外取整；选中节点整体平移到 (0,0) 附近。
 */
export function buildSelectionDocument(
  doc: DesignDocument,
  sourcePageIndex: number,
  nodes: SceneNode[],
  transparent: boolean,
): DesignDocument {
  const bounds = unionBounds(nodes);
  const sourcePage: Page = doc.pages[clampPageIndex(doc, sourcePageIndex)] ?? doc.pages[0];
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) {
    throw new Error('选中内容为空，无法导出选区');
  }
  // 向外取整：左/上取整到更小的整数，宽高覆盖到整数边界
  const left = Math.floor(bounds.x);
  const top = Math.floor(bounds.y);
  const right = Math.ceil(bounds.x + bounds.width);
  const bottom = Math.ceil(bounds.y + bounds.height);
  const width = Math.max(1, right - left);
  const height = Math.max(1, bottom - top);
  const background = transparent ? ({ kind: 'none' } as const) : sourcePage.background;
  const page: Page = {
    id: `${sourcePage.id}_selection`,
    name: '选中内容',
    x: 0,
    y: 0,
    width,
    height,
    background: background as Page['background'],
    nodes: translateAll(nodes, -left, -top),
  };
  return { ...doc, pages: [page] };
}

/** 收集本次导出要生成的所有文件（一个文件 = 队列里的一个任务） */
export function collectExportJobs(args: CollectJobsArgs): ExportJob[] {
  const { doc, designName, options, selectedNodes, batchDesigns, batchEnabled } = args;
  const batchMode = Boolean(batchEnabled && batchDesigns && batchDesigns.length > 0);
  const designs: JobDesign[] = batchMode
    ? (batchDesigns as JobDesign[])
    : [{ id: '__current__', name: designName, doc }];
  const selectionAvailable = !batchMode && options.range === 'selection' && Boolean(selectedNodes && selectedNodes.length > 0);
  const effectiveRange = options.range === 'selection' && !selectionAvailable ? 'page' : options.range;

  const jobs: ExportJob[] = [];
  const usedIds = new Set<string>();

  const pushJob = (design: JobDesign, designIndex: number, pageIndex: number, range: ExportJob['range']): void => {
    const page = design.doc.pages[clampPageIndex(design.doc, pageIndex)] ?? design.doc.pages[0];
    const pageName = range === 'selection' ? '选中内容' : pageTitle(page, clampPageIndex(design.doc, pageIndex));
    const baseName = sanitizeFileName(`${design.name}-${pageName}`, design.name || 'export');
    let id = `${design.id || `design${designIndex}`}__${range}__${pageIndex}`;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${design.id || `design${designIndex}`}__${range}__${pageIndex}__${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);
    jobs.push({
      id,
      label: `${design.name || `设计稿 ${designIndex + 1}`} · ${pageName}`,
      baseName,
      doc: design.doc,
      pageIndex: clampPageIndex(design.doc, pageIndex),
      selectionNodes: range === 'selection' ? selectedNodes : undefined,
      designName: design.name || `设计稿 ${designIndex + 1}`,
      pageName,
      range,
    });
  };

  designs.forEach((design, designIndex) => {
    if (effectiveRange === 'selection' && selectionAvailable) {
      pushJob(design, designIndex, clampPageIndex(design.doc, options.pageIndex), 'selection');
      return;
    }
    if (effectiveRange === 'all') {
      design.doc.pages.forEach((_, pageIndex) => pushJob(design, designIndex, pageIndex, 'all'));
      return;
    }
    pushJob(design, designIndex, clampPageIndex(design.doc, options.pageIndex), 'page');
  });

  return jobs;
}

/* ------------------------------------------------------------------ 文件预估 */

function countNodesOnPage(doc: DesignDocument, pageIndex: number): number {
  const page = doc.pages[clampPageIndex(doc, pageIndex)];
  if (!page) return 0;
  let total = 0;
  walkNodes(page.nodes, () => {
    total += 1;
  });
  return total;
}

/** 给 UI 展示「将输出哪些文件、多大」，不真正渲染 */
export function describeJobs(jobs: ExportJob[], options: ExportOptions): PlannedArtifact[] {
  return jobs.map((job) => {
    let doc = job.doc;
    let pageIndex = clampPageIndex(job.doc, job.pageIndex);
    if (job.range === 'selection' && job.selectionNodes?.length) {
      doc = buildSelectionDocument(job.doc, pageIndex, job.selectionNodes, options.transparent);
      pageIndex = 0;
    }
    const size = computeExportSize(doc, pageIndex, {
      dpi: options.dpi,
      scale: options.scale,
      withBleed: options.withBleed || options.cropMarks,
      cropMarks: options.cropMarks,
    });
    const filename = `${job.baseName}.${extensionFor(options.format)}`;
    return {
      filename,
      label: job.label,
      width: size.width,
      height: size.height,
      estimatedBytes: estimateBytes(options.format, size.width, size.height, countNodesOnPage(doc, pageIndex)),
      estimatedMin: estimateBytesRange(options.format, size.width, size.height, countNodesOnPage(doc, pageIndex)).min,
      estimatedMax: estimateBytesRange(options.format, size.width, size.height, countNodesOnPage(doc, pageIndex)).max,
    };
  });
}

/* ------------------------------------------------------------------ 渲染单个任务 */

export function effectiveDocForJob(job: ExportJob, options: ExportOptions): { doc: DesignDocument; pageIndex: number } {
  if (job.range === 'selection' && job.selectionNodes && job.selectionNodes.length > 0) {
    return { doc: buildSelectionDocument(job.doc, job.pageIndex, job.selectionNodes, options.transparent), pageIndex: 0 };
  }
  return { doc: job.doc, pageIndex: clampPageIndex(job.doc, job.pageIndex) };
}

export type ProgressReporter = (progress: number) => void;

/** renderExportJob 的附加选项（不影响既有调用方） */
export interface RenderExportExtras {
  /** 仅 PDF 有效：'rgb'（默认，历史行为）或 'cmyk'（无 ICC 的 DeviceCMYK） */
  colorSpace?: PdfColorSpace;
  /** 仅 PDF 有效：true 时使用 svg2pdf 导出真矢量 PDF，保留缩放路径与 TrimBox/BleedBox */
  vectorPdf?: boolean;
  /** 仅 DXF 有效：true 时仅输出刀版/专色层 */
  dxfCutOnly?: boolean;
  /** 仅 DXF 有效：R12（AC1009 兼容模式，默认）或 R2000（AC1015 轻量 LWPOLYLINE + ELLIPSE） */
  dxfVersion?: DxfVersion;
  /** 仅 DXF 有效：是否在 ARTBOARD 辅助层附加画板外框 */
  dxfIncludeArtboard?: boolean;
  /** 矢量 PDF / DXF 导出前自动在内存副本上执行文字转曲（不修改原稿），默认 true */
  autoOutlineText?: boolean;
}

function pageHasText(doc: DesignDocument, pageIndex: number): boolean {
  const page = doc.pages[clampPageIndex(doc, pageIndex)];
  if (!page) return false;
  let found = false;
  walkNodes(page.nodes, (n) => {
    if (n.type === 'text' && n.visible !== false && n.text.trim()) found = true;
  });
  return found;
}

async function maybeAutoOutlineForVectorExport(
  doc: DesignDocument,
  pageIndex: number,
  enabled: boolean,
): Promise<{ doc: DesignDocument; warnings: string[] }> {
  if (!enabled || !pageHasText(doc, pageIndex)) return { doc, warnings: [] };
  try {
    const singlePageDoc: DesignDocument = { ...doc, pages: [doc.pages[clampPageIndex(doc, pageIndex)]] };
    const res = await documentWithOutlinedText(singlePageDoc);
    const warnings: string[] = [];
    if (res.skipped > 0) {
      warnings.push(`有 ${res.skipped} 处文字未能自动转曲，已保留原始文字节点。`);
    }
    if (res.outlined > 0) {
      const nextPages = doc.pages.map((p, idx) => (idx === clampPageIndex(doc, pageIndex) ? res.doc.pages[0] : p));
      return { doc: { ...doc, pages: nextPages }, warnings };
    }
    return { doc, warnings };
  } catch (err) {
    return {
      doc,
      warnings: [`自动文字转曲未执行（${err instanceof Error ? err.message : '字体服务不可用'}），将保留原始节点。`],
    };
  }
}

export async function renderExportJob(
  job: ExportJob,
  options: ExportOptions,
  reportProgress: ProgressReporter = () => {},
  extras: RenderExportExtras = {},
): Promise<ExportArtifact> {
  const effective = effectiveDocForJob(job, options);
  const pageIndex = effective.pageIndex;
  const format: ExportFormat = options.format;
  const shouldAutoOutline =
    extras.autoOutlineText !== false &&
    (format === 'dxf' || (format === 'pdf' && Boolean(extras.vectorPdf)));

  const outlined = await maybeAutoOutlineForVectorExport(effective.doc, pageIndex, shouldAutoOutline);
  const doc = outlined.doc;
  const filename = `${job.baseName}.${extensionFor(format)}`;

  if (format === 'dxf') {
    reportProgress(0.2);
    const size = computeExportSize(doc, pageIndex, {
      dpi: options.dpi,
      scale: options.scale,
      withBleed: options.withBleed || options.cropMarks,
      cropMarks: options.cropMarks,
    });
    const dxfOut = buildDxfFromDocument(doc, {
      pageIndex,
      version: extras.dxfVersion,
      cutOnly: extras.dxfCutOnly,
      includeArtboardFrame: extras.dxfIncludeArtboard,
    });
    const warnings = [...outlined.warnings, ...dxfOut.warnings];
    const blob = new Blob([dxfOut.dxf], { type: mimeFor(format) });
    reportProgress(1);
    return { filename, mime: mimeFor(format), blob, bytes: blob.size, width: size.width, height: size.height, warnings };
  }

  const transparentForSvg = options.transparent && (format === 'png' || format === 'svg');

  reportProgress(0.02);
  const svgResult = await buildExportSvg(doc, {
    pageIndex,
    dpi: options.dpi,
    scale: options.scale,
    withBleed: options.withBleed,
    cropMarks: options.cropMarks,
    transparent: transparentForSvg,
  });
  reportProgress(0.3);

  const warnings = [...outlined.warnings, ...svgResult.warnings];

  if (format === 'svg') {
    const blob = new Blob([svgResult.svg], { type: mimeFor(format) });
    reportProgress(1);
    return { filename, mime: mimeFor(format), blob, bytes: blob.size, width: svgResult.width, height: svgResult.height, warnings };
  }

  if (format === 'png' || format === 'jpg') {
    const raster = await rasterizeSvg(svgResult.svg, svgResult.width, svgResult.height, {
      background: format === 'jpg' ? '#ffffff' : transparentForSvg ? null : '#ffffff',
    });
    warnings.push(...raster.warnings);
    reportProgress(0.6);
    const blob = await canvasToBlob(raster.canvas, mimeFor(format), format === 'jpg' ? 0.92 : undefined);
    reportProgress(1);
    return { filename, mime: mimeFor(format), blob, bytes: blob.size, width: raster.width, height: raster.height, warnings };
  }

  const size = computeExportSize(doc, pageIndex, {
    dpi: options.dpi,
    scale: options.scale,
    withBleed: options.withBleed || options.cropMarks,
    cropMarks: options.cropMarks,
  });

  // PDF 真矢量模式（保留矢量路径与印前框；按需动态加载 jsPDF + svg2pdf）
  if (extras.vectorPdf) {
    reportProgress(0.55);
    const bleedMm = size.withBleed ? unitToMm(size.bleed, size.unit) : 0;
    const { buildVectorPdfFromSvg } = await import('./vector-pdf.ts');
    const vec = await buildVectorPdfFromSvg({
      svgString: svgResult.svg,
      mmWidth: size.mmWidth,
      mmHeight: size.mmHeight,
      bleedMm,
    });
    warnings.push(...vec.warnings);
    reportProgress(0.95);
    const blob = bytesToBlob(vec.bytes, mimeFor(format));
    reportProgress(1);
    return { filename, mime: mimeFor(format), blob, bytes: blob.size, width: size.width, height: size.height, warnings };
  }

  // PDF：图像型，整页栅格化后按物理尺寸（pt）嵌入
  const raster = await rasterizeSvg(svgResult.svg, svgResult.width, svgResult.height, { background: '#ffffff' });
  warnings.push(...raster.warnings);
  reportProgress(0.6);
  const pdf = await pdfFromCanvas(raster.canvas, size.widthPt, size.heightPt, { colorSpace: extras.colorSpace });
  warnings.push(...pdf.warnings);
  reportProgress(0.95);
  const blob = bytesToBlob(pdf.bytes, mimeFor(format));
  reportProgress(1);
  return { filename, mime: mimeFor(format), blob, bytes: blob.size, width: raster.width, height: raster.height, warnings };
}

/* ------------------------------------------------------------------ 打包与下载 */

/** 单文件直接返回；多文件打 ZIP（STORE） */
export async function packageArtifacts(artifacts: ExportArtifact[], zipBaseName: string): Promise<ExportArtifact | null> {
  if (artifacts.length === 0) return null;
  if (artifacts.length === 1) return artifacts[0];
  const { bytes } = await zipArtifacts(artifacts);
  const filename = `${sanitizeFileName(zipBaseName, '导出')}.zip`;
  const blob = bytesToBlob(bytes, 'application/zip');
  return {
    filename,
    mime: 'application/zip',
    blob,
    bytes: blob.size,
    warnings: ([] as string[]).concat(...artifacts.map((artifact) => artifact.warnings ?? [])),
  };
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = sanitizeFileName(filename, 'export');
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

export function downloadArtifact(artifact: ExportArtifact): void {
  downloadBlob(artifact.blob, artifact.filename);
}
