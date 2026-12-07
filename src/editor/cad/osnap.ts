/**
 * CAD 几何对象特征点捕捉引擎（OSNAP）：
 * 纯计算模块，零 React 依赖，覆盖：
 * - Endpoint（端点 / 角点 / 路径锚点）
 * - Midpoint（线段中点 / 矩形与多边形边中点）
 * - Center（圆心 / 椭圆中心 / 图形几何中心）
 * - Quadrant（圆与椭圆四象限点，含旋转变换）
 * - Intersection（光标附近候选线段的精确几何交点）
 */
import type { Page, Rect, SceneNode } from '../../shared/design-schema.ts';
import { nodeBounds } from '../../shared/design-schema.ts';
import { pathToBeziers } from '../path.ts';

export type OsnapKind = 'endpoint' | 'midpoint' | 'center' | 'quadrant' | 'intersection';

export interface OsnapPoint {
  x: number;
  y: number;
  kind: OsnapKind;
  nodeId?: string;
  label: string;
}

export interface OsnapSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  nodeId?: string;
}

export interface OsnapConfig {
  enabled: boolean;
  thresholdWorld: number;
  kinds?: Partial<Record<OsnapKind, boolean>>;
  includePageCorners?: boolean;
}

const r2 = (v: number) => {
  const n = Math.round(v * 100) / 100;
  return Object.is(n, -0) || Math.abs(n) < 1e-9 ? 0 : n;
};

const KIND_LABELS: Record<OsnapKind, string> = {
  endpoint: '端点',
  midpoint: '中点',
  center: '中心',
  quadrant: '象限点',
  intersection: '交点',
};

/** 捕捉优先级权重（距离相近时数值越小越优先） */
const KIND_PRIORITY: Record<OsnapKind, number> = {
  intersection: 0,
  endpoint: 1,
  midpoint: 2,
  center: 3,
  quadrant: 4,
};

function rotatePointAround(
  pt: { x: number; y: number },
  cx: number,
  cy: number,
  deg: number,
): { x: number; y: number } {
  if (!deg || Math.abs(deg) < 1e-6) return { x: r2(pt.x), y: r2(pt.y) };
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = pt.x - cx;
  const dy = pt.y - cy;
  return {
    x: r2(cx + dx * cos - dy * sin),
    y: r2(cy + dx * sin + dy * cos),
  };
}

function toWorldPoint(
  node: Pick<SceneNode, 'x' | 'y' | 'width' | 'height' | 'rotation'>,
  localX: number,
  localY: number,
): { x: number; y: number } {
  const cx = node.x + node.width / 2;
  const cy = node.y + node.height / 2;
  return rotatePointAround({ x: node.x + localX, y: node.y + localY }, cx, cy, node.rotation ?? 0);
}

/** 提取单个节点（含递归子节点）的 OSNAP 几何特征点与候选线段 */
export function extractNodeSnapGeometry(node: SceneNode): {
  points: OsnapPoint[];
  segments: OsnapSegment[];
} {
  if (node.visible === false) return { points: [], segments: [] };
  const points: OsnapPoint[] = [];
  const segments: OsnapSegment[] = [];

  if (node.type === 'group' || node.type === 'bool') {
    const b = nodeBounds(node);
    points.push({
      x: r2(b.x + b.width / 2),
      y: r2(b.y + b.height / 2),
      kind: 'center',
      nodeId: node.id,
      label: KIND_LABELS.center,
    });
    for (const child of node.children) {
      const sub = extractNodeSnapGeometry(child);
      points.push(...sub.points);
      segments.push(...sub.segments);
    }
    return { points, segments };
  }

  const w = node.width;
  const h = node.height;
  const cx = r2(node.x + w / 2);
  const cy = r2(node.y + h / 2);

  if (node.type === 'line') {
    const p1 = node.dir === 'trbl' ? toWorldPoint(node, 0, h) : toWorldPoint(node, 0, 0);
    const p2 = node.dir === 'trbl' ? toWorldPoint(node, w, 0) : toWorldPoint(node, w, h);
    const mid = { x: r2((p1.x + p2.x) / 2), y: r2((p1.y + p2.y) / 2) };
    points.push(
      { ...p1, kind: 'endpoint', nodeId: node.id, label: KIND_LABELS.endpoint },
      { ...p2, kind: 'endpoint', nodeId: node.id, label: KIND_LABELS.endpoint },
      { ...mid, kind: 'midpoint', nodeId: node.id, label: KIND_LABELS.midpoint },
    );
    segments.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, nodeId: node.id });
    return { points, segments };
  }

  if (node.type === 'ellipse') {
    points.push({ x: cx, y: cy, kind: 'center', nodeId: node.id, label: '圆心' });
    const quads = [
      toWorldPoint(node, w / 2, 0),
      toWorldPoint(node, w, h / 2),
      toWorldPoint(node, w / 2, h),
      toWorldPoint(node, 0, h / 2),
    ];
    for (const q of quads) {
      points.push({ ...q, kind: 'quadrant', nodeId: node.id, label: KIND_LABELS.quadrant });
    }
    return { points, segments };
  }

  if (node.type === 'polygon') {
    const inner = node.innerRatio ?? 1;
    const count = node.sides * (inner < 1 ? 2 : 1);
    const verts: { x: number; y: number }[] = [];
    for (let i = 0; i < count; i++) {
      const angle = (i * Math.PI * 2) / count - Math.PI / 2;
      const r = i % 2 ? inner : 1;
      const lx = ((1 + r * Math.cos(angle)) * w) / 2;
      const ly = ((1 + r * Math.sin(angle)) * h) / 2;
      verts.push(toWorldPoint(node, lx, ly));
    }
    points.push({ x: cx, y: cy, kind: 'center', nodeId: node.id, label: KIND_LABELS.center });
    for (let i = 0; i < verts.length; i++) {
      const a = verts[i];
      const b = verts[(i + 1) % verts.length];
      points.push({ ...a, kind: 'endpoint', nodeId: node.id, label: KIND_LABELS.endpoint });
      points.push({
        x: r2((a.x + b.x) / 2),
        y: r2((a.y + b.y) / 2),
        kind: 'midpoint',
        nodeId: node.id,
        label: KIND_LABELS.midpoint,
      });
      segments.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, nodeId: node.id });
    }
    return { points, segments };
  }

  if (node.type === 'path' || node.type === 'brushPath') {
    const d = node.type === 'brushPath' ? node.d : node.d;
    const parsed = pathToBeziers(d);
    const worldAnchors = parsed.anchors.map((a) => toWorldPoint(node, a.x, a.y));
    points.push({ x: cx, y: cy, kind: 'center', nodeId: node.id, label: KIND_LABELS.center });
    for (let i = 0; i < worldAnchors.length; i++) {
      const a = worldAnchors[i];
      points.push({ ...a, kind: 'endpoint', nodeId: node.id, label: KIND_LABELS.endpoint });
      const nextIdx = i + 1 < worldAnchors.length ? i + 1 : parsed.closed ? 0 : -1;
      if (nextIdx >= 0 && worldAnchors.length >= 2) {
        const anchorA = parsed.anchors[i];
        const anchorB = parsed.anchors[nextIdx];
        // 仅对直线段提取中点与线段求交候选，避免曲线段误算直线交点
        if (!anchorA.outHandle && !anchorB.inHandle) {
          const b = worldAnchors[nextIdx];
          points.push({
            x: r2((a.x + b.x) / 2),
            y: r2((a.y + b.y) / 2),
            kind: 'midpoint',
            nodeId: node.id,
            label: KIND_LABELS.midpoint,
          });
          segments.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, nodeId: node.id });
        }
      }
    }
    return { points, segments };
  }

  // 矩形 / 文本 / 图片 / 表格 / 像素层：四角点 + 四边中点 + 中心
  const corners = [
    toWorldPoint(node, 0, 0),
    toWorldPoint(node, w, 0),
    toWorldPoint(node, w, h),
    toWorldPoint(node, 0, h),
  ];
  points.push({ x: cx, y: cy, kind: 'center', nodeId: node.id, label: KIND_LABELS.center });
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    points.push({ ...a, kind: 'endpoint', nodeId: node.id, label: KIND_LABELS.endpoint });
    points.push({
      x: r2((a.x + b.x) / 2),
      y: r2((a.y + b.y) / 2),
      kind: 'midpoint',
      nodeId: node.id,
      label: KIND_LABELS.midpoint,
    });
    segments.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, nodeId: node.id });
  }
  return { points, segments };
}

/** 计算两条闭线段的几何交点（不含共线重合，端点重合交点返回交点坐标） */
export function segmentIntersection(a: OsnapSegment, b: OsnapSegment): { x: number; y: number } | null {
  const dx1 = a.x2 - a.x1;
  const dy1 = a.y2 - a.y1;
  const dx2 = b.x2 - b.x1;
  const dy2 = b.y2 - b.y1;
  const denom = dx1 * dy2 - dy1 * dx2;
  if (Math.abs(denom) < 1e-8) return null;

  const dx3 = b.x1 - a.x1;
  const dy3 = b.y1 - a.y1;
  const t = (dx3 * dy2 - dy3 * dx2) / denom;
  const u = (dx3 * dy1 - dy3 * dx1) / denom;
  const eps = 1e-5;
  if (t < -eps || t > 1 + eps || u < -eps || u > 1 + eps) return null;

  return {
    x: r2(a.x1 + t * dx1),
    y: r2(a.y1 + t * dy1),
  };
}

function pointNearRect(pt: { x: number; y: number }, rect: Rect, pad: number): boolean {
  return (
    pt.x >= rect.x - pad &&
    pt.x <= rect.x + rect.width + pad &&
    pt.y >= rect.y - pad &&
    pt.y <= rect.y + rect.height + pad
  );
}

function pointToSegmentDistSq(px: number, py: number, s: OsnapSegment): number {
  const dx = s.x2 - s.x1;
  const dy = s.y2 - s.y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) {
    const ex = px - s.x1;
    const ey = py - s.y1;
    return ex * ex + ey * ey;
  }
  const t = Math.max(0, Math.min(1, ((px - s.x1) * dx + (py - s.y1) * dy) / lenSq));
  const cx = s.x1 + t * dx;
  const cy = s.y1 + t * dy;
  return (px - cx) * (px - cx) + (py - cy) * (py - cy);
}

/**
 * 在光标附近查找最佳 CAD 几何特征捕捉点：
 * - 先用包围盒粗筛（大场景也能保持 < 2ms）
 * - 仅对靠近光标的候选线段两两求交
 * - 同距离范围内按 交点 > 端点 > 中点 > 圆心/中心 > 象限点 排序
 */
export function findNearestOsnap(
  cursor: { x: number; y: number },
  nodes: SceneNode[],
  config: OsnapConfig,
  opts?: {
    excludeIds?: ReadonlySet<string>;
    page?: Pick<Page, 'x' | 'y' | 'width' | 'height'>;
    extraPoints?: OsnapPoint[];
  },
): OsnapPoint | null {
  if (!config.enabled || config.thresholdWorld <= 0) return null;
  const tol = config.thresholdWorld;
  const kinds: Record<OsnapKind, boolean> = {
    endpoint: config.kinds?.endpoint ?? true,
    midpoint: config.kinds?.midpoint ?? true,
    center: config.kinds?.center ?? true,
    quadrant: config.kinds?.quadrant ?? true,
    intersection: config.kinds?.intersection ?? true,
  };

  const candidates: OsnapPoint[] = [];
  const nearSegments: OsnapSegment[] = [];
  const exclude = opts?.excludeIds;

  // 包围盒粗筛膨胀半径（兼容旋转后略超出轴对齐包围盒）
  const pad = tol * 2.5;

  for (const n of nodes) {
    if (n.visible === false) continue;
    if (exclude?.has(n.id)) continue;
    const b = nodeBounds(n);
    const rotExtra = n.rotation ? Math.hypot(b.width, b.height) * 0.5 : 0;
    if (!pointNearRect(cursor, b, pad + rotExtra)) continue;

    const geom = extractNodeSnapGeometry(n);
    for (const p of geom.points) {
      if (kinds[p.kind]) candidates.push(p);
    }
    if (kinds.intersection) {
      const segTolSq = (tol * 2) * (tol * 2);
      for (const seg of geom.segments) {
        if (pointToSegmentDistSq(cursor.x, cursor.y, seg) <= segTolSq) {
          nearSegments.push(seg);
        }
      }
    }
  }

  // 可选：画板四角、边中点与中心
  if (opts?.page && (config.includePageCorners ?? true)) {
    const p = opts.page;
    const pc = [
      { x: p.x, y: p.y },
      { x: p.x + p.width, y: p.y },
      { x: p.x + p.width, y: p.y + p.height },
      { x: p.x, y: p.y + p.height },
    ];
    if (kinds.endpoint) {
      for (const c of pc) candidates.push({ x: r2(c.x), y: r2(c.y), kind: 'endpoint', label: '画板角点' });
    }
    if (kinds.midpoint) {
      candidates.push(
        { x: r2(p.x + p.width / 2), y: r2(p.y), kind: 'midpoint', label: '画板中点' },
        { x: r2(p.x + p.width), y: r2(p.y + p.height / 2), kind: 'midpoint', label: '画板中点' },
        { x: r2(p.x + p.width / 2), y: r2(p.y + p.height), kind: 'midpoint', label: '画板中点' },
        { x: r2(p.x), y: r2(p.y + p.height / 2), kind: 'midpoint', label: '画板中点' },
      );
    }
    if (kinds.center) {
      candidates.push({
        x: r2(p.x + p.width / 2),
        y: r2(p.y + p.height / 2),
        kind: 'center',
        label: '画板中心',
      });
    }
  }

  if (opts?.extraPoints) {
    for (const ep of opts.extraPoints) {
      if (kinds[ep.kind]) candidates.push(ep);
    }
  }

  // 局部候选线段两两求交（限制上限防止极端密集路径卡顿）
  if (kinds.intersection && nearSegments.length >= 2) {
    const capped = nearSegments.slice(0, 40);
    for (let i = 0; i < capped.length; i++) {
      for (let j = i + 1; j < capped.length; j++) {
        // 同一图形相邻边端点重合不算“新交点”，已由 endpoint 覆盖
        if (capped[i].nodeId && capped[i].nodeId === capped[j].nodeId) continue;
        const hit = segmentIntersection(capped[i], capped[j]);
        if (hit) {
          candidates.push({
            x: hit.x,
            y: hit.y,
            kind: 'intersection',
            label: KIND_LABELS.intersection,
          });
        }
      }
    }
  }

  let best: OsnapPoint | null = null;
  let bestScore = Infinity;

  for (const pt of candidates) {
    const d = Math.hypot(pt.x - cursor.x, pt.y - cursor.y);
    if (d > tol) continue;
    // 在极近距离内通过微小优先级偏置，使交点/端点优于中心/象限点
    const score = d + KIND_PRIORITY[pt.kind] * (tol * 0.06);
    if (score < bestScore) {
      bestScore = score;
      best = pt;
    }
  }

  return best;
}
