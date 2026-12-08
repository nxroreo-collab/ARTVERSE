/**
 * Affinity 式稀疏分块像素绘画引擎（Sparse 256×256 Tile Canvas + Dirty Tile Undo）：
 * - 按需分配 256×256 RGBA 图块，极大节省超大画布内存
 * - 支持压感圆头/柔边笔刷 Stamp 插值涂绘、橡皮擦、油漆桶容差填充
 * - 支持图块级增量撤销快照（仅保存被单次笔触修改的图块副本）
 * - 纯 TS 算法核心在 Node 单元测试与浏览器均可运行；浏览器中一键导出 PNG DataURL 落盘持久化
 */
import type { StrokeSample } from './stroke-stabilizer.ts';

export const TILE_SIZE = 256;

export interface PixelBrushSpec {
  color: string;
  size: number; // 直径 px
  hardness: number; // 0~1（1=硬边，0=羽化柔边）
  opacity: number; // 0.05~1
  eraser?: boolean;
}

function parseColorRgba(hex: string): [number, number, number] {
  const m = hex.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return [15, 23, 42];
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

interface TileDiff {
  key: string;
  before: Uint8ClampedArray | null;
}

export class SparseTileCanvas {
  readonly width: number;
  readonly height: number;
  private tiles = new Map<string, Uint8ClampedArray>();
  private undoStack: TileDiff[][] = [];
  private activeDiff: Map<string, Uint8ClampedArray | null> | null = null;

  constructor(width: number, height: number) {
    this.width = Math.max(1, Math.round(width));
    this.height = Math.max(1, Math.round(height));
  }

  static async fromImage(src: string, width: number, height: number): Promise<SparseTileCanvas> {
    const layer = new SparseTileCanvas(width, height);
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = layer.width;
    canvas.height = layer.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('无法读取像素图层');
    context.drawImage(image, 0, 0, layer.width, layer.height);
    layer.loadFromRgba(context.getImageData(0, 0, layer.width, layer.height).data);
    return layer;
  }

  private tileKey(tx: number, ty: number): string {
    return `${tx},${ty}`;
  }

  get allocatedTileCount(): number {
    return this.tiles.size;
  }

  private ensureTile(tx: number, ty: number): Uint8ClampedArray {
    const key = this.tileKey(tx, ty);
    let data = this.tiles.get(key);
    if (this.activeDiff && !this.activeDiff.has(key)) {
      this.activeDiff.set(key, data ? new Uint8ClampedArray(data) : null);
    }
    if (!data) {
      data = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
      this.tiles.set(key, data);
    }
    return data;
  }

  beginStroke(): void {
    this.activeDiff = new Map();
  }

  endStroke(): void {
    if (!this.activeDiff) return;
    if (this.activeDiff.size > 0) {
      const diffs: TileDiff[] = [];
      for (const [key, before] of this.activeDiff.entries()) diffs.push({ key, before });
      this.undoStack.push(diffs);
      if (this.undoStack.length > 40) this.undoStack.shift();
    }
    this.activeDiff = null;
  }

  undo(): boolean {
    const diffs = this.undoStack.pop();
    if (!diffs) return false;
    for (const d of diffs) {
      if (d.before === null) this.tiles.delete(d.key);
      else this.tiles.set(d.key, d.before);
    }
    return true;
  }

  getPixel(x: number, y: number): [number, number, number, number] {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return [0, 0, 0, 0];
    const tx = Math.floor(x / TILE_SIZE);
    const ty = Math.floor(y / TILE_SIZE);
    const tile = this.tiles.get(this.tileKey(tx, ty));
    if (!tile) return [0, 0, 0, 0];
    const lx = x - tx * TILE_SIZE;
    const ly = y - ty * TILE_SIZE;
    const idx = (ly * TILE_SIZE + lx) * 4;
    return [tile[idx], tile[idx + 1], tile[idx + 2], tile[idx + 3]];
  }

  /** 在像素坐标 (cx, cy) 处印下一个笔尖 Stamp */
  stamp(cx: number, cy: number, radius: number, spec: PixelBrushSpec): void {
    const r = Math.max(0.5, radius);
    const [sr, sg, sb] = parseColorRgba(spec.color);
    const minX = Math.max(0, Math.floor(cx - r));
    const maxX = Math.min(this.width - 1, Math.ceil(cx + r));
    const minY = Math.max(0, Math.floor(cy - r));
    const maxY = Math.min(this.height - 1, Math.ceil(cy + r));
    const hardR = r * Math.max(0, Math.min(1, spec.hardness));
    const baseAlpha = Math.max(0.02, Math.min(1, spec.opacity));

    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      const ty = Math.floor(y / TILE_SIZE);
      const ly = y - ty * TILE_SIZE;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        const dist = Math.hypot(dx, dy);
        if (dist > r) continue;

        let falloff = 1;
        if (dist > hardR && r > hardR) {
          const t = (dist - hardR) / (r - hardR);
          falloff = Math.max(0, 1 - t * t * (3 - 2 * t)); // smoothstep 羽化
        }
        const alpha = baseAlpha * falloff;
        if (alpha <= 0.002) continue;

        const tx = Math.floor(x / TILE_SIZE);
        const lx = x - tx * TILE_SIZE;
        const tile = this.ensureTile(tx, ty);
        const idx = (ly * TILE_SIZE + lx) * 4;

        if (spec.eraser) {
          tile[idx + 3] = Math.round(tile[idx + 3] * (1 - alpha));
        } else {
          // Porter-Duff Source-Over 混色
          const da = tile[idx + 3] / 255;
          const outA = alpha + da * (1 - alpha);
          if (outA > 1e-4) {
            tile[idx] = Math.round((sr * alpha + tile[idx] * da * (1 - alpha)) / outA);
            tile[idx + 1] = Math.round((sg * alpha + tile[idx + 1] * da * (1 - alpha)) / outA);
            tile[idx + 2] = Math.round((sb * alpha + tile[idx + 2] * da * (1 - alpha)) / outA);
            tile[idx + 3] = Math.round(outA * 255);
          }
        }
      }
    }
  }

  /** 按间距插值绘制一条完整压感笔触 */
  drawStroke(samples: StrokeSample[], spec: PixelBrushSpec): void {
    if (samples.length === 0) return;
    this.beginStroke();
    const spacing = Math.max(1, spec.size * 0.22);
    let prev = samples[0];
    this.stamp(prev.x, prev.y, (spec.size * Math.max(0.2, prev.pressure)) / 2, spec);

    for (let i = 1; i < samples.length; i++) {
      const curr = samples[i];
      const dist = Math.hypot(curr.x - prev.x, curr.y - prev.y);
      const steps = Math.max(1, Math.ceil(dist / spacing));
      for (let s = 1; s <= steps; s++) {
        const k = s / steps;
        const x = prev.x + (curr.x - prev.x) * k;
        const y = prev.y + (curr.y - prev.y) * k;
        const p = prev.pressure + (curr.pressure - prev.pressure) * k;
        this.stamp(x, y, (spec.size * Math.max(0.2, p)) / 2, spec);
      }
      prev = curr;
    }
    this.endStroke();
  }

  /** 将稀疏图块合并为整幅 RGBA 缓冲 */
  toFullRgba(): Uint8ClampedArray {
    const out = new Uint8ClampedArray(this.width * this.height * 4);
    for (const [key, tile] of this.tiles.entries()) {
      const [tx, ty] = key.split(',').map(Number);
      const startX = tx * TILE_SIZE;
      const startY = ty * TILE_SIZE;
      const copyW = Math.min(TILE_SIZE, this.width - startX);
      const copyH = Math.min(TILE_SIZE, this.height - startY);
      if (copyW <= 0 || copyH <= 0) continue;
      for (let ly = 0; ly < copyH; ly++) {
        const srcOff = ly * TILE_SIZE * 4;
        const dstOff = ((startY + ly) * this.width + startX) * 4;
        out.set(tile.subarray(srcOff, srcOff + copyW * 4), dstOff);
      }
    }
    return out;
  }

  /** 从已有 RGBA 缓冲载入稀疏图块（仅分配非全透明图块） */
  loadFromRgba(rgba: Uint8ClampedArray): void {
    this.tiles.clear();
    const tilesX = Math.ceil(this.width / TILE_SIZE);
    const tilesY = Math.ceil(this.height / TILE_SIZE);
    for (let ty = 0; ty < tilesY; ty++) {
      for (let tx = 0; tx < tilesX; tx++) {
        const startX = tx * TILE_SIZE;
        const startY = ty * TILE_SIZE;
        const copyW = Math.min(TILE_SIZE, this.width - startX);
        const copyH = Math.min(TILE_SIZE, this.height - startY);
        let nonEmpty = false;
        const buf = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
        for (let ly = 0; ly < copyH; ly++) {
          const srcOff = ((startY + ly) * this.width + startX) * 4;
          const dstOff = ly * TILE_SIZE * 4;
          for (let lx = 0; lx < copyW * 4; lx++) {
            const v = rgba[srcOff + lx];
            buf[dstOff + lx] = v;
            if (lx % 4 === 3 && v > 0) nonEmpty = true;
          }
        }
        if (nonEmpty) this.tiles.set(this.tileKey(tx, ty), buf);
      }
    }
  }

  /** 浏览器端导出为透明 PNG DataURL */
  toPngDataUrl(): string {
    const canvas = document.createElement('canvas');
    canvas.width = this.width;
    canvas.height = this.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    const imgData = new ImageData(new Uint8ClampedArray(this.toFullRgba()), this.width, this.height);
    ctx.putImageData(imgData, 0, 0);
    return canvas.toDataURL('image/png');
  }
}
