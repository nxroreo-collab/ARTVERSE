/**
 * 离线参考图视觉分析器（纯 TypeScript，零外部依赖）：
 * 当未配置外部多模态视觉大模型或处于离线模式时，对参考图像素缓冲执行：
 * 1. 四边主导背景色检测 + 简化 K-Means 色彩聚类提取 5 色品牌色板
 * 2. 水平与垂直前景密度投影，自动识别顶部横幅带、底部落款带与中部 1~5 栏卡片骨架
 * 输出标准 ReplicaPlan，交由 replicator.ts 编译为 100% 可编辑的矢量骨架稿。
 */
import type { PixelBuffer } from '../drawing/image-trace.ts';
import type { ReplicaElement, ReplicaPlan } from './replicator.ts';

const r2 = (v: number) => Math.round(v * 100) / 100;

function toHex(r: number, g: number, b: number): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

function luma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function saturation(r: number, g: number, b: number): number {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  return mx === 0 ? 0 : (mx - mn) / mx;
}

function distRgb(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function extractPalette(buf: PixelBuffer): {
  bg: string;
  primary: string;
  secondary: string;
  accent: string;
  ink: string;
  bgRgb: [number, number, number];
} {
  const { width: w, height: h, data } = buf;
  // 1. 边缘+中区采样按 32 级量化色桶取众数作为主导背景色（抗衡顶部/底部通栏横幅干扰）
  const buckets = new Map<string, { r: number; g: number; b: number; n: number }>();
  const sampleCoords: [number, number][] = [];
  for (let x = 0; x < w; x += Math.max(1, Math.floor(w / 24))) {
    sampleCoords.push([x, 0], [x, h - 1], [x, Math.floor(h * 0.5)]);
  }
  for (let y = 0; y < h; y += Math.max(1, Math.floor(h / 24))) {
    sampleCoords.push([0, y], [w - 1, y]);
  }
  for (const [x, y] of sampleCoords) {
    const o = (y * w + x) * 4;
    if (data[o + 3] < 128) continue;
    const key = `${data[o] >> 5},${data[o + 1] >> 5},${data[o + 2] >> 5}`;
    const cur = buckets.get(key);
    if (cur) {
      cur.r += data[o];
      cur.g += data[o + 1];
      cur.b += data[o + 2];
      cur.n += 1;
    } else {
      buckets.set(key, { r: data[o], g: data[o + 1], b: data[o + 2], n: 1 });
    }
  }
  let topBucket: { r: number; g: number; b: number; n: number } | null = null;
  for (const b of buckets.values()) {
    if (!topBucket || b.n > topBucket.n) topBucket = b;
  }
  const bgRgb: [number, number, number] = topBucket
    ? [topBucket.r / topBucket.n, topBucket.g / topBucket.n, topBucket.b / topBucket.n]
    : [255, 255, 255];

  // 2. 收集前景代表像素做轻量化 4-cluster K-Means
  const samples: [number, number, number][] = [];
  const step = Math.max(1, Math.floor((w * h) / 1800));
  for (let i = 0; i < w * h; i += step) {
    const o = i * 4;
    if (data[o + 3] < 128) continue;
    const rgb: [number, number, number] = [data[o], data[o + 1], data[o + 2]];
    if (distRgb(rgb, bgRgb) > 28) samples.push(rgb);
  }

  if (samples.length < 4) {
    const darkBg = luma(...bgRgb) < 128;
    return {
      bg: toHex(...bgRgb),
      primary: '#2563eb',
      secondary: '#7c3aed',
      accent: '#f59e0b',
      ink: darkBg ? '#f8fafc' : '#0f172a',
      bgRgb,
    };
  }

  const k = 4;
  const centers: [number, number, number][] = Array.from({ length: k }, (_, idx) => [
    ...samples[Math.floor((idx / k) * samples.length)],
  ]);

  for (let iter = 0; iter < 6; iter++) {
    const sums = centers.map(() => [0, 0, 0, 0]);
    for (const s of samples) {
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < k; c++) {
        const d = distRgb(s, centers[c]);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      sums[best][0] += s[0];
      sums[best][1] += s[1];
      sums[best][2] += s[2];
      sums[best][3] += 1;
    }
    for (let c = 0; c < k; c++) {
      if (sums[c][3] > 0) {
        centers[c] = [sums[c][0] / sums[c][3], sums[c][1] / sums[c][3], sums[c][2] / sums[c][3]];
      }
    }
  }

  // 按饱和度降序分配 primary / secondary / accent
  const bySat = [...centers].sort((a, b) => saturation(...b) - saturation(...a));
  const darkBg = luma(...bgRgb) < 128;
  return {
    bg: toHex(...bgRgb),
    primary: toHex(...bySat[0]),
    secondary: toHex(...(bySat[1] ?? bySat[0])),
    accent: toHex(...(bySat[2] ?? bySat[0])),
    ink: darkBg ? '#f8fafc' : '#0f172a',
    bgRgb,
  };
}

function detectColumnCount(buf: PixelBuffer, bgRgb: [number, number, number], yStart: number, yEnd: number): number {
  const { width: w, height: h, data } = buf;
  const y0 = Math.max(0, Math.floor(yStart * h));
  const y1 = Math.min(h - 1, Math.floor(yEnd * h));
  if (y1 <= y0 || w < 24) return 1;

  const colDensity = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    let fg = 0;
    for (let y = y0; y <= y1; y++) {
      const o = (y * w + x) * 4;
      if (data[o + 3] > 128 && distRgb([data[o], data[o + 1], data[o + 2]], bgRgb) > 26) fg++;
    }
    colDensity[x] = fg / Math.max(1, y1 - y0 + 1);
  }

  // 统计连续高密度段（识别 2~5 栏结构）
  const activeThreshold = 0.22;
  let segments = 0;
  let inSeg = false;
  let segLen = 0;
  const minSegWidth = Math.max(3, Math.floor(w * 0.08));
  for (let x = 0; x < w; x++) {
    if (colDensity[x] >= activeThreshold) {
      segLen++;
      if (!inSeg && segLen >= minSegWidth) {
        inSeg = true;
        segments++;
      }
    } else {
      inSeg = false;
      segLen = 0;
    }
  }
  return Math.max(1, Math.min(5, segments));
}

function bandDominantColor(
  buf: PixelBuffer,
  yStart: number,
  yEnd: number,
  fallback: string,
): { color: string; isStrongBand: boolean } {
  const { width: w, height: h, data } = buf;
  const y0 = Math.max(0, Math.floor(yStart * h));
  const y1 = Math.min(h - 1, Math.floor(yEnd * h));
  if (y1 <= y0) return { color: fallback, isStrongBand: false };

  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  let satSum = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = 0; x < w; x += Math.max(1, Math.floor(w / 40))) {
      const o = (y * w + x) * 4;
      if (data[o + 3] < 128) continue;
      r += data[o];
      g += data[o + 1];
      b += data[o + 2];
      satSum += saturation(data[o], data[o + 1], data[o + 2]);
      n++;
    }
  }
  if (n === 0) return { color: fallback, isStrongBand: false };
  return { color: toHex(r / n, g / n, b / n), isStrongBand: satSum / n > 0.22 };
}

/** 纯本地离线分析参考图像素缓冲，生成结构化可编辑 ReplicaPlan */
export function analyzeImageBufferOffline(
  buf: PixelBuffer,
  opts: { prompt?: string; width?: number; height?: number; unit?: 'px' | 'mm' } = {},
): ReplicaPlan {
  const aspect = buf.width > 0 && buf.height > 0 ? buf.width / buf.height : 1.5;
  const unit = opts.unit ?? 'px';
  const suggestedWidth = opts.width ?? (aspect >= 1.5 ? 1920 : 1080);
  const suggestedHeight = opts.height ?? Math.max(200, Math.round(suggestedWidth / aspect));

  const pal = extractPalette(buf);
  const topBand = bandDominantColor(buf, 0, 0.22, pal.primary);
  const bottomBand = bandDominantColor(buf, 0.86, 1, pal.secondary);
  const cols = detectColumnCount(buf, pal.bgRgb, 0.26, 0.84);

  const promptHint = opts.prompt?.trim() || '';
  const quoted = promptHint.match(/[「“"]([^」”"]{2,36})[」”"]/);
  const title = quoted?.[1] || (promptHint.slice(0, 24) || '参考图复刻主标题');

  const elements: ReplicaElement[] = [];

  // 1. 顶部横幅与主标题
  elements.push({
    kind: 'rect',
    name: '顶部主视觉横幅',
    x: 0,
    y: 0,
    w: 1,
    h: 0.22,
    gradient: { angle: 120, from: topBand.isStrongBand ? topBand.color : pal.primary, to: pal.secondary },
  });
  elements.push({
    kind: 'text',
    name: '主标题',
    x: 0.05,
    y: 0.04,
    w: 0.9,
    h: 0.14,
    text: title,
    fontSizeRatio: aspect >= 1.8 ? 0.1 : 0.065,
    fontWeight: 800,
    align: 'center',
    color: '#ffffff',
    textStroke: { color: pal.primary, widthPx: 3 },
  });

  // 2. 中部栏位或主视觉海报骨架
  if (cols >= 2 || aspect >= 1.8) {
    const colCount = Math.max(2, cols);
    const marginX = 0.03;
    const gapX = 0.018;
    const colW = r2((1 - marginX * 2 - gapX * (colCount - 1)) / colCount);
    for (let i = 0; i < colCount; i++) {
      const cx = r2(marginX + i * (colW + gapX));
      elements.push({
        kind: 'rect',
        name: `第 ${i + 1} 栏卡片`,
        x: cx,
        y: 0.26,
        w: colW,
        h: 0.58,
        fill: '#ffffff',
        stroke: { color: pal.primary, widthPx: 2 },
        cornerRadiusPx: 10,
      });
      elements.push({
        kind: 'rect',
        name: `第 ${i + 1} 栏标题条`,
        x: cx,
        y: 0.26,
        w: colW,
        h: 0.08,
        fill: pal.primary,
        cornerRadiusPx: 8,
      });
      elements.push({
        kind: 'text',
        name: `第 ${i + 1} 栏标题`,
        x: r2(cx + 0.01),
        y: 0.275,
        w: r2(Math.max(0.04, colW - 0.02)),
        h: 0.055,
        text: `0${i + 1} 核心板块标题`,
        fontSizeRatio: 0.032,
        fontWeight: 700,
        align: 'center',
        color: '#ffffff',
      });
      elements.push({
        kind: 'text',
        name: `第 ${i + 1} 栏正文`,
        x: r2(cx + 0.012),
        y: 0.36,
        w: r2(Math.max(0.04, colW - 0.024)),
        h: 0.45,
        text: `双击编辑第 ${i + 1} 栏正文内容。开启参考底图对照可精确微调位置、字号与换行。`,
        fontSizeRatio: 0.024,
        fontWeight: 400,
        align: 'left',
        color: pal.ink,
      });
    }
  } else {
    elements.push({
      kind: 'imageSlot',
      name: '核心视觉配图区',
      x: 0.08,
      y: 0.27,
      w: 0.84,
      h: 0.36,
    });
    elements.push({
      kind: 'text',
      name: '核心卖点副标题',
      x: 0.08,
      y: 0.67,
      w: 0.84,
      h: 0.14,
      text: promptHint || '双击修改副标题与详细说明文案，所有色块和文字均可自由编辑。',
      fontSizeRatio: 0.032,
      fontWeight: 600,
      align: 'center',
      color: pal.ink,
    });
  }

  // 3. 底部落款带
  elements.push({
    kind: 'rect',
    name: '底部落款条',
    x: 0,
    y: 0.88,
    w: 1,
    h: 0.12,
    fill: bottomBand.isStrongBand ? bottomBand.color : pal.primary,
  });
  elements.push({
    kind: 'text',
    name: '落款文案',
    x: 0.05,
    y: 0.91,
    w: 0.9,
    h: 0.06,
    text: '绘界 ARTVERSE · 离线结构骨架（配置 Gemini / OpenAI 视觉模型可精准识别全文）',
    fontSizeRatio: 0.026,
    fontWeight: 600,
    align: 'center',
    color: '#ffffff',
  });

  return {
    title,
    aspectRatio: r2(aspect),
    suggestedWidth,
    suggestedHeight,
    unit,
    background: pal.bg,
    palette: {
      primary: pal.primary,
      secondary: pal.secondary,
      accent: pal.accent,
      bg: pal.bg,
      ink: pal.ink,
    },
    elements,
    notes: [
      `离线视觉分析已提取主色板（主色 ${pal.primary} / 辅色 ${pal.secondary} / 背景 ${pal.bg}）`,
      `检测到约 ${cols >= 2 || aspect >= 1.8 ? Math.max(2, cols) : 1} 栏结构，已生成可编辑矢量骨架`,
    ],
  };
}

/** 浏览器端快捷工具：把图片 DataURL 下采样抽取为轻量 PixelBuffer */
export async function extractPixelBufferFromDataUrl(
  dataUrl: string,
  maxWidth = 160,
): Promise<{ buf: PixelBuffer; naturalWidth: number; naturalHeight: number }> {
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('参考图加载失败'));
    img.src = dataUrl;
  });
  const naturalWidth = img.naturalWidth || 1080;
  const naturalHeight = img.naturalHeight || 1080;
  const scale = Math.min(1, maxWidth / Math.max(1, naturalWidth));
  const w = Math.max(16, Math.round(naturalWidth * scale));
  const h = Math.max(16, Math.round(naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器 Canvas 上下文不可用');
  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  return {
    buf: { width: w, height: h, data: imgData.data },
    naturalWidth,
    naturalHeight,
  };
}
