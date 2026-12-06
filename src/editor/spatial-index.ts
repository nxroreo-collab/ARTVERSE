/**
 * 高性能空间网格索引与视口裁剪器（Spatial Hash Index & Viewport Culling）：
 * - 加速千级节点下的点选命中、框选查询与视口外节点裁剪（从 O(N) 线性遍历降至近似 O(1)~O(log N)）
 * - 纯函数可单测，随时可替换画布高负载场景的线性查询
 */
import type { Rect, SceneNode } from '../shared/design-schema.ts';
import { nodeBounds } from '../shared/design-schema.ts';

export interface IndexedItem {
  node: SceneNode;
  bounds: Rect;
  zIndex: number;
}

function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y;
}

export class SpatialIndex {
  private readonly cellSize: number;
  private cells = new Map<string, IndexedItem[]>();
  private allItems: IndexedItem[] = [];

  constructor(nodes: SceneNode[], cellSize = 180) {
    this.cellSize = Math.max(32, cellSize);
    nodes.forEach((node, zIndex) => {
      if (node.visible === false) return;
      const bounds = nodeBounds(node);
      const item: IndexedItem = { node, bounds, zIndex };
      this.allItems.push(item);

      const minCx = Math.floor(bounds.x / this.cellSize);
      const maxCx = Math.floor((bounds.x + bounds.width) / this.cellSize);
      const minCy = Math.floor(bounds.y / this.cellSize);
      const maxCy = Math.floor((bounds.y + bounds.height) / this.cellSize);
      // 限制超大背景跨格数，避免塞满过多哈希桶
      if ((maxCx - minCx + 1) * (maxCy - minCy + 1) > 128) {
        this.pushToCell('__huge__', item);
        return;
      }
      for (let cy = minCy; cy <= maxCy; cy++) {
        for (let cx = minCx; cx <= maxCx; cx++) {
          this.pushToCell(`${cx},${cy}`, item);
        }
      }
    });
  }

  private pushToCell(key: string, item: IndexedItem): void {
    const arr = this.cells.get(key);
    if (arr) arr.push(item);
    else this.cells.set(key, [item]);
  }

  /** 按点坐标命中最高层级可见节点 */
  hitPoint(x: number, y: number, includeLocked = false): SceneNode | null {
    const cx = Math.floor(x / this.cellSize);
    const cy = Math.floor(y / this.cellSize);
    const candidates = [...(this.cells.get(`${cx},${cy}`) ?? []), ...(this.cells.get('__huge__') ?? [])];
    let best: IndexedItem | null = null;
    for (const item of candidates) {
      if (!includeLocked && item.node.locked) continue;
      const b = item.bounds;
      if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) {
        if (!best || item.zIndex > best.zIndex) best = item;
      }
    }
    return best?.node ?? null;
  }

  /** 框选或视口裁剪查询：返回与 rect 相交的全部节点（保持原始 Z 序） */
  queryRect(rect: Rect): SceneNode[] {
    const minCx = Math.floor(rect.x / this.cellSize);
    const maxCx = Math.floor((rect.x + rect.width) / this.cellSize);
    const minCy = Math.floor(rect.y / this.cellSize);
    const maxCy = Math.floor((rect.y + rect.height) / this.cellSize);
    if ((maxCx - minCx + 1) * (maxCy - minCy + 1) > 256) {
      return this.allItems.filter((it) => rectsIntersect(it.bounds, rect)).map((it) => it.node);
    }
    const seen = new Set<number>();
    const hits: IndexedItem[] = [];
    const scan = (list: IndexedItem[] | undefined) => {
      if (!list) return;
      for (const it of list) {
        if (seen.has(it.zIndex)) continue;
        seen.add(it.zIndex);
        if (rectsIntersect(it.bounds, rect)) hits.push(it);
      }
    };
    scan(this.cells.get('__huge__'));
    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        scan(this.cells.get(`${cx},${cy}`));
      }
    }
    hits.sort((a, b) => a.zIndex - b.zIndex);
    return hits.map((h) => h.node);
  }
}

/** 计算给定屏幕视口对应的世界坐标裁剪框（带 pad 边距防止边缘闪烁） */
export function viewportWorldRect(view: { x: number; y: number; zoom: number }, area: { w: number; h: number }, padScreen = 160): Rect {
  const z = Math.max(0.01, view.zoom);
  return {
    x: (-padScreen - view.x) / z,
    y: (-padScreen - view.y) / z,
    width: (area.w + padScreen * 2) / z,
    height: (area.h + padScreen * 2) / z,
  };
}
