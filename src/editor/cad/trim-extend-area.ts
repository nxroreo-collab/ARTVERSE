/**
 * Phase 3 CAD 裁剪修整与工程算料测量纯计算引擎（零 React 依赖）：
 * - TR（修剪）：基于全画布边界线段求交，支持 LineNode 与折线 PathNode 的端段截断与中段分裂修剪
 * - EX（延伸）：基于射线-线段求交，支持 LineNode 与开放 PathNode 两端向最近边界精确延伸
 * - AA（面积/周长/切割总长测量）：复用 vector-engine + clipper-lib，支持对象精准算料与自由多点圈地测面积
 */
import Clipper from 'clipper-lib';
import type { LineNode, PathNode, SceneNode, Unit } from '../../shared/design-schema.ts';
import { newId, unionBounds } from '../../shared/design-schema.ts';
import { unitToMm } from '../../export/types.ts';
import { beziersToPath, pathToBeziers, type BezierAnchor } from '../path.ts';
import { CLIPPER_SCALE, sampleNodeContoursDetailed } from '../vector-engine.ts';
import type { Point2D } from './modal-math.ts';
import { extractNodeSnapGeometry, segmentIntersection, type OsnapSegment } from './osnap.ts';

const r2 = (v: number) => {
  const n = Math.round(v * 100) / 100;
  return Object.is(n, -0) || Math.abs(n) < 1e-9 ? 0 : n;
};

/* ------------------------------------------------------------------ 通用几何辅助 */

function pointToSegmentProj(pt: Point2D, a: Point2D, b: Point2D): { t: number; dist: number; proj: Point2D } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) {
    return { t: 0, dist: Math.hypot(pt.x - a.x, pt.y - a.y), proj: a };
  }
  const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq));
  const proj = { x: a.x + t * dx, y: a.y + t * dy };
  return { t, dist: Math.hypot(pt.x - proj.x, pt.y - proj.y), proj };
}

/** 射线 (origin + s * dir, s > eps) 与闭线段 (seg.x1,y1)-(seg.x2,y2) 求交 */
export function raySegmentIntersection(
  origin: Point2D,
  dir: Point2D,
  seg: OsnapSegment,
): { point: Point2D; s: number } | null {
  const sx = seg.x2 - seg.x1;
  const sy = seg.y2 - seg.y1;
  const denom = dir.x * sy - dir.y * sx;
  if (Math.abs(denom) < 1e-8) return null;

  const qpx = seg.x1 - origin.x;
  const qpy = seg.y1 - origin.y;
  const s = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * dir.y - qpy * dir.x) / denom;
  const eps = 1e-4;
  if (s <= 0.1 || u < -eps || u > 1 + eps) return null;

  return {
    s,
    point: { x: r2(origin.x + s * dir.x), y: r2(origin.y + s * dir.y) },
  };
}

function localToWorld(
  node: Pick<SceneNode, 'x' | 'y' | 'width' | 'height' | 'rotation'>,
  lx: number,
  ly: number,
): Point2D {
  const cx = node.x + node.width / 2;
  const cy = node.y + node.height / 2;
  const deg = node.rotation ?? 0;
  if (!deg || Math.abs(deg) < 1e-6) return { x: node.x + lx, y: node.y + ly };
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = node.x + lx - cx;
  const dy = node.y + ly - cy;
  return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
}

function buildLineNodeFromEndpoints(template: LineNode, p1: Point2D, p2: Point2D, keepId: boolean): LineNode {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const dir: LineNode['dir'] = dx * dy < -1e-6 ? 'trbl' : 'tlbr';
  return {
    ...template,
    id: keepId ? template.id : newId('n'),
    x: r2(Math.min(p1.x, p2.x)),
    y: r2(Math.min(p1.y, p2.y)),
    width: r2(Math.abs(dx)),
    height: r2(Math.abs(dy)),
    dir,
    rotation: 0,
  };
}

function buildPathNodeFromWorldPoints(
  template: PathNode,
  pts: Point2D[],
  closed: boolean,
  keepId: boolean,
): PathNode | null {
  if (pts.length < 2) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const width = Math.max(0.5, r2(maxX - minX));
  const height = Math.max(0.5, r2(maxY - minY));
  const local: BezierAnchor[] = pts.map((p) => ({ x: r2(p.x - minX), y: r2(p.y - minY) }));
  return {
    ...template,
    id: keepId ? template.id : newId('path'),
    x: r2(minX),
    y: r2(minY),
    width,
    height,
    rotation: 0,
    closed,
    d: beziersToPath(local, closed),
  };
}

interface EditableLinearEdge {
  node: LineNode | PathNode;
  edgeIndex: number;
  p1: Point2D;
  p2: Point2D;
  /** 若为 PathNode，保存其完整世界顶点列表与闭合标记 */
  worldPoly?: Point2D[];
  closed?: boolean;
}

/** 提取画布顶层可修剪/可延伸的直线段（LineNode 与纯直线段组成的 PathNode 边） */
function extractEditableEdges(nodes: SceneNode[]): EditableLinearEdge[] {
  const out: EditableLinearEdge[] = [];
  for (const n of nodes) {
    if (n.visible === false || n.locked) continue;
    if (n.type === 'line') {
      const p1 = n.dir === 'trbl' ? localToWorld(n, 0, n.height) : localToWorld(n, 0, 0);
      const p2 = n.dir === 'trbl' ? localToWorld(n, n.width, 0) : localToWorld(n, n.width, n.height);
      if (Math.hypot(p2.x - p1.x, p2.y - p1.y) >= 0.5) {
        out.push({ node: n, edgeIndex: 0, p1, p2 });
      }
      continue;
    }
    if (n.type === 'path') {
      const parsed = pathToBeziers(n.d);
      // 仅对无贝塞尔控制柄的折线路径提供精确线段修剪/延伸
      if (parsed.anchors.length < 2) continue;
      const isPolyline = parsed.anchors.every((a) => !a.inHandle && !a.outHandle);
      if (!isPolyline) continue;
      const worldPts = parsed.anchors.map((a) => localToWorld(n, a.x, a.y));
      const edgeCount = parsed.closed ? worldPts.length : worldPts.length - 1;
      for (let i = 0; i < edgeCount; i++) {
        const a = worldPts[i];
        const b = worldPts[(i + 1) % worldPts.length];
        if (Math.hypot(b.x - a.x, b.y - a.y) >= 0.5) {
          out.push({ node: n, edgeIndex: i, p1: a, p2: b, worldPoly: worldPts, closed: parsed.closed });
        }
      }
    }
  }
  return out;
}

/** 提取所有可见节点的边界线段作为修剪/延伸切割边界（自动排除指定节点自身） */
function collectBoundarySegments(nodes: SceneNode[], excludeNodeId: string): OsnapSegment[] {
  const segs: OsnapSegment[] = [];
  for (const n of nodes) {
    if (n.visible === false || n.id === excludeNodeId) continue;
    // 椭圆/圆使用多边形采样提取离散边界线段，使直线可以修剪或延伸到圆弧边界！
    if (n.type === 'ellipse') {
      const { rings } = sampleNodeContoursDetailed(n);
      for (const { ring, closed } of rings) {
        const cnt = closed ? ring.length : ring.length - 1;
        for (let i = 0; i < cnt; i++) {
          const a = ring[i];
          const b = ring[(i + 1) % ring.length];
          segs.push({
            x1: a.X / CLIPPER_SCALE,
            y1: a.Y / CLIPPER_SCALE,
            x2: b.X / CLIPPER_SCALE,
            y2: b.Y / CLIPPER_SCALE,
            nodeId: n.id,
          });
        }
      }
      continue;
    }
    const g = extractNodeSnapGeometry(n);
    segs.push(...g.segments);
  }
  return segs;
}

/* ------------------------------------------------------------------ 1. TR 修剪引擎 */

export interface CadTrimPreview {
  targetNodeId: string;
  edgeIndex: number;
  removeP1: Point2D;
  removeP2: Point2D;
  /** 修剪后替换原节点的新节点列表（0 个=整段删掉，1 个=截短，2 个=中段剪断分裂） */
  replacementNodes: SceneNode[];
}

/**
 * 计算光标处的 CAD 快捷修剪预览：
 * 找到光标最近的直线/折线段，与画布其余所有图形边界求交，定位光标所在的子段作为待剪除段。
 */
export function computeTrimPreview(
  nodes: SceneNode[],
  cursor: Point2D,
  thresholdWorld: number,
): CadTrimPreview | null {
  const edges = extractEditableEdges(nodes);
  let bestEdge: EditableLinearEdge | null = null;
  let bestProj: { t: number; dist: number } | null = null;

  for (const edge of edges) {
    const p = pointToSegmentProj(cursor, edge.p1, edge.p2);
    if (p.dist <= thresholdWorld && (!bestProj || p.dist < bestProj.dist)) {
      bestEdge = edge;
      bestProj = p;
    }
  }
  if (!bestEdge || !bestProj) return null;

  const boundaries = collectBoundarySegments(nodes, bestEdge.node.id);
  const edgeSeg: OsnapSegment = {
    x1: bestEdge.p1.x,
    y1: bestEdge.p1.y,
    x2: bestEdge.p2.x,
    y2: bestEdge.p2.y,
  };
  const dx = bestEdge.p2.x - bestEdge.p1.x;
  const dy = bestEdge.p2.y - bestEdge.p1.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return null;

  // 收集全部内部交点参数 t ∈ (0.002, 0.998)
  const rawTs: number[] = [0, 1];
  for (const b of boundaries) {
    const hit = segmentIntersection(edgeSeg, b);
    if (!hit) continue;
    const t = ((hit.x - bestEdge.p1.x) * dx + (hit.y - bestEdge.p1.y) * dy) / lenSq;
    if (t > 0.002 && t < 0.998) rawTs.push(t);
  }
  rawTs.sort((a, b) => a - b);
  // 去重相近交点
  const ts: number[] = [];
  for (const t of rawTs) {
    if (ts.length === 0 || t - ts[ts.length - 1] > 1e-3) ts.push(t);
  }

  // 无任何有效交点时，不随意误删整条线（除非是折线的其中一边且用户明确修剪该边）
  if (ts.length <= 2 && bestEdge.node.type === 'line') return null;

  // 定位光标参数 t 落在哪个区间 [t0, t1]
  let segIdx = 0;
  for (let i = 0; i < ts.length - 1; i++) {
    if (bestProj.t >= ts[i] - 1e-4 && bestProj.t <= ts[i + 1] + 1e-4) {
      segIdx = i;
      break;
    }
  }
  const t0 = ts[segIdx];
  const t1 = ts[segIdx + 1];
  const ptAt = (t: number): Point2D => ({ x: r2(bestEdge!.p1.x + dx * t), y: r2(bestEdge!.p1.y + dy * t) });
  const removeP1 = ptAt(t0);
  const removeP2 = ptAt(t1);

  if (bestEdge.node.type === 'line') {
    const replacements: SceneNode[] = [];
    if (t0 > 0.002) {
      replacements.push(buildLineNodeFromEndpoints(bestEdge.node, bestEdge.p1, removeP1, true));
    }
    if (t1 < 0.998) {
      replacements.push(
        buildLineNodeFromEndpoints(bestEdge.node, removeP2, bestEdge.p2, replacements.length === 0),
      );
    }
    return {
      targetNodeId: bestEdge.node.id,
      edgeIndex: 0,
      removeP1,
      removeP2,
      replacementNodes: replacements,
    };
  }

  // PathNode 折线修剪
  const poly = bestEdge.worldPoly!;
  const closed = Boolean(bestEdge.closed);
  const idx = bestEdge.edgeIndex;
  const replacements: SceneNode[] = [];

  if (closed) {
    // 闭合折线剪除一条边的一部分或全部 -> 必然变成一条开放折线
    const afterStart = t1 < 0.998 ? [removeP2] : [];
    const beforeEnd = t0 > 0.002 ? [removeP1] : [];
    const ordered: Point2D[] = [...afterStart];
    for (let k = 1; k <= poly.length; k++) {
      ordered.push(poly[(idx + k) % poly.length]);
    }
    ordered.push(...beforeEnd);
    // 清理首尾连续重合点
    const dedup = ordered.filter((p, i) => i === 0 || Math.hypot(p.x - ordered[i - 1].x, p.y - ordered[i - 1].y) > 0.05);
    const created = buildPathNodeFromWorldPoints(bestEdge.node, dedup, false, true);
    if (created) replacements.push(created);
  } else {
    // 开放折线剪除第 idx 边的 [t0, t1] -> 分为前半段与后半段
    const leftPts = poly.slice(0, idx + 1);
    if (t0 > 0.002) leftPts.push(removeP1);
    const rightPts: Point2D[] = [];
    if (t1 < 0.998) rightPts.push(removeP2);
    rightPts.push(...poly.slice(idx + 1));

    if (leftPts.length >= 2) {
      const pLeft = buildPathNodeFromWorldPoints(bestEdge.node, leftPts, false, true);
      if (pLeft) replacements.push(pLeft);
    }
    if (rightPts.length >= 2) {
      const pRight = buildPathNodeFromWorldPoints(bestEdge.node, rightPts, false, replacements.length === 0);
      if (pRight) replacements.push(pRight);
    }
  }

  return {
    targetNodeId: bestEdge.node.id,
    edgeIndex: idx,
    removeP1,
    removeP2,
    replacementNodes: replacements,
  };
}

/** 将一次修剪预览应用到页面节点列表 */
export function applyTrimPreview(nodes: SceneNode[], preview: CadTrimPreview): SceneNode[] {
  const out: SceneNode[] = [];
  for (const n of nodes) {
    if (n.id === preview.targetNodeId) {
      out.push(...preview.replacementNodes);
    } else {
      out.push(n);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ 2. EX 延伸引擎 */

export interface CadExtendPreview {
  targetNodeId: string;
  fromPoint: Point2D;
  toPoint: Point2D;
  updatedNode: SceneNode;
}

/**
 * 计算光标处的 CAD 快捷延伸预览：
 * 找到光标最近的直线或开放折线端点，沿该端切线方向发射射线与画布其余图形边界求最近交点。
 */
export function computeExtendPreview(
  nodes: SceneNode[],
  cursor: Point2D,
  thresholdWorld: number,
): CadExtendPreview | null {
  const edges = extractEditableEdges(nodes);
  let best: {
    edge: EditableLinearEdge;
    endSide: 'start' | 'end';
    origin: Point2D;
    dir: Point2D;
    dist: number;
  } | null = null;

  for (const edge of edges) {
    // 仅允许延伸 LineNode 或开放 PathNode 的首/尾端边
    if (edge.node.type === 'path' && edge.closed) continue;
    const proj = pointToSegmentProj(cursor, edge.p1, edge.p2);
    if (proj.dist > thresholdWorld) continue;

    const isStartAllowed = edge.node.type === 'line' || edge.edgeIndex === 0;
    const isEndAllowed = edge.node.type === 'line' || edge.edgeIndex === edge.worldPoly!.length - 2;
    if (!isStartAllowed && !isEndAllowed) continue;

    let endSide: 'start' | 'end';
    if (isStartAllowed && isEndAllowed) {
      endSide = proj.t < 0.5 ? 'start' : 'end';
    } else {
      endSide = isStartAllowed ? 'start' : 'end';
    }

    const vx = edge.p2.x - edge.p1.x;
    const vy = edge.p2.y - edge.p1.y;
    const len = Math.hypot(vx, vy);
    if (len < 1e-4) continue;

    const origin = endSide === 'start' ? edge.p1 : edge.p2;
    const dir =
      endSide === 'start'
        ? { x: -vx / len, y: -vy / len }
        : { x: vx / len, y: vy / len };

    if (!best || proj.dist < best.dist) {
      best = { edge, endSide, origin, dir, dist: proj.dist };
    }
  }
  if (!best) return null;

  const boundaries = collectBoundarySegments(nodes, best.edge.node.id);
  let nearest: { point: Point2D; s: number } | null = null;
  for (const seg of boundaries) {
    const hit = raySegmentIntersection(best.origin, best.dir, seg);
    if (hit && (!nearest || hit.s < nearest.s)) {
      nearest = hit;
    }
  }
  if (!nearest) return null;

  let updatedNode: SceneNode;
  if (best.edge.node.type === 'line') {
    const p1 = best.endSide === 'start' ? nearest.point : best.edge.p1;
    const p2 = best.endSide === 'end' ? nearest.point : best.edge.p2;
    updatedNode = buildLineNodeFromEndpoints(best.edge.node, p1, p2, true);
  } else {
    const pts = [...best.edge.worldPoly!];
    if (best.endSide === 'start') pts[0] = nearest.point;
    else pts[pts.length - 1] = nearest.point;
    const built = buildPathNodeFromWorldPoints(best.edge.node, pts, false, true);
    if (!built) return null;
    updatedNode = built;
  }

  return {
    targetNodeId: best.edge.node.id,
    fromPoint: best.origin,
    toPoint: nearest.point,
    updatedNode,
  };
}

/** 将一次延伸预览应用到页面节点列表 */
export function applyExtendPreview(nodes: SceneNode[], preview: CadExtendPreview): SceneNode[] {
  return nodes.map((n) => (n.id === preview.targetNodeId ? preview.updatedNode : n));
}

/* ------------------------------------------------------------------ 3. AA 面积与周长/切割总长测量 */

export interface CadAreaMeasureResult {
  /** 真实几何净面积（文档单位²，已乘 scaleRatio²） */
  areaDocUnitSq: number;
  /** 物理平方米（㎡，用于广告喷绘/板材报价） */
  areaSqMeters: number;
  /** 总周长 / 激光走刀切割总长（文档单位，已乘 scaleRatio） */
  perimeterDocUnit: number;
  /** 物理米（m，用于雕刻机按米计费） */
  perimeterMeters: number;
  /** 外包围盒尺寸（已乘 scaleRatio） */
  boundsWidth: number;
  boundsHeight: number;
  nodeCount: number;
  unit: Unit;
}

/**
 * 计算单个或多个选中对象的真实几何净面积、周长（含开放路径切割总长）与物理平方米/米：
 * - 闭合轮廓使用 Clipper.Area（支持带孔洞多环净面积）
 * - 开放路径计入切割周长，面积为 0
 */
export function measureNodesAreaAndPerimeter(
  nodes: SceneNode[],
  unit: Unit,
  scaleRatio = 1,
): CadAreaMeasureResult {
  const sr = scaleRatio > 0 ? scaleRatio : 1;
  let totalAreaRaw = 0;
  let totalPerimeterRaw = 0;

  for (const n of nodes) {
    if (n.visible === false) continue;
    const { rings } = sampleNodeContoursDetailed(n);
    if (rings.length === 0) {
      // 文本 / 图片 / 表格等非矢量轮廓节点，退化按外包围盒计算用料面积与周长
      totalAreaRaw += n.width * n.height;
      totalPerimeterRaw += 2 * (n.width + n.height);
      continue;
    }
    let nodeSignedArea = 0;
    for (const { ring, closed } of rings) {
      if (ring.length < 2) continue;
      const edgeCount = closed ? ring.length : ring.length - 1;
      for (let i = 0; i < edgeCount; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        totalPerimeterRaw += Math.hypot(b.X - a.X, b.Y - a.Y) / CLIPPER_SCALE;
      }
      if (closed && ring.length >= 3) {
        nodeSignedArea += Clipper.Clipper.Area(ring) / (CLIPPER_SCALE * CLIPPER_SCALE);
      }
    }
    totalAreaRaw += Math.abs(nodeSignedArea);
  }

  const bounds = unionBounds(nodes);
  const areaDocUnitSq = r2(totalAreaRaw * sr * sr);
  const perimeterDocUnit = r2(totalPerimeterRaw * sr);

  const mmFactor = unitToMm(1, unit) * sr; // 1 文档单位对应的真实物理毫米
  const areaSqMeters = Math.round(((totalAreaRaw * mmFactor * mmFactor) / 1_000_000) * 10000) / 10000;
  const perimeterMeters = Math.round(((totalPerimeterRaw * mmFactor) / 1000) * 1000) / 1000;

  return {
    areaDocUnitSq,
    areaSqMeters,
    perimeterDocUnit,
    perimeterMeters,
    boundsWidth: bounds ? r2(bounds.width * sr) : 0,
    boundsHeight: bounds ? r2(bounds.height * sr) : 0,
    nodeCount: nodes.length,
    unit,
  };
}

/** 计算自由多点圈选多边形（AA 逐点圈地）的面积与周长 */
export function measurePolygonAreaAndPerimeter(
  points: Point2D[],
  unit: Unit,
  scaleRatio = 1,
): CadAreaMeasureResult {
  const sr = scaleRatio > 0 ? scaleRatio : 1;
  let areaRaw = 0;
  let perimRaw = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    if (a.x < minX) minX = a.x;
    if (a.y < minY) minY = a.y;
    if (a.x > maxX) maxX = a.x;
    if (a.y > maxY) maxY = a.y;
    if (points.length >= 2) {
      const b = points[(i + 1) % points.length];
      if (points.length >= 3 || i < points.length - 1) {
        perimRaw += Math.hypot(b.x - a.x, b.y - a.y);
      }
      if (points.length >= 3) {
        areaRaw += a.x * b.y - b.x * a.y;
      }
    }
  }
  areaRaw = Math.abs(areaRaw) / 2;

  const mmFactor = unitToMm(1, unit) * sr;
  return {
    areaDocUnitSq: r2(areaRaw * sr * sr),
    areaSqMeters: Math.round(((areaRaw * mmFactor * mmFactor) / 1_000_000) * 10000) / 10000,
    perimeterDocUnit: r2(perimRaw * sr),
    perimeterMeters: Math.round(((perimRaw * mmFactor) / 1000) * 1000) / 1000,
    boundsWidth: Number.isFinite(minX) ? r2((maxX - minX) * sr) : 0,
    boundsHeight: Number.isFinite(minY) ? r2((maxY - minY) * sr) : 0,
    nodeCount: points.length,
    unit,
  };
}
