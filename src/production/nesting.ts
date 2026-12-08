/**
 * 广告板材自动拼版 / 省料排料引擎（MaxRects Best Short Side Fit，纯 TypeScript 零依赖）：
 * - 面向亚克力/雪弗板/铝塑板标准板（1220×2440mm 等）与车贴写真卷材自动排料
 * - 支持 90° 旋转优化、板材留边、刀缝间距与四角巡边套准标记（REGMARK）
 * - 可直接导出整板切割 DXF 或生成多画板 DesignDocument 进入编辑器微调
 */
import {
  cloneNodeWithNewIds,
  createEmptyDocument,
  newId,
  translateNode,
  type DesignDocument,
  type GroupNode,
  type Page,
  type SceneNode,
} from '../shared/design-schema.ts';
import { cutPerimeter } from './geometry.ts';

const r2 = (v: number) => Math.round(v * 100) / 100;
const r4 = (v: number) => Math.round(v * 10000) / 10000;
export const MAX_NESTING_PARTS = 2000;

export interface SheetPreset {
  id: string;
  name: string;
  widthMm: number;
  heightMm: number;
  marginMm: number;
  gapMm: number;
  note: string;
}

export const SHEET_PRESETS: SheetPreset[] = [
  { id: 'std-1220-2440', name: '标准板 1220×2440mm', widthMm: 1220, heightMm: 2440, marginMm: 15, gapMm: 6, note: '亚克力 / PVC 雪弗板 / 铝塑板' },
  { id: 'std-1220-3050', name: '加长板 1220×3050mm', widthMm: 1220, heightMm: 3050, marginMm: 15, gapMm: 6, note: '大型门牌 / 导视底板' },
  { id: 'std-1500-3000', name: '金属大板 1500×3000mm', widthMm: 1500, heightMm: 3000, marginMm: 20, gapMm: 8, note: '不锈钢 / 镀锌板 / 铝板' },
  { id: 'roll-1270', name: '车贴卷材 1270×3000mm', widthMm: 1270, heightMm: 3000, marginMm: 20, gapMm: 5, note: '常规 1.27m 卷材按 3m 裁切' },
  { id: 'roll-1520', name: '写真卷材 1520×3000mm', widthMm: 1520, heightMm: 3000, marginMm: 20, gapMm: 5, note: '宽幅 1.52m 卷材按 3m 裁切' },
];

export interface NestingPart {
  key: string;
  name: string;
  widthMm: number;
  heightMm: number;
  quantity: number;
  pageId: string;
  /** 单块零件切割周长（mm）；未提供时默认按 2*(w+h) 估算 */
  cutPerimeterMm?: number;
}

export interface NestingOptions {
  sheetWidthMm: number;
  sheetHeightMm: number;
  marginMm?: number;
  gapMm?: number;
  allowRotate90?: boolean;
  registrationMarks?: boolean;
}

export interface NestingPlacement {
  partKey: string;
  name: string;
  pageId: string;
  copyIndex: number;
  /** 左上角相对板材原点坐标（mm） */
  x: number;
  y: number;
  /** 排料后的占位宽/高（mm，旋转 90° 时宽高互换） */
  width: number;
  height: number;
  origWidth: number;
  origHeight: number;
  rotated: boolean;
  cutPerimeterMm: number;
}

export interface NestingSheet {
  sheetIndex: number;
  widthMm: number;
  heightMm: number;
  marginMm: number;
  gapMm: number;
  placements: NestingPlacement[];
  usedAreaMm2: number;
  utilization: number;
  cutPerimeterMm: number;
}

export interface NestingResult {
  sheets: NestingSheet[];
  unplaced: NestingPart[];
  totalParts: number;
  placedParts: number;
  sheetCount: number;
  utilization: number;
  usedAreaSqm: number;
  sheetAreaSqm: number;
  totalCutMeters: number;
}

interface FreeRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

class MaxRectsBin {
  readonly width: number;
  readonly height: number;
  readonly allowRotate: boolean;
  freeRects: FreeRect[];

  constructor(width: number, height: number, allowRotate: boolean) {
    this.width = width;
    this.height = height;
    this.allowRotate = allowRotate;
    this.freeRects = [{ x: 0, y: 0, w: width, h: height }];
  }

  insert(w: number, h: number): { x: number; y: number; w: number; h: number; rotated: boolean } | null {
    let bestScore1 = Infinity;
    let bestScore2 = Infinity;
    let best: { x: number; y: number; w: number; h: number; rotated: boolean } | null = null;

    for (const r of this.freeRects) {
      if (r.w >= w - 1e-6 && r.h >= h - 1e-6) {
        const leftX = Math.abs(r.w - w);
        const leftY = Math.abs(r.h - h);
        const shortSide = Math.min(leftX, leftY);
        const longSide = Math.max(leftX, leftY);
        if (shortSide < bestScore1 || (shortSide === bestScore1 && longSide < bestScore2)) {
          bestScore1 = shortSide;
          bestScore2 = longSide;
          best = { x: r.x, y: r.y, w, h, rotated: false };
        }
      }
      if (this.allowRotate && w !== h && r.w >= h - 1e-6 && r.h >= w - 1e-6) {
        const leftX = Math.abs(r.w - h);
        const leftY = Math.abs(r.h - w);
        const shortSide = Math.min(leftX, leftY);
        const longSide = Math.max(leftX, leftY);
        if (shortSide < bestScore1 || (shortSide === bestScore1 && longSide < bestScore2)) {
          bestScore1 = shortSide;
          bestScore2 = longSide;
          best = { x: r.x, y: r.y, w: h, h: w, rotated: true };
        }
      }
    }

    if (!best) return null;
    this.placeRect(best);
    return best;
  }

  private placeRect(used: { x: number; y: number; w: number; h: number }): void {
    const next: FreeRect[] = [];
    for (const f of this.freeRects) {
      if (
        used.x >= f.x + f.w - 1e-6 ||
        used.x + used.w <= f.x + 1e-6 ||
        used.y >= f.y + f.h - 1e-6 ||
        used.y + used.h <= f.y + 1e-6
      ) {
        next.push(f);
        continue;
      }
      if (used.x > f.x + 1e-6) {
        next.push({ x: f.x, y: f.y, w: used.x - f.x, h: f.h });
      }
      if (used.x + used.w < f.x + f.w - 1e-6) {
        next.push({ x: used.x + used.w, y: f.y, w: f.x + f.w - (used.x + used.w), h: f.h });
      }
      if (used.y > f.y + 1e-6) {
        next.push({ x: f.x, y: f.y, w: f.w, h: used.y - f.y });
      }
      if (used.y + used.h < f.y + f.h - 1e-6) {
        next.push({ x: f.x, y: used.y + used.h, w: f.w, h: f.y + f.h - (used.y + used.h) });
      }
    }
    this.freeRects = this.prune(next);
  }

  private prune(list: FreeRect[]): FreeRect[] {
    const valid = list.filter((r) => r.w >= 0.5 && r.h >= 0.5);
    const n = valid.length;
    const removed = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (removed[i]) continue;
      const a = valid[i];
      const ax2 = a.x + a.w;
      const ay2 = a.y + a.h;
      for (let j = i + 1; j < n; j++) {
        if (removed[j]) continue;
        const b = valid[j];
        const bx2 = b.x + b.w;
        const by2 = b.y + b.h;
        if (a.x >= b.x - 1e-6 && a.y >= b.y - 1e-6 && ax2 <= bx2 + 1e-6 && ay2 <= by2 + 1e-6) {
          removed[i] = 1;
          break;
        }
        if (b.x >= a.x - 1e-6 && b.y >= a.y - 1e-6 && bx2 <= ax2 + 1e-6 && by2 <= ay2 + 1e-6) {
          removed[j] = 1;
        }
      }
    }
    const out: FreeRect[] = [];
    for (let i = 0; i < n; i++) {
      if (!removed[i]) out.push(valid[i]);
    }
    return out;
  }
}

/** 从订单画板列表提取标准拼版零件输入 */
export function partsFromDeliveryItems(
  items: { key: string; quantity: number; page: Page }[],
): NestingPart[] {
  return items.map(({ key, quantity, page }) => {
    const cutNodes = page.nodes.filter((n) => n.name === '刀线');
    let perim = 2 * (page.width + page.height);
    if (cutNodes.length > 0) {
      try {
        perim = cutPerimeter(cutNodes);
      } catch {
        perim = 2 * (page.width + page.height);
      }
    }
    return {
      key,
      name: page.name || key,
      widthMm: page.width,
      heightMm: page.height,
      quantity: Math.max(1, Math.floor(quantity)),
      pageId: page.id,
      cutPerimeterMm: r2(perim),
    };
  });
}

/** 执行 MaxRects 二维板材自动拼版计算 */
export function computeNesting(parts: NestingPart[], opts: NestingOptions): NestingResult {
  const sheetW = Math.max(50, opts.sheetWidthMm);
  const sheetH = Math.max(50, opts.sheetHeightMm);
  const margin = Math.max(0, Math.min(opts.marginMm ?? 15, Math.min(sheetW, sheetH) / 4));
  const gap = Math.max(0, opts.gapMm ?? 6);
  const allowRotate = opts.allowRotate90 !== false;

  const usableW = Math.max(1, sheetW - margin * 2);
  const usableH = Math.max(1, sheetH - margin * 2);
  // 末尾允许贴紧有效边界，不额外浪费最后一条刀缝
  const binW = usableW + gap;
  const binH = usableH + gap;

  const unplaced: NestingPart[] = [];
  const expanded: { part: NestingPart; copyIndex: number }[] = [];
  let totalParts = 0;

  for (const part of parts) {
    const qty = Math.max(1, Math.floor(part.quantity));
    totalParts += qty;
    if (totalParts > MAX_NESTING_PARTS) {
      throw new Error(`排料零件总数（${totalParts}）超过上限 ${MAX_NESTING_PARTS}，请分批排料`);
    }
    const fitsNormal = part.widthMm <= usableW + 1e-6 && part.heightMm <= usableH + 1e-6;
    const fitsRotated = allowRotate && part.heightMm <= usableW + 1e-6 && part.widthMm <= usableH + 1e-6;
    if (part.widthMm <= 0 || part.heightMm <= 0 || (!fitsNormal && !fitsRotated)) {
      unplaced.push(part);
      continue;
    }
    for (let c = 0; c < qty; c++) {
      expanded.push({ part, copyIndex: c + 1 });
    }
  }

  // 按面积降序、最大边降序排列以提升装箱紧密度
  expanded.sort((a, b) => {
    const areaDiff = b.part.widthMm * b.part.heightMm - a.part.widthMm * a.part.heightMm;
    if (Math.abs(areaDiff) > 1e-3) return areaDiff;
    return Math.max(b.part.widthMm, b.part.heightMm) - Math.max(a.part.widthMm, a.part.heightMm);
  });

  const bins: { bin: MaxRectsBin; placements: NestingPlacement[] }[] = [];

  for (const { part, copyIndex } of expanded) {
    const reqW = part.widthMm + gap;
    const reqH = part.heightMm + gap;
    let placed: { binIdx: number; pos: { x: number; y: number; w: number; h: number; rotated: boolean } } | null = null;

    for (let i = 0; i < bins.length; i++) {
      const pos = bins[i].bin.insert(reqW, reqH);
      if (pos) {
        placed = { binIdx: i, pos };
        break;
      }
    }

    if (!placed) {
      const bin = new MaxRectsBin(binW, binH, allowRotate);
      const pos = bin.insert(reqW, reqH);
      if (!pos) {
        unplaced.push({ ...part, quantity: 1 });
        continue;
      }
      bins.push({ bin, placements: [] });
      placed = { binIdx: bins.length - 1, pos };
    }

    const { pos } = placed;
    const w = pos.rotated ? part.heightMm : part.widthMm;
    const h = pos.rotated ? part.widthMm : part.heightMm;
    const perim = part.cutPerimeterMm ?? 2 * (part.widthMm + part.heightMm);

    bins[placed.binIdx].placements.push({
      partKey: part.key,
      name: part.name,
      pageId: part.pageId,
      copyIndex,
      x: r2(margin + pos.x),
      y: r2(margin + pos.y),
      width: r2(w),
      height: r2(h),
      origWidth: r2(part.widthMm),
      origHeight: r2(part.heightMm),
      rotated: pos.rotated,
      cutPerimeterMm: r2(perim),
    });
  }

  const sheetAreaMm2 = sheetW * sheetH;
  const sheets: NestingSheet[] = bins.map((b, idx) => {
    const usedAreaMm2 = b.placements.reduce((sum, p) => sum + p.width * p.height, 0);
    const cutPerimeterMm = b.placements.reduce((sum, p) => sum + p.cutPerimeterMm, 0);
    return {
      sheetIndex: idx + 1,
      widthMm: sheetW,
      heightMm: sheetH,
      marginMm: margin,
      gapMm: gap,
      placements: b.placements,
      usedAreaMm2: r2(usedAreaMm2),
      utilization: r4(sheetAreaMm2 > 0 ? usedAreaMm2 / sheetAreaMm2 : 0),
      cutPerimeterMm: r2(cutPerimeterMm),
    };
  });

  const totalUsedMm2 = sheets.reduce((s, sh) => s + sh.usedAreaMm2, 0);
  const totalSheetMm2 = sheets.length * sheetAreaMm2;
  const totalCutMm = sheets.reduce((s, sh) => s + sh.cutPerimeterMm, 0);
  const placedParts = sheets.reduce((s, sh) => s + sh.placements.length, 0);

  return {
    sheets,
    unplaced,
    totalParts,
    placedParts,
    sheetCount: sheets.length,
    utilization: r4(totalSheetMm2 > 0 ? totalUsedMm2 / totalSheetMm2 : 0),
    usedAreaSqm: r4(totalUsedMm2 / 1_000_000),
    sheetAreaSqm: r4(totalSheetMm2 / 1_000_000),
    totalCutMeters: r2(totalCutMm / 1000),
  };
}

function makeRegistrationMarks(pageX: number, pageY: number, w: number, h: number, margin: number): SceneNode[] {
  const offset = Math.max(6, Math.min(margin * 0.5, 10));
  const r = 4;
  const corners: [number, number][] = [
    [offset, offset],
    [w - offset, offset],
    [offset, h - offset],
    [w - offset, h - offset],
  ];
  return corners.map(([cx, cy], idx) => ({
    id: newId('reg'),
    type: 'ellipse',
    name: `定位点-${idx + 1}`,
    x: r2(pageX + cx - r),
    y: r2(pageY + cy - r),
    width: r * 2,
    height: r * 2,
    fill: { kind: 'solid', color: '#000000' },
  }));
}

/** 将拼版方案编译为多画板 DesignDocument（含 CUTCONTOUR 刀版外框与巡边定位点，可直接进编辑器或导出整板 DXF） */
export function buildNestedDocument(
  sourceDoc: DesignDocument,
  nesting: NestingResult,
  opts: { title?: string; registrationMarks?: boolean; includeArtwork?: boolean } = {},
): DesignDocument {
  const first = nesting.sheets[0];
  const baseW = first?.widthMm ?? 1220;
  const baseH = first?.heightMm ?? 2440;
  const out = createEmptyDocument({
    width: baseW,
    height: baseH,
    unit: 'mm',
    title: opts.title ?? '标准板材拼版排料图',
  });

  if (nesting.sheets.length === 0) return out;

  const pageMap = new Map(sourceDoc.pages.map((p) => [p.id, p]));
  const warnings: string[] = [];
  const pages: Page[] = nesting.sheets.map((sheet, idx) => {
    const px = idx * (sheet.widthMm + 120);
    const py = 0;
    const nodes: SceneNode[] = [];

    // 有效排料区参考框（显式标记 ARTBOARD 专色，防止被 DXF 导出误判为折痕刀线）
    nodes.push({
      id: newId('sheet'),
      type: 'rect',
      name: '板材有效区',
      spotColor: 'ARTBOARD',
      x: px + sheet.marginMm,
      y: py + sheet.marginMm,
      width: Math.max(1, sheet.widthMm - sheet.marginMm * 2),
      height: Math.max(1, sheet.heightMm - sheet.marginMm * 2),
      fill: { kind: 'none' },
      stroke: { color: '#94a3b8', width: 0.5, dash: [6, 4] },
      locked: true,
    });

    if (opts.registrationMarks !== false) {
      nodes.push(...makeRegistrationMarks(px, py, sheet.widthMm, sheet.heightMm, sheet.marginMm));
    }

    for (const p of sheet.placements) {
      const srcPage = pageMap.get(p.pageId);
      // 开启内容嵌入时，复制原画板非刀线视觉内容并递归重分配所有节点 ID
      if (opts.includeArtwork) {
        if (!srcPage) {
          warnings.push(`找不到零件 ${p.partKey} 对应的源画板 (${p.pageId})，无法嵌入图稿`);
        } else if (!p.rotated) {
          const dx = px + p.x - srcPage.x;
          const dy = py + p.y - srcPage.y;
          for (const n of srcPage.nodes) {
            if (n.name === '刀线' || n.visible === false) continue;
            const cloned = cloneNodeWithNewIds(structuredClone(n), () => newId('art'));
            nodes.push(translateNode(cloned, dx, dy));
          }
        } else {
          // 旋转 90° 时：先将节点平移使原画板中心与板材放置框中心对齐，再包裹进绕中心旋转 90° 的 GroupNode
          const cx = px + p.x + p.width / 2;
          const cy = py + p.y + p.height / 2;
          const dx = cx - (srcPage.x + p.origWidth / 2);
          const dy = cy - (srcPage.y + p.origHeight / 2);
          const children: SceneNode[] = [];
          for (const n of srcPage.nodes) {
            if (n.name === '刀线' || n.visible === false) continue;
            const cloned = cloneNodeWithNewIds(structuredClone(n), () => newId('art'));
            children.push(translateNode(cloned, dx, dy));
          }
          if (children.length > 0) {
            const grp: GroupNode = {
              id: newId('artgrp'),
              type: 'group',
              name: `图稿-${p.partKey}${p.copyIndex > 1 ? `#${p.copyIndex}` : ''}`,
              x: r2(cx - p.origWidth / 2),
              y: r2(cy - p.origHeight / 2),
              width: p.origWidth,
              height: p.origHeight,
              rotation: 90,
              children,
            };
            nodes.push(grp);
          } else {
            warnings.push(`零件 ${p.partKey} 旋转 90° 嵌入图稿时无可嵌入的非刀线节点`);
          }
        }
      }

      // 独立切割刀线路径（DXF 导出自动进 CUTCONTOUR 层）
      nodes.push({
        id: newId('cut'),
        type: 'path',
        name: `刀线-${p.partKey}${p.copyIndex > 1 ? `#${p.copyIndex}` : ''}`,
        x: r2(px + p.x),
        y: r2(py + p.y),
        width: p.width,
        height: p.height,
        d: `M 0 0 H ${p.width} V ${p.height} H 0 Z`,
        closed: true,
        fill: opts.includeArtwork ? { kind: 'none' } : { kind: 'solid', color: '#e0f2fe', opacity: 0.45 },
        stroke: { color: '#ec008c', width: 0.4 },
      });

      if (!opts.includeArtwork) {
        const fontSize = Math.max(6, Math.min(18, Math.min(p.width, p.height) * 0.22));
        nodes.push({
          id: newId('lbl'),
          type: 'text',
          name: `标签-${p.partKey}`,
          x: r2(px + p.x + 4),
          y: r2(py + p.y + p.height / 2 - fontSize * 0.65),
          width: Math.max(10, p.width - 8),
          height: fontSize * 1.4,
          text: `${p.partKey}${p.rotated ? ' ↻' : ''}`,
          fontSize: r2(fontSize),
          fontFamily: 'Microsoft YaHei',
          fontWeight: 600,
          align: 'center',
          lineHeight: 1.15,
          color: '#0f172a',
          wrap: false,
        });
      }
    }

    return {
      id: `sheet-${sheet.sheetIndex}`,
      name: `第 ${sheet.sheetIndex} 板 (${sheet.placements.length}块 · ${(sheet.utilization * 100).toFixed(1)}%)`,
      x: px,
      y: py,
      width: sheet.widthMm,
      height: sheet.heightMm,
      background: { kind: 'solid', color: '#ffffff' },
      nodes,
    };
  });

  out.pages = pages;
  out.metadata = {
    ...out.metadata,
    nesting: {
      sheetCount: nesting.sheetCount,
      utilization: nesting.utilization,
      totalCutMeters: nesting.totalCutMeters,
      ...(warnings.length > 0 ? { warnings } : {}),
    },
  };
  return out;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 生成用于对话框和施工工单的轻量板材排料 SVG 预览图 */
export function renderNestingSheetSvg(sheet: NestingSheet): string {
  const palette = ['#dbeafe', '#dcfce7', '#fef3c7', '#fae8ff', '#e0f2fe', '#fce7f3'];
  const rects = sheet.placements
    .map((p, idx) => {
      const color = palette[idx % palette.length];
      const fs = Math.max(14, Math.min(36, Math.min(p.width, p.height) * 0.24));
      return (
        `<rect x="${p.x}" y="${p.y}" width="${p.width}" height="${p.height}" fill="${color}" stroke="#ec008c" stroke-width="2" />` +
        `<text x="${r2(p.x + p.width / 2)}" y="${r2(p.y + p.height / 2 + fs * 0.35)}" text-anchor="middle" font-size="${r2(fs)}" font-family="sans-serif" fill="#0f172a">${esc(p.partKey)}${p.rotated ? '↻' : ''}</text>`
      );
    })
    .join('');

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${sheet.widthMm} ${sheet.heightMm}" width="100%" height="100%" style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px">` +
    `<rect x="0" y="0" width="${sheet.widthMm}" height="${sheet.heightMm}" fill="#ffffff" stroke="#64748b" stroke-width="4" />` +
    `<rect x="${sheet.marginMm}" y="${sheet.marginMm}" width="${sheet.widthMm - sheet.marginMm * 2}" height="${sheet.heightMm - sheet.marginMm * 2}" fill="none" stroke="#94a3b8" stroke-width="2" stroke-dasharray="14 10" />` +
    rects +
    `</svg>`
  );
}
