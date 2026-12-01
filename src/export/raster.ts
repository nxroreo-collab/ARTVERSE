/**
 * 位图导出：SVG 字符串 → Image → canvas → Blob。
 *
 * 关键点：
 * - canvas 尺寸必须显式设为输出像素尺寸（SVG 的 width/height 已按 DPI/倍率写好）
 * - JPG 不支持透明，先铺白底再绘制
 * - 超大画布会超过浏览器限制，这里统一降采样并回报 warning（不静默失败）
 */
import { svgToDataUrl } from './svg-file.ts';
import { RASTER_MAX_PIXELS, RASTER_MAX_SIDE, formatBytes } from './types.ts';

export interface RasterSize {
  width: number;
  height: number;
  clamped: boolean;
}

/** 把请求的输出像素限制在浏览器 canvas 可承受范围内 */
export function clampRasterDimensions(width: number, height: number): RasterSize {
  let w = Math.max(1, Math.round(width));
  let h = Math.max(1, Math.round(height));
  let clamped = false;
  const bySide = Math.min(1, RASTER_MAX_SIDE / w, RASTER_MAX_SIDE / h);
  const byArea = Math.min(1, Math.sqrt(RASTER_MAX_PIXELS / (w * h)));
  const factor = Math.min(bySide, byArea);
  if (factor < 1) {
    w = Math.max(1, Math.floor(w * factor));
    h = Math.max(1, Math.floor(h * factor));
    clamped = true;
  }
  return { width: w, height: h, clamped };
}

export function sizeWarning(requestW: number, requestH: number, actual: RasterSize): string | null {
  if (!actual.clamped) return null;
  return `输出尺寸 ${requestW}×${requestH} 超过浏览器画布上限，已自动降采样为 ${actual.width}×${actual.height}（约 ${formatBytes(actual.width * actual.height * 4)} 原始像素内存）；需要更高精度请降低 DPI 或倍率。`;
}

/** 把 SVG data URL 装载成可 drawImage 的 Image */
export function loadSvgImage(svg: string, width: number, height: number): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'sync';
    // 位图导出不依赖 SVG 内部声明的尺寸，显式宽高交给 drawImage 控制
    img.width = Math.max(1, Math.round(width));
    img.height = Math.max(1, Math.round(height));
    img.onload = () => {
      resolve(img);
    };
    img.onerror = () => {
      reject(new Error('SVG 渲染失败：浏览器无法把导出的 SVG 解析为图片（可能与字体/素材或画布尺寸有关）'));
    };
    try {
      img.src = svgToDataUrl(svg);
    } catch (err) {
      reject(err instanceof Error ? err : new Error('SVG 转 data URL 失败'));
    }
  });
}

export interface RasterizeOptions {
  /** null / 省略 = 透明画布；填色值则先铺底色（JPG/PDF 用白色） */
  background?: string | null;
}

export interface RasterizeResult {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  clamped: boolean;
  warnings: string[];
}

export async function rasterizeSvg(
  svg: string,
  width: number,
  height: number,
  opts: RasterizeOptions = {},
): Promise<RasterizeResult> {
  const size = clampRasterDimensions(width, height);
  const warnings: string[] = [];
  const warn = sizeWarning(Math.round(width), Math.round(height), size);
  if (warn) warnings.push(warn);

  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法创建 canvas 2D 上下文（可能输出尺寸过大或显存不足）');

  if (opts.background) {
    ctx.fillStyle = opts.background;
    ctx.fillRect(0, 0, size.width, size.height);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const img = await loadSvgImage(svg, size.width, size.height);
  try {
    ctx.drawImage(img, 0, 0, size.width, size.height);
  } catch (err) {
    throw err instanceof Error ? err : new Error('绘制位图失败');
  }
  return { canvas, width: size.width, height: size.height, clamped: size.clamped, warnings };
}

/** canvas → Blob（PNG / JPG） */
export function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error(`画布编码失败（${mime}）`));
        },
        mime,
        quality,
      );
    } catch (err) {
      reject(err instanceof Error ? err : new Error(`画布编码失败（${mime}）`));
    }
  });
}

/** 读取 canvas 像素并压成 RGB 三通道（PDF 内嵌用，丢掉 alpha） */
export function canvasToRgbBytes(canvas: HTMLCanvasElement): Uint8Array {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法读取画布像素');
  const { width, height } = canvas;
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const rgb = new Uint8Array(width * height * 3);
  for (let src = 0, dst = 0; src < rgba.length; src += 4, dst += 3) {
    rgb[dst] = rgba[src];
    rgb[dst + 1] = rgba[src + 1];
    rgb[dst + 2] = rgba[src + 2];
  }
  return rgb;
}
