/**
 * 阵列复制与重复网格引擎（Linear / Grid / Radial Array）：
 * 纯函数实现，支持线性递增位移+旋转+缩放、行列二维网格阵列、环形放射阵列（徽章/表盘/花纹神器）。
 */
import type { SceneNode } from '../shared/design-schema.ts';
import { cloneNodeWithNewIds, newId, nodeBounds, scaleNode, translateNode, unionBounds } from '../shared/design-schema.ts';
import { uniqueName } from './ops.ts';

const r2 = (v: number) => Math.round(v * 100) / 100;

export interface LinearArrayOptions {
  count: number; // 新增副本数（>=1）
  dx: number;
  dy: number;
  rotateStep?: number;
  scaleStep?: number; // 例如 1 表示不变，0.95 表示逐个缩小 5%
}

export interface GridArrayOptions {
  cols: number;
  rows: number;
  gapX: number;
  gapY: number;
}

export interface RadialArrayOptions {
  count: number; // 总个数（含原件，>=2）
  radius: number;
  startAngle?: number; // 起始角（度），默认 -90（正上方）
  sweepAngle?: number; // 扫过角度（度），默认 360
  rotateItems?: boolean; // 是否随角度旋转副本
}

export function createLinearArray(
  nodes: SceneNode[],
  ids: string[],
  opts: LinearArrayOptions,
): { nodes: SceneNode[]; newIds: string[] } {
  const count = Math.max(1, Math.min(200, Math.floor(opts.count)));
  const targets = nodes.filter((n) => ids.includes(n.id));
  if (targets.length === 0) return { nodes, newIds: [] };

  const out = [...nodes];
  const newIds: string[] = [];
  const scaleStep = opts.scaleStep ?? 1;
  const rotateStep = opts.rotateStep ?? 0;

  for (let i = 1; i <= count; i++) {
    const factor = Math.pow(scaleStep, i);
    for (const src of targets) {
      let cloned = cloneNodeWithNewIds(src, () => newId());
      const b = nodeBounds(cloned);
      if (Math.abs(factor - 1) > 0.0001) {
        cloned = scaleNode(cloned, { x: b.x + b.width / 2, y: b.y + b.height / 2 }, factor, factor);
      }
      cloned = translateNode(cloned, r2(opts.dx * i), r2(opts.dy * i));
      if (rotateStep !== 0) {
        cloned = { ...cloned, rotation: r2((cloned.rotation ?? 0) + rotateStep * i) };
      }
      cloned = { ...cloned, name: uniqueName(out, src.name || src.type) };
      out.push(cloned);
      newIds.push(cloned.id);
    }
  }
  return { nodes: out, newIds };
}

export function createGridArray(
  nodes: SceneNode[],
  ids: string[],
  opts: GridArrayOptions,
): { nodes: SceneNode[]; newIds: string[] } {
  const cols = Math.max(1, Math.min(50, Math.floor(opts.cols)));
  const rows = Math.max(1, Math.min(50, Math.floor(opts.rows)));
  const targets = nodes.filter((n) => ids.includes(n.id));
  if (targets.length === 0 || (cols === 1 && rows === 1)) return { nodes, newIds: [] };

  const bounds = unionBounds(targets);
  if (!bounds) return { nodes, newIds: [] };

  const stepX = bounds.width + opts.gapX;
  const stepY = bounds.height + opts.gapY;
  const out = [...nodes];
  const newIds: string[] = [];

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (r === 0 && c === 0) continue; // (0,0) 为原件
      const dx = r2(c * stepX);
      const dy = r2(r * stepY);
      for (const src of targets) {
        let cloned = translateNode(cloneNodeWithNewIds(src, () => newId()), dx, dy);
        cloned = { ...cloned, name: uniqueName(out, src.name || src.type) };
        out.push(cloned);
        newIds.push(cloned.id);
      }
    }
  }
  return { nodes: out, newIds };
}

export function createRadialArray(
  nodes: SceneNode[],
  ids: string[],
  opts: RadialArrayOptions,
): { nodes: SceneNode[]; newIds: string[] } {
  const count = Math.max(2, Math.min(180, Math.floor(opts.count)));
  const targets = nodes.filter((n) => ids.includes(n.id));
  if (targets.length === 0) return { nodes, newIds: [] };

  const bounds = unionBounds(targets);
  if (!bounds) return { nodes, newIds: [] };

  const startDeg = opts.startAngle ?? -90;
  const sweepDeg = opts.sweepAngle ?? 360;
  const startRad = (startDeg * Math.PI) / 180;
  const srcCx = bounds.x + bounds.width / 2;
  const srcCy = bounds.y + bounds.height / 2;

  // 圆心位于原件中心沿起始角反方向 radius 处，使原件自然落在圆周第 0 站位
  const centerX = srcCx - Math.cos(startRad) * opts.radius;
  const centerY = srcCy - Math.sin(startRad) * opts.radius;

  const stepDeg = sweepDeg === 360 ? 360 / count : sweepDeg / (count - 1);
  const out = [...nodes];
  const newIds: string[] = [];

  for (let i = 1; i < count; i++) {
    const angleDeg = startDeg + stepDeg * i;
    const rad = (angleDeg * Math.PI) / 180;
    const tx = centerX + Math.cos(rad) * opts.radius;
    const ty = centerY + Math.sin(rad) * opts.radius;
    const dx = r2(tx - srcCx);
    const dy = r2(ty - srcCy);

    for (const src of targets) {
      let cloned = translateNode(cloneNodeWithNewIds(src, () => newId()), dx, dy);
      if (opts.rotateItems !== false) {
        cloned = { ...cloned, rotation: r2((cloned.rotation ?? 0) + stepDeg * i) };
      }
      cloned = { ...cloned, name: uniqueName(out, src.name || src.type) };
      out.push(cloned);
      newIds.push(cloned.id);
    }
  }
  return { nodes: out, newIds };
}
