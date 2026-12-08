/**
 * 工业级 ASCII DXF 导入解析器（R12 ~ R2018+，纯 TypeScript，零外部依赖，Node 与浏览器同构）：
 * - 支持 HEADER（$ACADVER / $INSUNITS）、TABLES（LAYER 颜色/显隐/冻结）、BLOCKS + INSERT 块引用递归展开
 * - 支持全套核心实体：LINE / LWPOLYLINE（含圆弧凸度 bulge）/ POLYLINE+VERTEX+SEQEND / CIRCLE / ARC / ELLIPSE / SPLINE / TEXT / MTEXT / SOLID / 3DFACE
 * - 自动翻转 CAD Y 轴（向上 → 画布向下）、物理单位换算（mm/cm/m/inch）、支持适应画板 / 1:1 真实物理尺寸 / 1:N 工程比例尺
 * - 与 src/export/dxf.ts 100% 双向往返兼容，CUTCONTOUR / 刀线图层自动赋予洋红刀版描边
 */
import {
  newId,
  unionBounds,
  type GroupNode,
  type PathNode,
  type Rect,
  type SceneNode,
  type TextNode,
  type Unit,
} from '../shared/design-schema.ts';
import { aciToHex, trueColorToHex } from './dxf-aci.ts';

const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

export interface DxfPair {
  code: number;
  value: string;
}

export interface DxfLayerInfo {
  name: string;
  color: string;
  visible: boolean;
  entityCount: number;
}

export interface DxfSummary {
  version: string;
  insunits: number;
  detectedUnit: 'mm' | 'cm' | 'm' | 'inch' | 'unknown';
  layers: DxfLayerInfo[];
  entityCounts: Record<string, number>;
  boundsMm: Rect | null;
  warnings: string[];
}

export interface DxfImportOptions {
  targetRect: Rect;
  docUnit: Unit;
  sourceUnit?: 'auto' | 'mm' | 'cm' | 'm' | 'inch';
  fitMode?: 'fit' | 'real-1to1' | 'scale';
  scaleDenominator?: number;
  selectedLayers?: string[];
  groupByLayer?: boolean;
  defaultStrokeWidth?: number;
  includeText?: boolean;
}

export interface DxfImportResult {
  nodes: SceneNode[];
  summary: DxfSummary;
  /** 建议画板尺寸（文档单位，当用户希望按图纸真实尺寸扩展画板时使用） */
  suggestedPageSize: { width: number; height: number } | null;
  warnings: string[];
}

interface RawEntity {
  type: string;
  layer: string;
  aci?: number;
  trueColor?: number;
  pairs: DxfPair[];
  vertices?: DxfPair[][];
}

interface ParsedDxf {
  version: string;
  insunits: number;
  layers: Map<string, { color: string; visible: boolean }>;
  blocks: Map<string, { baseX: number; baseY: number; entities: RawEntity[] }>;
  entities: RawEntity[];
  warnings: string[];
}

/** 单位换算：CAD 原始单位 → 毫米（mm） */
export function dxfUnitToMmFactor(unit: 'mm' | 'cm' | 'm' | 'inch' | 'unknown'): number {
  if (unit === 'cm') return 10;
  if (unit === 'm') return 1000;
  if (unit === 'inch') return 25.4;
  return 1; // mm 或 unknown 默认按 mm 处理
}

/** 毫米（mm）→ 绘界文档单位 */
function mmToDocUnit(mm: number, docUnit: Unit): number {
  if (docUnit === 'mm') return mm;
  if (docUnit === 'cm') return mm / 10;
  if (docUnit === 'm') return mm / 1000;
  return (mm * 96) / 25.4; // px（96 DPI）
}

function insunitsToUnit(code: number): DxfSummary['detectedUnit'] {
  if (code === 4) return 'mm';
  if (code === 5) return 'cm';
  if (code === 6) return 'm';
  if (code === 1) return 'inch';
  return 'unknown';
}

/** 将 ASCII DXF 文本词法化为 (groupCode, value) 对数组 */
export function parseDxfPairs(text: string): DxfPair[] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const pairs: DxfPair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const rawCode = lines[i].trim();
    if (!rawCode) {
      // 容忍前导空行偏移
      i -= 1;
      continue;
    }
    const code = Number.parseInt(rawCode, 10);
    if (!Number.isFinite(code)) continue;
    pairs.push({ code, value: lines[i + 1].trim() });
  }
  return pairs;
}

function num(v: string | undefined, fallback = 0): number {
  if (v === undefined) return fallback;
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

function getFirst(pairs: DxfPair[], code: number): string | undefined {
  for (const p of pairs) if (p.code === code) return p.value;
  return undefined;
}

function getAll(pairs: DxfPair[], code: number): string[] {
  const out: string[] = [];
  for (const p of pairs) if (p.code === code) out.push(p.value);
  return out;
}

/** 读取实体流直到遇到 ENDSEC / ENDBLK / EOF */
function readEntitiesSlice(pairs: DxfPair[], startIdx: number, stopValues: Set<string>): { entities: RawEntity[]; nextIdx: number } {
  const entities: RawEntity[] = [];
  let i = startIdx;

  while (i < pairs.length) {
    const p = pairs[i];
    if (p.code === 0) {
      const upper = p.value.toUpperCase();
      if (stopValues.has(upper)) break;

      const type = upper;
      i += 1;
      const body: DxfPair[] = [];
      while (i < pairs.length && pairs[i].code !== 0) {
        body.push(pairs[i]);
        i += 1;
      }

      const ent: RawEntity = {
        type,
        layer: getFirst(body, 8) || '0',
        aci: getFirst(body, 62) !== undefined ? Number.parseInt(getFirst(body, 62)!, 10) : undefined,
        trueColor: getFirst(body, 420) !== undefined ? Number.parseInt(getFirst(body, 420)!, 10) : undefined,
        pairs: body,
      };

      // R12 POLYLINE 后紧跟多个 VERTEX 与一个 SEQEND
      if (type === 'POLYLINE') {
        const vertices: DxfPair[][] = [];
        while (i < pairs.length && pairs[i].code === 0) {
          const sub = pairs[i].value.toUpperCase();
          if (sub === 'VERTEX') {
            i += 1;
            const vp: DxfPair[] = [];
            while (i < pairs.length && pairs[i].code !== 0) {
              vp.push(pairs[i]);
              i += 1;
            }
            vertices.push(vp);
          } else if (sub === 'SEQEND') {
            i += 1;
            while (i < pairs.length && pairs[i].code !== 0) i += 1;
            break;
          } else {
            break;
          }
        }
        ent.vertices = vertices;
      }

      entities.push(ent);
    } else {
      i += 1;
    }
  }
  return { entities, nextIdx: i };
}

function parseDxf(text: string): ParsedDxf {
  const pairs = parseDxfPairs(text);
  const layers = new Map<string, { color: string; visible: boolean }>([
    ['0', { color: '#0f172a', visible: true }],
  ]);
  const blocks = new Map<string, { baseX: number; baseY: number; entities: RawEntity[] }>();
  const entities: RawEntity[] = [];
  const warnings: string[] = [];
  let version = 'AC1009';
  let insunits = 0;

  let i = 0;
  while (i < pairs.length) {
    if (pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'SECTION' && pairs[i + 1]?.code === 2) {
      const secName = pairs[i + 1].value.toUpperCase();
      i += 2;

      if (secName === 'HEADER') {
        let curVar = '';
        while (i < pairs.length && !(pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'ENDSEC')) {
          if (pairs[i].code === 9) {
            curVar = pairs[i].value.toUpperCase();
          } else if (curVar === '$ACADVER' && pairs[i].code === 1) {
            version = pairs[i].value;
          } else if (curVar === '$INSUNITS' && pairs[i].code === 70) {
            insunits = Number.parseInt(pairs[i].value, 10) || 0;
          }
          i += 1;
        }
      } else if (secName === 'TABLES') {
        while (i < pairs.length && !(pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'ENDSEC')) {
          if (pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'LAYER') {
            i += 1;
            const lp: DxfPair[] = [];
            while (i < pairs.length && pairs[i].code !== 0) {
              lp.push(pairs[i]);
              i += 1;
            }
            const name = getFirst(lp, 2);
            if (name) {
              const rawAci = getFirst(lp, 62) !== undefined ? Number.parseInt(getFirst(lp, 62)!, 10) : 7;
              const rawTrue = getFirst(lp, 420) !== undefined ? Number.parseInt(getFirst(lp, 420)!, 10) : undefined;
              const flags = Number.parseInt(getFirst(lp, 70) ?? '0', 10) || 0;
              const isOff = rawAci < 0;
              const isFrozen = (flags & 1) !== 0;
              const color = rawTrue !== undefined ? trueColorToHex(rawTrue) : aciToHex(Math.abs(rawAci));
              layers.set(name, { color, visible: !isOff && !isFrozen });
            }
          } else {
            i += 1;
          }
        }
      } else if (secName === 'BLOCKS') {
        while (i < pairs.length && !(pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'ENDSEC')) {
          if (pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'BLOCK') {
            i += 1;
            const bp: DxfPair[] = [];
            while (i < pairs.length && pairs[i].code !== 0) {
              bp.push(pairs[i]);
              i += 1;
            }
            const bName = getFirst(bp, 2) || '';
            const baseX = num(getFirst(bp, 10), 0);
            const baseY = num(getFirst(bp, 20), 0);
            const slice = readEntitiesSlice(pairs, i, new Set(['ENDBLK', 'ENDSEC', 'EOF']));
            i = slice.nextIdx;
            if (i < pairs.length && pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'ENDBLK') {
              i += 1;
              while (i < pairs.length && pairs[i].code !== 0) i += 1;
            }
            if (bName) blocks.set(bName, { baseX, baseY, entities: slice.entities });
          } else {
            i += 1;
          }
        }
      } else if (secName === 'ENTITIES') {
        const slice = readEntitiesSlice(pairs, i, new Set(['ENDSEC', 'EOF']));
        entities.push(...slice.entities);
        i = slice.nextIdx;
      } else {
        while (i < pairs.length && !(pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'ENDSEC')) i += 1;
      }
    }
    i += 1;
  }

  return { version, insunits, layers, blocks, entities, warnings };
}

/* ------------------------------------------------------------------ 实体几何展开 */

interface Pt2 {
  x: number;
  y: number;
}

interface PolyVertex {
  x: number;
  y: number;
  bulge: number;
}

type CadPrimitive =
  | { kind: 'poly'; layer: string; color: string; vertices: PolyVertex[]; closed: boolean; filled?: boolean }
  | { kind: 'circle'; layer: string; color: string; cx: number; cy: number; r: number }
  | { kind: 'arc'; layer: string; color: string; cx: number; cy: number; r: number; startDeg: number; endDeg: number }
  | { kind: 'text'; layer: string; color: string; x: number; y: number; height: number; text: string; rotationDeg: number; align: 'left' | 'center' | 'right' };

interface Affine2D {
  /** [a, b, c, d, tx, ty] => x' = a*x + c*y + tx; y' = b*x + d*y + ty */
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

const IDENTITY_MAT: Affine2D = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

function mulMat(m1: Affine2D, m2: Affine2D): Affine2D {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    tx: m1.a * m2.tx + m1.c * m2.ty + m1.tx,
    ty: m1.b * m2.tx + m1.d * m2.ty + m1.ty,
  };
}

function applyMat(m: Affine2D, x: number, y: number): Pt2 {
  return { x: m.a * x + m.c * y + m.tx, y: m.b * x + m.d * y + m.ty };
}

/** 清洗 AutoCAD MTEXT / TEXT 控制码为可读纯文本 */
export function cleanCadText(raw: string): string {
  return raw
    .replace(/\\P/gi, '\n')
    .replace(/\\~/g, ' ')
    .replace(/%%[dD]/g, '°')
    .replace(/%%[cC]/g, 'Ø')
    .replace(/%%[pP]/g, '±')
    .replace(/%%[uUoO]/g, '')
    .replace(/\\[fFHCTQWAp][][^;]*;/g, '')
    .replace(/\\(?:f|F|H|C|T|Q|W|A|p|L|O)[^;{}]*;/g, '')
    .replace(/\\[LOlo]/g, '')
    .replace(/\\S([^;^#]*)[/#^]([^;]*);/g, '$1/$2')
    .replace(/[{}]/g, '')
    .replace(/\\\\/g, '\\')
    .trim();
}

/** Cox-de Boor B-Spline 采样器 */
function sampleBSpline(ctrlPts: Pt2[], knots: number[], degree: number, samples = 48): Pt2[] {
  const n = ctrlPts.length - 1;
  if (n < 1) return ctrlPts;
  const p = Math.max(1, Math.min(degree, n));
  if (knots.length < n + p + 2) return ctrlPts;

  const tMin = knots[p];
  const tMax = knots[n + 1];
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax) || tMax <= tMin) return ctrlPts;

  const evalAt = (t: number): Pt2 => {
    // 找节点区间 k 使 knots[k] <= t < knots[k+1]
    let k = p;
    for (let idx = p; idx <= n; idx++) {
      if (t >= knots[idx] && t < knots[idx + 1]) {
        k = idx;
        break;
      }
    }
    if (t >= tMax) k = n;
    const d: Pt2[] = [];
    for (let j = 0; j <= p; j++) {
      const idx = Math.max(0, Math.min(n, k - p + j));
      d.push({ x: ctrlPts[idx].x, y: ctrlPts[idx].y });
    }
    for (let r = 1; r <= p; r++) {
      for (let j = p; j >= r; j--) {
        const left = knots[j + k - p];
        const right = knots[j + 1 + k - r];
        const denom = right - left;
        const alpha = Math.abs(denom) < 1e-9 ? 0 : (t - left) / denom;
        d[j] = {
          x: (1 - alpha) * d[j - 1].x + alpha * d[j].x,
          y: (1 - alpha) * d[j - 1].y + alpha * d[j].y,
        };
      }
    }
    return d[p];
  };

  const out: Pt2[] = [];
  for (let s = 0; s <= samples; s++) {
    const t = tMin + ((tMax - tMin) * s) / samples;
    out.push(evalAt(t));
  }
  return out;
}

/** 按凸度 bulge 将单段圆弧离散为多点（用于在矩阵非等比缩放/块展开时保持精确几何） */
function sampleBulgeArc(p1: Pt2, p2: Pt2, bulge: number, steps = 16): Pt2[] {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-6 || Math.abs(bulge) < 1e-5) return [p2];
  const theta = 4 * Math.atan(bulge);
  const sinHalf = Math.sin(theta / 2);
  if (Math.abs(sinHalf) < 1e-6) return [p2];
  const radius = Math.abs(chord / (2 * sinHalf));
  const midX = (p1.x + p2.x) / 2;
  const midY = (p1.y + p2.y) / 2;
  const distToCenter = (chord / 2) * ((1 - bulge * bulge) / (2 * bulge));
  const nx = -dy / chord;
  const ny = dx / chord;
  const cx = midX + nx * distToCenter;
  const cy = midY + ny * distToCenter;
  const a1 = Math.atan2(p1.y - cy, p1.x - cx);

  const segs = Math.max(4, Math.min(48, Math.ceil((Math.abs(theta) / (Math.PI * 2)) * steps * 2)));
  const out: Pt2[] = [];
  for (let i = 1; i <= segs; i++) {
    const ang = a1 + (theta * i) / segs;
    out.push({ x: cx + Math.cos(ang) * radius, y: cy + Math.sin(ang) * radius });
  }
  return out;
}

function isCutLayer(layer: string): boolean {
  const low = layer.toLowerCase();
  return low.includes('cut') || low.includes('刀线') || low.includes('die');
}

function resolveColor(ent: RawEntity, parsed: ParsedDxf, inheritedLayer: string): string {
  const layer = ent.layer === '0' ? inheritedLayer : ent.layer;
  if (isCutLayer(layer)) return '#ec008c';
  if (ent.trueColor !== undefined) return trueColorToHex(ent.trueColor);
  if (ent.aci !== undefined && ent.aci !== 256 && ent.aci !== 0) return aciToHex(ent.aci);
  return parsed.layers.get(layer)?.color ?? '#0f172a';
}

const MAX_PRIMITIVES = 50_000;

interface ExpandContext {
  activeBlocks: Set<string>;
  truncated: boolean;
  cycleWarned: Set<string>;
}

function expandEntities(
  rawList: RawEntity[],
  parsed: ParsedDxf,
  mat: Affine2D,
  inheritedLayer: string,
  depth: number,
  out: CadPrimitive[],
  entityCounts: Record<string, number>,
  ctx: ExpandContext,
): void {
  if (depth > 8 || out.length >= MAX_PRIMITIVES) {
    if (out.length >= MAX_PRIMITIVES && !ctx.truncated) {
      ctx.truncated = true;
      parsed.warnings.push(`图纸展开图元数超出上限（${MAX_PRIMITIVES}），已安全截断`);
    }
    return;
  }
  const det = mat.a * mat.d - mat.b * mat.c;
  const isUniformScale = Math.abs(Math.hypot(mat.a, mat.b) - Math.hypot(mat.c, mat.d)) < 1e-4 && det > 0;
  const scaleFactor = Math.hypot(mat.a, mat.b);

  for (const ent of rawList) {
    if (out.length >= MAX_PRIMITIVES) {
      if (!ctx.truncated) {
        ctx.truncated = true;
        parsed.warnings.push(`图纸展开图元数超出上限（${MAX_PRIMITIVES}），已安全截断`);
      }
      return;
    }
    const layer = ent.layer === '0' ? inheritedLayer : ent.layer;
    entityCounts[ent.type] = (entityCounts[ent.type] ?? 0) + 1;
    const color = resolveColor(ent, parsed, inheritedLayer);

    if (ent.type === 'LINE') {
      const p1 = applyMat(mat, num(getFirst(ent.pairs, 10)), num(getFirst(ent.pairs, 20)));
      const p2 = applyMat(mat, num(getFirst(ent.pairs, 11)), num(getFirst(ent.pairs, 21)));
      out.push({
        kind: 'poly',
        layer,
        color,
        vertices: [
          { x: p1.x, y: p1.y, bulge: 0 },
          { x: p2.x, y: p2.y, bulge: 0 },
        ],
        closed: false,
      });
      continue;
    }

    if (ent.type === 'LWPOLYLINE') {
      const flags = Number.parseInt(getFirst(ent.pairs, 70) ?? '0', 10) || 0;
      const closed = (flags & 1) !== 0;
      const rawVerts: PolyVertex[] = [];
      let cur: PolyVertex | null = null;
      for (const pair of ent.pairs) {
        if (pair.code === 10) {
          if (cur) rawVerts.push(cur);
          cur = { x: num(pair.value), y: 0, bulge: 0 };
        } else if (pair.code === 20 && cur) {
          cur.y = num(pair.value);
        } else if (pair.code === 42 && cur) {
          cur.bulge = num(pair.value);
        }
      }
      if (cur) rawVerts.push(cur);
      if (rawVerts.length < 2) continue;

      if (isUniformScale) {
        const mapped = rawVerts.map((v) => {
          const pt = applyMat(mat, v.x, v.y);
          return { x: pt.x, y: pt.y, bulge: v.bulge };
        });
        out.push({ kind: 'poly', layer, color, vertices: mapped, closed });
      } else {
        const sampled: PolyVertex[] = [];
        const total = closed ? rawVerts.length : rawVerts.length - 1;
        const first = applyMat(mat, rawVerts[0].x, rawVerts[0].y);
        sampled.push({ x: first.x, y: first.y, bulge: 0 });
        for (let idx = 0; idx < total; idx++) {
          const a = rawVerts[idx];
          const b = rawVerts[(idx + 1) % rawVerts.length];
          for (const pt of sampleBulgeArc(a, b, a.bulge)) {
            const tp = applyMat(mat, pt.x, pt.y);
            sampled.push({ x: tp.x, y: tp.y, bulge: 0 });
          }
        }
        out.push({ kind: 'poly', layer, color, vertices: sampled, closed });
      }
      continue;
    }

    if (ent.type === 'POLYLINE' && ent.vertices && ent.vertices.length >= 2) {
      const flags = Number.parseInt(getFirst(ent.pairs, 70) ?? '0', 10) || 0;
      const closed = (flags & 1) !== 0;
      const verts: PolyVertex[] = ent.vertices.map((vp) => {
        const pt = applyMat(mat, num(getFirst(vp, 10)), num(getFirst(vp, 20)));
        return { x: pt.x, y: pt.y, bulge: isUniformScale ? num(getFirst(vp, 42)) : 0 };
      });
      out.push({ kind: 'poly', layer, color, vertices: verts, closed });
      continue;
    }

    if (ent.type === 'CIRCLE') {
      const cx0 = num(getFirst(ent.pairs, 10));
      const cy0 = num(getFirst(ent.pairs, 20));
      const radius = num(getFirst(ent.pairs, 40));
      if (radius <= 0) continue;
      if (isUniformScale) {
        const c = applyMat(mat, cx0, cy0);
        out.push({ kind: 'circle', layer, color, cx: c.x, cy: c.y, r: radius * scaleFactor });
      } else {
        const verts: PolyVertex[] = [];
        const segs = 48;
        for (let k = 0; k < segs; k++) {
          const a = (k / segs) * Math.PI * 2;
          const p = applyMat(mat, cx0 + Math.cos(a) * radius, cy0 + Math.sin(a) * radius);
          verts.push({ x: p.x, y: p.y, bulge: 0 });
        }
        out.push({ kind: 'poly', layer, color, vertices: verts, closed: true });
      }
      continue;
    }

    if (ent.type === 'ARC') {
      const cx0 = num(getFirst(ent.pairs, 10));
      const cy0 = num(getFirst(ent.pairs, 20));
      const radius = num(getFirst(ent.pairs, 40));
      const startDeg = num(getFirst(ent.pairs, 50));
      const endDeg = num(getFirst(ent.pairs, 51));
      if (radius <= 0) continue;
      if (isUniformScale && Math.abs(mat.b) < 1e-6 && Math.abs(mat.c) < 1e-6) {
        const c = applyMat(mat, cx0, cy0);
        out.push({ kind: 'arc', layer, color, cx: c.x, cy: c.y, r: radius * scaleFactor, startDeg, endDeg });
      } else {
        let sweepDeg = (endDeg - startDeg) % 360;
        if (sweepDeg <= 0) sweepDeg += 360;
        const segs = Math.max(8, Math.ceil(sweepDeg / 7.5));
        const verts: PolyVertex[] = [];
        for (let k = 0; k <= segs; k++) {
          const rad = ((startDeg + (sweepDeg * k) / segs) * Math.PI) / 180;
          const p = applyMat(mat, cx0 + Math.cos(rad) * radius, cy0 + Math.sin(rad) * radius);
          verts.push({ x: p.x, y: p.y, bulge: 0 });
        }
        out.push({ kind: 'poly', layer, color, vertices: verts, closed: false });
      }
      continue;
    }

    if (ent.type === 'ELLIPSE') {
      const cx0 = num(getFirst(ent.pairs, 10));
      const cy0 = num(getFirst(ent.pairs, 20));
      const mx = num(getFirst(ent.pairs, 11), 1);
      const my = num(getFirst(ent.pairs, 21), 0);
      const ratio = Math.max(0.01, num(getFirst(ent.pairs, 40), 1));
      const t0 = num(getFirst(ent.pairs, 41), 0);
      let t1 = num(getFirst(ent.pairs, 42), Math.PI * 2);
      if (t1 <= t0) t1 += Math.PI * 2;
      const closed = Math.abs(t1 - t0 - Math.PI * 2) < 1e-3;
      const majorLen = Math.hypot(mx, my);
      if (majorLen < 1e-6) continue;
      const ux = mx / majorLen;
      const uy = my / majorLen;
      const vx = -uy;
      const vy = ux;
      const minorLen = majorLen * ratio;
      const segs = 48;
      const verts: PolyVertex[] = [];
      for (let k = 0; k <= (closed ? segs - 1 : segs); k++) {
        const t = t0 + ((t1 - t0) * k) / segs;
        const px = cx0 + Math.cos(t) * majorLen * ux + Math.sin(t) * minorLen * vx;
        const py = cy0 + Math.cos(t) * majorLen * uy + Math.sin(t) * minorLen * vy;
        const p = applyMat(mat, px, py);
        verts.push({ x: p.x, y: p.y, bulge: 0 });
      }
      out.push({ kind: 'poly', layer, color, vertices: verts, closed });
      continue;
    }

    if (ent.type === 'SPLINE') {
      const degree = Number.parseInt(getFirst(ent.pairs, 71) ?? '3', 10) || 3;
      const flags = Number.parseInt(getFirst(ent.pairs, 70) ?? '0', 10) || 0;
      const closed = (flags & 1) !== 0;
      const knots = getAll(ent.pairs, 40).map((s) => num(s));
      const xs = getAll(ent.pairs, 10).map((s) => num(s));
      const ys = getAll(ent.pairs, 20).map((s) => num(s));
      const ctrlPts: Pt2[] = [];
      for (let k = 0; k < Math.min(xs.length, ys.length); k++) ctrlPts.push({ x: xs[k], y: ys[k] });
      if (ctrlPts.length < 2) continue;
      const sampled = sampleBSpline(ctrlPts, knots, degree, Math.max(24, ctrlPts.length * 8));
      const verts: PolyVertex[] = sampled.map((pt) => {
        const tp = applyMat(mat, pt.x, pt.y);
        return { x: tp.x, y: tp.y, bulge: 0 };
      });
      out.push({ kind: 'poly', layer, color, vertices: verts, closed });
      continue;
    }

    if (ent.type === 'SOLID' || ent.type === '3DFACE') {
      const p0 = applyMat(mat, num(getFirst(ent.pairs, 10)), num(getFirst(ent.pairs, 20)));
      const p1 = applyMat(mat, num(getFirst(ent.pairs, 11)), num(getFirst(ent.pairs, 21)));
      const p2 = applyMat(mat, num(getFirst(ent.pairs, 12)), num(getFirst(ent.pairs, 22)));
      const hasP3 = getFirst(ent.pairs, 13) !== undefined;
      const p3 = hasP3 ? applyMat(mat, num(getFirst(ent.pairs, 13)), num(getFirst(ent.pairs, 23))) : p2;
      // AutoCAD SOLID 顶点为领结序 (p0,p1,p3,p2)，3DFACE 为顺环序 (p0,p1,p2,p3)
      const ring = ent.type === 'SOLID' ? [p0, p1, p3, p2] : [p0, p1, p2, p3];
      out.push({
        kind: 'poly',
        layer,
        color,
        vertices: ring.map((pt) => ({ x: pt.x, y: pt.y, bulge: 0 })),
        closed: true,
        filled: ent.type === 'SOLID',
      });
      continue;
    }

    if (ent.type === 'TEXT' || ent.type === 'MTEXT') {
      const rawText = ent.type === 'MTEXT'
        ? [...getAll(ent.pairs, 3), ...getAll(ent.pairs, 1)].join('')
        : getFirst(ent.pairs, 1) ?? '';
      const text = cleanCadText(rawText);
      if (!text) continue;
      const pt = applyMat(mat, num(getFirst(ent.pairs, 10)), num(getFirst(ent.pairs, 20)));
      const h = Math.max(1, num(getFirst(ent.pairs, 40), 12) * Math.max(0.01, scaleFactor));
      const rot = num(getFirst(ent.pairs, 50), 0);
      const hAlign = Number.parseInt(getFirst(ent.pairs, 72) ?? '0', 10) || 0;
      const align: 'left' | 'center' | 'right' = hAlign === 1 || hAlign === 4 ? 'center' : hAlign === 2 ? 'right' : 'left';
      out.push({ kind: 'text', layer, color, x: pt.x, y: pt.y, height: h, text, rotationDeg: rot, align });
      continue;
    }

    if (ent.type === 'INSERT') {
      const blockName = getFirst(ent.pairs, 2);
      if (!blockName) continue;
      if (ctx.activeBlocks.has(blockName)) {
        if (!ctx.cycleWarned.has(blockName)) {
          ctx.cycleWarned.add(blockName);
          parsed.warnings.push(`检测到块循环引用（${blockName}），已跳过防止无限展开`);
        }
        continue;
      }
      const block = parsed.blocks.get(blockName);
      if (!block || block.entities.length === 0) continue;

      const ix = num(getFirst(ent.pairs, 10), 0);
      const iy = num(getFirst(ent.pairs, 20), 0);
      const sx = num(getFirst(ent.pairs, 41), 1);
      const sy = num(getFirst(ent.pairs, 42), 1);
      const rotRad = (num(getFirst(ent.pairs, 50), 0) * Math.PI) / 180;
      const cos = Math.cos(rotRad);
      const sin = Math.sin(rotRad);

      const toOrigin: Affine2D = { a: 1, b: 0, c: 0, d: 1, tx: -block.baseX, ty: -block.baseY };
      const scaleRotTrans: Affine2D = {
        a: cos * sx,
        b: sin * sx,
        c: -sin * sy,
        d: cos * sy,
        tx: ix,
        ty: iy,
      };
      const localMat = mulMat(scaleRotTrans, toOrigin);
      ctx.activeBlocks.add(blockName);
      try {
        expandEntities(block.entities, parsed, mulMat(mat, localMat), layer, depth + 1, out, entityCounts, ctx);
      } finally {
        ctx.activeBlocks.delete(blockName);
      }
    }
  }
}

function primitiveBounds(p: CadPrimitive): Rect {
  if (p.kind === 'circle' || p.kind === 'arc') {
    return { x: p.cx - p.r, y: p.cy - p.r, width: p.r * 2, height: p.r * 2 };
  }
  if (p.kind === 'text') {
    const estW = Math.max(p.height * 2, p.text.length * p.height * 0.75);
    return { x: p.x, y: p.y, width: estW, height: p.height * 1.25 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const v of p.vertices) {
    if (v.x < minX) minX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.x > maxX) maxX = v.x;
    if (v.y > maxY) maxY = v.y;
  }
  return { x: minX, y: minY, width: Math.max(0.01, maxX - minX), height: Math.max(0.01, maxY - minY) };
}

function primitivesBounds(list: CadPrimitive[]): Rect | null {
  if (list.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of list) {
    const b = primitiveBounds(p);
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.width > maxX) maxX = b.x + b.width;
    if (b.y + b.height > maxY) maxY = b.y + b.height;
  }
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, width: Math.max(0.01, maxX - minX), height: Math.max(0.01, maxY - minY) };
}

/* ------------------------------------------------------------------ 公开 API */

function buildDxfSummary(parsed: ParsedDxf, primitives: CadPrimitive[], entityCounts: Record<string, number>): DxfSummary {
  const detectedUnit = insunitsToUnit(parsed.insunits);
  const mmFactor = dxfUnitToMmFactor(detectedUnit);
  const rawBounds = primitivesBounds(primitives);
  const boundsMm: Rect | null = rawBounds
    ? {
        x: r2(rawBounds.x * mmFactor),
        y: r2(rawBounds.y * mmFactor),
        width: r2(rawBounds.width * mmFactor),
        height: r2(rawBounds.height * mmFactor),
      }
    : null;

  const layerCounts = new Map<string, number>();
  for (const p of primitives) {
    layerCounts.set(p.layer, (layerCounts.get(p.layer) ?? 0) + 1);
  }
  for (const l of layerCounts.keys()) {
    if (!parsed.layers.has(l)) parsed.layers.set(l, { color: isCutLayer(l) ? '#ec008c' : '#0f172a', visible: true });
  }

  const layers: DxfLayerInfo[] = Array.from(parsed.layers.entries())
    .map(([name, info]) => ({
      name,
      color: isCutLayer(name) ? '#ec008c' : info.color,
      visible: info.visible,
      entityCount: layerCounts.get(name) ?? 0,
    }))
    .filter((l) => l.entityCount > 0)
    .sort((a, b) => b.entityCount - a.entityCount);

  return {
    version: parsed.version,
    insunits: parsed.insunits,
    detectedUnit,
    layers,
    entityCounts,
    boundsMm,
    warnings: parsed.warnings,
  };
}

/** 预解析 DXF 文件摘要（版本、单位、图层列表、物理尺寸），用于导入弹窗配置 */
export function inspectDxf(text: string): DxfSummary {
  const parsed = parseDxf(text);
  const primitives: CadPrimitive[] = [];
  const entityCounts: Record<string, number> = {};
  expandEntities(parsed.entities, parsed, IDENTITY_MAT, '0', 0, primitives, entityCounts, {
    activeBlocks: new Set(),
    truncated: false,
    cycleWarned: new Set(),
  });
  return buildDxfSummary(parsed, primitives, entityCounts);
}

/** 将 ASCII DXF 文本解析并转换为绘界可编辑 SceneNode[] */
export function importDxfToNodes(text: string, opts: DxfImportOptions): DxfImportResult {
  const parsed = parseDxf(text);
  const primitives: CadPrimitive[] = [];
  const entityCounts: Record<string, number> = {};
  expandEntities(parsed.entities, parsed, IDENTITY_MAT, '0', 0, primitives, entityCounts, {
    activeBlocks: new Set(),
    truncated: false,
    cycleWarned: new Set(),
  });

  const detectedUnit = insunitsToUnit(parsed.insunits);
  const effectiveSourceUnit = !opts.sourceUnit || opts.sourceUnit === 'auto' ? detectedUnit : opts.sourceUnit;
  const mmFactor = dxfUnitToMmFactor(effectiveSourceUnit);

  const layerFilter = opts.selectedLayers ? new Set(opts.selectedLayers) : null;
  const includeText = opts.includeText !== false;
  const filtered = primitives.filter((p) => {
    if (layerFilter && !layerFilter.has(p.layer)) return false;
    if (!includeText && p.kind === 'text') return false;
    return true;
  });

  const summary = buildDxfSummary(parsed, primitives, entityCounts);
  const warnings = [...summary.warnings];
  if (filtered.length === 0) {
    return { nodes: [], summary, suggestedPageSize: null, warnings: [...warnings, '未筛选到可导入的 CAD 图元'] };
  }

  const rawBounds = primitivesBounds(filtered)!;
  const rawW = Math.max(0.01, rawBounds.width);
  const rawH = Math.max(0.01, rawBounds.height);

  // 计算从 CAD 原始坐标到目标文档坐标的比例尺
  const physicalDocW = mmToDocUnit(rawW * mmFactor, opts.docUnit);
  const physicalDocH = mmToDocUnit(rawH * mmFactor, opts.docUnit);
  const suggestedPageSize = { width: Math.max(10, Math.ceil(physicalDocW)), height: Math.max(10, Math.ceil(physicalDocH)) };

  const fitMode = opts.fitMode ?? 'fit';
  let scale = 1;
  let offsetX = opts.targetRect.x;
  let offsetY = opts.targetRect.y;

  if (fitMode === 'real-1to1') {
    scale = mmToDocUnit(mmFactor, opts.docUnit);
  } else if (fitMode === 'scale') {
    const denom = Math.max(0.01, opts.scaleDenominator ?? 10);
    scale = mmToDocUnit(mmFactor / denom, opts.docUnit);
  } else {
    // 自适应画板，保留 6% 呼吸边距并居中
    const padX = opts.targetRect.width * 0.06;
    const padY = opts.targetRect.height * 0.06;
    const availW = Math.max(1, opts.targetRect.width - padX * 2);
    const availH = Math.max(1, opts.targetRect.height - padY * 2);
    scale = Math.min(availW / rawW, availH / rawH);
    offsetX = opts.targetRect.x + (opts.targetRect.width - rawW * scale) / 2;
    offsetY = opts.targetRect.y + (opts.targetRect.height - rawH * scale) / 2;
  }

  // CAD 世界坐标 (x, y_up) → 画布世界坐标 (wx, wy_down)
  const mapX = (x: number) => offsetX + (x - rawBounds.x) * scale;
  const mapY = (y: number) => offsetY + (rawBounds.y + rawH - y) * scale;

  const defaultStrokeW = opts.defaultStrokeWidth ?? (opts.docUnit === 'px' ? 1 : 0.4);
  const nodesByLayer = new Map<string, SceneNode[]>();
  const pushLayerNode = (layer: string, node: SceneNode) => {
    const arr = nodesByLayer.get(layer);
    if (arr) arr.push(node);
    else nodesByLayer.set(layer, [node]);
  };

  for (const p of filtered) {
    const cut = isCutLayer(p.layer);
    const strokeW = cut ? (opts.docUnit === 'px' ? 1 : 0.1) : Math.max(0.1, defaultStrokeW);

    if (p.kind === 'circle') {
      const r = Math.max(0.25, p.r * scale);
      const cx = mapX(p.cx);
      const cy = mapY(p.cy);
      pushLayerNode(p.layer, {
        id: newId('cad'),
        type: 'ellipse',
        name: cut ? '刀线' : `${p.layer} · 圆`,
        x: r2(cx - r),
        y: r2(cy - r),
        width: r2(r * 2),
        height: r2(r * 2),
        fill: { kind: 'none' },
        stroke: { color: p.color, width: strokeW },
      });
      continue;
    }

    if (p.kind === 'arc') {
      let sweepDeg = (p.endDeg - p.startDeg) % 360;
      if (sweepDeg <= 0) sweepDeg += 360;
      const segs = Math.max(10, Math.ceil(sweepDeg / 8));
      const pts: Pt2[] = [];
      for (let k = 0; k <= segs; k++) {
        const rad = ((p.startDeg + (sweepDeg * k) / segs) * Math.PI) / 180;
        pts.push({ x: mapX(p.cx + Math.cos(rad) * p.r), y: mapY(p.cy + Math.sin(rad) * p.r) });
      }
      const b = pointsBounds(pts);
      const d = pts.map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${r3(pt.x - b.x)} ${r3(pt.y - b.y)}`).join(' ');
      pushLayerNode(p.layer, {
        id: newId('cad'),
        type: 'path',
        name: cut ? '刀线' : `${p.layer} · 圆弧`,
        x: r2(b.x),
        y: r2(b.y),
        width: Math.max(0.5, r2(b.width)),
        height: Math.max(0.5, r2(b.height)),
        d,
        closed: false,
        fill: { kind: 'none' },
        stroke: { color: p.color, width: strokeW },
      });
      continue;
    }

    if (p.kind === 'text') {
      const fontSize = Math.max(opts.docUnit === 'px' ? 8 : 2, r2(p.height * scale));
      const estW = Math.max(fontSize * 1.5, r2(p.text.split('\n').reduce((m, l) => Math.max(m, l.length), 1) * fontSize * 0.95));
      const lines = p.text.split('\n').length;
      const estH = r2(Math.max(fontSize * 1.3, lines * fontSize * 1.25));
      const node: TextNode = {
        id: newId('cad'),
        type: 'text',
        name: `${p.layer} · 文字`,
        x: r2(mapX(p.x)),
        y: r2(mapY(p.y) - fontSize),
        width: estW,
        height: estH,
        text: p.text,
        fontSize,
        fontFamily: 'Microsoft YaHei',
        fontWeight: 400,
        align: p.align,
        lineHeight: 1.2,
        color: p.color,
        wrap: false,
        ...(Math.abs(p.rotationDeg) > 0.1 ? { rotation: r2(-p.rotationDeg) } : {}),
      };
      pushLayerNode(p.layer, node);
      continue;
    }

    // kind === 'poly'（支持圆弧凸度 bulge → 精确 SVG A 圆弧命令）
    const mappedVerts = p.vertices.map((v) => ({ x: mapX(v.x), y: mapY(v.y), bulge: v.bulge }));
    if (mappedVerts.length < 2) continue;

    // 计算精确包围盒（含凸度圆弧的中间采样点）
    const boundPts: Pt2[] = [];
    for (let idx = 0; idx < mappedVerts.length; idx++) {
      boundPts.push(mappedVerts[idx]);
      const hasNext = idx + 1 < mappedVerts.length || p.closed;
      if (hasNext && Math.abs(mappedVerts[idx].bulge) > 1e-4) {
        const nextV = mappedVerts[(idx + 1) % mappedVerts.length];
        // 在已翻转 Y 的屏幕坐标里，传入 -bulge 采样以获取精确弧包络
        boundPts.push(...sampleBulgeArc(mappedVerts[idx], nextV, -mappedVerts[idx].bulge, 12));
      }
    }
    const b = pointsBounds(boundPts);
    const cmds: string[] = [`M ${r3(mappedVerts[0].x - b.x)} ${r3(mappedVerts[0].y - b.y)}`];
    const segCount = p.closed ? mappedVerts.length : mappedVerts.length - 1;
    for (let idx = 0; idx < segCount; idx++) {
      const a = mappedVerts[idx];
      const next = mappedVerts[(idx + 1) % mappedVerts.length];
      const tx = r3(next.x - b.x);
      const ty = r3(next.y - b.y);
      if (Math.abs(a.bulge) > 1e-4) {
        const chord = Math.hypot(next.x - a.x, next.y - a.y);
        const theta = 4 * Math.atan(Math.abs(a.bulge));
        const sinHalf = Math.sin(theta / 2);
        if (chord > 1e-5 && Math.abs(sinHalf) > 1e-5) {
          const radius = r3(chord / (2 * sinHalf));
          const largeArc = Math.abs(a.bulge) > 1 ? 1 : 0;
          // CAD Y 向上时 bulge > 0 为 CCW；翻转到 SVG Y 向下后仍为逆时针（sweep = 0）
          const sweep = a.bulge > 0 ? 0 : 1;
          cmds.push(`A ${radius} ${radius} 0 ${largeArc} ${sweep} ${tx} ${ty}`);
          continue;
        }
      }
      cmds.push(`L ${tx} ${ty}`);
    }
    if (p.closed) cmds.push('Z');

    const pathNode: PathNode = {
      id: newId('cad'),
      type: 'path',
      name: cut ? '刀线' : `${p.layer} · 路径`,
      x: r2(b.x),
      y: r2(b.y),
      width: Math.max(0.5, r2(b.width)),
      height: Math.max(0.5, r2(b.height)),
      d: cmds.join(' '),
      closed: p.closed,
      fill: p.filled ? { kind: 'solid', color: p.color } : { kind: 'none' },
      stroke: { color: p.color, width: strokeW },
    };
    pushLayerNode(p.layer, pathNode);
  }

  const groupByLayer = opts.groupByLayer !== false;
  const outNodes: SceneNode[] = [];
  for (const [layerName, list] of nodesByLayer.entries()) {
    if (list.length === 0) continue;
    // Schema 约束：GroupNode 至少包含 2 个子节点
    if (groupByLayer && list.length >= 2) {
      const gb = unionBounds(list) ?? { x: 0, y: 0, width: 1, height: 1 };
      const group: GroupNode = {
        id: newId('grp'),
        type: 'group',
        name: `CAD · ${layerName}`,
        x: r2(gb.x),
        y: r2(gb.y),
        width: Math.max(0.5, r2(gb.width)),
        height: Math.max(0.5, r2(gb.height)),
        children: list,
      };
      outNodes.push(group);
    } else {
      outNodes.push(...list);
    }
  }

  return { nodes: outNodes, summary, suggestedPageSize, warnings };
}

function pointsBounds(pts: Pt2[]): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of pts) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  return { x: minX, y: minY, width: Math.max(0.01, maxX - minX), height: Math.max(0.01, maxY - minY) };
}

/** 生成用于导入弹窗实时预览的轻量 CAD 矢量线框 SVG */
export function renderDxfPreviewSvg(text: string, selectedLayers?: string[]): string {
  const res = importDxfToNodes(text, {
    targetRect: { x: 0, y: 0, width: 480, height: 320 },
    docUnit: 'px',
    fitMode: 'fit',
    selectedLayers,
    groupByLayer: false,
    defaultStrokeWidth: 1.2,
    includeText: true,
  });

  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const els: string[] = [];
  for (const n of res.nodes) {
    if (n.type === 'path') {
      const fill = n.fill.kind === 'solid' ? n.fill.color : 'none';
      const stroke = n.stroke?.color ?? '#0f172a';
      els.push(`<path transform="translate(${n.x} ${n.y})" d="${n.d}" fill="${fill}" stroke="${stroke}" stroke-width="1.2" />`);
    } else if (n.type === 'ellipse') {
      const stroke = n.stroke?.color ?? '#0f172a';
      els.push(
        `<ellipse cx="${r2(n.x + n.width / 2)}" cy="${r2(n.y + n.height / 2)}" rx="${r2(n.width / 2)}" ry="${r2(n.height / 2)}" fill="none" stroke="${stroke}" stroke-width="1.2" />`,
      );
    } else if (n.type === 'text') {
      els.push(
        `<text x="${n.x}" y="${r2(n.y + n.fontSize)}" font-size="${Math.max(8, Math.min(24, n.fontSize))}" fill="${n.color}" font-family="sans-serif">${esc(n.text.slice(0, 40))}</text>`,
      );
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 320" width="100%" height="100%" style="background:#ffffff">${els.join('')}</svg>`;
}
