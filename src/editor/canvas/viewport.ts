/**
 * 画布视口裁剪与可见性计算（纯函数，供 CanvasStage 与单元测试共用）：
 * - 对多画板（>6 页）与千节点文档执行视口剔除（Viewport Culling），跳过屏幕外 SVG DOM 渲染
 * - 始终保留当前活动画板与所有选中节点，确保编辑与 E2E 交互不受影响
 */
import type { Page, Rect, SceneNode } from '../../shared/design-schema.ts';
import { SpatialIndex, viewportWorldRect } from '../spatial-index.ts';

export interface ViewportView {
  x: number;
  y: number;
  zoom: number;
}

export interface StageArea {
  w: number;
  h: number;
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}

/** 根据屏幕视口与像素缓冲距离，计算世界坐标系下的扩展可见区 */
export function expandedViewportWorldRect(
  view: ViewportView,
  area: StageArea,
  bufferPx = 220,
): Rect {
  const base = viewportWorldRect(view, { w: Math.max(1, area.w), h: Math.max(1, area.h) });
  const pad = bufferPx / Math.max(0.02, view.zoom);
  return {
    x: base.x - pad,
    y: base.y - pad,
    width: base.width + pad * 2,
    height: base.height + pad * 2,
  };
}

/**
 * 画板级视口剔除：
 * - 当画板数 <= threshold（默认 6）时全部返回，零开销且不改变中小文档行为；
 * - 当画板数 > threshold 时仅返回与扩展视口相交的画板 + 当前活动画板。
 */
export function filterVisiblePages(
  pages: Page[],
  activePageIndex: number,
  view: ViewportView,
  area: StageArea,
  opts: { threshold?: number; bufferPx?: number } = {},
): { visibleIds: Set<string>; culledCount: number } {
  const threshold = opts.threshold ?? 6;
  if (pages.length <= threshold || area.w <= 0 || area.h <= 0) {
    return { visibleIds: new Set(pages.map((p) => p.id)), culledCount: 0 };
  }
  const vp = expandedViewportWorldRect(view, area, opts.bufferPx ?? 240);
  const visibleIds = new Set<string>();
  let culledCount = 0;

  pages.forEach((p, idx) => {
    if (idx === activePageIndex || rectsIntersect({ x: p.x, y: p.y, width: p.width, height: p.height }, vp)) {
      visibleIds.add(p.id);
    } else {
      culledCount += 1;
    }
  });
  return { visibleIds, culledCount };
}

/**
 * 节点级视口剔除（用于大画板命中层与重绘加速）：
 * - 节点数 < threshold（默认 80）时直接返回原数组；
 * - 超过阈值时使用 SpatialIndex 快速查询可视节点，并强制保留当前选中的节点。
 */
export function filterVisibleNodes(
  nodes: SceneNode[],
  spatialIndex: SpatialIndex | null,
  selectedIds: string[],
  view: ViewportView,
  area: StageArea,
  opts: { threshold?: number; bufferPx?: number } = {},
): SceneNode[] {
  const threshold = opts.threshold ?? 80;
  if (nodes.length < threshold || !spatialIndex || area.w <= 0 || area.h <= 0) {
    return nodes;
  }
  const vp = expandedViewportWorldRect(view, area, opts.bufferPx ?? 160);
  const hits = spatialIndex.queryRect(vp);
  const keep = new Set<string>(selectedIds);
  for (const h of hits) keep.add(h.id);
  return nodes.filter((n) => keep.has(n.id));
}
