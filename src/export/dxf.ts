/**
 * 工业级激光切割 / CNC 雕刻 / 广告标识 DXF 矢量导出器（纯 TypeScript，零外部依赖）：
 * - 双版本标准：
 *   · R12 (AC1009，默认)：兼容柏楚 CypCut / 睿达 RDWorks / CorelDRAW / 各类老款切割机
 *   · R2000 (AC1015)：输出轻量 LWPOLYLINE 与原生 ELLIPSE，文件体积更小、现代 CAD 原生识别
 * - 原生几何实体直出（杜绝圆/圆角被离散碎段导致激光头抖动）：
 *   · 正圆（EllipseNode 宽高相等）→ 原生 CIRCLE
 *   · 椭圆（R2000 模式）→ 原生 ELLIPSE（支持任意旋转）
 *   · 直线（LineNode）→ 原生 LINE
 *   · 圆角矩形（RectNode cornerRadius > 0）→ 带精确 90° 圆弧凸度 bulge（组码 42）的闭合 POLYLINE / LWPOLYLINE
 *   · 路径（PathNode）→ 保留圆弧 A 为精确 bulge，贝塞尔曲线按工业弦高容差（默认 0.05mm）自适应细分
 * - 工业工艺图层自动分离与 ACI 配色：CUTCONTOUR（刀线/红）、SCORE（折痕/绿）、ENGRAVE（雕刻/青）、REGMARK（套准/蓝）、DIMENSION（标注/黄）、专色层
 * - 支持工程比例尺 1:N 还原为 1:1 物理毫米，并精确统计总切割长度（mm）与实体构成
 */
import svgpath from 'svgpath';
import type {
  DesignDocument,
  EllipseNode,
  LineNode,
  PathNode,
  PolygonNode,
  RectNode,
  SceneNode,
} from '../shared/design-schema.ts';
import { sampleNodeContours } from '../editor/vector-engine.ts';
import { nodeBounds } from '../shared/design-schema.ts';
import { unitToMm } from './types.ts';

const SCALE = 1000;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r6 = (v: number) => Math.round(v * 1_000_000) / 1_000_000;
const QUARTER_CIRCLE_BULGE = Math.SQRT2 - 1; // tan(pi / 8) ≈ 0.41421356

export type DxfVersion = 'R12' | 'R2000';

export interface DxfExportOptions {
  pageIndex?: number;
  /** DXF 版本：R12（AC1009，默认最大兼容）或 R2000（AC1015，原生 LWPOLYLINE + ELLIPSE） */
  version?: DxfVersion;
  /** 仅导出刀版 / 折痕 / 雕刻 / 套准 / 专色工艺层 */
  cutOnly?: boolean;
  /** 贝塞尔曲线自适应弦高容差（mm，默认 0.05mm 工业级精度） */
  chordToleranceMm?: number;
  /** 是否自动乘以文档工程比例尺（canvas.scaleRatio）输出 1:1 真实物理毫米，默认 true */
  applyScaleRatio?: boolean;
  /** 是否额外输出画板外框到 ARTBOARD 辅助层（默认 false） */
  includeArtboardFrame?: boolean;
}

export interface DxfEntityBreakdown {
  LINE: number;
  CIRCLE: number;
  ARC: number;
  ELLIPSE: number;
  POLYLINE: number;
  LWPOLYLINE: number;
}

export interface DxfExportResult {
  dxf: string;
  version: DxfVersion;
  entityCount: number;
  entityBreakdown: DxfEntityBreakdown;
  layers: string[];
  /** 全部输出轮廓的总切割/走刀长度（mm） */
  totalCutLengthMm: number;
  warnings: string[];
}

interface Pt {
  x: number;
  y: number;
}

interface BulgeVertex {
  x: number;
  y: number;
  /** 当前顶点到下一顶点之间的圆弧凸度 tan(sweep/4)，直线段为 0 */
  bulge?: number;
}

const LAYER_COLORS: Record<string, number> = {
  '0': 7,
  CUTCONTOUR: 1, // 红：外轮廓切割刀线
  DIMENSION: 2, // 黄：工程尺寸标注
  SCORE: 3, // 绿：压痕 / 折痕 / 半切
  ENGRAVE: 4, // 青：表面雕刻 / 打标
  REGMARK: 5, // 蓝：巡边套准靶标
  ARTWORK: 7, // 白/黑：常规矢量图稿
  ARTBOARD: 8, // 灰：画板参考边界
};

function layerForNode(node: SceneNode): string {
  const spot = (node as { spotColor?: string }).spotColor;
  if (spot) {
    const normalized = spot.replace(/[^a-zA-Z0-9_-]/g, '_').toUpperCase();
    if (normalized === 'ARTBOARD') return 'ARTBOARD';
    return normalized;
  }
  const name = (node.name ?? '').toLowerCase();
  if (name.includes('板材有效区') || name.includes('artboard')) {
    return 'ARTBOARD';
  }
  if (name.includes('套准') || name.includes('靶标') || name.includes('regmark') || name.includes('reg_mark')) {
    return 'REGMARK';
  }
  if (name.includes('刀线') || name.includes('cut') || name.includes('die') || name.includes('割')) {
    return 'CUTCONTOUR';
  }
  if (name.includes('折痕') || name.includes('压痕') || name.includes('半切') || name.includes('score') || name.includes('crease')) {
    return 'SCORE';
  }
  if (name.includes('雕刻') || name.includes('打标') || name.includes('engrave') || name.includes('etch')) {
    return 'ENGRAVE';
  }
  if (name.includes('标注') || name.includes('尺寸') || name.includes('dim')) {
    return 'DIMENSION';
  }
  if (
    'stroke' in node &&
    node.stroke &&
    'dash' in node.stroke &&
    Array.isArray(node.stroke.dash) &&
    node.stroke.dash.length > 0 &&
    (!('fill' in node) || node.fill.kind === 'none')
  ) {
    return 'SCORE';
  }
  return 'ARTWORK';
}

function isProcessLayer(layer: string): boolean {
  return layer !== 'ARTWORK' && layer !== 'ARTBOARD' && layer !== 'DIMENSION';
}

type VectorItem = { node: SceneNode; layer: string; transform: (point: Pt) => Pt; rotation: number };

function collectLeafVectors(
  nodes: SceneNode[],
  out: VectorItem[],
  transform: VectorItem['transform'] = (point) => point,
  rotation = 0,
): void {
  for (const n of nodes) {
    if (n.visible === false) continue;
    if (n.type === 'group') {
      if (n.rotation) {
        const angle = n.rotation;
        const bounds = nodeBounds(n);
        const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
        collectLeafVectors(n.children, out, (point) => transform(rotatePoint(point, center, angle)), rotation + angle);
      } else {
        collectLeafVectors(n.children, out, transform, rotation);
      }
      continue;
    }
    if (n.type === 'text' || n.type === 'image' || n.type === 'raster') continue;
    out.push({ node: n, layer: layerForNode(n), transform, rotation });
  }
}

function hasVisibleText(nodes: SceneNode[]): boolean {
  for (const n of nodes) {
    if (n.visible === false) continue;
    if (n.type === 'text' && n.text.trim()) return true;
    if (n.type === 'group' && hasVisibleText(n.children)) return true;
  }
  return false;
}

function rotatePoint(pt: Pt, center: Pt, deg: number): Pt {
  if (!deg || Math.abs(deg) < 1e-6) return pt;
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = pt.x - center.x;
  const dy = pt.y - center.y;
  return { x: center.x + dx * c - dy * s, y: center.y + dx * s + dy * c };
}

/** 根据弦高容差对三次贝塞尔曲线自适应细分（De Casteljau） */
function flattenCubicAdaptive(p0: Pt, p1: Pt, p2: Pt, p3: Pt, tol: number, out: Pt[], depth = 0): void {
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const lenSq = dx * dx + dy * dy;
  let maxDistSq: number;
  if (lenSq < 1e-9) {
    maxDistSq = Math.max(
      (p1.x - p0.x) ** 2 + (p1.y - p0.y) ** 2,
      (p2.x - p0.x) ** 2 + (p2.y - p0.y) ** 2,
    );
  } else {
    const d1 = Math.abs((p1.x - p0.x) * dy - (p1.y - p0.y) * dx);
    const d2 = Math.abs((p2.x - p0.x) * dy - (p2.y - p0.y) * dx);
    maxDistSq = (Math.max(d1, d2) ** 2) / lenSq;
  }
  if (maxDistSq <= tol * tol || depth >= 12) {
    out.push(p3);
    return;
  }
  const p01 = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
  const p12 = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  const p23 = { x: (p2.x + p3.x) / 2, y: (p2.y + p3.y) / 2 };
  const p012 = { x: (p01.x + p12.x) / 2, y: (p01.y + p12.y) / 2 };
  const p123 = { x: (p12.x + p23.x) / 2, y: (p12.y + p23.y) / 2 };
  const mid = { x: (p012.x + p123.x) / 2, y: (p012.y + p123.y) / 2 };
  flattenCubicAdaptive(p0, p01, p012, mid, tol, out, depth + 1);
  flattenCubicAdaptive(mid, p123, p23, p3, tol, out, depth + 1);
}

/** SVG 圆弧终点参数化 → 中心参数化（仅用于等半径圆弧直出精确 DXF bulge） */
function svgCircularArcBulge(
  p0: Pt,
  p1: Pt,
  r: number,
  largeArcFlag: number,
  sweepFlag: number,
): number | null {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-6 || r < 1e-6) return null;
  const radius = Math.max(r, chord / 2);
  const sinHalf = Math.min(1, chord / (2 * radius));
  let sweep = 2 * Math.asin(sinHalf);
  if (largeArcFlag) sweep = 2 * Math.PI - sweep;
  // SVG 坐标系 Y 向下：sweepFlag=1 为顺时针；翻转到 CAD 坐标系（Y 向上）后变成逆时针（正 bulge）
  const signedSweep = sweepFlag ? sweep : -sweep;
  const bulge = Math.tan(signedSweep / 4);
  return Number.isFinite(bulge) ? bulge : null;
}

/** 解析 SVG PathNode 为若干带可选 bulge 的 CAD 轮廓（保留圆弧 A 为真圆弧，贝塞尔自适应细分） */
function parsePathNodeToContours(
  node: PathNode,
  toCad: (pt: Pt) => Pt,
  tolMm: number,
  docUnitsPerMm: number,
): { vertices: BulgeVertex[]; closed: boolean }[] {
  const contours: { vertices: BulgeVertex[]; closed: boolean }[] = [];
  const center: Pt = { x: node.x + node.width / 2, y: node.y + node.height / 2 };
  const deg = node.rotation ?? 0;
  const tolDoc = Math.max(0.01, tolMm * docUnitsPerMm);
  const toWorld = (lx: number, ly: number) => rotatePoint({ x: node.x + lx, y: node.y + ly }, center, deg);

  let curContour: BulgeVertex[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let closed = false;

  const flush = (isClosed: boolean) => {
    if (curContour.length >= 2) {
      // 若闭合且首尾重合，合入首点避免重复零长段
      if (isClosed && curContour.length >= 3) {
        const first = curContour[0];
        const last = curContour[curContour.length - 1];
        if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-4 && !last.bulge) {
          curContour.pop();
        }
      }
      if (curContour.length >= 2) {
        contours.push({ vertices: curContour, closed: isClosed });
      }
    }
    curContour = [];
    closed = false;
  };

  try {
    const parsed = svgpath(node.d).abs().unshort();
    parsed.iterate((seg) => {
      const cmd = seg[0];
      if (cmd === 'M') {
        flush(closed);
        cx = Number(seg[1]);
        cy = Number(seg[2]);
        sx = cx;
        sy = cy;
        closed = false;
        const p = toCad(toWorld(cx, cy));
        curContour.push({ x: p.x, y: p.y });
      } else if (cmd === 'L') {
        cx = Number(seg[1]);
        cy = Number(seg[2]);
        const p = toCad(toWorld(cx, cy));
        curContour.push({ x: p.x, y: p.y });
      } else if (cmd === 'H') {
        cx = Number(seg[1]);
        const p = toCad(toWorld(cx, cy));
        curContour.push({ x: p.x, y: p.y });
      } else if (cmd === 'V') {
        cy = Number(seg[1]);
        const p = toCad(toWorld(cx, cy));
        curContour.push({ x: p.x, y: p.y });
      } else if (cmd === 'C') {
        const p0 = { x: cx, y: cy };
        const p1 = { x: Number(seg[1]), y: Number(seg[2]) };
        const p2 = { x: Number(seg[3]), y: Number(seg[4]) };
        const p3 = { x: Number(seg[5]), y: Number(seg[6]) };
        const pts: Pt[] = [];
        flattenCubicAdaptive(p0, p1, p2, p3, tolDoc, pts);
        for (const pt of pts) {
          const cp = toCad(toWorld(pt.x, pt.y));
          curContour.push({ x: cp.x, y: cp.y });
        }
        cx = p3.x;
        cy = p3.y;
      } else if (cmd === 'Q') {
        const p0 = { x: cx, y: cy };
        const q = { x: Number(seg[1]), y: Number(seg[2]) };
        const p3 = { x: Number(seg[3]), y: Number(seg[4]) };
        const c1 = { x: p0.x + (2 / 3) * (q.x - p0.x), y: p0.y + (2 / 3) * (q.y - p0.y) };
        const c2 = { x: p3.x + (2 / 3) * (q.x - p3.x), y: p3.y + (2 / 3) * (q.y - p3.y) };
        const pts: Pt[] = [];
        flattenCubicAdaptive(p0, c1, c2, p3, tolDoc, pts);
        for (const pt of pts) {
          const cp = toCad(toWorld(pt.x, pt.y));
          curContour.push({ x: cp.x, y: cp.y });
        }
        cx = p3.x;
        cy = p3.y;
      } else if (cmd === 'A') {
        const rx = Math.abs(Number(seg[1]));
        const ry = Math.abs(Number(seg[2]));
        const largeArc = Number(seg[4]);
        const sweep = Number(seg[5]);
        const ex = Number(seg[6]);
        const ey = Number(seg[7]);
        const isCircular = Math.abs(rx - ry) <= Math.max(1e-3, rx * 1e-3);
        const bulge = isCircular ? svgCircularArcBulge({ x: cx, y: cy }, { x: ex, y: ey }, rx, largeArc, sweep) : null;
        if (bulge !== null && curContour.length > 0) {
          curContour[curContour.length - 1].bulge = bulge;
          const endCad = toCad(toWorld(ex, ey));
          curContour.push({ x: endCad.x, y: endCad.y });
        } else {
          // 非等半径椭圆弧：委托 svgpath 转三次贝塞尔后自适应细分
          const sub = svgpath(`M ${cx} ${cy} A ${seg.slice(1).join(' ')}`).unarc();
          let lx = cx;
          let ly = cy;
          sub.iterate((s) => {
            if (s[0] === 'C') {
              const pts: Pt[] = [];
              flattenCubicAdaptive(
                { x: lx, y: ly },
                { x: Number(s[1]), y: Number(s[2]) },
                { x: Number(s[3]), y: Number(s[4]) },
                { x: Number(s[5]), y: Number(s[6]) },
                tolDoc,
                pts,
              );
              for (const pt of pts) {
                const cp = toCad(toWorld(pt.x, pt.y));
                curContour.push({ x: cp.x, y: cp.y });
              }
              lx = Number(s[5]);
              ly = Number(s[6]);
            }
          });
        }
        cx = ex;
        cy = ey;
      } else if (cmd === 'Z' || cmd === 'z') {
        closed = true;
        cx = sx;
        cy = sy;
        flush(true);
      }
    });
    flush(closed || Boolean(node.closed));
  } catch {
    return [];
  }
  return contours;
}

/** 计算带 bulge 凸度的线段真实物理长度（mm） */
function bulgeSegmentLength(a: BulgeVertex, b: BulgeVertex): number {
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  if (chord < 1e-9) return 0;
  const bulge = a.bulge ?? 0;
  if (Math.abs(bulge) < 1e-7) return chord;
  const theta = 4 * Math.atan(Math.abs(bulge));
  const halfSin = Math.sin(theta / 2);
  if (halfSin < 1e-9) return chord;
  const radius = chord / (2 * halfSin);
  return radius * theta;
}

function polylineLengthMm(vertices: BulgeVertex[], closed: boolean): number {
  if (vertices.length < 2) return 0;
  let sum = 0;
  for (let i = 0; i < vertices.length - 1; i += 1) {
    sum += bulgeSegmentLength(vertices[i], vertices[i + 1]);
  }
  if (closed) {
    sum += bulgeSegmentLength(vertices[vertices.length - 1], vertices[0]);
  }
  return sum;
}

/** Ramanujan 椭圆周长近似（误差 < 0.0001%） */
function ellipsePerimeterMm(rx: number, ry: number): number {
  const h = ((rx - ry) ** 2) / ((rx + ry) ** 2);
  return Math.PI * (rx + ry) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
}

export function buildDxfFromDocument(
  doc: DesignDocument,
  opts: DxfExportOptions = {},
): DxfExportResult {
  const version: DxfVersion = opts.version === 'R2000' ? 'R2000' : 'R12';
  const breakdown: DxfEntityBreakdown = { LINE: 0, CIRCLE: 0, ARC: 0, ELLIPSE: 0, POLYLINE: 0, LWPOLYLINE: 0 };
  const page = doc.pages[opts.pageIndex ?? 0] ?? doc.pages[0];
  if (!page) {
    return {
      dxf: '',
      version,
      entityCount: 0,
      entityBreakdown: breakdown,
      layers: [],
      totalCutLengthMm: 0,
      warnings: ['画板为空'],
    };
  }

  const unit = doc.canvas.unit;
  const scaleFactor = opts.applyScaleRatio !== false && doc.canvas.scaleRatio && doc.canvas.scaleRatio > 0 ? doc.canvas.scaleRatio : 1;
  const toMmScalar = (v: number) => unitToMm(v, unit) * scaleFactor;
  const mmPerDocUnit = toMmScalar(1);
  const docUnitsPerMm = mmPerDocUnit > 0 ? 1 / mmPerDocUnit : 1;
  const chordToleranceMm = Math.max(0.005, Math.min(2, opts.chordToleranceMm ?? 0.05));
  const pageH = page.height;

  const worldToCadMm = (pt: Pt): Pt => ({
    x: r3(toMmScalar(pt.x - page.x)),
    y: r3(toMmScalar(pageH - (pt.y - page.y))),
  });

  const items: VectorItem[] = [];
  collectLeafVectors(page.nodes, items);
  const filtered = opts.cutOnly ? items.filter((it) => isProcessLayer(it.layer)) : items;

  const layerSet = new Set<string>(['0', 'ARTWORK', 'CUTCONTOUR']);
  const entities: string[] = [];
  const warnings: string[] = [];
  let entityCount = 0;
  let totalCutLengthMm = 0;

  if (hasVisibleText(page.nodes)) {
    warnings.push('DXF 仅输出矢量几何轮廓，文字请先「轮廓化为路径」或启用自动转曲后再导出。');
  }

  let nextHandle = 16;
  const allocHandle = () => (nextHandle++).toString(16).toUpperCase();
  const handlePair = (): string[] => (version === 'R2000' ? ['5', allocHandle()] : []);

  const emitLine = (layer: string, p1: Pt, p2: Pt) => {
    layerSet.add(layer);
    entityCount += 1;
    breakdown.LINE += 1;
    totalCutLengthMm += Math.hypot(p2.x - p1.x, p2.y - p1.y);
    entities.push(
      '0', 'LINE',
      ...handlePair(),
      '8', layer,
      '10', String(r3(p1.x)), '20', String(r3(p1.y)), '30', '0',
      '11', String(r3(p2.x)), '21', String(r3(p2.y)), '31', '0',
    );
  };

  const emitCircle = (layer: string, center: Pt, radiusMm: number) => {
    layerSet.add(layer);
    entityCount += 1;
    breakdown.CIRCLE += 1;
    totalCutLengthMm += 2 * Math.PI * radiusMm;
    entities.push(
      '0', 'CIRCLE',
      ...handlePair(),
      '8', layer,
      '10', String(r3(center.x)), '20', String(r3(center.y)), '30', '0',
      '40', String(r3(radiusMm)),
    );
  };

  const emitEllipseR2000 = (layer: string, center: Pt, majorVec: Pt, minorToMajorRatio: number) => {
    layerSet.add(layer);
    entityCount += 1;
    breakdown.ELLIPSE += 1;
    const majorR = Math.hypot(majorVec.x, majorVec.y);
    totalCutLengthMm += ellipsePerimeterMm(majorR, majorR * minorToMajorRatio);
    entities.push(
      '0', 'ELLIPSE',
      ...handlePair(),
      '8', layer,
      '10', String(r3(center.x)), '20', String(r3(center.y)), '30', '0',
      '11', String(r6(majorVec.x)), '21', String(r6(majorVec.y)), '31', '0',
      '40', String(r6(minorToMajorRatio)),
      '41', '0',
      '42', String(r6(Math.PI * 2)),
    );
  };

  const emitPolyline = (layer: string, vertices: BulgeVertex[], closed: boolean) => {
    if (vertices.length < 2) return;
    layerSet.add(layer);
    entityCount += 1;
    totalCutLengthMm += polylineLengthMm(vertices, closed);
    const flags = closed ? 1 : 0;

    if (version === 'R2000') {
      breakdown.LWPOLYLINE += 1;
      entities.push(
        '0', 'LWPOLYLINE',
        ...handlePair(),
        '8', layer,
        '90', String(vertices.length),
        '70', String(flags),
      );
      for (const v of vertices) {
        entities.push('10', String(r3(v.x)), '20', String(r3(v.y)));
        if (v.bulge && Math.abs(v.bulge) > 1e-7) {
          entities.push('42', String(r6(v.bulge)));
        }
      }
      return;
    }

    breakdown.POLYLINE += 1;
    entities.push('0', 'POLYLINE', '8', layer, '66', '1', '70', String(flags));
    for (const v of vertices) {
      entities.push('0', 'VERTEX', '8', layer, '10', String(r3(v.x)), '20', String(r3(v.y)), '30', '0');
      if (v.bulge && Math.abs(v.bulge) > 1e-7) {
        entities.push('42', String(r6(v.bulge)));
      }
    }
    entities.push('0', 'SEQEND', '8', layer);
  };

  const emitRectNode = (node: RectNode, layer: string, toCadMm: (pt: Pt) => Pt) => {
    const { x, y, width: w, height: h } = node;
    const center = { x: x + w / 2, y: y + h / 2 };
    const deg = node.rotation ?? 0;
    const clampR = (val: number) => Math.min(Math.max(0, val), w / 2, h / 2);
    const [tl, tr, br, bl] = node.cornerRadii
      ? node.cornerRadii.map(clampR)
      : [clampR(node.cornerRadius ?? 0), clampR(node.cornerRadius ?? 0), clampR(node.cornerRadius ?? 0), clampR(node.cornerRadius ?? 0)];
    const pt = (wx: number, wy: number) => toCadMm(rotatePoint({ x: wx, y: wy }, center, deg));

    if (tl < 1e-4 && tr < 1e-4 && br < 1e-4 && bl < 1e-4) {
      emitPolyline(
        layer,
        [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)],
        true,
      );
      return;
    }

    // 圆角矩形（支持独立四角 cornerRadii）：画布顺时针 → CAD Y 轴翻转后呈逆时针（CCW），90° 圆角凸度为 +QUARTER_CIRCLE_BULGE
    const b = QUARTER_CIRCLE_BULGE;
    const verts: BulgeVertex[] = [];
    verts.push(tl > 1e-4 ? pt(x + tl, y) : pt(x, y));
    if (tr > 1e-4) {
      verts.push({ ...pt(x + w - tr, y), bulge: b }, pt(x + w, y + tr));
    } else {
      verts.push(pt(x + w, y));
    }
    if (br > 1e-4) {
      verts.push({ ...pt(x + w, y + h - br), bulge: b }, pt(x + w - br, y + h));
    } else {
      verts.push(pt(x + w, y + h));
    }
    if (bl > 1e-4) {
      verts.push({ ...pt(x + bl, y + h), bulge: b }, pt(x, y + h - bl));
    } else {
      verts.push(pt(x, y + h));
    }
    if (tl > 1e-4) {
      verts.push({ ...pt(x, y + tl), bulge: b });
    }
    emitPolyline(layer, verts, true);
  };

  const emitEllipseNode = (node: EllipseNode, layer: string, toCadMm: (pt: Pt) => Pt, parentRotation: number) => {
    const center = toCadMm({ x: node.x + node.width / 2, y: node.y + node.height / 2 });
    const rxMm = toMmScalar(node.width / 2);
    const ryMm = toMmScalar(node.height / 2);
    if (rxMm <= 1e-4 || ryMm <= 1e-4) return;

    // 正圆（含任意旋转不变）→ 直接输出原生 CIRCLE，激光切割零抖动
    if (Math.abs(rxMm - ryMm) <= Math.max(0.005, rxMm * 1e-4)) {
      emitCircle(layer, center, (rxMm + ryMm) / 2);
      return;
    }

    // 非正圆椭圆：R2000 输出原生 ELLIPSE；R12 按弦高容差高密拟合闭合 POLYLINE
    if (version === 'R2000') {
      const deg = -((node.rotation ?? 0) + parentRotation); // CAD Y 轴向上，旋转角取反
      const rad = (deg * Math.PI) / 180;
      if (rxMm >= ryMm) {
        emitEllipseR2000(layer, center, { x: rxMm * Math.cos(rad), y: rxMm * Math.sin(rad) }, ryMm / rxMm);
      } else {
        const majorRad = rad + Math.PI / 2;
        emitEllipseR2000(layer, center, { x: ryMm * Math.cos(majorRad), y: ryMm * Math.sin(majorRad) }, rxMm / ryMm);
      }
      return;
    }

    const maxR = Math.max(rxMm, ryMm);
    const segs = Math.max(36, Math.min(256, Math.ceil(Math.PI / Math.acos(Math.max(0.5, 1 - chordToleranceMm / maxR)))));
    const deg = -((node.rotation ?? 0) + parentRotation);
    const rad = (deg * Math.PI) / 180;
    const cosR = Math.cos(rad);
    const sinR = Math.sin(rad);
    const verts: BulgeVertex[] = [];
    for (let i = 0; i < segs; i += 1) {
      const a = (i * Math.PI * 2) / segs;
      const lx = rxMm * Math.cos(a);
      const ly = ryMm * Math.sin(a);
      verts.push({
        x: center.x + lx * cosR - ly * sinR,
        y: center.y + lx * sinR + ly * cosR,
      });
    }
    emitPolyline(layer, verts, true);
  };

  const emitLineNode = (node: LineNode, layer: string, toCadMm: (pt: Pt) => Pt) => {
    const center = { x: node.x + node.width / 2, y: node.y + node.height / 2 };
    const deg = node.rotation ?? 0;
    const rawP1 = node.dir === 'trbl' ? { x: node.x + node.width, y: node.y } : { x: node.x, y: node.y };
    const rawP2 = node.dir === 'trbl' ? { x: node.x, y: node.y + node.height } : { x: node.x + node.width, y: node.y + node.height };
    emitLine(layer, toCadMm(rotatePoint(rawP1, center, deg)), toCadMm(rotatePoint(rawP2, center, deg)));
  };

  const emitPolygonNode = (node: PolygonNode, layer: string, toCadMm: (pt: Pt) => Pt) => {
    const sides = Math.max(3, Math.round(node.sides || 5));
    const cx = node.x + node.width / 2;
    const cy = node.y + node.height / 2;
    const rx = node.width / 2;
    const ry = node.height / 2;
    const deg = node.rotation ?? 0;
    const isStar = node.innerRatio !== undefined && node.innerRatio > 0 && node.innerRatio < 1;
    const count = isStar ? sides * 2 : sides;
    const verts: BulgeVertex[] = [];
    for (let i = 0; i < count; i += 1) {
      const ratio = isStar && i % 2 === 1 ? (node.innerRatio as number) : 1;
      const angle = -Math.PI / 2 + (i * Math.PI * 2) / count;
      const wp = rotatePoint({ x: cx + rx * ratio * Math.cos(angle), y: cy + ry * ratio * Math.sin(angle) }, { x: cx, y: cy }, deg);
      verts.push(toCadMm(wp));
    }
    emitPolyline(layer, verts, true);
  };

  for (const { node, layer, transform, rotation } of filtered) {
    const toCadMm = (point: Pt) => worldToCadMm(transform(point));
    if (node.type === 'rect') {
      emitRectNode(node, layer, toCadMm);
    } else if (node.type === 'ellipse') {
      emitEllipseNode(node, layer, toCadMm, rotation);
    } else if (node.type === 'line') {
      emitLineNode(node, layer, toCadMm);
    } else if (node.type === 'polygon') {
      emitPolygonNode(node, layer, toCadMm);
    } else if (node.type === 'table') {
      const center = { x: node.x + node.width / 2, y: node.y + node.height / 2 };
      const deg = node.rotation ?? 0;
      const pt = (wx: number, wy: number) => toCadMm(rotatePoint({ x: wx, y: wy }, center, deg));
      const colOffsets: number[] = [];
      let accX = node.x;
      for (const cw of node.colWidths) {
        colOffsets.push(accX);
        accX += cw;
      }
      const rowOffsets: number[] = [];
      let accY = node.y;
      for (const rh of node.rowHeights) {
        rowOffsets.push(accY);
        accY += rh;
      }
      node.rowHeights.forEach((_, rIdx) => {
        node.colWidths.forEach((__, cIdx) => {
          const cell = node.cells[rIdx]?.[cIdx];
          if (cell?.mergedInto) return;
          const rSpan = Math.max(1, Math.min(node.rowHeights.length - rIdx, cell?.rowSpan ?? 1));
          const cSpan = Math.max(1, Math.min(node.colWidths.length - cIdx, cell?.colSpan ?? 1));
          const cx = colOffsets[cIdx];
          const cy = rowOffsets[rIdx];
          let cw = 0;
          for (let k = 0; k < cSpan; k++) cw += node.colWidths[cIdx + k] ?? 0;
          let rh = 0;
          for (let k = 0; k < rSpan; k++) rh += node.rowHeights[rIdx + k] ?? 0;
          if (cw > 0 && rh > 0) {
            emitPolyline(layer, [pt(cx, cy), pt(cx + cw, cy), pt(cx + cw, cy + rh), pt(cx, cy + rh)], true);
          }
        });
      });
    } else if (node.type === 'path') {
      const contours = parsePathNodeToContours(node, toCadMm, chordToleranceMm, docUnitsPerMm);
      if (contours.length > 0) {
        for (const c of contours) emitPolyline(layer, c.vertices, c.closed);
      } else {
        const { paths, closed } = sampleNodeContours(node);
        for (const ring of paths) {
          emitPolyline(
            layer,
            ring.map((pt) => toCadMm({ x: pt.X / SCALE, y: pt.Y / SCALE })),
            closed,
          );
        }
      }
    } else {
      // bool / brushPath 等复合节点经矢量内核采样输出
      const { paths, closed } = sampleNodeContours(node);
      for (const ring of paths) {
        emitPolyline(
          layer,
          ring.map((pt) => toCadMm({ x: pt.X / SCALE, y: pt.Y / SCALE })),
          closed,
        );
      }
    }
  }

  // 可选：输出画板边界参考框到 ARTBOARD 图层
  if (opts.includeArtboardFrame && !opts.cutOnly) {
    emitPolyline(
      'ARTBOARD',
      [
        worldToCadMm({ x: page.x, y: page.y }),
        worldToCadMm({ x: page.x + page.width, y: page.y }),
        worldToCadMm({ x: page.x + page.width, y: page.y + page.height }),
        worldToCadMm({ x: page.x, y: page.y + page.height }),
      ],
      true,
    );
  }

  const layers = Array.from(layerSet);
  const layerTable: string[] = ['0', 'TABLE', '2', 'LAYER', ...handlePair(), '70', String(layers.length)];
  layers.forEach((name, idx) => {
    const colorIndex = LAYER_COLORS[name] ?? ((idx % 6) + 2);
    layerTable.push('0', 'LAYER', ...handlePair(), '2', name, '70', '0', '62', String(colorIndex), '6', 'CONTINUOUS');
  });
  layerTable.push('0', 'ENDTAB');

  const acadVer = version === 'R2000' ? 'AC1015' : 'AC1009';
  const handseedEntry = version === 'R2000' ? ['9', '$HANDSEED', '5', allocHandle()] : [];
  const lines = [
    '0', 'SECTION',
    '2', 'HEADER',
    '9', '$ACADVER', '1', acadVer,
    '9', '$INSUNITS', '70', '4', // 4 = Millimeters
    ...handseedEntry,
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'TABLES',
    ...layerTable,
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'ENTITIES',
    ...entities,
    '0', 'ENDSEC',
    '0', 'EOF',
    '',
  ];

  return {
    dxf: lines.join('\r\n'),
    version,
    entityCount,
    entityBreakdown: breakdown,
    layers,
    totalCutLengthMm: r3(totalCutLengthMm),
    warnings,
  };
}
