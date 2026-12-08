/**
 * 通用真矢量 PDF 导出器（基于 jsPDF + svg2pdf.js）：
 * - 保留矢量路径与物理页面尺寸（mm/pt），并写入标准 TrimBox / BleedBox
 * - 供通用导出管线（exporter.ts）与生产交付管线（production/delivery.ts）共用
 */
import { jsPDF } from 'jspdf';
import { svg2pdf } from 'svg2pdf.js';

export interface VectorPdfOptions {
  svgString: string;
  mmWidth: number;
  mmHeight: number;
  bleedMm?: number;
  /** true 时超过 PDF 1.4 的 200 英寸上限直接抛错（用于严格生产交付） */
  strictSizeLimit?: boolean;
}

export async function buildVectorPdfFromSvg(opts: VectorPdfOptions): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  const warnings: string[] = [];
  const width = Math.max(1, opts.mmWidth);
  const height = Math.max(1, opts.mmHeight);
  const maxMm = (14400 * 25.4) / 72;
  const scale = Math.min(1, maxMm / Math.max(width, height));
  if (scale < 1) {
    if (opts.strictSizeLimit) {
      throw new Error('超过 PDF 单页输出尺寸');
    }
    warnings.push('页面物理尺寸超过 PDF 1.4 200 英寸上限，已按比例限制边界。');
  }

  const w = Math.min(maxMm, width * scale);
  const h = Math.min(maxMm, height * scale);
  const bleed = Math.max(0, opts.bleedMm ?? 0) * scale;
  const pdf = new jsPDF({
    unit: 'mm',
    format: [w, h],
    orientation: w >= h ? 'landscape' : 'portrait',
    putOnlyUsedFonts: true,
  });

  // 写入 TrimBox / BleedBox 印前框
  try {
    const info = (pdf as unknown as { getCurrentPageInfo(): { pageContext: Record<string, unknown> } }).getCurrentPageInfo();
    const box = (insetMm: number) => ({
      bottomLeftX: (insetMm * 72) / 25.4,
      bottomLeftY: (insetMm * 72) / 25.4,
      topRightX: ((w - insetMm) * 72) / 25.4,
      topRightY: ((h - insetMm) * 72) / 25.4,
    });
    info.pageContext.bleedBox = box(0);
    info.pageContext.trimBox = box(bleed);
  } catch {
    /* 忽略低版本兼容问题 */
  }

  const parsed = new DOMParser().parseFromString(opts.svgString, 'image/svg+xml');
  const svgEl = parsed.documentElement;
  if (!svgEl || svgEl.tagName.toLowerCase() !== 'svg') {
    throw new Error('SVG 解析失败，无法生成矢量 PDF');
  }
  svgEl.setAttribute('width', String(w));
  svgEl.setAttribute('height', String(h));

  await svg2pdf(svgEl, pdf, { x: 0, y: 0, width: w, height: h });
  const ab = pdf.output('arraybuffer');
  return { bytes: new Uint8Array(ab), warnings };
}
