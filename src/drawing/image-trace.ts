/**
 * 位图自动描摹转矢量引擎（Image Trace · 纯 TypeScript，零外部依赖）：
 * 将位图像素缓冲（RGBA）经：
 * 1. 下采样 & 背景色自动检测（四角采样）
 * 2. 中位切分 / K-Means 色彩量化（2~8 色，支持黑白线稿与彩色扁平 Logo）
 * 3. 二值栅格边界轮廓追踪（Moore / Marching Squares 边界提取）
 * 4. Ramer-Douglas-Peucker 简化 + 平滑三次贝塞尔拟合
 * 输出 100% 可编辑的 PathNode[]（可继续节点编辑、改色、路径偏移与 DXF 切割）。
 */
import type { PathNode, Rect } from '../shared/design-schema.ts';
import { newId } from '../shared/design-schema.ts';
import { beziersToPath, type Point2D } from '../editor/path.ts';
import { pointsToSmoothBeziers, simplifyPointsRDP } from '../editor/vector-engine.ts';

const r2 = (v: number) => Math.round(v * 100) / 100;

export interface ImageTraceOptions {
  /** 量化颜色数：2 = 黑白线稿，3~8 = 彩色扁平矢量 */
  colorCount?: number;
  /** 忽略接近背景色的区域（默认 true） */
  ignoreBackground?: boolean;
  /** 最小连通域像素数（过滤噪点） */
  minPixels?: number;
  /** 路径简化容差（越大越圆滑、锚点越少） */
  simplify?: number;
}

export interface PixelBuffer {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

function rgbHex(r: number, g: number, b: number): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

function colorDistSq(r1: number, g1: number, b1: number, r2v: number, g2: number, b2: number): number {
  const dr = r1 - r2v;
  const dg = g1 - g2;
  const db = b1 - b2;
  return dr * dr + dg * dg + db * db;
}

/** 从像素矩阵提取单个颜色掩码的外边界多边形（Marching Squares 有向边拼接，纯离散精确闭合） */
function traceMaskPolygons(mask: Uint8Array, w: number, h: number): Point2D[][] {
  // 对每个前沿像素 (x,y)，记录四条外边缘有向边：起点 -> 终点
  const edgeMap = new Map<string, Point2D[]>();
  const key = (x: number, y: number) => `${x},${y}`;
  const addEdge = (x1: number, y1: number, x2: number, y2: number) => {
    const k = key(x1, y1);
    const arr = edgeMap.get(k);
    if (arr) arr.push({ x: x2, y: y2 });
    else edgeMap.set(k, [{ x: x2, y: y2 }]);
  };

  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? mask[y * w + x] === 1 : false);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!at(x, y)) continue;
      if (!at(x, y - 1)) addEdge(x, y, x + 1, y); // 顶边向右
      if (!at(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1); // 右边向下
      if (!at(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1); // 底边向左
      if (!at(x - 1, y)) addEdge(x, y + 1, x, y); // 左边向上
    }
  }

  const loops: Point2D[][] = [];
  for (const [startKey, nexts] of edgeMap.entries()) {
    while (nexts.length > 0) {
      const [sx, sy] = startKey.split(',').map(Number);
      const poly: Point2D[] = [{ x: sx, y: sy }];
      let curr = nexts.pop()!;
      let guard = 0;
      while ((curr.x !== sx || curr.y !== sy) && guard < w * h * 4) {
        guard++;
        poly.push(curr);
        const list = edgeMap.get(key(curr.x, curr.y));
        if (!list || list.length === 0) break;
        curr = list.pop()!;
      }
      if (poly.length >= 4) loops.push(poly);
    }
  }
  return loops;
}

/** 计算多边形面积（用于过滤微小噪点斑块） */
function polygonArea(pts: Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

/**
 * 纯函数位图描摹核心（Node 单元测试与浏览器通用）：
 * 将像素缓冲区追踪并拟合为落在 targetRect 内的可编辑 PathNode 数组。
 */
export function tracePixelBufferToPaths(
  buf: PixelBuffer,
  targetRect: Rect,
  opts: ImageTraceOptions = {},
): PathNode[] {
  const { width: w, height: h, data } = buf;
  if (w < 2 || h < 2 || data.length < w * h * 4) return [];

  const colorCount = Math.max(2, Math.min(8, Math.round(opts.colorCount ?? 4)));
  const ignoreBackground = opts.ignoreBackground !== false;
  const minArea = Math.max(4, opts.minPixels ?? 12);
  const simplifyTol = Math.max(0.5, opts.simplify ?? 1.4);

  // 1. 检测四角背景色（若不透明）
  const corners = [
    0,
    (w - 1) * 4,
    (h - 1) * w * 4,
    ((h - 1) * w + (w - 1)) * 4,
  ];
  let bgR = 255;
  let bgG = 255;
  let bgB = 255;
  let bgSamples = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  for (const idx of corners) {
    if (data[idx + 3] > 200) {
      sumR += data[idx];
      sumG += data[idx + 1];
      sumB += data[idx + 2];
      bgSamples++;
    }
  }
  if (bgSamples >= 3) {
    bgR = sumR / bgSamples;
    bgG = sumG / bgSamples;
    bgB = sumB / bgSamples;
  }

  // 2. 收集有效前景像素用于 K-Means 聚类
  const fgIndices: number[] = [];
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    if (data[o + 3] < 96) continue;
    if (ignoreBackground && bgSamples >= 3 && colorDistSq(data[o], data[o + 1], data[o + 2], bgR, bgG, bgB) < 900) {
      continue;
    }
    fgIndices.push(i);
  }
  if (fgIndices.length < minArea) return [];

  // 均匀取初始质心
  const k = Math.min(colorCount, fgIndices.length);
  const centroids: [number, number, number][] = [];
  for (let c = 0; c < k; c++) {
    const pIdx = fgIndices[Math.floor((c * fgIndices.length) / k)] * 4;
    centroids.push([data[pIdx], data[pIdx + 1], data[pIdx + 2]]);
  }

  const labels = new Int8Array(w * h).fill(-1);
  // 5 轮轻量化 K-Means 迭代
  for (let iter = 0; iter < 5; iter++) {
    const accR = new Float64Array(k);
    const accG = new Float64Array(k);
    const accB = new Float64Array(k);
    const counts = new Uint32Array(k);

    for (const i of fgIndices) {
      const o = i * 4;
      const r = data[o];
      const g = data[o + 1];
      const b = data[o + 2];
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < k; c++) {
        const d = colorDistSq(r, g, b, centroids[c][0], centroids[c][1], centroids[c][2]);
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      labels[i] = bestC;
      accR[bestC] += r;
      accG[bestC] += g;
      accB[bestC] += b;
      counts[bestC]++;
    }

    for (let c = 0; c < k; c++) {
      if (counts[c] > 0) {
        centroids[c] = [accR[c] / counts[c], accG[c] / counts[c], accB[c] / counts[c]];
      }
    }
  }

  // 3. 逐色层追踪轮廓并映射到 targetRect 坐标
  const scaleX = targetRect.width / w;
  const scaleY = targetRect.height / h;
  const outNodes: PathNode[] = [];

  for (let c = 0; c < k; c++) {
    const mask = new Uint8Array(w * h);
    let count = 0;
    for (let i = 0; i < w * h; i++) {
      if (labels[i] === c) {
        mask[i] = 1;
        count++;
      }
    }
    if (count < minArea) continue;

    const loops = traceMaskPolygons(mask, w, h).filter((loop) => polygonArea(loop) >= minArea);
    if (loops.length === 0) continue;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const scaledLoops = loops.map((loop) => {
      const simp = simplifyPointsRDP(loop, simplifyTol);
      return simp.map((pt) => {
        const wx = targetRect.x + pt.x * scaleX;
        const wy = targetRect.y + pt.y * scaleY;
        if (wx < minX) minX = wx;
        if (wy < minY) minY = wy;
        if (wx > maxX) maxX = wx;
        if (wy > maxY) maxY = wy;
        return { x: wx, y: wy };
      });
    });

    const dParts: string[] = [];
    for (const loop of scaledLoops) {
      if (loop.length < 3) continue;
      const local = loop.map((p) => ({ x: r2(p.x - minX), y: r2(p.y - minY) }));
      dParts.push(beziersToPath(pointsToSmoothBeziers(local, true, 0.16), true));
    }
    if (dParts.length === 0) continue;

    const hex = rgbHex(centroids[c][0], centroids[c][1], centroids[c][2]);
    outNodes.push({
      id: newId('trace'),
      type: 'path',
      name: `描摹色层 ${c + 1} (${hex})`,
      x: r2(minX),
      y: r2(minY),
      width: Math.max(0.5, r2(maxX - minX)),
      height: Math.max(0.5, r2(maxY - minY)),
      d: dParts.join(' '),
      fill: { kind: 'solid', color: hex },
      closed: true,
    });
  }

  return outNodes;
}

/** 浏览器端快捷入口：读取图片 URL / DataURL → 下采样到 maxSide → 自动描摹返回 PathNode[] */
export async function traceImageUrlToPaths(
  src: string,
  targetRect: Rect,
  opts: ImageTraceOptions & { maxSide?: number } = {},
): Promise<PathNode[]> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('图片加载失败，无法描摹'));
    img.src = src;
  });

  const maxSide = Math.max(32, Math.min(240, opts.maxSide ?? 140));
  const ratio = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const w = Math.max(8, Math.round((img.naturalWidth || 64) * ratio));
  const h = Math.max(8, Math.round((img.naturalHeight || 64) * ratio));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D 不可用');
  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const { runImageTraceAsync } = await import('../workers/client.ts');
  return runImageTraceAsync({ width: w, height: h, data: imgData.data }, targetRect, opts);
}
