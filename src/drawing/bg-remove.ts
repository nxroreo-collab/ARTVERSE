/**
 * 离线一键智能抠图 / 去除背景引擎（纯 TypeScript，零外部依赖）：
 * - 自动从四条边缘采样背景色分布
 * - 从四周边缘向内执行容差洪泛填充（BFS Flood-Fill），精准剔除连通背景而不误伤主体内部同色区域
 * - 对背景/前景交界处执行柔和 Alpha 羽化抗锯齿（Edge Feathering），避免硬锯齿白边
 */
import type { PixelBuffer } from './image-trace.ts';

export interface BgRemoveOptions {
  /** 颜色容差（0~120，默认 36） */
  tolerance?: number;
  /** 边缘羽化过渡区宽度（默认 18） */
  feather?: number;
}

/** 纯函数背景去除核心（Node 单元测试与浏览器通用） */
export function removeBackgroundBuffer(
  buf: PixelBuffer,
  opts: BgRemoveOptions = {},
): { data: Uint8ClampedArray; removedPixels: number } {
  const { width: w, height: h, data } = buf;
  const out = new Uint8ClampedArray(data);
  if (w < 2 || h < 2) return { data: out, removedPixels: 0 };

  const tol = Math.max(4, Math.min(150, opts.tolerance ?? 36));
  const feather = Math.max(4, opts.feather ?? 18);

  // 1. 采样四角与四边中点计算主导背景色
  const sampleCoords: [number, number][] = [
    [0, 0],
    [w - 1, 0],
    [0, h - 1],
    [w - 1, h - 1],
    [Math.floor(w / 2), 0],
    [Math.floor(w / 2), h - 1],
    [0, Math.floor(h / 2)],
    [w - 1, Math.floor(h / 2)],
  ];
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let cnt = 0;
  for (const [x, y] of sampleCoords) {
    const o = (y * w + x) * 4;
    if (data[o + 3] > 180) {
      sumR += data[o];
      sumG += data[o + 1];
      sumB += data[o + 2];
      cnt++;
    }
  }
  if (cnt === 0) return { data: out, removedPixels: 0 };
  const bgR = sumR / cnt;
  const bgG = sumG / cnt;
  const bgB = sumB / cnt;

  const colorDist = (idx: number) => {
    const o = idx * 4;
    return Math.hypot(data[o] - bgR, data[o + 1] - bgG, data[o + 2] - bgB);
  };

  // 2. 四周边缘种子点 BFS 洪泛标记连通背景
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;
  let removedPixels = 0;

  const tryEnqueue = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const idx = y * w + x;
    if (visited[idx]) return;
    const d = colorDist(idx);
    if (d <= tol + feather) {
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < w; x++) {
    tryEnqueue(x, 0);
    tryEnqueue(x, h - 1);
  }
  for (let y = 1; y < h - 1; y++) {
    tryEnqueue(0, y);
    tryEnqueue(w - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    const d = colorDist(idx);
    const o = idx * 4;
    if (d <= tol) {
      out[o + 3] = 0;
      removedPixels++;
      const x = idx % w;
      const y = (idx - x) / w;
      tryEnqueue(x + 1, y);
      tryEnqueue(x - 1, y);
      tryEnqueue(x, y + 1);
      tryEnqueue(x, y - 1);
    } else {
      // 柔和羽化过渡边缘
      const ratio = (d - tol) / feather;
      out[o + 3] = Math.round(out[o + 3] * Math.max(0, Math.min(1, ratio)));
    }
  }

  return { data: out, removedPixels };
}

/** 浏览器端快捷入口：将图片 URL 抠图后输出透明 PNG DataURL */
export async function removeImageUrlBackground(
  src: string,
  opts: BgRemoveOptions = {},
): Promise<{ dataUrl: string; removedPixels: number }> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('图片加载失败，无法抠图'));
    img.src = src;
  });
  const w = Math.min(2048, img.naturalWidth || 256);
  const h = Math.min(2048, img.naturalHeight || 256);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D 不可用');
  ctx.drawImage(img, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const { runBgRemoveAsync } = await import('../workers/client.ts');
  const result = await runBgRemoveAsync({ width: w, height: h, data: imgData.data }, opts);
  ctx.putImageData(new ImageData(new Uint8ClampedArray(result.data), w, h), 0, 0);
  return { dataUrl: canvas.toDataURL('image/png'), removedPixels: result.removedPixels };
}
