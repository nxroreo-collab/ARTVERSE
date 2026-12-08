/**
 * CAD 模态命令状态机（纯状态归约，零 React 依赖）：
 * Phase 1 + Phase 2 完整精密命令集：
 * - move (M)：精确移动（指定基点 → 轴锁/正交/极轴 + 直接距离/坐标输入；可按 C 切换复制）
 * - copy (CO)：精确复制（支持连续多点落位）
 * - rotate (RO)：基点旋转（指定任意基点 → 鼠标定向或直接输入角度/表达式；可按 C 复制旋转）
 * - scale (SC)：基点缩放（指定任意基点 → 鼠标拉动或直接输入等比倍率/表达式；可按 C 复制缩放）
 * - measure (DI)：两点精确测距（距离、ΔX、ΔY、角度，全程 OSNAP + 正交/极轴）
 * - mirror (MI)：任意两点轴线镜像（支持正交/极轴/锁角 + C 切换保留/删除原件）
 * - offset (O)：交互式偏移（实时内外侧判定 + 盲打偏移距离 + J 切换圆角/尖角/斜切 + 连续偏移）
 * - circle (C)：精准画圆（指定圆心 → 输半径或按 D 切换直径）
 * - polyline (PL)：连续多段线（定距/定角/锁轴 + A 圆弧 / L 直线 / R 反转弧向 / U 撤销段 / C 闭合）
 * - fillet (F)：精确倒圆角（选中即实时预览 + 直接输入圆角半径确认）
 * - chamfer (CHA)：精确倒斜角（选中即实时预览 + 直接输入倒角距离确认）
 */
import type { Rect, SceneNode } from '../../shared/design-schema.ts';
import { findNode, unionBounds } from '../../shared/design-schema.ts';
import { evaluateNumericExpr } from '../numeric-input.ts';
import type { Tool } from '../types.ts';
import type { PolylineSegment } from './geometry-ops.ts';
import type { CadAreaMeasureResult, CadExtendPreview, CadTrimPreview } from './trim-extend-area.ts';
import type { AxisLock, CadGuideKind, MoveInputMode, Point2D } from './modal-math.ts';
import {
  computeCadMoveVector,
  computeCadRotateAngle,
  computeCadScaleFactor,
  parseCadCoordinateInput,
} from './modal-math.ts';
import type { OsnapPoint } from './osnap.ts';

export type CadCommandKind =
  | 'move'
  | 'copy'
  | 'rotate'
  | 'scale'
  | 'measure'
  | 'mirror'
  | 'offset'
  | 'circle'
  | 'polyline'
  | 'fillet'
  | 'chamfer'
  | 'trim'
  | 'extend'
  | 'area';

export type CadModalPhase = 'select-objects' | 'pick-base' | 'pick-target';
export type OffsetJoinStyle = 'round' | 'miter' | 'square';

export interface CadCommandMeta {
  kind: CadCommandKind;
  alias: string;
  label: string;
  needsSelection: boolean;
}

export const CAD_COMMAND_META: Record<CadCommandKind, CadCommandMeta> = {
  move: { kind: 'move', alias: 'M', label: '移动', needsSelection: true },
  copy: { kind: 'copy', alias: 'CO', label: '复制', needsSelection: true },
  rotate: { kind: 'rotate', alias: 'RO', label: '旋转', needsSelection: true },
  scale: { kind: 'scale', alias: 'SC', label: '缩放', needsSelection: true },
  measure: { kind: 'measure', alias: 'DI', label: '测距', needsSelection: false },
  mirror: { kind: 'mirror', alias: 'MI', label: '镜像', needsSelection: true },
  offset: { kind: 'offset', alias: 'O', label: '偏移', needsSelection: true },
  circle: { kind: 'circle', alias: 'C', label: '画圆', needsSelection: false },
  polyline: { kind: 'polyline', alias: 'PL', label: '多段线', needsSelection: false },
  fillet: { kind: 'fillet', alias: 'F', label: '倒圆角', needsSelection: true },
  chamfer: { kind: 'chamfer', alias: 'CHA', label: '倒斜角', needsSelection: true },
  trim: { kind: 'trim', alias: 'TR', label: '修剪', needsSelection: false },
  extend: { kind: 'extend', alias: 'EX', label: '延伸', needsSelection: false },
  area: { kind: 'area', alias: 'AA', label: '面积/周长', needsSelection: false },
};

export type ParsedAliasCommand =
  | { type: 'modal'; kind: CadCommandKind }
  | { type: 'tool'; tool: Tool }
  | { type: 'action'; action: 'dim-h' | 'dim-v' | 'dim-both' | 'toggle-grid' | 'toggle-ortho' | 'toggle-polar' | 'toggle-osnap' };

export interface CadAliasCatalogItem {
  alias: string;
  aliases: string[];
  label: string;
  desc: string;
  command: ParsedAliasCommand;
}

/** 光标旁 CAD 动态命令自动补全词典 */
export const CAD_ALIAS_CATALOG: CadAliasCatalogItem[] = [
  { alias: 'L', aliases: ['l', 'line'], label: '直线', desc: '绘制精确长度与角度直线', command: { type: 'tool', tool: 'line' } },
  { alias: 'PL', aliases: ['pl', 'pline', 'polyline'], label: '多段线', desc: '连续折线/圆弧绘制', command: { type: 'modal', kind: 'polyline' } },
  { alias: 'C', aliases: ['c', 'ci', 'circle'], label: '画圆', desc: '指定圆心与半径/直径', command: { type: 'modal', kind: 'circle' } },
  { alias: 'REC', aliases: ['rec', 'rect', 'r'], label: '矩形', desc: '两步或拖拽绘制矩形', command: { type: 'tool', tool: 'rect' } },
  { alias: 'EL', aliases: ['el', 'ellipse'], label: '椭圆', desc: '绘制椭圆图形', command: { type: 'tool', tool: 'ellipse' } },
  { alias: 'POL', aliases: ['pol', 'polygon'], label: '多边形', desc: '绘制正多边形/星形', command: { type: 'tool', tool: 'polygon' } },
  { alias: 'T', aliases: ['t', 'text', 'txt'], label: '文字', desc: '创建 Word 富文本文本框', command: { type: 'tool', tool: 'text' } },
  { alias: 'TB', aliases: ['tb', 'table'], label: '表格', desc: '快捷绘制 Excel 交互表格', command: { type: 'tool', tool: 'table' } },
  { alias: 'PEN', aliases: ['pen'], label: '钢笔', desc: '贝塞尔曲线路径绘制', command: { type: 'tool', tool: 'pen' } },
  { alias: 'M', aliases: ['m', 'move'], label: '移动', desc: '指定基点精确移动对象', command: { type: 'modal', kind: 'move' } },
  { alias: 'CO', aliases: ['co', 'cp', 'copy'], label: '复制', desc: '连续定距精确复制', command: { type: 'modal', kind: 'copy' } },
  { alias: 'RO', aliases: ['ro', 'rot', 'rotate'], label: '旋转', desc: '指定基点精确旋转', command: { type: 'modal', kind: 'rotate' } },
  { alias: 'SC', aliases: ['sc', 'scale'], label: '缩放', desc: '指定基点按倍率缩放', command: { type: 'modal', kind: 'scale' } },
  { alias: 'MI', aliases: ['mi', 'mirror'], label: '镜像', desc: '两点轴线对称镜像', command: { type: 'modal', kind: 'mirror' } },
  { alias: 'O', aliases: ['o', 'of', 'offset'], label: '偏移', desc: '等距内外偏移轮廓', command: { type: 'modal', kind: 'offset' } },
  { alias: 'F', aliases: ['f', 'fillet'], label: '倒圆角', desc: '输入圆角半径实时预览', command: { type: 'modal', kind: 'fillet' } },
  { alias: 'CHA', aliases: ['cha', 'chamfer'], label: '倒斜角', desc: '输入斜角距离实时预览', command: { type: 'modal', kind: 'chamfer' } },
  { alias: 'TR', aliases: ['tr', 'trim'], label: '修剪', desc: '剪除相交多余线段', command: { type: 'modal', kind: 'trim' } },
  { alias: 'EX', aliases: ['ex', 'extend'], label: '延伸', desc: '将端点延伸至最近边界', command: { type: 'modal', kind: 'extend' } },
  { alias: 'DI', aliases: ['di', 'dist', 'measure'], label: '测距', desc: '两点距离/ΔX/ΔY/角度', command: { type: 'modal', kind: 'measure' } },
  { alias: 'AA', aliases: ['aa', 'area'], label: '面积/周长', desc: '测算对象或圈选净面积', command: { type: 'modal', kind: 'area' } },
  { alias: 'DIM', aliases: ['dim', 'dimb'], label: '双向标注', desc: '添加水平+垂直工程尺寸', command: { type: 'action', action: 'dim-both' } },
  { alias: 'DLI', aliases: ['dli', 'dimh'], label: '水平标注', desc: '添加水平工程尺寸线', command: { type: 'action', action: 'dim-h' } },
  { alias: 'DIMV', aliases: ['dimv'], label: '垂直标注', desc: '添加垂直工程尺寸线', command: { type: 'action', action: 'dim-v' } },
  { alias: 'GRID', aliases: ['grid', 'gr'], label: '网格开关', desc: '显示/隐藏画布自适应网格', command: { type: 'action', action: 'toggle-grid' } },
  { alias: 'ORTHO', aliases: ['ortho', 'or'], label: '正交开关', desc: '开启/关闭正交 0°/90° 锁定', command: { type: 'action', action: 'toggle-ortho' } },
  { alias: 'POLAR', aliases: ['polar'], label: '极轴开关', desc: '开启/关闭极轴角度追踪', command: { type: 'action', action: 'toggle-polar' } },
  { alias: 'OSNAP', aliases: ['osnap', 'os'], label: '对象捕捉', desc: '开启/关闭几何特征点捕捉', command: { type: 'action', action: 'toggle-osnap' } },
  { alias: 'V', aliases: ['v', 'select'], label: '选择工具', desc: '返回默认选择/移动工具', command: { type: 'tool', tool: 'select' } },
];

/** 按输入前缀检索匹配的 CAD 命令列表（精确匹配置顶，其次前缀匹配，再其次中文名匹配） */
export function matchCadAliasCatalog(raw: string, limit = 6): CadAliasCatalogItem[] {
  const q = raw.trim().toLowerCase();
  if (!q) return CAD_ALIAS_CATALOG.slice(0, limit);
  const scored: { item: CadAliasCatalogItem; score: number }[] = [];
  for (const item of CAD_ALIAS_CATALOG) {
    if (item.aliases.includes(q)) {
      scored.push({ item, score: 0 });
    } else if (item.aliases.some((a) => a.startsWith(q))) {
      scored.push({ item, score: 1 });
    } else if (item.label.toLowerCase().includes(q) || item.desc.toLowerCase().includes(q)) {
      scored.push({ item, score: 2 });
    }
  }
  scored.sort((a, b) => a.score - b.score || a.item.alias.length - b.item.alias.length);
  return scored.slice(0, limit).map((s) => s.item);
}

/** 解析 CAD 命令别名（大小写不敏感） */
export function parseCadCommandAlias(raw: string): ParsedAliasCommand | null {
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  for (const item of CAD_ALIAS_CATALOG) {
    if (item.aliases.includes(key)) return item.command;
  }
  return null;
}

export interface CadMeasureResult {
  p1: Point2D;
  p2: Point2D;
  distance: number;
  dx: number;
  dy: number;
  angleDeg: number;
}

export interface CadModalSession {
  kind: CadCommandKind;
  phase: CadModalPhase;
  targetIds: string[];
  snapshotNodes: SceneNode[];
  selectionBounds: Rect | null;
  basePoint: Point2D | null;
  cursorPoint: Point2D;
  snappedPoint: OsnapPoint | null;
  axisLock: AxisLock;
  /** move/rotate/scale: 是否复制；mirror: true=保留原件，false=删除原件 */
  copyMode: boolean;
  inputMode: MoveInputMode;
  activeField: 0 | 1;
  lockedFirst: number | null;
  lockedSecond: number | null;
  absoluteTarget: Point2D | null;
  typingBuf: string;
  shiftKey: boolean;
  altKey: boolean;
  scaleReferenceDist: number;
  commitCount: number;
  lastMeasure: CadMeasureResult | null;
  /** Phase 2: C 画圆输入模式（半径 / 直径） */
  circleInputMode: 'radius' | 'diameter';
  /** Phase 2: O 偏移拐角样式与默认距离 */
  offsetJoin: OffsetJoinStyle;
  offsetDist: number;
  /** Phase 2: F / CHA 默认圆角半径或倒斜角距离 */
  filletValue: number;
  /** Phase 2: PL 多段线起点、已落线段序列、当前段模式与圆弧凸度 */
  polyStart: Point2D | null;
  polySegments: PolylineSegment[];
  polySegKind: 'line' | 'arc';
  polyArcBulge: number;
  /** Phase 3: TR 修剪与 EX 延伸实时悬停预览 */
  trimPreview: CadTrimPreview | null;
  extendPreview: CadExtendPreview | null;
  /** Phase 3: AA 面积/周长测量（多点圈选顶点与测算结果） */
  areaPoints: Point2D[];
  areaResult: CadAreaMeasureResult | null;
}

export interface CadEvalOptions {
  ortho: boolean;
  polar: boolean;
  polarStepDeg: number;
  originWorld: Point2D;
}

export interface CadEvaluatedState {
  dx: number;
  dy: number;
  target: Point2D;
  distance: number;
  angleDeg: number;
  rotateDeg: number;
  scaleFactor: number;
  circleRadius: number;
  offsetDistance: number;
  filletRadius: number;
  guideKind: CadGuideKind;
  guideAngleDeg: number | null;
}

const r2 = (v: number) => {
  const n = Math.round(v * 100) / 100;
  return Object.is(n, -0) || Math.abs(n) < 1e-9 ? 0 : n;
};

function collectUnlockedSelection(nodes: SceneNode[], ids: readonly string[]): { ids: string[]; bounds: Rect | null } {
  const picked: SceneNode[] = [];
  const validIds: string[] = [];
  for (const id of ids) {
    const n = findNode(nodes, id);
    if (n && !n.locked && n.visible !== false) {
      picked.push(n);
      validIds.push(n.id);
    }
  }
  return { ids: validIds, bounds: unionBounds(picked) };
}

function isDirectParamCommand(kind: CadCommandKind): boolean {
  return kind === 'offset' || kind === 'fillet' || kind === 'chamfer' || kind === 'trim' || kind === 'extend' || kind === 'area';
}

function isLinearVectorCommand(kind: CadCommandKind): boolean {
  return kind === 'move' || kind === 'copy' || kind === 'measure' || kind === 'mirror' || kind === 'polyline';
}

/** 创建新的 CAD 模态命令会话 */
export function createCadModalSession(
  kind: CadCommandKind,
  nodes: SceneNode[],
  selectedIds: readonly string[],
  cursorPoint: Point2D,
): CadModalSession {
  const meta = CAD_COMMAND_META[kind];
  const sel = meta.needsSelection ? collectUnlockedSelection(nodes, selectedIds) : { ids: [], bounds: null };

  let phase: CadModalPhase;
  if (meta.needsSelection && sel.ids.length === 0) {
    phase = 'select-objects';
  } else if (isDirectParamCommand(kind)) {
    // 偏移 / 倒圆角 / 倒斜角有选中对象时直接进入实时预览与参数输入阶段
    phase = 'pick-target';
  } else {
    phase = 'pick-base';
  }

  const defaultCenter = sel.bounds
    ? { x: r2(sel.bounds.x + sel.bounds.width / 2), y: r2(sel.bounds.y + sel.bounds.height / 2) }
    : cursorPoint;

  return {
    kind,
    phase,
    targetIds: sel.ids,
    snapshotNodes: nodes,
    selectionBounds: sel.bounds,
    basePoint: phase === 'pick-target' ? defaultCenter : null,
    cursorPoint,
    snappedPoint: null,
    axisLock: 'none',
    copyMode: kind === 'copy' || kind === 'mirror',
    inputMode: 'polar',
    activeField: 0,
    lockedFirst: null,
    lockedSecond: null,
    absoluteTarget: null,
    typingBuf: '',
    shiftKey: false,
    altKey: false,
    scaleReferenceDist: 100,
    commitCount: 0,
    lastMeasure: null,
    circleInputMode: 'radius',
    offsetJoin: 'round',
    offsetDist: 10,
    filletValue: 10,
    polyStart: null,
    polySegments: [],
    polySegKind: 'line',
    polyArcBulge: 0.5,
    trimPreview: null,
    extendPreview: null,
    areaPoints: [],
    areaResult: null,
  };
}

/** 在 select-objects 阶段确认选区后转入下一阶段 */
export function confirmCadSelection(
  session: CadModalSession,
  nodes: SceneNode[],
  selectedIds: readonly string[],
): CadModalSession | null {
  const sel = collectUnlockedSelection(nodes, selectedIds);
  if (sel.ids.length === 0) return null;
  const nextPhase: CadModalPhase = isDirectParamCommand(session.kind) ? 'pick-target' : 'pick-base';
  const defaultCenter = sel.bounds
    ? { x: r2(sel.bounds.x + sel.bounds.width / 2), y: r2(sel.bounds.y + sel.bounds.height / 2) }
    : session.cursorPoint;
  return {
    ...session,
    phase: nextPhase,
    targetIds: sel.ids,
    snapshotNodes: nodes,
    selectionBounds: sel.bounds,
    basePoint: nextPhase === 'pick-target' ? defaultCenter : null,
  };
}

/** 计算选区默认基点（中心点），供用户在 pick-base 阶段直接回车或敲数字直通 */
export function defaultBasePointOf(session: CadModalSession): Point2D {
  if (session.selectionBounds) {
    return {
      x: r2(session.selectionBounds.x + session.selectionBounds.width / 2),
      y: r2(session.selectionBounds.y + session.selectionBounds.height / 2),
    };
  }
  return session.cursorPoint;
}

function computeScaleReferenceDist(base: Point2D, bounds: Rect | null): number {
  if (!bounds) return 100;
  const corners = [
    { x: bounds.x, y: bounds.y },
    { x: bounds.x + bounds.width, y: bounds.y },
    { x: bounds.x + bounds.width, y: bounds.y + bounds.height },
    { x: bounds.x, y: bounds.y + bounds.height },
  ];
  const maxD = Math.max(...corners.map((c) => Math.hypot(c.x - base.x, c.y - base.y)));
  return Math.max(20, r2(maxD));
}

/** 指定基点，转入 pick-target 阶段 */
export function setCadBasePoint(session: CadModalSession, base: Point2D): CadModalSession {
  return {
    ...session,
    phase: 'pick-target',
    basePoint: base,
    polyStart: session.kind === 'polyline' ? base : session.polyStart,
    polySegments: session.kind === 'polyline' ? [] : session.polySegments,
    scaleReferenceDist: computeScaleReferenceDist(base, session.selectionBounds),
    lockedFirst: null,
    lockedSecond: null,
    absoluteTarget: null,
    typingBuf: '',
    activeField: 0,
    lastMeasure: null,
  };
}

/** 多段线追加一段并推进新起点 */
export function appendPolylineSegment(session: CadModalSession, end: Point2D): CadModalSession {
  const seg: PolylineSegment = {
    end: { x: r2(end.x), y: r2(end.y) },
    kind: session.polySegKind,
    ...(session.polySegKind === 'arc' ? { arcBulge: session.polyArcBulge } : {}),
  };
  return {
    ...session,
    basePoint: seg.end,
    polySegments: [...session.polySegments, seg],
    lockedFirst: null,
    lockedSecond: null,
    absoluteTarget: null,
    typingBuf: '',
    activeField: 0,
    axisLock: 'none',
  };
}

/** 多段线撤销最后一段 */
export function undoPolylineSegment(session: CadModalSession): CadModalSession {
  if (session.polySegments.length === 0) return session;
  const nextSegs = session.polySegments.slice(0, -1);
  const nextBase = nextSegs.length > 0 ? nextSegs[nextSegs.length - 1].end : session.polyStart;
  return {
    ...session,
    basePoint: nextBase,
    polySegments: nextSegs,
    lockedFirst: null,
    lockedSecond: null,
    absoluteTarget: null,
    typingBuf: '',
    activeField: 0,
  };
}

/** 计算当前会话的实时几何变换与构图参数 */
export function evaluateCadSession(session: CadModalSession, opts: CadEvalOptions): CadEvaluatedState {
  const base = session.basePoint ?? session.cursorPoint;
  const effectiveOrtho = opts.ortho || session.shiftKey;

  if (session.kind === 'rotate') {
    const rot = computeCadRotateAngle({
      base,
      cursor: session.cursorPoint,
      ortho: effectiveOrtho,
      polar: opts.polar,
      polarStepDeg: opts.polarStepDeg,
      lockedAngleDeg: session.lockedFirst,
      typingBuf: session.typingBuf,
    });
    return {
      dx: 0,
      dy: 0,
      target: session.cursorPoint,
      distance: r2(Math.hypot(session.cursorPoint.x - base.x, session.cursorPoint.y - base.y)),
      angleDeg: rot.deltaDeg,
      rotateDeg: rot.deltaDeg,
      scaleFactor: 1,
      circleRadius: 0,
      offsetDistance: session.offsetDist,
      filletRadius: session.filletValue,
      guideKind: rot.guideKind,
      guideAngleDeg: rot.deltaDeg,
    };
  }

  if (session.kind === 'scale') {
    const sc = computeCadScaleFactor({
      base,
      cursor: session.cursorPoint,
      referenceDist: session.scaleReferenceDist,
      lockedFactor: session.lockedFirst,
      typingBuf: session.typingBuf,
    });
    return {
      dx: 0,
      dy: 0,
      target: session.cursorPoint,
      distance: sc.cursorDist,
      angleDeg: 0,
      rotateDeg: 0,
      scaleFactor: sc.factor,
      circleRadius: 0,
      offsetDistance: session.offsetDist,
      filletRadius: session.filletValue,
      guideKind: 'none',
      guideAngleDeg: null,
    };
  }

  if (session.kind === 'circle') {
    const rawDist = r2(Math.hypot(session.cursorPoint.x - base.x, session.cursorPoint.y - base.y));
    let val: number | null = session.lockedFirst;
    if (session.typingBuf.trim() !== '') {
      const parsed = evaluateNumericExpr(session.typingBuf);
      if (parsed !== null && parsed > 0) val = parsed;
    }
    const radius =
      val !== null && val > 0
        ? r2(session.circleInputMode === 'diameter' ? val / 2 : val)
        : Math.max(0.5, rawDist);
    return {
      dx: r2(session.cursorPoint.x - base.x),
      dy: r2(session.cursorPoint.y - base.y),
      target: session.cursorPoint,
      distance: radius,
      angleDeg: 0,
      rotateDeg: 0,
      scaleFactor: 1,
      circleRadius: radius,
      offsetDistance: session.offsetDist,
      filletRadius: session.filletValue,
      guideKind: 'none',
      guideAngleDeg: null,
    };
  }

  if (session.kind === 'offset') {
    let dist = session.lockedFirst !== null ? session.lockedFirst : session.offsetDist;
    if (session.typingBuf.trim() !== '') {
      const parsed = evaluateNumericExpr(session.typingBuf);
      if (parsed !== null && Math.abs(parsed) > 0.05) dist = parsed;
    }
    return {
      dx: 0,
      dy: 0,
      target: session.cursorPoint,
      distance: Math.abs(r2(dist)),
      angleDeg: 0,
      rotateDeg: 0,
      scaleFactor: 1,
      circleRadius: 0,
      offsetDistance: r2(dist),
      filletRadius: session.filletValue,
      guideKind: 'none',
      guideAngleDeg: null,
    };
  }

  if (session.kind === 'fillet' || session.kind === 'chamfer') {
    let val = session.lockedFirst !== null ? session.lockedFirst : session.filletValue;
    if (session.typingBuf.trim() !== '') {
      const parsed = evaluateNumericExpr(session.typingBuf);
      if (parsed !== null && parsed > 0) val = parsed;
    }
    return {
      dx: 0,
      dy: 0,
      target: session.cursorPoint,
      distance: r2(val),
      angleDeg: 0,
      rotateDeg: 0,
      scaleFactor: 1,
      circleRadius: 0,
      offsetDistance: session.offsetDist,
      filletRadius: r2(val),
      guideKind: 'none',
      guideAngleDeg: null,
    };
  }

  if (session.kind === 'trim' || session.kind === 'extend' || session.kind === 'area') {
    return {
      dx: 0,
      dy: 0,
      target: session.cursorPoint,
      distance: 0,
      angleDeg: 0,
      rotateDeg: 0,
      scaleFactor: 1,
      circleRadius: 0,
      offsetDistance: session.offsetDist,
      filletRadius: session.filletValue,
      guideKind: 'none',
      guideAngleDeg: null,
    };
  }

  // move / copy / measure / mirror / polyline 统一走位移向量引擎
  const mv = computeCadMoveVector({
    base,
    cursor: session.cursorPoint,
    axisLock: session.axisLock,
    ortho: effectiveOrtho,
    polar: opts.polar,
    polarStepDeg: opts.polarStepDeg,
    inputMode: session.inputMode,
    lockedFirst: session.lockedFirst,
    lockedSecond: session.lockedSecond,
    absoluteTarget: session.absoluteTarget,
    originWorld: opts.originWorld,
    typingBuf: session.typingBuf,
    activeField: session.activeField,
  });

  return {
    dx: mv.dx,
    dy: mv.dy,
    target: mv.target,
    distance: mv.distance,
    angleDeg: mv.angleDeg,
    rotateDeg: 0,
    scaleFactor: 1,
    circleRadius: 0,
    offsetDistance: session.offsetDist,
    filletRadius: session.filletValue,
    guideKind: mv.guideKind,
    guideAngleDeg: mv.guideAngleDeg,
  };
}

export type CadKeyEffect =
  | { type: 'none' }
  | { type: 'cancel' }
  | { type: 'confirm-selection' }
  | { type: 'commit' }
  | { type: 'commit-and-continue' }
  | { type: 'polyline-finish'; closed: boolean };

export interface CadKeyStepResult {
  handled: boolean;
  session: CadModalSession;
  effect: CadKeyEffect;
}

/**
 * 纯函数处理 CAD 模态会话期间的键盘输入（覆盖 Phase 1 + Phase 2 全部命令与热键）
 */
export function reduceCadModalKey(
  session: CadModalSession,
  ev: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean },
  opts: CadEvalOptions,
): CadKeyStepResult {
  const key = ev.key;
  const lower = key.toLowerCase();
  const hasMod = Boolean(ev.ctrlKey || ev.metaKey || ev.altKey);

  if (key === 'Shift') {
    return { handled: false, session: { ...session, shiftKey: true }, effect: { type: 'none' } };
  }
  if (key === 'Alt') {
    return { handled: false, session: { ...session, altKey: true }, effect: { type: 'none' } };
  }

  if (key === 'Escape') {
    return { handled: true, session, effect: { type: 'cancel' } };
  }

  if (session.phase === 'select-objects') {
    if ((key === 'Enter' || key === ' ') && !hasMod) {
      return { handled: true, session, effect: { type: 'confirm-selection' } };
    }
    return { handled: false, session, effect: { type: 'none' } };
  }

  // Phase 3: AA 多点圈地面积测量热键（U 撤销最后一点，Enter 完成报告）
  if (!hasMod && session.kind === 'area') {
    if (lower === 'u' && session.areaPoints.length > 0) {
      return {
        handled: true,
        session: { ...session, areaPoints: session.areaPoints.slice(0, -1) },
        effect: { type: 'none' },
      };
    }
    if (lower === 'p') {
      // 清除当前对象测算，切换为自由多点圈地模式
      return {
        handled: true,
        session: { ...session, targetIds: [], areaPoints: [], areaResult: null },
        effect: { type: 'none' },
      };
    }
  }

  // Enter / Space 确认
  if ((key === 'Enter' || key === ' ') && !hasMod) {
    if (session.kind === 'trim' || session.kind === 'extend') {
      return { handled: true, session, effect: { type: 'cancel' } };
    }
    if (session.kind === 'area') {
      return { handled: true, session, effect: { type: 'commit' } };
    }
    if (session.phase === 'pick-base') {
      const base =
        session.kind === 'measure' || session.kind === 'circle' || session.kind === 'polyline'
          ? session.cursorPoint
          : defaultBasePointOf(session);
      return { handled: true, session: setCadBasePoint(session, base), effect: { type: 'none' } };
    }

    // 多段线（PL）：有数值输入则按该距离落点并继续画下一段；无输入则结束开放多段线
    if (session.kind === 'polyline') {
      const hasInput =
        session.typingBuf.trim() !== '' ||
        session.lockedFirst !== null ||
        session.lockedSecond !== null ||
        session.absoluteTarget !== null;
      if (hasInput) {
        const finalized = flushTypingBuffer(session);
        const evalNow = evaluateCadSession(finalized, opts);
        return {
          handled: true,
          session: appendPolylineSegment(finalized, evalNow.target),
          effect: { type: 'none' },
        };
      }
      if (session.polySegments.length >= 1) {
        return { handled: true, session, effect: { type: 'polyline-finish', closed: false } };
      }
      return { handled: true, session, effect: { type: 'cancel' } };
    }

    const finalized = flushTypingBuffer(session);
    if (finalized.kind === 'copy' || finalized.kind === 'offset') {
      return { handled: true, session: finalized, effect: { type: 'commit-and-continue' } };
    }
    return { handled: true, session: finalized, effect: { type: 'commit' } };
  }

  // 多段线专属热键：A 圆弧 / L 直线 / R 反转弧向 / U 撤销段 / C 闭合
  if (!hasMod && session.kind === 'polyline' && session.phase === 'pick-target') {
    if (lower === 'a') {
      return { handled: true, session: { ...session, polySegKind: 'arc' }, effect: { type: 'none' } };
    }
    if (lower === 'l') {
      return { handled: true, session: { ...session, polySegKind: 'line' }, effect: { type: 'none' } };
    }
    if (lower === 'r' && session.polySegKind === 'arc') {
      return {
        handled: true,
        session: { ...session, polyArcBulge: -session.polyArcBulge },
        effect: { type: 'none' },
      };
    }
    if (lower === 'u') {
      return { handled: true, session: undoPolylineSegment(session), effect: { type: 'none' } };
    }
    if (lower === 'c' && session.polySegments.length >= 2) {
      return { handled: true, session, effect: { type: 'polyline-finish', closed: true } };
    }
  }

  // 画圆（C）专属热键：D 切换半径 / 直径
  if (!hasMod && session.kind === 'circle' && lower === 'd') {
    return {
      handled: true,
      session: {
        ...session,
        circleInputMode: session.circleInputMode === 'radius' ? 'diameter' : 'radius',
      },
      effect: { type: 'none' },
    };
  }

  // 偏移（O）专属热键：J 循环切换拐角样式（圆角 / 尖角 / 斜切）
  if (!hasMod && session.kind === 'offset' && lower === 'j') {
    const order: OffsetJoinStyle[] = ['round', 'miter', 'square'];
    const nextJoin = order[(order.indexOf(session.offsetJoin) + 1) % order.length];
    return {
      handled: true,
      session: { ...session, offsetJoin: nextJoin },
      effect: { type: 'none' },
    };
  }

  const isLinearCmd = isLinearVectorCommand(session.kind);

  // 轴向一键锁定：X / Y 或方向键（线性命令）
  if (!hasMod && isLinearCmd) {
    if (lower === 'x' || key === 'ArrowLeft' || key === 'ArrowRight') {
      let next = session;
      if (next.phase === 'pick-base' && next.kind !== 'measure' && next.kind !== 'polyline') {
        next = setCadBasePoint(next, defaultBasePointOf(next));
      }
      const nextLock: AxisLock =
        key === 'ArrowLeft' || key === 'ArrowRight'
          ? 'x'
          : next.axisLock === 'x'
            ? 'none'
            : 'x';
      let cursorPoint = next.cursorPoint;
      if (next.basePoint && (key === 'ArrowLeft' || key === 'ArrowRight')) {
        const dx =
          key === 'ArrowRight'
            ? Math.max(10, Math.abs(cursorPoint.x - next.basePoint.x))
            : -Math.max(10, Math.abs(cursorPoint.x - next.basePoint.x));
        cursorPoint = { x: next.basePoint.x + dx, y: next.basePoint.y };
      }
      return {
        handled: true,
        session: { ...next, axisLock: nextLock, lockedSecond: null, cursorPoint },
        effect: { type: 'none' },
      };
    }
    if (lower === 'y' || key === 'ArrowUp' || key === 'ArrowDown') {
      let next = session;
      if (next.phase === 'pick-base' && next.kind !== 'measure' && next.kind !== 'polyline') {
        next = setCadBasePoint(next, defaultBasePointOf(next));
      }
      const nextLock: AxisLock =
        key === 'ArrowUp' || key === 'ArrowDown'
          ? 'y'
          : next.axisLock === 'y'
            ? 'none'
            : 'y';
      let cursorPoint = next.cursorPoint;
      if (next.basePoint && (key === 'ArrowUp' || key === 'ArrowDown')) {
        const dy =
          key === 'ArrowDown'
            ? Math.max(10, Math.abs(cursorPoint.y - next.basePoint.y))
            : -Math.max(10, Math.abs(cursorPoint.y - next.basePoint.y));
        cursorPoint = { x: next.basePoint.x, y: next.basePoint.y + dy };
      }
      return {
        handled: true,
        session: { ...next, axisLock: nextLock, lockedSecond: null, cursorPoint },
        effect: { type: 'none' },
      };
    }
  }

  // C 切换复制模式（move / rotate / scale / mirror，mirror 中同时支持 D 切换是否删除原件）
  if (
    !hasMod &&
    ((lower === 'c' && (session.kind === 'move' || session.kind === 'rotate' || session.kind === 'scale' || session.kind === 'mirror')) ||
      (lower === 'd' && session.kind === 'mirror'))
  ) {
    return {
      handled: true,
      session: { ...session, copyMode: !session.copyMode },
      effect: { type: 'none' },
    };
  }

  // Tab / 逗号 / < 切换输入字段与模式（线性命令）
  if (!hasMod && isLinearCmd && session.phase === 'pick-target' && (key === 'Tab' || key === ',' || key === '<')) {
    const evalNow = evaluateCadSession(session, opts);
    if (key === ',' && (session.typingBuf.startsWith('#') || session.typingBuf.startsWith('@'))) {
      return {
        handled: true,
        session: { ...session, typingBuf: session.typingBuf + ',' },
        effect: { type: 'none' },
      };
    }

    if (key === ',') {
      const parsed = session.typingBuf.trim() !== '' ? evaluateNumericExpr(session.typingBuf) : null;
      const dxVal = parsed !== null ? parsed : evalNow.dx;
      return {
        handled: true,
        session: {
          ...session,
          inputMode: 'cartesian',
          lockedFirst: dxVal,
          activeField: 1,
          typingBuf: '',
        },
        effect: { type: 'none' },
      };
    }

    if (key === '<') {
      const parsed = session.typingBuf.trim() !== '' ? evaluateNumericExpr(session.typingBuf) : null;
      const distVal = parsed !== null ? parsed : evalNow.distance;
      return {
        handled: true,
        session: {
          ...session,
          inputMode: 'polar',
          lockedFirst: distVal,
          activeField: 1,
          typingBuf: '',
        },
        effect: { type: 'none' },
      };
    }

    const parsed = session.typingBuf.trim() !== '' ? evaluateNumericExpr(session.typingBuf) : null;
    let lockedFirst = session.lockedFirst;
    let lockedSecond = session.lockedSecond;
    if (session.activeField === 0) {
      const fallback = session.inputMode === 'cartesian' ? evalNow.dx : evalNow.distance;
      lockedFirst = parsed !== null ? parsed : fallback;
    } else {
      const fallback = session.inputMode === 'cartesian' ? evalNow.dy : evalNow.angleDeg;
      lockedSecond = parsed !== null ? parsed : fallback;
    }
    return {
      handled: true,
      session: {
        ...session,
        lockedFirst,
        lockedSecond,
        activeField: session.activeField === 0 ? 1 : 0,
        typingBuf: '',
      },
      effect: { type: 'none' },
    };
  }

  // Backspace 删字或解除字段锁定
  if (!hasMod && key === 'Backspace' && session.phase === 'pick-target') {
    if (session.typingBuf.length > 0) {
      const nextBuf = session.typingBuf.slice(0, -1);
      return {
        handled: true,
        session: { ...session, typingBuf: nextBuf },
        effect: { type: 'none' },
      };
    }
    if (session.activeField === 0) {
      return {
        handled: true,
        session: { ...session, lockedFirst: null, absoluteTarget: null },
        effect: { type: 'none' },
      };
    }
    return {
      handled: true,
      session: { ...session, lockedSecond: null, activeField: 0 },
      effect: { type: 'none' },
    };
  }

  // 直接盲打数字、四则运算符、@、#
  if (!hasMod && /^[0-9.\-+*/()%@#]$/.test(key)) {
    let next = session;
    if (next.phase === 'pick-base') {
      if (next.kind === 'measure' || next.kind === 'circle' || next.kind === 'polyline') {
        return { handled: false, session, effect: { type: 'none' } };
      }
      next = setCadBasePoint(next, defaultBasePointOf(next));
    }
    return {
      handled: true,
      session: { ...next, typingBuf: next.typingBuf + key },
      effect: { type: 'none' },
    };
  }

  return { handled: false, session, effect: { type: 'none' } };
}

/** 将未落定的 typingBuf 合并进锁定字段 */
export function flushTypingBuffer(session: CadModalSession): CadModalSession {
  const buf = session.typingBuf.trim();
  if (!buf) return session;

  if (
    session.kind === 'rotate' ||
    session.kind === 'scale' ||
    session.kind === 'circle' ||
    session.kind === 'offset' ||
    session.kind === 'fillet' ||
    session.kind === 'chamfer'
  ) {
    const v = evaluateNumericExpr(buf);
    if (v === null) return session;
    if ((session.kind === 'scale' || session.kind === 'circle' || session.kind === 'fillet' || session.kind === 'chamfer') && v <= 0) {
      return session;
    }
    if (session.kind === 'offset') {
      return { ...session, lockedFirst: v, offsetDist: Math.abs(v), typingBuf: '' };
    }
    if (session.kind === 'fillet' || session.kind === 'chamfer') {
      return { ...session, lockedFirst: v, filletValue: v, typingBuf: '' };
    }
    return { ...session, lockedFirst: v, typingBuf: '' };
  }

  const parsed = parseCadCoordinateInput(buf);
  if (!parsed) return session;
  if (parsed.kind === 'absolute') {
    return { ...session, absoluteTarget: { x: parsed.x, y: parsed.y }, typingBuf: '' };
  }
  if (parsed.kind === 'relative') {
    return {
      ...session,
      inputMode: 'cartesian',
      lockedFirst: parsed.dx,
      lockedSecond: parsed.dy,
      typingBuf: '',
    };
  }
  if (parsed.kind === 'polar') {
    return {
      ...session,
      inputMode: 'polar',
      lockedFirst: parsed.distance,
      lockedSecond: parsed.angleDeg,
      typingBuf: '',
    };
  }
  return session.activeField === 0
    ? { ...session, lockedFirst: parsed.value, typingBuf: '' }
    : { ...session, lockedSecond: parsed.value, typingBuf: '' };
}

/** 生成当前会话实时提示文案（用于底部命令条和 HUD 标题） */
export function describeCadPrompt(session: CadModalSession): string {
  const meta = CAD_COMMAND_META[session.kind];
  if (session.phase === 'select-objects') {
    return `${meta.label} (${meta.alias}) · 请点击选择对象，按 Enter / Space 确认`;
  }
  if (session.phase === 'pick-base') {
    if (session.kind === 'measure') return '测距 (DI) · 指定起点（支持端点/中点/圆心捕捉）';
    if (session.kind === 'circle') return '画圆 (C) · 点击指定圆心（支持端点/中点/交点捕捉）';
    if (session.kind === 'polyline') return '多段线 (PL) · 点击指定起点（支持端点/中点/交点捕捉）';
    if (session.kind === 'mirror') return '镜像 (MI) · 点击指定镜像轴第一点';
    return `${meta.label} (${meta.alias}) · 点击指定基点，或按 Enter / 直接输数值以中心为基点`;
  }
  if (session.kind === 'rotate') {
    return `旋转 (RO) · 移动鼠标定向或直接输角度（如 45 / -90）· C ${session.copyMode ? '取消复制' : '复制'}`;
  }
  if (session.kind === 'scale') {
    return `缩放 (SC) · 移动鼠标或直接输倍率（如 1.5 / 0.5）· C ${session.copyMode ? '取消复制' : '复制'}`;
  }
  if (session.kind === 'measure') {
    return '测距 (DI) · 点击终点查看精确距离、ΔX/ΔY 与角度';
  }
  if (session.kind === 'mirror') {
    return `镜像 (MI) · 点击指定镜像轴第二点（F8正交 / X·Y锁轴）· C ${session.copyMode ? '切为原地镜像' : '切为保留原件'}`;
  }
  if (session.kind === 'offset') {
    const joinLabel = session.offsetJoin === 'miter' ? '尖角' : session.offsetJoin === 'square' ? '斜切' : '圆角';
    return `偏移 (O) · 移至外侧外扩 / 内侧内缩，直接输距离点击落图 · J 拐角(${joinLabel}) · Esc 结束`;
  }
  if (session.kind === 'circle') {
    return `画圆 (C) · 直接输${session.circleInputMode === 'diameter' ? '直径' : '半径'}数值或点击落圆 · D 切换半径/直径`;
  }
  if (session.kind === 'polyline') {
    return `多段线 (PL · ${session.polySegKind === 'arc' ? '圆弧' : '直线'}) · 点击或输距离回车续画 · A弧/L线${session.polySegKind === 'arc' ? '/R反向' : ''} · U撤销 · C闭合 · Enter完成`;
  }
  if (session.kind === 'fillet') {
    return '倒圆角 (F) · 直接输入圆角半径实时预览 · Enter 或点击确认 · Esc 取消';
  }
  if (session.kind === 'chamfer') {
    return '倒斜角 (CHA) · 直接输入斜角退距实时预览 · Enter 或点击确认 · Esc 取消';
  }
  if (session.kind === 'trim') {
    return '修剪 (TR) · 悬停直线或折线段预览红色待剪段，点击连续修剪 · Esc / 右键结束';
  }
  if (session.kind === 'extend') {
    return '延伸 (EX) · 悬停直线或开放折线两端预览青色延伸线，点击连续延伸到边界 · Esc / 右键结束';
  }
  if (session.kind === 'area') {
    return session.areaPoints.length > 0
      ? `面积测量 (AA · 圈选 ${session.areaPoints.length} 点) · 继续点选顶点 · U 撤销点 · Enter 播报结果 · Esc 退出`
      : '面积/周长测量 (AA) · 点击图形即测面积与切割总长，或逐点圈选区域测面积（P 切圈选 · Esc 退出）';
  }
  const tag = session.copyMode ? '复制' : '移动';
  return `${tag} (${meta.alias}) · 指明方向直接输距离 · X/Y 锁轴 · Tab 切角 · 逗号切 ΔX/ΔY · C 切复制`;
}
