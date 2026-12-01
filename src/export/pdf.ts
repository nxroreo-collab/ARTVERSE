/**
 * 最小 PDF 1.4 写入器（无第三方依赖）。
 *
 * 实现范围：单页/多页、每页嵌入一张高分辨率位图（资源 XObject）、物理页面尺寸（MediaBox，单位 pt）。
 * 色彩空间：8bit DeviceRGB（默认）或 8bit DeviceCMYK（朴素转换，无 ICC）。
 * 不做：矢量文字、字体嵌入、ICC 色彩配置、专色/Separation、透明通道（图像统一按白底处理）、压缩对象的交叉引用流。
 *
 * 文件结构：
 *   %PDF-1.4
 *   1 0 obj  Catalog
 *   2 0 obj  Pages
 *   每页 3 个对象：Page / Contents 流 / Image XObject（FlateDecode 或裸 RGB/CMYK）
 *   xref 表 + trailer + startxref + %%EOF
 *
 * 约束/边界：
 * - 图像数据为 8bit；FlateDecode 用浏览器内置 CompressionStream('deflate')（zlib 包装，PDF 可识别）。
 *   若运行环境没有 CompressionStream，退化为不压缩（文件会明显变大，但 PDF 仍合法）。
 * - CMYK 为 Adobe 遗留的「8 位 DeviceCMYK 反相存储」约定：写入的 C/M/Y/K 字节是反相的，
 *   因此图像字典必须带 /Decode [1 0 1 0 1 0 1 0]，否则阅读器会按正向解释导致颜色反相（全黑/负片）。
 *   这是无色彩管理的 DeviceCMYK，不嵌入 ICC，灰度/色彩表现由印刷厂的设备决定。
 * - 单文件大于 4GB、页数极多等场景不做 ZIP64/增量更新支持。
 */
import { canvasToRgbBytes } from './raster.ts';
import { bytesToArrayBuffer } from './types.ts';

const textEncoder = new TextEncoder();

/** PDF 内嵌位图的输出色彩空间：RGB（默认，历史行为）或 CMYK（印刷，无 ICC） */
export type PdfColorSpace = 'rgb' | 'cmyk';

/** DeviceCMYK 8 位数据的 Adobe 反相存储约定：必须配对 Decode，否则颜色整体反相 */
const CMYK_DECODE = ' /Decode [1 0 1 0 1 0 1 0]';

export interface PdfImageStream {
  width: number;
  height: number;
  data: Uint8Array;
  /** null = 未压缩的裸像素数据（RGB 3 字节/像素，CMYK 4 字节/像素） */
  filter: 'FlateDecode' | 'DCTDecode' | null;
  colorSpace: 'DeviceRGB' | 'DeviceGray' | 'DeviceCMYK';
}

export interface PdfPageImage {
  widthPt: number;
  heightPt: number;
  image: PdfImageStream;
}

/** zlib deflate（CompressionStream('deflate') 输出的就是 zlib 包装）；不可用时返回 null */
export async function deflateBytes(input: Uint8Array): Promise<Uint8Array | null> {
  const withCompression = globalThis as typeof globalThis & { CompressionStream?: typeof CompressionStream };
  if (typeof withCompression.CompressionStream !== 'function') return null;
  try {
    const stream = new Blob([bytesToArrayBuffer(input)]).stream().pipeThrough(new CompressionStream('deflate'));
    const buffer = await new Response(stream).arrayBuffer();
    return new Uint8Array(buffer);
  } catch {
    return null;
  }
}

function fmt(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 10000) / 10000;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function asciiBytes(value: string): Uint8Array {
  return textEncoder.encode(value);
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return Math.round(value);
}

/**
 * RGB → CMYK 朴素转换（无 ICC / 无黑版生成曲线）：
 *   K = 1 - max(r,g,b)；C = (1 - r - K) / (1 - K)，M/Y 同理；输出 0–255 整数，顺序 C M Y K。
 * 纯黑（K = 1）时 C = M = Y = 0，单独处理避免除零。
 * 注意：这是「无色彩管理」的数学换算，和印厂 ICC 流程的显色不一致是正常的。
 */
export function rgbToCmykBytes(rgb: Uint8Array): Uint8Array {
  const pixels = Math.floor(rgb.length / 3);
  const cmyk = new Uint8Array(pixels * 4);
  for (let i = 0, src = 0, dst = 0; i < pixels; i++, src += 3, dst += 4) {
    const r = rgb[src] / 255;
    const g = rgb[src + 1] / 255;
    const b = rgb[src + 2] / 255;
    const k = 1 - Math.max(r, g, b);
    if (k >= 1) {
      // 纯黑：K 满版，C/M/Y = 0
      cmyk[dst + 3] = 255;
      continue;
    }
    const inv = 1 - k;
    cmyk[dst] = clampByte(((1 - r - k) / inv) * 255);
    cmyk[dst + 1] = clampByte(((1 - g - k) / inv) * 255);
    cmyk[dst + 2] = clampByte(((1 - b - k) / inv) * 255);
    cmyk[dst + 3] = clampByte(k * 255);
  }
  return cmyk;
}

/**
 * 把朴素 CMYK 字节（0 = 无油墨）转成 PDF 图像流里实际存储的「Adobe 反相」字节（255 - 值），
 * 与图像字典的 /Decode [1 0 1 0 1 0 1 0] 配对后，阅读器解出的就是正常 CMYK 值。
 * 两者必须成对出现：少了 Decode 会把反相数据当正向数据解释，整幅图变负片/全黑。
 */
export function cmykToPdfStreamBytes(cmyk: Uint8Array): Uint8Array {
  const out = new Uint8Array(cmyk.length);
  for (let i = 0; i < cmyk.length; i++) out[i] = 255 - cmyk[i];
  return out;
}

/** 纯字节级 PDF 组装：不依赖任何浏览器 API，可在 Node 里单独测试 */
export function buildPdf(pages: PdfPageImage[]): Uint8Array {
  if (pages.length === 0) throw new Error('PDF 至少需要一个页面');

  const chunks: Uint8Array[] = [];
  let total = 0;
  const push = (chunk: Uint8Array | string): void => {
    const bytes = typeof chunk === 'string' ? asciiBytes(chunk) : chunk;
    chunks.push(bytes);
    total += bytes.length;
  };

  /** 对象号 → 文件内字节偏移 */
  const offsets: number[] = [];

  const beginObject = (num: number): void => {
    offsets[num] = total;
    push(`${num} 0 obj\n`);
  };
  const endObject = (): void => {
    push('\nendobj\n');
  };

  // 二进制注释行让阅读器/工具识别为二进制文件
  push(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a])); // %PDF-1.4\n
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // %âãÏÓ\n

  // 1: Catalog
  beginObject(1);
  push('<< /Type /Catalog /Pages 2 0 R >>');
  endObject();

  // 2: Pages
  const pageObjectNumbers = pages.map((_, index) => 3 + index * 3);
  beginObject(2);
  push(`<< /Type /Pages /Kids [${pageObjectNumbers.map((n) => `${n} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  endObject();

  pages.forEach((page, index) => {
    const pageNum = 3 + index * 3;
    const contentNum = pageNum + 1;
    const imageNum = pageNum + 2;

    const widthPt = Math.max(1, page.widthPt);
    const heightPt = Math.max(1, page.heightPt);

    // Page
    beginObject(pageNum);
    push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(widthPt)} ${fmt(heightPt)}] ` +
        `/Resources << /XObject << /Im0 ${imageNum} 0 R >> /ProcSet [/PDF /ImageC] >> ` +
        `/Contents ${contentNum} 0 R >>`,
    );
    endObject();

    // Contents：把 1×1 的图像空间拉伸到整页
    const content = `q\n${fmt(widthPt)} 0 0 ${fmt(heightPt)} 0 0 cm\n/Im0 Do\nQ\n`;
    const contentBytes = asciiBytes(content);
    beginObject(contentNum);
    push(`<< /Length ${contentBytes.length} >>\nstream\n`);
    push(contentBytes);
    push('\nendstream');
    endObject();

    // Image XObject：CMYK 必须带 /Decode（8 位 DeviceCMYK 数据是 Adobe 反相存储的）
    const image = page.image;
    const filterPart = image.filter ? ` /Filter /${image.filter}` : '';
    const decodePart = image.colorSpace === 'DeviceCMYK' ? CMYK_DECODE : '';
    beginObject(imageNum);
    push(
      `<< /Type /XObject /Subtype /Image /Width ${Math.max(1, Math.round(image.width))} /Height ${Math.max(
        1,
        Math.round(image.height),
      )} /ColorSpace /${image.colorSpace} /BitsPerComponent 8${decodePart}${filterPart} /Length ${image.data.length} >>\nstream\n`,
    );
    push(image.data);
    push('\nendstream');
    endObject();
  });

  const objectCount = 3 + pages.length * 3; // 1,2 + 每页 3 个
  const xrefOffset = total;

  push(`xref\n0 ${objectCount}\n`);
  push('0000000000 65535 f\r\n');
  for (let num = 1; num < objectCount; num++) {
    push(`${String(offsets[num] ?? 0).padStart(10, '0')} 00000 n\r\n`);
  }
  push(`trailer\n<< /Size ${objectCount} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}

export interface PdfBuildResult {
  bytes: Uint8Array;
  warnings: string[];
}

/** pdfFromCanvas / pdfFromCanvases 的构建选项 */
export interface PdfColorOptions {
  /** 内嵌位图色彩空间；默认 'rgb'（与历史输出完全一致），'cmyk' 为无 ICC 的 DeviceCMYK */
  colorSpace?: PdfColorSpace;
}

/** 画布像素 → 内嵌图像数据（RGB 3 字节/像素，CMYK 4 字节/像素，CMYK 按 Adobe 反相约定存储） */
function canvasImageData(
  canvas: HTMLCanvasElement,
  colorSpace: PdfColorSpace,
): { data: Uint8Array; pdfColorSpace: 'DeviceRGB' | 'DeviceCMYK' } {
  const rgb = canvasToRgbBytes(canvas);
  if (colorSpace === 'cmyk') {
    return { data: cmykToPdfStreamBytes(rgbToCmykBytes(rgb)), pdfColorSpace: 'DeviceCMYK' };
  }
  return { data: rgb, pdfColorSpace: 'DeviceRGB' };
}

/** 把已绘制好的画布（应为不透明，通常已铺白底）编成单页 PDF */
export async function pdfFromCanvas(
  canvas: HTMLCanvasElement,
  widthPt: number,
  heightPt: number,
  opts: PdfColorOptions = {},
): Promise<PdfBuildResult> {
  const colorSpace = opts.colorSpace ?? 'rgb';
  const { data, pdfColorSpace } = canvasImageData(canvas, colorSpace);
  const compressed = await deflateBytes(data);
  const warnings: string[] = [];
  if (!compressed) {
    warnings.push('当前环境不支持 CompressionStream，PDF 内嵌图像未压缩，文件会明显变大。');
  }
  if (colorSpace === 'cmyk') {
    warnings.push('PDF 内嵌图像为 DeviceCMYK 直接输出（未嵌入 ICC 色彩配置），不同印刷厂显色可能不一致。');
  }
  const bytes = buildPdf([
    {
      widthPt,
      heightPt,
      image: {
        width: canvas.width,
        height: canvas.height,
        data: compressed ?? data,
        filter: compressed ? 'FlateDecode' : null,
        colorSpace: pdfColorSpace,
      },
    },
  ]);
  return { bytes, warnings };
}

/** 多页 PDF（当前 UI 不用，保留给后续「全部画板 → 单个 PDF」扩展） */
export async function pdfFromCanvases(
  pages: { canvas: HTMLCanvasElement; widthPt: number; heightPt: number }[],
  opts: PdfColorOptions = {},
): Promise<PdfBuildResult> {
  const colorSpace = opts.colorSpace ?? 'rgb';
  const warnings: string[] = [];
  if (colorSpace === 'cmyk') {
    warnings.push('PDF 内嵌图像为 DeviceCMYK 直接输出（未嵌入 ICC 色彩配置），不同印刷厂显色可能不一致。');
  }
  const built: PdfPageImage[] = [];
  for (const page of pages) {
    const { data, pdfColorSpace } = canvasImageData(page.canvas, colorSpace);
    const compressed = await deflateBytes(data);
    if (!compressed) warnings.push('当前环境不支持 CompressionStream，PDF 内嵌图像未压缩，文件会明显变大。');
    built.push({
      widthPt: page.widthPt,
      heightPt: page.heightPt,
      image: {
        width: page.canvas.width,
        height: page.canvas.height,
        data: compressed ?? data,
        filter: compressed ? 'FlateDecode' : null,
        colorSpace: pdfColorSpace,
      },
    });
  }
  return { bytes: buildPdf(built), warnings };
}
