import { createPortal } from 'react-dom';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DesignDocument, Guide, RasterNode, Rect, SceneNode, TableNode, TextNode } from '../shared/design-schema.ts';
import { cloneNodeWithNewIds, newId, nodeBounds, translateNode } from '../shared/design-schema.ts';
import { measureTextBlock } from '../render/svg.ts';
import { PageSvg } from '../components/SvgRenderer.tsx';
import { useToast } from '../components/ui.tsx';
import { saveRasterLayer } from '../api.ts';
import { DirectHandles } from './DirectHandles.tsx';
import { SpatialIndex } from './spatial-index.ts';
import { CanvasRulers } from './canvas/CanvasRulers.tsx';
import { CadCommandHud } from './canvas/CadCommandHud.tsx';
import { CadCursorCommandBox } from './canvas/CadCursorCommandBox.tsx';
import { CadDrawHud } from './canvas/CadDrawHud.tsx';
import { CanvasGuidesOverlay } from './canvas/CanvasGuidesOverlay.tsx';
import { ExcelTableOverlay } from './canvas/ExcelTableOverlay.tsx';
import { WordTextEditor } from './canvas/WordTextEditor.tsx';
import { ZoomDockBar } from './canvas/ZoomDockBar.tsx';
import { filterVisibleNodes, filterVisiblePages } from './canvas/viewport.ts';
import { useWindowDrag } from './canvas/useWindowDrag.ts';
import {
  appendPolylineSegment,
  CAD_COMMAND_META,
  confirmCadSelection,
  createCadModalSession,
  describeCadPrompt,
  evaluateCadSession,
  flushTypingBuffer,
  reduceCadModalKey,
  setCadBasePoint,
  type CadCommandKind,
  type CadModalSession,
} from './cad/command-machine.ts';
import {
  buildCircleEllipseNode,
  buildPolylinePathNode,
  filletOrChamferNodes,
  mirrorNodesAcrossLine,
  offsetNodesInteractive,
} from './cad/geometry-ops.ts';
import {
  applyExtendPreview,
  applyTrimPreview,
  computeExtendPreview,
  computeTrimPreview,
  measureNodesAreaAndPerimeter,
  measurePolygonAreaAndPerimeter,
  type CadAreaMeasureResult,
} from './cad/trim-extend-area.ts';
import { findNearestOsnap, type OsnapPoint } from './cad/osnap.ts';
import { computeAdaptiveGridStep, computeCadShapeGeometry, constrainPointWithOrtho, evaluateNumericExpr, formatCleanNumber } from './numeric-input.ts';
import { applyShapeBuilder } from './vector-engine.ts';
import { RopeStabilizer, type StrokeSample } from '../drawing/stroke-stabilizer.ts';
import { samplesToBrushPathNode, samplesToPencilPathNode } from '../drawing/vector-brush.ts';
import { buildRulerOverlaySegments, expandSymmetricSamples, snapPointToRuler } from '../drawing/rulers.ts';
import { SparseTileCanvas } from '../drawing/pixel-layer.ts';
import {
  cloneNodesWithTransform,
  moveNodes,
  patchTree,
  resizeNodeTo,
  rotateNodeAround,
  rotateNodesAround,
  scaleNodeAround,
  scaleNodesAround,
  withPageNodes,
} from './ops.ts';
import {
  beziersToPath,
  insertAnchorOnSegment,
  pathToBeziers,
  removeAnchor,
  toggleAnchorSmooth,
} from './path.ts';
import type { BezierAnchor } from './path.ts';
import {
  computeEqualSpacingSnap,
  computeMeasureGuides,
  computeRulerTicks,
  computeSnap,
  constrainAxisDelta,
  snapScalar,
} from './geometry-aids.ts';
import type { MeasureLine } from './geometry-aids.ts';
import type { EditorStore } from './store.ts';
import type { EditorPrefs, ShapeTool, Tool, View } from './types.ts';

const HANDLES: { sx: -1 | 0 | 1; sy: -1 | 0 | 1; cursor: string }[] = [
  { sx: -1, sy: -1, cursor: 'nwse-resize' },
  { sx: 0, sy: -1, cursor: 'ns-resize' },
  { sx: 1, sy: -1, cursor: 'nesw-resize' },
  { sx: 1, sy: 0, cursor: 'ew-resize' },
  { sx: 1, sy: 1, cursor: 'nwse-resize' },
  { sx: 0, sy: 1, cursor: 'ns-resize' },
  { sx: -1, sy: 1, cursor: 'nesw-resize' },
  { sx: -1, sy: 0, cursor: 'ew-resize' },
];

const RULER_THICKNESS = 24;
const round = (v: number) => Math.round(v * 100) / 100;

export interface StageContextMenuEvent {
  clientX: number;
  clientY: number;
  kind: 'canvas' | 'node' | 'guide';
  targetId?: string;
}

export interface StageActions {
  createNode: (tool: ShapeTool, world: { x: number; y: number }, rect?: Rect, extra?: { lineDir?: 'tlbr' | 'trbl' }) => void;
  createPath: (d: string, bounds: Rect, closed?: boolean) => void;
  commitText: (id: string, text: string) => void;
  updatePath: (id: string, d: string, bounds: Rect) => void;
  addGuide: (axis: 'x' | 'y', pos: number) => void;
  moveGuideLive: (id: string, pos: number) => void;
  removeGuide: (id: string) => void;
  sampleColor: (color: string) => void;
  /** 从素材面板拖拽到画布：按落点插入 */
  insertAssetAt: (assetId: string, world: { x: number; y: number }) => void;
  /** 从 Canva 风格元素面板拖拽到画布：按落点插入原生可编辑矢量节点 */
  insertElementAt?: (elementId: string, world: { x: number; y: number }) => void;
  /** 从本地磁盘拖拽文件（图片/SVG/DXF/DWG/源文件）到画布：按落点导入 */
  importFilesAt?: (files: File[], world: { x: number; y: number }) => void;
  /** 双击图片节点或空占位框时触发本地上传替换 */
  openImageReplace?: (nodeId: string) => void;
}

interface CadDraftState {
  tool: ShapeTool;
  start: { x: number; y: number };
  cursor: { x: number; y: number };
  lockedFirst: number | null;
  lockedSecond: number | null;
  activeField: 0 | 1;
  typingBuf: string;
  shiftKey: boolean;
  altKey: boolean;
  isDragMode: boolean;
}

function isShapeDrawTool(t: Tool): t is ShapeTool {
  return t === 'rect' || t === 'ellipse' || t === 'polygon' || t === 'line' || t === 'text' || t === 'table' || t === 'image';
}

/** 粗略判断画板底色是否为深色，用于自动切换网格线条对比度 */
function isDarkColor(color: string | undefined): boolean {
  if (!color || !color.startsWith('#')) return false;
  const hex = color.slice(1);
  const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex;
  if (full.length !== 6) return false;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b < 128;
}

interface Props {
  zoomDock: HTMLElement | null;
  fitPage: () => void;
  store: EditorStore;
  pageIndex: number;
  selectedIds: string[];
  onSelect: (ids: string[]) => void;
  tool: Tool;
  onSelectTool: (t: Tool) => void;
  view: View;
  setView: (u: View | ((v: View) => View)) => void;
  onViewport: (s: { w: number; h: number }) => void;
  prefs: EditorPrefs;
  actions: StageActions;
  onOpenContextMenu?: (ev: StageContextMenuEvent) => void;
  onCursorWorld?: (pt: { x: number; y: number } | null) => void;
  onInteractingChange?: (busy: boolean) => void;
  autoEditTextId?: string | null;
  onAutoEditConsumed?: () => void;
  autoEditTableId?: string | null;
  onAutoEditTableConsumed?: () => void;
  /** 外部派发的 CAD 模态命令请求（递增 id 触发） */
  cadCommandReq?: { id: number; kind: CadCommandKind } | null;
  /** 外部请求在鼠标旁弹出 CAD 命令窗口（例如按 /） */
  openCursorCmdReq?: { id: number; initialText?: string } | null;
  /** 光标旁 CAD 命令框确认执行回调 */
  onExecuteCadAlias?: (raw: string) => void;
  /** CAD 模态命令状态与实时提示回调（同步给底部状态栏命令条） */
  onCadPromptChange?: (info: { active: boolean; kind?: CadCommandKind; prompt: string } | null) => void;
  /** CAD 操作轻量提示回调 */
  onCadToast?: (msg: string) => void;
}

function topLevelRects(nodes: SceneNode[]): { node: SceneNode; rect: Rect }[] {
  return nodes.filter((n) => n.visible !== false).map((n) => ({ node: n, rect: nodeBounds(n) }));
}

function hitDeepest(nodes: SceneNode[], x: number, y: number, includeLocked = false): SceneNode | null {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    if (node.visible === false) continue;
    if (node.locked && !includeLocked) continue;
    const b = nodeBounds(node);
    const inside = x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height;
    if (node.type === 'group' || node.type === 'bool') {
      const child = hitDeepest(node.children, x, y, includeLocked);
      if (child) return child;
      if (inside) return node;
    } else if (inside) return node;
  }
  return null;
}

function colorOf(node: SceneNode): string | null {
  const anyNode = node as unknown as { fill?: { kind: string; color?: string; token?: string }; color?: string };
  if (anyNode.fill && anyNode.fill.kind === 'solid' && anyNode.fill.color) return anyNode.fill.color;
  if (typeof anyNode.color === 'string') return anyNode.color;
  return null;
}

export function CanvasStage({
  zoomDock,
  fitPage,
  store,
  pageIndex,
  selectedIds,
  onSelect,
  tool,
  onSelectTool,
  view,
  setView,
  onViewport,
  prefs,
  actions,
  onOpenContextMenu,
  onCursorWorld,
  onInteractingChange,
  autoEditTextId,
  onAutoEditConsumed,
  autoEditTableId,
  onAutoEditTableConsumed,
  cadCommandReq,
  openCursorCmdReq,
  onExecuteCadAlias,
  onCadPromptChange,
  onCadToast,
}: Props) {
  const areaRef = useRef<HTMLDivElement>(null);
  const toast = useToast();
  const storeRef = useRef(store);
  storeRef.current = store;
  const startWindowDrag = useWindowDrag();

  const [spaceDown, setSpaceDown] = useState(false);
  const [altDown, setAltDown] = useState(false);
  const [panning, setPanning] = useState(false);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [cadDraft, setCadDraft] = useState<CadDraftState | null>(null);
  const cadDraftRef = useRef<CadDraftState | null>(null);
  cadDraftRef.current = cadDraft;
  const [cadModal, setCadModal] = useState<CadModalSession | null>(null);
  const cadModalRef = useRef<CadModalSession | null>(null);
  cadModalRef.current = cadModal;
  const cadSnapshotDocRef = useRef<DesignDocument | null>(null);
  const [drawOsnap, setDrawOsnap] = useState<OsnapPoint | null>(null);
  const lastCadReqIdRef = useRef(0);
  const [liveHud, setLiveHud] = useState<{ x: number; y: number; text: string } | null>(null);
  const lastMiddleClickRef = useRef(0);
  const [snapGuides, setSnapGuides] = useState<{ v: number[]; h: number[] }>({ v: [], h: [] });
  const [draftGuides, setDraftGuides] = useState<Guide[]>([]);
  const [guideTip, setGuideTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const [selectedGuideId, setSelectedGuideId] = useState<string | null>(null);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const editTextSnapRef = useRef<DesignDocument | null>(null);
  const editTextDirtyRef = useRef(false);
  const [editingTableId, setEditingTableId] = useState<string | null>(null);
  const [cursorCmd, setCursorCmd] = useState<{ open: boolean; text: string }>({ open: false, text: '' });
  const lastCursorCmdReqIdRef = useRef(0);
  const [area, setArea] = useState({ w: 900, h: 640 });
  const [penAnchors, setPenAnchors] = useState<BezierAnchor[]>([]);
  const [penHover, setPenHover] = useState<{ x: number; y: number } | null>(null);
  const [rotateAngle, setRotateAngle] = useState<number | null>(null);
  const [cursorScreen, setCursorScreen] = useState<{ x: number; y: number } | null>(null);
  const [hoverWorld, setHoverWorld] = useState<{ x: number; y: number } | null>(null);
  /** 标尺自定义零点（相对当前画板左上角的偏移量） */
  const [originOffset, setOriginOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [originDraft, setOriginDraft] = useState<{ x: number; y: number } | null>(null);
  /** 自由手绘（铅笔/压感矢量笔/像素笔/形状生成器）实时预览轨迹 */
  const [freehandPreview, setFreehandPreview] = useState<{ paths: string[]; color: string; width: number; dashed?: boolean } | null>(null);
  const [fileDragActive, setFileDragActive] = useState(false);
  const rasterCacheRef = useRef<Map<string, { src: string; canvas: SparseTileCanvas }>>(new Map());
  const rasterLoadsRef = useRef(new Map<string, { src: string; strokes: {
    paint: (canvas: SparseTileCanvas) => void;
    label: string;
  }[] }>());

  const doc = store.doc;
  const page = doc.pages[Math.min(pageIndex, doc.pages.length - 1)] ?? doc.pages[0];
  const nodes = page?.nodes ?? [];
  const zoom = view.zoom;
  const unit = doc.canvas.unit;
  const scaleRatio = doc.canvas.scaleRatio && doc.canvas.scaleRatio > 0 ? doc.canvas.scaleRatio : 1;
  const rulerOriginX = (page?.x ?? 0) + originOffset.x;
  const rulerOriginY = (page?.y ?? 0) + originOffset.y;

  const guides = useMemo(() => (doc.guides ?? []).filter((g) => !g.pageId || g.pageId === page?.id), [doc.guides, page?.id]);

  // 节点较多时自动构建空间哈希索引加速框选/点选命中与视口剔除
  const spatialIndex = useMemo(() => (nodes.length >= 60 ? new SpatialIndex(nodes) : null), [nodes]);

  // 多画板 / 千节点视口剔除：屏幕外画板仅渲染轻量占位，屏幕外节点跳过命中层绘制
  const { visibleIds: visiblePageIds } = useMemo(
    () => filterVisiblePages(doc.pages, pageIndex, view, area),
    [doc.pages, pageIndex, view, area],
  );
  const visibleHitNodes = useMemo(
    () => filterVisibleNodes(nodes, spatialIndex, selectedIds, view, area),
    [nodes, spatialIndex, selectedIds, view, area],
  );

  // 辅助绘图尺叠加参考线（对称轴 / 万花筒 / 透视灭点 / 2.5D 等距）
  const drawRulerOverlay = useMemo(() => {
    const mode = prefs.draw?.rulerMode ?? 'none';
    if (mode === 'none' || !page) return null;
    return buildRulerOverlaySegments(mode, { x: page.x, y: page.y, width: page.width, height: page.height }, prefs.draw?.radialSegments ?? 8);
  }, [prefs.draw?.rulerMode, prefs.draw?.radialSegments, page]);

  // 组件卸载时释放像素画布缓存
  useEffect(() => {
    const cache = rasterCacheRef.current;
    const loads = rasterLoadsRef.current;
    return () => {
      cache.clear();
      loads.clear();
    };
  }, []);

  // 切换工具时清理未完成的 CAD 草稿与吸附线
  useEffect(() => {
    setCadDraft(null);
    setDrawOsnap(null);
    setSnapGuides({ v: [], h: [] });
    if (tool !== 'select' && cadModalRef.current) {
      if (
        cadSnapshotDocRef.current &&
        !['measure', 'circle', 'polyline', 'trim', 'extend', 'area'].includes(cadModalRef.current.kind)
      ) {
        const snapDoc = cadSnapshotDocRef.current;
        storeRef.current.live(() => snapDoc);
      }
      cadSnapshotDocRef.current = null;
      setCadModal(null);
    }
  }, [tool]);

  // 新建文本框后自动进入 Word 透明内联编辑态，直接打字
  const beginTextEdit = useCallback(
    (id: string) => {
      editTextSnapRef.current = storeRef.current.doc;
      editTextDirtyRef.current = false;
      setEditingTableId(null);
      setEditingTextId(id);
      onInteractingChange?.(true);
    },
    [onInteractingChange],
  );

  const finishTextEdit = useCallback(() => {
    if (editTextDirtyRef.current && editTextSnapRef.current) {
      storeRef.current.pushHistory(editTextSnapRef.current, '编辑文字');
    }
    editTextSnapRef.current = null;
    editTextDirtyRef.current = false;
    setEditingTextId(null);
    onInteractingChange?.(false);
  }, [onInteractingChange]);

  const beginTableEdit = useCallback(
    (id: string) => {
      setEditingTextId(null);
      setEditingTableId(id);
      onInteractingChange?.(true);
    },
    [onInteractingChange],
  );

  const finishTableEdit = useCallback(() => {
    setEditingTableId(null);
    onInteractingChange?.(false);
  }, [onInteractingChange]);

  // 切换画板时复位自定义标尺原点、收尾内联编辑态并清理像素缓存
  useEffect(() => {
    setOriginOffset({ x: 0, y: 0 });
    setSelectedGuideId(null);
    setCadDraft(null);
    setDrawOsnap(null);
    finishTextEdit();
    finishTableEdit();
    rasterCacheRef.current.clear();
    if (cadModalRef.current) {
      if (
        cadSnapshotDocRef.current &&
        !['measure', 'circle', 'polyline', 'trim', 'extend', 'area'].includes(cadModalRef.current.kind)
      ) {
        const snapDoc = cadSnapshotDocRef.current;
        storeRef.current.live(() => snapDoc);
      }
      cadSnapshotDocRef.current = null;
      setCadModal(null);
    }
  }, [finishTableEdit, finishTextEdit, page?.id]);

  useEffect(() => {
    if (!autoEditTextId) return;
    const target = nodes.find((n) => n.id === autoEditTextId && n.type === 'text');
    if (target && target.type === 'text') {
      beginTextEdit(target.id);
      onAutoEditConsumed?.();
    }
  }, [autoEditTextId, beginTextEdit, nodes, onAutoEditConsumed]);

  // 新建表格后自动进入 Excel 交互编辑态
  useEffect(() => {
    if (!autoEditTableId) return;
    const target = nodes.find((n) => n.id === autoEditTableId && n.type === 'table');
    if (target && target.type === 'table') {
      beginTableEdit(target.id);
      onAutoEditTableConsumed?.();
    }
  }, [autoEditTableId, beginTableEdit, nodes, onAutoEditTableConsumed]);

  // 响应外部请求（如按 /）在鼠标旁弹出 CAD 动态命令窗口
  useEffect(() => {
    if (!openCursorCmdReq || openCursorCmdReq.id === lastCursorCmdReqIdRef.current) return;
    lastCursorCmdReqIdRef.current = openCursorCmdReq.id;
    setCursorCmd({ open: true, text: openCursorCmdReq.initialText ?? '' });
  }, [openCursorCmdReq]);

  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    let lastW = -1;
    let lastH = -1;
    const syncSize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w === lastW && h === lastH) return;
      lastW = w;
      lastH = h;
      const size = { w, h };
      setArea(size);
      onViewport(size);
    };
    const ro = new ResizeObserver(syncSize);
    ro.observe(el);
    syncSize();
    return () => ro.disconnect();
  }, [onViewport]);

  const toWorld = useCallback(
    (clientX: number, clientY: number) => {
      const r = areaRef.current?.getBoundingClientRect();
      return { x: (clientX - (r?.left ?? 0) - view.x) / view.zoom, y: (clientY - (r?.top ?? 0) - view.y) / view.zoom };
    },
    [view],
  );

  const snapDrawPoint = useCallback(
    (raw: { x: number; y: number }) => {
      let x = raw.x;
      let y = raw.y;
      const gv: number[] = [];
      const gh: number[] = [];
      if (!page) return { pt: { x: round(x), y: round(y) }, gv, gh };
      const threshold = 8 / zoom;
      let hitOsnap: OsnapPoint | null = null;
      if (prefs.osnap) {
        hitOsnap = findNearestOsnap(raw, nodes, { enabled: true, thresholdWorld: 10 / zoom }, { page });
        if (hitOsnap) {
          x = hitOsnap.x;
          y = hitOsnap.y;
          setDrawOsnap(hitOsnap);
          return { pt: { x: round(x), y: round(y) }, gv, gh };
        }
      }
      setDrawOsnap(null);
      if (prefs.snap) {
        const others = topLevelRects(nodes).map((r) => r.rect);
        const activeG = prefs.showGuides && prefs.snapGuides ? guides : [];
        const candV = [
          page.x,
          page.x + page.width / 2,
          page.x + page.width,
          ...activeG.filter((g) => g.axis === 'x').map((g) => g.position),
          ...others.flatMap((t) => [t.x, t.x + t.width / 2, t.x + t.width]),
        ];
        const candH = [
          page.y,
          page.y + page.height / 2,
          page.y + page.height,
          ...activeG.filter((g) => g.axis === 'y').map((g) => g.position),
          ...others.flatMap((t) => [t.y, t.y + t.height / 2, t.y + t.height]),
        ];
        const sx = snapScalar(x, candV, threshold);
        const sy = snapScalar(y, candH, threshold);
        x = sx.value;
        y = sy.value;
        if (sx.snapped !== null) gv.push(sx.snapped);
        if (sy.snapped !== null) gh.push(sy.snapped);
      }
      if (prefs.snapGrid) {
        const step = prefs.grid > 0 ? prefs.grid : 1;
        x = Math.round((x - page.x) / step) * step + page.x;
        y = Math.round((y - page.y) / step) * step + page.y;
      }
      return { pt: { x: round(x), y: round(y) }, gv, gh };
    },
    [guides, nodes, page, prefs.grid, prefs.osnap, prefs.showGuides, prefs.snap, prefs.snapGrid, prefs.snapGuides, zoom],
  );

  const commitCadDraft = useCallback(
    (draft: CadDraftState, allowDefaultIfTiny = false) => {
      let lockedFirst = draft.lockedFirst;
      let lockedSecond = draft.lockedSecond;
      if (draft.typingBuf.trim() !== '') {
        const val = evaluateNumericExpr(draft.typingBuf);
        if (val !== null) {
          if (draft.activeField === 0 && val > 0) lockedFirst = val;
          else if (draft.activeField === 1 && (draft.tool === 'line' || val > 0)) lockedSecond = val;
        }
      }
      const geom = computeCadShapeGeometry({
        tool: draft.tool,
        start: draft.start,
        cursor: draft.cursor,
        shiftKey: draft.shiftKey,
        altKey: draft.altKey,
        ortho: cadEvalOptsRef.current.ortho,
        polar: cadEvalOptsRef.current.polar,
        polarStepDeg: cadEvalOptsRef.current.polarStepDeg,
        lockedFirst,
        lockedSecond,
      });
      setCadDraft(null);
      setSnapGuides({ v: [], h: [] });

      const hasExplicitLock = lockedFirst !== null || lockedSecond !== null;
      if (draft.tool === 'line') {
        if (!hasExplicitLock && geom.length < 1) {
          if (allowDefaultIfTiny) actions.createNode('line', draft.start);
          return;
        }
        actions.createNode('line', draft.start, geom.rect, { lineDir: geom.lineDir });
        return;
      }

      if (!hasExplicitLock && geom.rect.width < 1 && geom.rect.height < 1) {
        if (allowDefaultIfTiny) actions.createNode(draft.tool, draft.start);
        return;
      }
      actions.createNode(draft.tool, draft.start, {
        ...geom.rect,
        width: Math.max(1, geom.rect.width),
        height: Math.max(1, geom.rect.height),
      });
    },
    [actions],
  );

  /* ---------------- CAD 模态命令引擎（M 移动 / CO 复制 / RO 旋转 / SC 缩放 / DI 测距） ---------------- */

  const cadEvalOpts = useMemo(
    () => ({
      ortho: prefs.ortho,
      polar: prefs.polar,
      polarStepDeg: prefs.polarStep ?? 15,
      originWorld: { x: rulerOriginX, y: rulerOriginY },
    }),
    [prefs.ortho, prefs.polar, prefs.polarStep, rulerOriginX, rulerOriginY],
  );

  const cadEvalOptsRef = useRef(cadEvalOpts);
  cadEvalOptsRef.current = cadEvalOpts;

  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;

  const hoverWorldRef = useRef(hoverWorld);
  hoverWorldRef.current = hoverWorld;

  /** 对单个节点数组按模态会话当前几何结果生成目标节点数组 */
  const computeCadModalNodes = useCallback(
    (session: CadModalSession): { nodes: SceneNode[]; newIds: string[] } | null => {
      if (session.phase !== 'pick-target') return null;
      if (session.kind === 'measure' || session.kind === 'polyline') return null;
      const ev = evaluateCadSession(session, cadEvalOptsRef.current);
      const snapNodes = session.snapshotNodes;

      if (session.kind === 'circle') {
        if (!session.basePoint) return null;
        const circle = buildCircleEllipseNode(session.basePoint, ev.circleRadius, unit);
        return { nodes: [...snapNodes, circle], newIds: [circle.id] };
      }
      if (session.kind === 'offset') {
        const hasSigned = session.lockedFirst !== null && session.lockedFirst < 0;
        return offsetNodesInteractive(
          snapNodes,
          session.targetIds,
          ev.offsetDistance,
          session.cursorPoint,
          session.offsetJoin,
          hasSigned,
        );
      }
      if (session.kind === 'fillet' || session.kind === 'chamfer') {
        return {
          nodes: filletOrChamferNodes(snapNodes, session.targetIds, session.kind, ev.filletRadius),
          newIds: [],
        };
      }

      if (!session.basePoint) return null;
      const base = session.basePoint;

      if (session.kind === 'mirror') {
        return mirrorNodesAcrossLine(snapNodes, session.targetIds, base, ev.target, session.copyMode);
      }
      if (session.kind === 'rotate') {
        if (session.copyMode) {
          return cloneNodesWithTransform(snapNodes, session.targetIds, (n) => rotateNodeAround(n, base, ev.rotateDeg));
        }
        return { nodes: rotateNodesAround(snapNodes, session.targetIds, base, ev.rotateDeg), newIds: [] };
      }
      if (session.kind === 'scale') {
        if (session.copyMode) {
          return cloneNodesWithTransform(snapNodes, session.targetIds, (n) => scaleNodeAround(n, base, ev.scaleFactor));
        }
        return { nodes: scaleNodesAround(snapNodes, session.targetIds, base, ev.scaleFactor), newIds: [] };
      }
      // move / copy
      if (session.copyMode || session.kind === 'copy') {
        return cloneNodesWithTransform(snapNodes, session.targetIds, (n) => translateNode(n, ev.dx, ev.dy));
      }
      return { nodes: moveNodes(snapNodes, session.targetIds, ev.dx, ev.dy), newIds: [] };
    },
    [unit],
  );

  const formatAreaToast = useCallback((res: CadAreaMeasureResult, prefix = '面积/切割测量') => {
    return `${prefix}：净面积 ${formatCleanNumber(res.areaSqMeters, 4)} ㎡（${formatCleanNumber(res.areaDocUnitSq)} ${res.unit}²）· 切割周长 ${formatCleanNumber(res.perimeterDocUnit)} ${res.unit}（${formatCleanNumber(res.perimeterMeters, 3)} m）· 用料 ${formatCleanNumber(res.boundsWidth)}×${formatCleanNumber(res.boundsHeight)} ${res.unit}`;
  }, []);

  const applyCadModalPreview = useCallback(
    (session: CadModalSession) => {
      if (['measure', 'circle', 'polyline', 'trim', 'extend', 'area'].includes(session.kind)) return;
      if (session.phase !== 'pick-target') return;
      const computed = computeCadModalNodes(session);
      if (!computed) return;
      storeRef.current.live((d) => withPageNodes(d, computed.nodes, pageIndex));
    },
    [computeCadModalNodes, pageIndex],
  );

  const cancelCadModal = useCallback(() => {
    const active = cadModalRef.current;
    if (!active) return;
    if (!['measure', 'circle', 'polyline', 'trim', 'extend', 'area'].includes(active.kind) && cadSnapshotDocRef.current) {
      const snapDoc = cadSnapshotDocRef.current;
      storeRef.current.live(() => snapDoc);
    }
    cadSnapshotDocRef.current = null;
    setCadModal(null);
    onInteractingChange?.(false);
  }, [onInteractingChange]);

  const finishCadPolyline = useCallback(
    (session: CadModalSession, closed: boolean) => {
      const snapDoc = cadSnapshotDocRef.current;
      if (!session.polyStart || session.polySegments.length === 0 || !snapDoc) {
        cancelCadModal();
        return;
      }
      const created = buildPolylinePathNode(session.polyStart, session.polySegments, closed, unit);
      if (!created) {
        cancelCadModal();
        return;
      }
      const nextNodes = [...session.snapshotNodes, created];
      storeRef.current.live((d) => withPageNodes(d, nextNodes, pageIndex));
      storeRef.current.pushHistory(snapDoc, closed ? 'CAD 闭合多段线' : 'CAD 多段线');
      onSelect([created.id]);
      cadSnapshotDocRef.current = null;
      setCadModal(null);
      onInteractingChange?.(false);
    },
    [cancelCadModal, onInteractingChange, onSelect, pageIndex, unit],
  );

  const commitCadModal = useCallback(
    (session: CadModalSession, keepForContinue = false) => {
      const finalized = flushTypingBuffer(session);
      const ev = evaluateCadSession(finalized, cadEvalOptsRef.current);

      if (finalized.kind === 'area') {
        const res =
          finalized.areaPoints.length >= 3
            ? measurePolygonAreaAndPerimeter(finalized.areaPoints, unit, scaleRatio)
            : finalized.areaResult;
        if (res) onCadToast?.(formatAreaToast(res, '圈选面积测算'));
        cancelCadModal();
        return;
      }

      if (finalized.kind === 'measure') {
        if (!finalized.basePoint) return;
        const sr = scaleRatio > 0 ? scaleRatio : 1;
        const measure = {
          p1: finalized.basePoint,
          p2: ev.target,
          distance: ev.distance,
          dx: ev.dx,
          dy: ev.dy,
          angleDeg: ev.angleDeg,
        };
        onCadToast?.(
          `测距结果：距离 ${formatCleanNumber(ev.distance * sr)} ${unit}（ΔX ${formatCleanNumber(ev.dx * sr)}，ΔY ${formatCleanNumber(ev.dy * sr)}，角度 ${formatCleanNumber(ev.angleDeg)}°）`,
        );
        setCadModal({
          ...finalized,
          phase: 'pick-base',
          basePoint: null,
          lockedFirst: null,
          lockedSecond: null,
          absoluteTarget: null,
          typingBuf: '',
          activeField: 0,
          axisLock: 'none',
          lastMeasure: measure,
        });
        return;
      }

      const computed = computeCadModalNodes(finalized);
      const snapDoc = cadSnapshotDocRef.current;
      if (!computed || !snapDoc) {
        cancelCadModal();
        return;
      }

      const meta = CAD_COMMAND_META[finalized.kind];
      const actionLabel =
        finalized.kind === 'rotate'
          ? `CAD ${finalized.copyMode ? '复制旋转' : '旋转'} ${formatCleanNumber(ev.rotateDeg)}°`
          : finalized.kind === 'scale'
            ? `CAD ${finalized.copyMode ? '复制缩放' : '缩放'} ×${formatCleanNumber(ev.scaleFactor, 2)}`
            : finalized.kind === 'mirror'
              ? `CAD ${finalized.copyMode ? '镜像复制' : '原地镜像'}`
              : finalized.kind === 'offset'
                ? `CAD 偏移 ${formatCleanNumber(Math.abs(ev.offsetDistance))} ${unit}`
                : finalized.kind === 'circle'
                  ? `CAD 画圆 R${formatCleanNumber(ev.circleRadius)}`
                  : finalized.kind === 'fillet'
                    ? `CAD 倒圆角 R${formatCleanNumber(ev.filletRadius)}`
                    : finalized.kind === 'chamfer'
                      ? `CAD 倒斜角 ${formatCleanNumber(ev.filletRadius)}`
                      : `CAD ${finalized.copyMode || finalized.kind === 'copy' ? '复制' : meta.label} (${formatCleanNumber(ev.dx)}, ${formatCleanNumber(ev.dy)})`;

      // 先落 live 最终节点，再把操作前快照压入历史栈，确保 Ctrl+Z 一步完美撤回
      storeRef.current.live((d) => withPageNodes(d, computed.nodes, pageIndex));
      storeRef.current.pushHistory(snapDoc, actionLabel);

      if (keepForContinue) {
        const nextDoc = withPageNodes(snapDoc, computed.nodes, pageIndex);
        cadSnapshotDocRef.current = nextDoc;
        setCadModal({
          ...finalized,
          snapshotNodes: computed.nodes,
          // 连续偏移时，自动将刚生成的偏移轮廓设为下一次偏移基准，便于逐圈等距外扩/内缩
          targetIds: finalized.kind === 'offset' && computed.newIds.length > 0 ? computed.newIds : finalized.targetIds,
          offsetDist: finalized.kind === 'offset' ? Math.abs(ev.offsetDistance) : finalized.offsetDist,
          lockedFirst: finalized.kind === 'offset' ? Math.abs(ev.offsetDistance) : null,
          lockedSecond: null,
          absoluteTarget: null,
          typingBuf: '',
          activeField: 0,
          commitCount: finalized.commitCount + 1,
        });
        onCadToast?.(
          finalized.kind === 'offset'
            ? `已生成第 ${finalized.commitCount + 1} 层偏移（${formatCleanNumber(Math.abs(ev.offsetDistance))} ${unit}），可继续点击连续偏移或按 Esc 结束`
            : `已放置第 ${finalized.commitCount + 1} 个副本，可继续点选落位或按 Esc 结束`,
        );
        return;
      }

      if (computed.newIds.length > 0) {
        onSelect(computed.newIds);
      }
      cadSnapshotDocRef.current = null;
      setCadModal(null);
      onInteractingChange?.(false);
    },
    [cancelCadModal, computeCadModalNodes, formatAreaToast, onCadToast, onInteractingChange, onSelect, pageIndex, scaleRatio, unit],
  );

  // 响应外部派发的 CAD 命令请求（M / CO / RO / SC / DI / MI / O / C / PL / F / CHA / TR / EX / AA）
  useEffect(() => {
    if (!cadCommandReq || cadCommandReq.id === lastCadReqIdRef.current) return;
    lastCadReqIdRef.current = cadCommandReq.id;

    // 若已有未完成模态命令，先安全复位
    if (
      cadModalRef.current &&
      cadSnapshotDocRef.current &&
      !['measure', 'circle', 'polyline', 'trim', 'extend', 'area'].includes(cadModalRef.current.kind)
    ) {
      const prevSnap = cadSnapshotDocRef.current;
      storeRef.current.live(() => prevSnap);
    }
    setCadDraft(null);
    setDrawOsnap(null);
    setSnapGuides({ v: [], h: [] });
    if (tool !== 'select') onSelectTool('select');

    const curDoc = storeRef.current.doc;
    const curNodes = curDoc.pages[pageIndex]?.nodes ?? [];
    const cursor = hoverWorldRef.current ?? {
      x: (page?.x ?? 0) + (page?.width ?? 0) / 2,
      y: (page?.y ?? 0) + (page?.height ?? 0) / 2,
    };
    cadSnapshotDocRef.current = curDoc;
    let session = createCadModalSession(cadCommandReq.kind, curNodes, selectedIdsRef.current, cursor);

    // AA 面积测量：若启动时已选中对象，立刻计算并播报净面积与切割周长
    if (cadCommandReq.kind === 'area' && selectedIdsRef.current.length > 0) {
      const pickedNodes = curNodes.filter((n) => selectedIdsRef.current.includes(n.id));
      if (pickedNodes.length > 0) {
        const areaRes = measureNodesAreaAndPerimeter(pickedNodes, unit, scaleRatio);
        session = { ...session, targetIds: pickedNodes.map((n) => n.id), areaResult: areaRes };
        onCadToast?.(formatAreaToast(areaRes, `选中 ${pickedNodes.length} 个对象算料`));
      }
    }

    setCadModal(session);
    onInteractingChange?.(true);
  }, [cadCommandReq, formatAreaToast, onCadToast, onInteractingChange, onSelectTool, page?.height, page?.width, page?.x, page?.y, pageIndex, scaleRatio, tool, unit]);

  // 同步当前 CAD 命令状态与步骤提示给底部状态栏
  useEffect(() => {
    if (!onCadPromptChange) return;
    if (!cadModal) {
      onCadPromptChange(null);
      return;
    }
    onCadPromptChange({
      active: true,
      kind: cadModal.kind,
      prompt: describeCadPrompt(cadModal),
    });
  }, [cadModal, onCadPromptChange]);

  // CAD 会话状态变化时自动刷新 live 预览
  useEffect(() => {
    if (!cadModal || cadModal.phase !== 'pick-target' || cadModal.kind === 'measure') return;
    applyCadModalPreview(cadModal);
  }, [cadModal, applyCadModalPreview, cadEvalOpts]);

  const snapCadModalWorldPoint = useCallback(
    (raw: { x: number; y: number }, session: CadModalSession): { pt: { x: number; y: number }; osnap: OsnapPoint | null } => {
      const searchNodes = session.snapshotNodes;
      // 选目标点阶段排除自身移动对象（避免自己吸附自己的旧位置导致粘滞），但选基点或复制/测距时允许捕捉自身特征点
      const excludeIds =
        session.phase === 'pick-target' && session.kind === 'move' && !session.copyMode
          ? new Set(session.targetIds)
          : undefined;
      if (prefs.osnap) {
        const hit = findNearestOsnap(
          raw,
          searchNodes,
          { enabled: true, thresholdWorld: 11 / zoom },
          { excludeIds, page },
        );
        if (hit) return { pt: { x: hit.x, y: hit.y }, osnap: hit };
      }
      if (prefs.snapGrid) {
        const step = prefs.grid > 0 ? prefs.grid : 1;
        return {
          pt: {
            x: round(Math.round((raw.x - (page?.x ?? 0)) / step) * step + (page?.x ?? 0)),
            y: round(Math.round((raw.y - (page?.y ?? 0)) / step) * step + (page?.y ?? 0)),
          },
          osnap: null,
        };
      }
      return { pt: { x: round(raw.x), y: round(raw.y) }, osnap: null };
    },
    [page, prefs.grid, prefs.osnap, prefs.snapGrid, zoom],
  );

  /* ---------------- 钢笔完成 ---------------- */

  const finishPen = useCallback(
    (close: boolean, anchorsOverride?: BezierAnchor[]) => {
      const list = anchorsOverride ?? penAnchors;
      if (list.length < 2) {
        setPenAnchors([]);
        return;
      }
      const allPts: { x: number; y: number }[] = [];
      for (const a of list) {
        allPts.push({ x: a.x, y: a.y });
        if (a.inHandle) allPts.push(a.inHandle);
        if (a.outHandle) allPts.push(a.outHandle);
      }
      const b = allPts.reduce<Rect>(
        (acc, p) => {
          const minX = Math.min(acc.x, p.x);
          const minY = Math.min(acc.y, p.y);
          return { x: minX, y: minY, width: Math.max(acc.x + acc.width, p.x) - minX, height: Math.max(acc.y + acc.height, p.y) - minY };
        },
        { x: allPts[0].x, y: allPts[0].y, width: 0, height: 0 },
      );
      const localAnchors: BezierAnchor[] = list.map((a) => ({
        x: round(a.x - b.x),
        y: round(a.y - b.y),
        inHandle: a.inHandle ? { x: round(a.inHandle.x - b.x), y: round(a.inHandle.y - b.y) } : undefined,
        outHandle: a.outHandle ? { x: round(a.outHandle.x - b.x), y: round(a.outHandle.y - b.y) } : undefined,
        smooth: a.smooth,
      }));
      const d = beziersToPath(localAnchors, close);
      actions.createPath(d, { x: round(b.x), y: round(b.y), width: Math.max(1, round(b.width)), height: Math.max(1, round(b.height)) }, close);
      setPenAnchors([]);
      onSelectTool('select');
    },
    [penAnchors, actions, onSelectTool],
  );

  /* ---------------- 键盘监听（含 CAD 动态数值盲打捕获） ---------------- */

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;

      const activeModal = cadModalRef.current;
      if (activeModal) {
        const res = reduceCadModalKey(
          activeModal,
          { key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey },
          cadEvalOptsRef.current,
        );
        if (res.handled) {
          e.preventDefault();
          e.stopImmediatePropagation();
          if (res.effect.type === 'cancel') {
            cancelCadModal();
            return;
          }
          if (res.effect.type === 'confirm-selection') {
            const curDoc = storeRef.current.doc;
            const curNodes = curDoc.pages[pageIndex]?.nodes ?? [];
            const nextSession = confirmCadSelection(res.session, curNodes, selectedIdsRef.current);
            if (nextSession) {
              cadSnapshotDocRef.current = curDoc;
              setCadModal(nextSession);
            } else {
              onCadToast?.('请先点击选择至少一个未锁定对象');
            }
            return;
          }
          if (res.effect.type === 'commit') {
            commitCadModal(res.session, false);
            return;
          }
          if (res.effect.type === 'commit-and-continue') {
            commitCadModal(res.session, true);
            return;
          }
          if (res.effect.type === 'polyline-finish') {
            finishCadPolyline(res.session, res.effect.closed);
            return;
          }
          setCadModal(res.session);
          return;
        }
        if (res.session !== activeModal) {
          setCadModal(res.session);
        }
      }

      const activeCad = cadDraftRef.current;
      if (activeCad && !activeCad.isDragMode) {
        if (e.key === 'Shift') {
          setCadDraft((prev) => (prev ? { ...prev, shiftKey: true } : null));
        }
        if (e.key === 'Alt') {
          setCadDraft((prev) => (prev ? { ...prev, altKey: true } : null));
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          setCadDraft(null);
          setSnapGuides({ v: [], h: [] });
          return;
        }
        if ((e.key === 'Enter' || e.key === ' ') && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          e.stopImmediatePropagation();
          commitCadDraft(activeCad, true);
          return;
        }
        if ((e.key === 'Tab' || e.key === ',') && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setCadDraft((prev) => {
            if (!prev) return null;
            const curGeom = computeCadShapeGeometry({
              tool: prev.tool,
              start: prev.start,
              cursor: prev.cursor,
              shiftKey: prev.shiftKey,
              altKey: prev.altKey,
              ortho: cadEvalOptsRef.current.ortho,
              polar: cadEvalOptsRef.current.polar,
              polarStepDeg: cadEvalOptsRef.current.polarStepDeg,
              lockedFirst: prev.lockedFirst,
              lockedSecond: prev.lockedSecond,
            });
            const parsed = prev.typingBuf.trim() !== '' ? evaluateNumericExpr(prev.typingBuf) : null;
            let lockedFirst = prev.lockedFirst;
            let lockedSecond = prev.lockedSecond;
            if (prev.activeField === 0) {
              const fallback = prev.tool === 'line' ? curGeom.length : curGeom.rect.width;
              const v = parsed !== null && parsed > 0 ? parsed : fallback > 0 ? fallback : lockedFirst;
              if (v !== null && v > 0) lockedFirst = v;
            } else {
              const fallback = prev.tool === 'line' ? curGeom.angleDeg : curGeom.rect.height;
              const v = parsed !== null && (prev.tool === 'line' || parsed > 0) ? parsed : fallback;
              if (prev.tool === 'line' || v > 0) lockedSecond = v;
            }
            return {
              ...prev,
              lockedFirst,
              lockedSecond,
              activeField: prev.activeField === 0 ? 1 : 0,
              typingBuf: '',
            };
          });
          return;
        }
        if (e.key === 'Backspace' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setCadDraft((prev) => {
            if (!prev) return null;
            if (prev.typingBuf.length > 0) {
              const nextBuf = prev.typingBuf.slice(0, -1);
              const parsed = nextBuf.trim() !== '' ? evaluateNumericExpr(nextBuf) : null;
              if (prev.activeField === 0) {
                return { ...prev, typingBuf: nextBuf, lockedFirst: parsed !== null && parsed > 0 ? parsed : null };
              }
              return {
                ...prev,
                typingBuf: nextBuf,
                lockedSecond: parsed !== null && (prev.tool === 'line' || parsed > 0) ? parsed : null,
              };
            }
            return prev.activeField === 0 ? { ...prev, lockedFirst: null } : { ...prev, lockedSecond: null };
          });
          return;
        }
        if (!e.ctrlKey && !e.metaKey && !e.altKey && /^[0-9.\-+*/()%]$/.test(e.key)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setCadDraft((prev) => {
            if (!prev) return null;
            const nextBuf = prev.typingBuf + e.key;
            const parsed = evaluateNumericExpr(nextBuf);
            if (prev.activeField === 0) {
              return {
                ...prev,
                typingBuf: nextBuf,
                lockedFirst: parsed !== null && parsed > 0 ? parsed : prev.lockedFirst,
              };
            }
            return {
              ...prev,
              typingBuf: nextBuf,
              lockedSecond: parsed !== null && (prev.tool === 'line' || parsed > 0) ? parsed : prev.lockedSecond,
            };
          });
          return;
        }
      }

      // CAD 光标旁动态命令输入（默认按 / 唤出；开启 cadCursorCommand 后非绘图模式空闲态敲字母也可唤出）
      const isSlashTrigger = e.key === '/' && !e.shiftKey;
      const isLetterTrigger =
        prefs.cadCursorCommand === true &&
        prefs.workspaceMode !== 'draw' &&
        /^[a-zA-Z]$/.test(e.key) &&
        !e.shiftKey;
      if (
        (isSlashTrigger || isLetterTrigger) &&
        !activeModal &&
        !activeCad &&
        !editingTextId &&
        !editingTableId &&
        !cursorCmd.open &&
        !document.querySelector('[role="dialog"]') &&
        !(tool === 'pen' && penAnchors.length > 0) &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.isComposing
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setCursorCmd({ open: true, text: isSlashTrigger ? '' : e.key.toUpperCase() });
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        setSpaceDown(true);
      }
      if (e.key === 'Alt') setAltDown(true);
      if (selectedGuideId && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        e.stopPropagation();
        actions.removeGuide(selectedGuideId);
        setSelectedGuideId(null);
        return;
      }
      if (tool === 'pen' && penAnchors.length > 0) {
        if (e.key === 'Enter') {
          e.preventDefault();
          finishPen(false);
        } else if (e.key.toLowerCase() === 'c') {
          e.preventDefault();
          finishPen(true);
        } else if (e.key === 'Backspace') {
          e.preventDefault();
          setPenAnchors((prev) => prev.slice(0, -1));
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          setPenAnchors([]);
        }
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false);
      if (e.key === 'Alt') {
        setAltDown(false);
        setCadDraft((prev) => (prev ? { ...prev, altKey: false } : null));
        setCadModal((prev) => (prev ? { ...prev, altKey: false } : null));
      }
      if (e.key === 'Shift') {
        setCadDraft((prev) => (prev ? { ...prev, shiftKey: false } : null));
        setCadModal((prev) => (prev ? { ...prev, shiftKey: false } : null));
      }
    };
    const blur = () => {
      setSpaceDown(false);
      setAltDown(false);
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, [tool, penAnchors, finishPen, selectedGuideId, actions, commitCadDraft, cancelCadModal, commitCadModal, finishCadPolyline, onCadToast, pageIndex, prefs.cadCursorCommand, prefs.workspaceMode, editingTextId, editingTableId, cursorCmd.open]);

  /* ---------------- 滚轮缩放与平移（非被动原生监听避免 Chrome 告警，支持 CAD 直接滚轮缩放 / 触控板平移切换 + 中键双击适应画板） ---------------- */

  const viewRef = useRef(view);
  viewRef.current = view;
  const wheelModeRef = useRef(prefs.wheelMode);
  wheelModeRef.current = prefs.wheelMode;

  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      const r = el.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      const v = viewRef.current;
      const zoomGesture = wheelModeRef.current === 'zoom' ? !e.shiftKey : e.ctrlKey || e.metaKey;
      if (zoomGesture) {
        e.preventDefault();
        const nextZoom = Math.min(64, Math.max(0.02, v.zoom * Math.exp(-e.deltaY * 0.0016)));
        const wx = (mx - v.x) / v.zoom;
        const wy = (my - v.y) / v.zoom;
        setView({ x: mx - wx * nextZoom, y: my - wy * nextZoom, zoom: nextZoom });
      } else if (e.shiftKey) {
        e.preventDefault();
        setView((cur) => ({ ...cur, x: cur.x - (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) }));
      } else {
        e.preventDefault();
        setView((cur) => ({ ...cur, x: cur.x - e.deltaX, y: cur.y - e.deltaY }));
      }
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [setView]);

  const startPan = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.button === 1) {
      const now = performance.now();
      if (now - lastMiddleClickRef.current < 320) {
        lastMiddleClickRef.current = 0;
        fitPage();
        return;
      }
      lastMiddleClickRef.current = now;
    }
    const sx = e.clientX;
    const sy = e.clientY;
    const origin = { ...view };
    setPanning(true);
    onInteractingChange?.(true);
    startWindowDrag({
      onMove: (ev: PointerEvent) => setView({ x: origin.x + (ev.clientX - sx), y: origin.y + (ev.clientY - sy), zoom: origin.zoom }),
      onCleanup: () => {
        setPanning(false);
        onInteractingChange?.(false);
      },
    });
  };

  /* ---------------- 移动 / 缩放（含 Alt 拖拽复制、Shift 轴向约束、Alt 中心缩放、多选缩放） ---------------- */

  const startMove = (e: React.PointerEvent, ids: string[], mode: 'move' | 'resize', dir?: { sx: -1 | 0 | 1; sy: -1 | 0 | 1 }) => {
    if (ids.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const snapshot = storeRef.current.doc;
    const startX = e.clientX;
    const startY = e.clientY;
    const snapshotNodes = snapshot.pages[pageIndex]?.nodes ?? [];

    let workingIds = ids;
    let baseNodes = snapshotNodes;
    const isAltDuplicate = mode === 'move' && e.altKey;
    if (isAltDuplicate) {
      const clones: SceneNode[] = [];
      for (const id of ids) {
        const found = snapshotNodes.find((n) => n.id === id);
        if (found && !found.locked) clones.push(cloneNodeWithNewIds(found, () => newId('n')));
      }
      if (clones.length > 0) {
        workingIds = clones.map((c) => c.id);
        baseNodes = [...snapshotNodes, ...clones];
        onSelect(workingIds);
      }
    }

    const startRects = workingIds
      .map((id) => {
        const found = baseNodes.find((n) => n.id === id);
        return found && !found.locked ? { id, rect: nodeBounds(found) } : null;
      })
      .filter((x): x is { id: string; rect: Rect } => x !== null);
    if (startRects.length === 0) return;

    const union = startRects.reduce<Rect>(
      (acc, it) => {
        const minX = Math.min(acc.x, it.rect.x);
        const minY = Math.min(acc.y, it.rect.y);
        return {
          x: minX,
          y: minY,
          width: Math.max(acc.x + acc.width, it.rect.x + it.rect.width) - minX,
          height: Math.max(acc.y + acc.height, it.rect.y + it.rect.height) - minY,
        };
      },
      { ...startRects[0].rect },
    );

    const excludeSet = new Set(workingIds);
    const others = topLevelRects(baseNodes)
      .filter((r) => !excludeSet.has(r.node.id))
      .map((r) => r.rect);

    const activeGuides = prefs.showGuides && prefs.snapGuides ? guides : [];
    const guideLines = {
      v: activeGuides.filter((g) => g.axis === 'x').map((g) => g.position),
      h: activeGuides.filter((g) => g.axis === 'y').map((g) => g.position),
    };
    const frame: Rect = { x: page.x, y: page.y, width: page.width, height: page.height };
    const threshold = 8 / zoom;
    let moved = false;
    const forceGrid = workingIds.some((id) => baseNodes.find((n) => n.id === id)?.gridLock === true);
    const gridStep = prefs.grid > 0 ? prefs.grid : 1;

    const snapCandV = [frame.x, frame.x + frame.width / 2, frame.x + frame.width, ...guideLines.v, ...others.flatMap((t) => [t.x, t.x + t.width / 2, t.x + t.width])];
    const snapCandH = [frame.y, frame.y + frame.height / 2, frame.y + frame.height, ...guideLines.h, ...others.flatMap((t) => [t.y, t.y + t.height / 2, t.y + t.height])];

    const move = (ev: PointerEvent) => {
      let rawDx = (ev.clientX - startX) / zoom;
      let rawDy = (ev.clientY - startY) / zoom;
      if (!moved && Math.abs(rawDx) * zoom < 2 && Math.abs(rawDy) * zoom < 2) return;
      if (!moved) onInteractingChange?.(true);
      moved = true;

      if (mode === 'move') {
        if (ev.shiftKey || prefs.ortho) {
          const constrained = constrainAxisDelta(rawDx, rawDy);
          rawDx = constrained.dx;
          rawDy = constrained.dy;
        }
        let dx = rawDx;
        let dy = rawDy;
        let gv: number[] = [];
        let gh: number[] = [];
        if (prefs.snap) {
          const s = computeSnap({
            moving: { x: union.x + rawDx, y: union.y + rawDy, width: union.width, height: union.height },
            targets: others,
            guideLines,
            frame,
            threshold,
            enableGuides: prefs.showGuides && prefs.snapGuides,
          });
          dx += s.dx;
          dy += s.dy;
          gv = s.gv;
          gh = s.gh;
          // 修复：等距吸附返回增量修正，应累加而非覆盖
          if (s.gv.length === 0) {
            const eq = computeEqualSpacingSnap({ x: union.x + dx, y: union.y + dy, width: union.width, height: union.height }, others, 'h', threshold * 1.8);
            if (eq) {
              dx += eq.delta;
              gv = eq.lines;
            }
          }
          if (s.gh.length === 0) {
            const eq = computeEqualSpacingSnap({ x: union.x + dx, y: union.y + dy, width: union.width, height: union.height }, others, 'v', threshold * 1.8);
            if (eq) {
              dy += eq.delta;
              gh = eq.lines;
            }
          }
        }
        if (prefs.snapGrid || forceGrid) {
          const step = gridStep;
          dx = Math.round((union.x + dx - page.x) / step) * step + page.x - union.x;
          dy = Math.round((union.y + dy - page.y) / step) * step + page.y - union.y;
        }
        setSnapGuides({ v: gv, h: gh });
        const nextX = round(union.x + dx);
        const nextY = round(union.y + dy);
        setLiveHud({
          x: (nextX + union.width / 2) * zoom + view.x,
          y: (nextY + union.height) * zoom + view.y + 10,
          text: `X ${formatCleanNumber(nextX - page.x)} · Y ${formatCleanNumber(nextY - page.y)} ${unit}${ev.shiftKey || prefs.ortho ? ' · 正交' : ''}`,
        });
        storeRef.current.live((d) => withPageNodes(d, moveNodes(baseNodes, workingIds, round(dx), round(dy)), pageIndex));
      } else if (dir) {
        const aspectLock = ev.shiftKey || prefs.aspectLock;
        const fromCenter = ev.altKey;
        let x = union.x;
        let y = union.y;
        let w = union.width;
        let h = union.height;
        const gv: number[] = [];
        const gh: number[] = [];

        if (fromCenter) {
          if (dir.sx !== 0) {
            const halfW = Math.max(0.5, union.width / 2 + dir.sx * rawDx);
            w = halfW * 2;
            x = union.x + union.width / 2 - halfW;
          }
          if (dir.sy !== 0) {
            const halfH = Math.max(0.5, union.height / 2 + dir.sy * rawDy);
            h = halfH * 2;
            y = union.y + union.height / 2 - halfH;
          }
        } else {
          if (dir.sx === 1) {
            let right = union.x + Math.max(1, union.width + rawDx);
            if (prefs.snap) {
              const s = snapScalar(right, snapCandV, threshold);
              right = s.value;
              if (s.snapped !== null) gv.push(s.snapped);
            }
            if (prefs.snapGrid || forceGrid) right = Math.round((right - page.x) / gridStep) * gridStep + page.x;
            w = Math.max(1, right - union.x);
          }
          if (dir.sx === -1) {
            let left = Math.min(union.x + union.width - 1, union.x + rawDx);
            if (prefs.snap) {
              const s = snapScalar(left, snapCandV, threshold);
              left = Math.min(union.x + union.width - 1, s.value);
              if (s.snapped !== null) gv.push(s.snapped);
            }
            if (prefs.snapGrid || forceGrid) left = Math.round((left - page.x) / gridStep) * gridStep + page.x;
            w = Math.max(1, union.x + union.width - left);
            x = union.x + union.width - w;
          }
          if (dir.sy === 1) {
            let bottom = union.y + Math.max(1, union.height + rawDy);
            if (prefs.snap) {
              const s = snapScalar(bottom, snapCandH, threshold);
              bottom = s.value;
              if (s.snapped !== null) gh.push(s.snapped);
            }
            if (prefs.snapGrid || forceGrid) bottom = Math.round((bottom - page.y) / gridStep) * gridStep + page.y;
            h = Math.max(1, bottom - union.y);
          }
          if (dir.sy === -1) {
            let top = Math.min(union.y + union.height - 1, union.y + rawDy);
            if (prefs.snap) {
              const s = snapScalar(top, snapCandH, threshold);
              top = Math.min(union.y + union.height - 1, s.value);
              if (s.snapped !== null) gh.push(s.snapped);
            }
            if (prefs.snapGrid || forceGrid) top = Math.round((top - page.y) / gridStep) * gridStep + page.y;
            h = Math.max(1, union.y + union.height - top);
            y = union.y + union.height - h;
          }
        }

        // Shift / 锁定比例：四角拖拽保持宽高比
        if (aspectLock && dir.sx !== 0 && dir.sy !== 0 && union.width > 0 && union.height > 0) {
          const ratio = union.width / union.height;
          if (w / h > ratio) {
            const nh = Math.max(1, w / ratio);
            if (fromCenter) y = union.y + (union.height - nh) / 2;
            else if (dir.sy === -1) y = union.y + (union.height - nh);
            h = nh;
          } else {
            const nw = Math.max(1, h * ratio);
            if (fromCenter) x = union.x + (union.width - nw) / 2;
            else if (dir.sx === -1) x = union.x + (union.width - nw);
            w = nw;
          }
        }

        setSnapGuides({ v: gv, h: gh });
        setLiveHud({
          x: (x + w / 2) * zoom + view.x,
          y: (y + h) * zoom + view.y + 10,
          text: `${formatCleanNumber(w)} × ${formatCleanNumber(h)} ${unit}`,
        });
        const sxr = union.width === 0 ? 1 : w / union.width;
        const syr = union.height === 0 ? 1 : h / union.height;
        let next = baseNodes;
        if (startRects.length === 1) {
          next = resizeNodeTo(baseNodes, startRects[0].id, { x: round(x), y: round(y), width: round(w), height: round(h) });
        } else {
          for (const it of startRects) {
            next = resizeNodeTo(next, it.id, {
              x: round(x + (it.rect.x - union.x) * sxr),
              y: round(y + (it.rect.y - union.y) * syr),
              width: Math.max(1, round(it.rect.width * sxr)),
              height: Math.max(1, round(it.rect.height * syr)),
            });
          }
        }
        storeRef.current.live((d) => withPageNodes(d, next, pageIndex));
      }
    };

    startWindowDrag({
      onMove: move,
      onUp: () => {
        if (moved) storeRef.current.pushHistory(snapshot, isAltDuplicate ? '复制并移动对象' : mode === 'move' ? '移动对象' : '缩放对象');
      },
      onCleanup: () => {
        setSnapGuides({ v: [], h: [] });
        setLiveHud(null);
        onInteractingChange?.(false);
      },
    });
  };

  /* ---------------- 背景交互（钢笔贝塞尔拖拽 / 拖拽创建图形 / 框选） ---------------- */

  const blurActiveControl = () => {
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && !active.classList.contains('text-editor')) {
      active.blur();
    }
  };

  const onBackgroundPointerDown = (e: React.PointerEvent) => {
    blurActiveControl();
    setSelectedGuideId(null);
    if (spaceDown || e.button === 1) return startPan(e);
    if (e.button !== 0) return;

    const world = toWorld(e.clientX, e.clientY);

    // CAD 模态命令激活时拦截画布左键点击（pick-base 定基点 / pick-target 确认落位）
    const activeModal = cadModalRef.current;
    if (activeModal && activeModal.phase !== 'select-objects') {
      e.preventDefault();
      const snapped = snapCadModalWorldPoint(world, activeModal);
      if (activeModal.phase === 'pick-base') {
        setCadModal(setCadBasePoint({ ...activeModal, cursorPoint: snapped.pt, snappedPoint: snapped.osnap }, snapped.pt));
        return;
      }
      const nextSession: CadModalSession = {
        ...activeModal,
        cursorPoint: snapped.pt,
        snappedPoint: snapped.osnap,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
      };
      if (activeModal.kind === 'trim') {
        const curDoc = storeRef.current.doc;
        const curNodes = curDoc.pages[pageIndex]?.nodes ?? [];
        const preview = computeTrimPreview(curNodes, world, 12 / zoom);
        if (!preview) {
          onCadToast?.('此处未找到可修剪的相交线段');
          return;
        }
        const nextNodes = applyTrimPreview(curNodes, preview);
        storeRef.current.live((d) => withPageNodes(d, nextNodes, pageIndex));
        storeRef.current.pushHistory(curDoc, 'CAD 修剪');
        cadSnapshotDocRef.current = withPageNodes(curDoc, nextNodes, pageIndex);
        setCadModal((prev) => (prev ? { ...prev, snapshotNodes: nextNodes, trimPreview: null } : null));
        return;
      }

      if (activeModal.kind === 'extend') {
        const curDoc = storeRef.current.doc;
        const curNodes = curDoc.pages[pageIndex]?.nodes ?? [];
        const preview = computeExtendPreview(curNodes, world, 14 / zoom);
        if (!preview) {
          onCadToast?.('此端点延伸方向上未找到相交边界');
          return;
        }
        const nextNodes = applyExtendPreview(curNodes, preview);
        storeRef.current.live((d) => withPageNodes(d, nextNodes, pageIndex));
        storeRef.current.pushHistory(curDoc, 'CAD 延伸');
        cadSnapshotDocRef.current = withPageNodes(curDoc, nextNodes, pageIndex);
        setCadModal((prev) => (prev ? { ...prev, snapshotNodes: nextNodes, extendPreview: null } : null));
        return;
      }

      if (activeModal.kind === 'area') {
        const curNodes = storeRef.current.doc.pages[pageIndex]?.nodes ?? [];
        // 若未在多点圈选且点击命中对象 -> 立即测量该对象面积与切割总长
        if (activeModal.areaPoints.length === 0) {
          const hit = hitDeepest(curNodes, world.x, world.y, true);
          if (hit) {
            const res = measureNodesAreaAndPerimeter([hit], unit, scaleRatio);
            onSelect([hit.id]);
            onCadToast?.(formatAreaToast(res, `对象「${hit.name || hit.type}」算料`));
            setCadModal((prev) => (prev ? { ...prev, targetIds: [hit.id], areaResult: res } : null));
            return;
          }
        }
        // 多点圈地测面积
        const nextPts = [...activeModal.areaPoints, snapped.pt];
        const polyRes = nextPts.length >= 2 ? measurePolygonAreaAndPerimeter(nextPts, unit, scaleRatio) : null;
        setCadModal((prev) => (prev ? { ...prev, areaPoints: nextPts, areaResult: polyRes } : null));
        return;
      }

      if (activeModal.kind === 'polyline') {
        const ev = evaluateCadSession(nextSession, cadEvalOptsRef.current);
        // 靠近起点且已有 >=2 段时点击直接闭合多段线
        if (
          activeModal.polyStart &&
          activeModal.polySegments.length >= 2 &&
          Math.hypot(ev.target.x - activeModal.polyStart.x, ev.target.y - activeModal.polyStart.y) <= 10 / zoom
        ) {
          finishCadPolyline(nextSession, true);
          return;
        }
        setCadModal(appendPolylineSegment(nextSession, ev.target));
        return;
      }
      commitCadModal(nextSession, activeModal.kind === 'copy' || activeModal.kind === 'offset');
      return;
    }

    // 钢笔工具：点击加尖角，按住拖拽拉出三次贝塞尔控制柄，靠近起点自动闭合；支持正交(F8)/极轴(F10)
    if (tool === 'pen') {
      e.preventDefault();
      let rawPt = { x: round(world.x), y: round(world.y) };
      if (penAnchors.length > 0) {
        const lastAnchor = penAnchors[penAnchors.length - 1];
        rawPt = constrainPointWithOrtho(lastAnchor, rawPt, {
          ortho: prefs.ortho,
          shiftKey: e.shiftKey,
          polar: prefs.polar,
          polarStepDeg: prefs.polarStep ?? 15,
        }).point;
      }
      const px = round(rawPt.x);
      const py = round(rawPt.y);
      if (penAnchors.length >= 2) {
        const first = penAnchors[0];
        if (Math.hypot(world.x - first.x, world.y - first.y) <= 10 / zoom) {
          finishPen(true);
          return;
        }
      }
      const nextIndex = penAnchors.length;
      const initialAnchor: BezierAnchor = { x: px, y: py };
      setPenAnchors((prev) => [...prev, initialAnchor]);

      const sx = e.clientX;
      const sy = e.clientY;
      const move = (ev: PointerEvent) => {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
        let w = toWorld(ev.clientX, ev.clientY);
        if (prefs.ortho || ev.shiftKey) {
          w = constrainPointWithOrtho({ x: px, y: py }, w, { ortho: prefs.ortho, shiftKey: ev.shiftKey }).point;
        }
        const hx = round(w.x);
        const hy = round(w.y);
        const oppX = round(2 * px - hx);
        const oppY = round(2 * py - hy);
        setPenAnchors((prev) =>
          prev.map((a, idx) =>
            idx === nextIndex
              ? {
                  ...a,
                  outHandle: { x: hx, y: hy },
                  inHandle: ev.altKey ? a.inHandle : { x: oppX, y: oppY },
                  smooth: !ev.altKey,
                }
              : a,
          ),
        );
      };
      startWindowDrag({ onMove: move });
      return;
    }

    if (tool === 'eyedropper') {
      const hit = hitDeepest(nodes, world.x, world.y, true);
      const color = hit ? colorOf(hit) : null;
      if (color) actions.sampleColor(color);
      onSelectTool('select');
      return;
    }

    // 自由绘图与形状生成器工具：铅笔 / 压感矢量画笔 / 像素画笔 / 像素橡皮 / 形状生成器
    if (tool === 'pencil' || tool === 'brush' || tool === 'pixelBrush' || tool === 'pixelEraser' || tool === 'shapebuilder') {
      e.preventDefault();
      const drawCfg = prefs.draw;
      const stabilizer = new RopeStabilizer(tool === 'shapebuilder' ? 0 : drawCfg.stabilizer, zoom);
      const pageRect: Rect = { x: page.x, y: page.y, width: page.width, height: page.height };
      const center = { x: page.x + page.width / 2, y: page.y + page.height / 2 };
      const rulerMode = tool === 'shapebuilder' ? 'none' : drawCfg.rulerMode;
      const startPt: StrokeSample = stabilizer.push({
        x: world.x,
        y: world.y,
        pressure: e.pressure > 0 ? e.pressure : 0.5,
        t: e.timeStamp || performance.now(),
      });
      const samples: StrokeSample[] = [startPt];
      const subtractMode = tool === 'shapebuilder' && e.altKey;

      const buildPreviewPaths = () => {
        const branches = expandSymmetricSamples(samples, rulerMode, center, drawCfg.radialSegments);
        return branches.map((b) =>
          b.map((p, i) => `${i === 0 ? 'M' : 'L'} ${round(p.x)} ${round(p.y)}`).join(' '),
        );
      };

      setFreehandPreview({
        paths: buildPreviewPaths(),
        color: tool === 'shapebuilder' ? (subtractMode ? '#ef4444' : '#7c3aed') : tool === 'pixelEraser' ? '#94a3b8' : drawCfg.strokeColor,
        width: tool === 'shapebuilder' ? 2 / zoom : Math.max(1, drawCfg.strokeWidth),
        dashed: tool === 'shapebuilder' || tool === 'pixelEraser',
      });

      const move = (ev: PointerEvent) => {
        let w = toWorld(ev.clientX, ev.clientY);
        if (drawCfg.snapPerspective && (rulerMode === 'perspective-1' || rulerMode === 'perspective-2' || rulerMode === 'isometric')) {
          w = snapPointToRuler(startPt, w, rulerMode, pageRect);
        }
        const pt = stabilizer.push({
          x: w.x,
          y: w.y,
          pressure: ev.pressure > 0 ? ev.pressure : 0.5,
          t: ev.timeStamp || performance.now(),
        });
        const prev = samples[samples.length - 1];
        if (Math.hypot(pt.x - prev.x, pt.y - prev.y) < 0.8 / zoom) return;
        samples.push(pt);
        setFreehandPreview({
          paths: buildPreviewPaths(),
          color: tool === 'shapebuilder' ? (subtractMode ? '#ef4444' : '#7c3aed') : tool === 'pixelEraser' ? '#94a3b8' : drawCfg.strokeColor,
          width: tool === 'shapebuilder' ? 2 / zoom : Math.max(1, drawCfg.strokeWidth),
          dashed: tool === 'shapebuilder' || tool === 'pixelEraser',
        });
      };

      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        setFreehandPreview(null);

        if (tool === 'shapebuilder') {
          const curNodes = storeRef.current.doc.pages[pageIndex]?.nodes ?? [];
          const res = applyShapeBuilder(curNodes, samples, subtractMode);
          if (res.matchedIds.length > 0) {
            const matchedSet = new Set(res.matchedIds);
            const remaining = curNodes.filter((n) => !matchedSet.has(n.id));
            const next = res.created ? [...remaining, res.created] : remaining;
            storeRef.current.commit((d) => withPageNodes(d, next, pageIndex), subtractMode ? '形状生成器扣除' : '形状生成器合并');
            onSelect(res.created ? [res.created.id] : []);
          }
          return;
        }

        const branches = expandSymmetricSamples(samples, rulerMode, center, drawCfg.radialSegments);

        if (tool === 'pencil') {
          const created = branches
            .map((b) =>
              samplesToPencilPathNode(b, {
                color: drawCfg.strokeColor,
                strokeWidth: drawCfg.strokeWidth,
                tolerance: Math.max(0.8, 1.8 / zoom),
              }),
            )
            .filter((n): n is NonNullable<typeof n> => Boolean(n));
          if (created.length > 0) {
            storeRef.current.commit((d) => withPageNodes(d, [...d.pages[pageIndex].nodes, ...created], pageIndex), '自由铅笔绘制');
            onSelect(created.map((c) => c.id));
          }
          return;
        }

        if (tool === 'brush') {
          const created = branches
            .map((b) =>
              samplesToBrushPathNode(b, {
                color: drawCfg.strokeColor,
                baseWidth: drawCfg.strokeWidth,
                preset: drawCfg.brushPreset,
                pressureMode: drawCfg.pressureMode,
              }),
            )
            .filter((n): n is NonNullable<typeof n> => Boolean(n));
          if (created.length > 0) {
            storeRef.current.commit((d) => withPageNodes(d, [...d.pages[pageIndex].nodes, ...created], pageIndex), '压感矢量画笔绘制');
            onSelect(created.map((c) => c.id));
          }
          return;
        }

        // 像素画笔 / 橡皮擦：写入当前选中或顶层 RasterNode（若无则自动新建透明像素层）
        if (tool === 'pixelBrush' || tool === 'pixelEraser') {
          const curNodes = storeRef.current.doc.pages[pageIndex]?.nodes ?? [];
          let target = curNodes.find((n): n is RasterNode => selectedIds.includes(n.id) && n.type === 'raster') ??
            [...curNodes].reverse().find((n): n is RasterNode => n.type === 'raster');
          let isNew = false;
          if (!target) {
            isNew = true;
            const pixelW = Math.min(1600, Math.max(320, Math.round(page.width)));
            const pixelH = Math.min(1600, Math.max(320, Math.round(page.height)));
            target = {
              id: newId('ras'),
              type: 'raster',
              name: '像素绘图层',
              x: page.x,
              y: page.y,
              width: page.width,
              height: page.height,
              rasterId: newId('tile'),
              src: '',
              pixelWidth: pixelW,
              pixelHeight: pixelH,
            };
          }
          const raster = target;
          const sx = raster.pixelWidth / Math.max(1, raster.width);
          const sy = raster.pixelHeight / Math.max(1, raster.height);
          const stroke = {
            label: tool === 'pixelEraser' ? '像素层擦除' : '像素层涂绘',
            paint(canvas: SparseTileCanvas) {
              for (const branch of branches) {
                const localSamples = branch.map((s) => ({ ...s, x: (s.x - raster.x) * sx, y: (s.y - raster.y) * sy }));
                canvas.drawStroke(localSamples, {
                  color: drawCfg.strokeColor,
                  size: Math.max(2, drawCfg.strokeWidth * ((sx + sy) / 2)),
                  hardness: drawCfg.pixelHardness,
                  opacity: drawCfg.pixelOpacity,
                  eraser: tool === 'pixelEraser',
                });
              }
            },
          };
          const applyStrokes = (canvas: SparseTileCanvas, strokes: typeof stroke[]) => {
            let latest = raster.src;
            for (const { paint, label } of strokes) {
              paint(canvas);
              const src = canvas.toPngDataUrl();
              if (!src.startsWith('data:image/')) throw new Error('无法生成像素图层图像');
              const previous = latest;
              storeRef.current.commit((d) => {
                const index = d.pages.findIndex((p) => p.id === page.id);
                if (index < 0) return d;
                const list = d.pages[index].nodes;
                if (isNew) return withPageNodes(d, [...list, { ...raster, src }], index);
                const current = list.find((n) => n.id === raster.id);
                if (current?.type !== 'raster' || current.src !== previous) return d;
                return withPageNodes(d, list.map((n) => (n === current ? { ...current, src } : n)), index);
              }, label);
              latest = src;
            }
            rasterCacheRef.current.set(raster.id, { src: latest, canvas });
            if (isNew) onSelect([raster.id]);
            void saveRasterLayer(raster.rasterId, latest).catch(() => {});
          };

          const cached = rasterCacheRef.current.get(raster.id);
          if (!raster.src || (cached?.src === raster.src && cached.canvas.width === raster.pixelWidth && cached.canvas.height === raster.pixelHeight)) {
            try {
              applyStrokes(raster.src && cached ? cached.canvas : new SparseTileCanvas(raster.pixelWidth, raster.pixelHeight), [stroke]);
            } catch {
              rasterCacheRef.current.delete(raster.id);
              toast('像素图层绘制失败', 'error');
            }
            return;
          }

          const loads = rasterLoadsRef.current;
          const pending = loads.get(raster.id);
          if (pending?.src === raster.src) {
            pending.strokes.push(stroke);
            return;
          }
          const load = { src: raster.src, strokes: [stroke] };
          loads.set(raster.id, load);
          void SparseTileCanvas.fromImage(raster.src, raster.pixelWidth, raster.pixelHeight)
            .then((canvas) => {
              if (loads.get(raster.id) !== load) return;
              const current = storeRef.current.doc.pages.find((p) => p.id === page.id)?.nodes.find((n) => n.id === raster.id);
              if (current?.type !== 'raster' || current.src !== raster.src
                || current.pixelWidth !== raster.pixelWidth || current.pixelHeight !== raster.pixelHeight) return;
              applyStrokes(canvas, load.strokes);
            })
            .catch(() => {
              if (loads.get(raster.id) === load) toast('无法读取原像素图层，已保留原图', 'error');
            })
            .finally(() => {
              if (loads.get(raster.id) === load) loads.delete(raster.id);
            });
        }
      };

      startWindowDrag({
        onMove: move,
        onUp: up,
        onCancel: () => setFreehandPreview(null),
        onCleanup: () => setFreehandPreview(null),
      });
      return;
    }

    // CAD 风格图形绘制工具：
    // - 单击一下定起点 → 松开自由移动预览 + 直接键盘输入数值（Tab 切字段 / Enter 确认）→ 二次单击落图
    // - 向下兼容：按下并直接拖拽超过 6px → 松手立即落图
    if (isShapeDrawTool(tool)) {
      e.preventDefault();
      const shapeTool = tool;
      const existing = cadDraftRef.current;

      // 第二次点击：按当前位置与已锁定维度确认落图
      if (existing && !existing.isDragMode && existing.tool === shapeTool) {
        const snappedEnd = snapDrawPoint(world);
        commitCadDraft(
          {
            ...existing,
            cursor: snappedEnd.pt,
            shiftKey: e.shiftKey,
            altKey: e.altKey,
          },
          false,
        );
        return;
      }

      const sx = e.clientX;
      const sy = e.clientY;
      const snappedStart = snapDrawPoint(world);
      const startW = snappedStart.pt;
      let dragged = false;
      let latestDragDraft: CadDraftState | null = null;

      const move = (ev: PointerEvent) => {
        if (!dragged && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
        dragged = true;
        const snappedNow = snapDrawPoint(toWorld(ev.clientX, ev.clientY));
        setSnapGuides({ v: snappedNow.gv, h: snappedNow.gh });
        latestDragDraft = {
          tool: shapeTool,
          start: startW,
          cursor: snappedNow.pt,
          lockedFirst: null,
          lockedSecond: null,
          activeField: 0,
          typingBuf: '',
          shiftKey: ev.shiftKey,
          altKey: ev.altKey,
          isDragMode: true,
        };
        setCadDraft(latestDragDraft);
      };

      startWindowDrag({
        onMove: move,
        onUp: (ev: PointerEvent) => {
          if (dragged && latestDragDraft) {
            commitCadDraft(latestDragDraft, false);
          } else if (shapeTool === 'text') {
            // 文本工具单击即刻落框并进入编辑，拖拽则自定义框宽
            actions.createNode('text', startW);
          } else {
            // 单击不拖动：锁定起点，进入 CAD 自由移动 + 动态数值输入模式
            setCadDraft({
              tool: shapeTool,
              start: startW,
              cursor: startW,
              lockedFirst: null,
              lockedSecond: null,
              activeField: 0,
              typingBuf: '',
              shiftKey: ev.shiftKey,
              altKey: ev.altKey,
              isDragMode: false,
            });
          }
        },
        onCancel: () => {
          setCadDraft(null);
          setSnapGuides({ v: [], h: [] });
        },
      });
      return;
    }

    // 框选
    const start = world;
    onSelect([]);
    let dragging = false;
    let last = start;
    startWindowDrag({
      onMove: (ev: PointerEvent) => {
        const now = toWorld(ev.clientX, ev.clientY);
        last = now;
        const rect = { x: Math.min(start.x, now.x), y: Math.min(start.y, now.y), width: Math.abs(now.x - start.x), height: Math.abs(now.y - start.y) };
        if (rect.width * zoom > 3 || rect.height * zoom > 3) dragging = true;
        setMarquee(rect);
      },
      onUp: () => {
        if (!dragging) return;
        const rect: Rect = { x: Math.min(start.x, last.x), y: Math.min(start.y, last.y), width: Math.abs(last.x - start.x), height: Math.abs(last.y - start.y) };
        if (rect.width < 1 && rect.height < 1) return;
        const hit = spatialIndex
          ? spatialIndex
              .queryRect(rect)
              .filter((node) => node.locked !== true)
              .map((node) => node.id)
          : topLevelRects(storeRef.current.doc.pages[pageIndex]?.nodes ?? [])
              .filter(({ node, rect: b }) => node.locked !== true && b.x < rect.x + rect.width && b.x + b.width > rect.x && b.y < rect.y + rect.height && b.y + b.height > rect.y)
              .map(({ node }) => node.id);
        onSelect(hit);
      },
      onCancel: () => {},
      onCleanup: () => {
        setMarquee(null);
      },
    });
  };

  const onNodePointerDown = (e: React.PointerEvent, node: SceneNode) => {
    if (e.button === 1) return startPan(e);
    const activeModal = cadModalRef.current;
    if (activeModal) {
      if (activeModal.phase === 'select-objects') {
        e.stopPropagation();
        if (e.button !== 0 || node.locked) return;
        const isSelected = selectedIds.includes(node.id);
        const next = isSelected ? selectedIds.filter((id) => id !== node.id) : [...selectedIds, node.id];
        onSelect(next);
        return;
      }
      // pick-base / pick-target 阶段穿透节点，直接交给画布层按 OSNAP 精确定点
      return;
    }
    if (tool === 'pencil' || tool === 'brush' || tool === 'pixelBrush' || tool === 'pixelEraser' || tool === 'shapebuilder') {
      // 绘图类工具穿透对象节点，直接交给画布层接管连续绘制与形状生成器划选
      return;
    }
    e.stopPropagation();
    blurActiveControl();
    setSelectedGuideId(null);
    if (spaceDown) return startPan(e);
    if (e.button === 2) {
      if (!selectedIds.includes(node.id)) onSelect([node.id]);
      return;
    }
    if (tool !== 'select') return;
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    const isSelected = selectedIds.includes(node.id);
    const next = additive ? (isSelected ? selectedIds.filter((id) => id !== node.id) : [...selectedIds, node.id]) : isSelected ? selectedIds : [node.id];
    onSelect(next);
    if (node.locked) return;
    startMove(e, next.length ? next : [node.id], 'move');
  };

  const onNodeDoubleClick = (e: React.PointerEvent, node: SceneNode) => {
    const world = toWorld(e.clientX, e.clientY);
    const deepest = hitDeepest(nodes, world.x, world.y, true);
    if (!deepest) return;
    if (deepest.type === 'text') {
      onSelect([deepest.id]);
      beginTextEdit(deepest.id);
      return;
    }
    if (deepest.type === 'table' && !deepest.locked) {
      onSelect([deepest.id]);
      beginTableEdit(deepest.id);
      return;
    }
    if (deepest.type === 'image' && !deepest.locked) {
      onSelect([deepest.id]);
      actions.openImageReplace?.(deepest.id);
      return;
    }
    if (deepest.id !== node.id) onSelect([deepest.id]);
  };

  /* ---------------- 参考线（实时坐标气泡 + Shift 吸附 + 拖回标尺删除 + 单次历史提交） ---------------- */

  const snapGuidePos = (axis: 'x' | 'y', raw: number, shiftKey: boolean) => {
    const origin = axis === 'x' ? rulerOriginX : rulerOriginY;
    if (shiftKey) {
      const step = prefs.grid > 0 ? prefs.grid : 10;
      return round(Math.round((raw - origin) / step) * step + origin);
    }
    if (prefs.snap) {
      const cands =
        axis === 'x'
          ? [page.x, page.x + page.width / 2, page.x + page.width]
          : [page.y, page.y + page.height / 2, page.y + page.height];
      const s = snapScalar(raw, cands, 6 / zoom);
      return round(s.value);
    }
    return round(raw);
  };

  const isInsideRuler = (ev: PointerEvent, axis: 'x' | 'y') => {
    const r = areaRef.current?.getBoundingClientRect();
    if (!r || !prefs.showRulers) return false;
    return axis === 'x' ? ev.clientX - r.left <= RULER_THICKNESS : ev.clientY - r.top <= RULER_THICKNESS;
  };

  const startGuideDrag = (e: React.PointerEvent, guide: Guide) => {
    e.preventDefault();
    e.stopPropagation();
    setSelectedGuideId(guide.id);
    if (e.button !== 0) return;
    if (guide.locked || prefs.lockGuides) return;
    const snapshot = storeRef.current.doc;
    let moved = false;

    const move = (ev: PointerEvent) => {
      moved = true;
      const w = toWorld(ev.clientX, ev.clientY);
      const pos = snapGuidePos(guide.axis, guide.axis === 'x' ? w.x : w.y, ev.shiftKey);
      const r = areaRef.current?.getBoundingClientRect();
      const rel = round(pos - (guide.axis === 'x' ? rulerOriginX : rulerOriginY));
      const deleting = isInsideRuler(ev, guide.axis) || ev.altKey;
      setGuideTip({
        x: ev.clientX - (r?.left ?? 0) + 12,
        y: ev.clientY - (r?.top ?? 0) - 26,
        text: deleting ? '松手删除参考线' : `${guide.axis === 'x' ? 'X' : 'Y'}: ${rel} ${unit}`,
      });
      actions.moveGuideLive(guide.id, pos);
    };
    startWindowDrag({
      onMove: move,
      onUp: (ev: PointerEvent) => {
        if (ev.altKey || isInsideRuler(ev, guide.axis)) {
          actions.removeGuide(guide.id);
          setSelectedGuideId(null);
        } else if (moved) {
          storeRef.current.pushHistory(snapshot, '移动参考线');
        }
      },
      onCancel: () => {
        if (moved) storeRef.current.live(() => snapshot);
      },
      onCleanup: () => {
        setGuideTip(null);
      },
    });
  };

  const startRulerDrag = (e: React.PointerEvent, axis: 'x' | 'y') => {
    if (e.button !== 0) return;
    e.preventDefault();
    startWindowDrag({
      onMove: (ev: PointerEvent) => {
        const w = toWorld(ev.clientX, ev.clientY);
        const pos = snapGuidePos(axis, axis === 'x' ? w.x : w.y, ev.shiftKey);
        const r = areaRef.current?.getBoundingClientRect();
        const rel = round(pos - (axis === 'x' ? rulerOriginX : rulerOriginY));
        const cancelled = isInsideRuler(ev, axis);
        setDraftGuides(cancelled ? [] : [{ id: 'draft', axis, position: pos }]);
        setGuideTip({
          x: ev.clientX - (r?.left ?? 0) + 12,
          y: ev.clientY - (r?.top ?? 0) - 26,
          text: cancelled ? '拖入画布创建参考线' : `${axis === 'x' ? 'X' : 'Y'}: ${rel} ${unit}`,
        });
      },
      onUp: (ev: PointerEvent) => {
        if (isInsideRuler(ev, axis)) return;
        const w = toWorld(ev.clientX, ev.clientY);
        const pos = snapGuidePos(axis, axis === 'x' ? w.x : w.y, ev.shiftKey);
        actions.addGuide(axis, pos);
      },
      onCancel: () => {},
      onCleanup: () => {
        setDraftGuides([]);
        setGuideTip(null);
      },
    });
  };

  /** 从标尺左上角拖出自定义零点（Origin） */
  const startOriginDrag = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    let dragged = false;
    const sx = e.clientX;
    const sy = e.clientY;
    startWindowDrag({
      onMove: (ev: PointerEvent) => {
        if (!dragged && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
        dragged = true;
        const w = toWorld(ev.clientX, ev.clientY);
        const x = round(w.x);
        const y = round(w.y);
        setOriginDraft({ x, y });
        const r = areaRef.current?.getBoundingClientRect();
        setGuideTip({
          x: ev.clientX - (r?.left ?? 0) + 12,
          y: ev.clientY - (r?.top ?? 0) - 26,
          text: `零点 (${round(x - page.x)}, ${round(y - page.y)})`,
        });
      },
      onUp: (ev: PointerEvent) => {
        if (!dragged) return;
        const w = toWorld(ev.clientX, ev.clientY);
        setOriginOffset({ x: round(w.x - page.x), y: round(w.y - page.y) });
      },
      onCancel: () => {},
      onCleanup: () => {
        setOriginDraft(null);
        setGuideTip(null);
      },
    });
  };

  /* ---------------- 选区与多选旋转 ---------------- */

  const selectionBounds = useMemo(() => {
    const picked = selectedIds
      .map((id) => nodes.find((n) => n.id === id))
      .filter((n): n is SceneNode => Boolean(n))
      .map((n) => nodeBounds(n));
    if (picked.length === 0) return null;
    return picked.reduce<Rect>(
      (acc, r) => {
        const minX = Math.min(acc.x, r.x);
        const minY = Math.min(acc.y, r.y);
        return { x: minX, y: minY, width: Math.max(acc.x + acc.width, r.x + r.width) - minX, height: Math.max(acc.y + acc.height, r.y + r.height) - minY };
      },
      { ...picked[0] },
    );
  }, [selectedIds, nodes]);

  const selectedNodes = useMemo(
    () => selectedIds.map((id) => nodes.find((n) => n.id === id)).filter((n): n is SceneNode => Boolean(n)),
    [selectedIds, nodes],
  );
  const canTransformSelection = selectedNodes.length > 0 && selectedNodes.some((n) => !n.locked);
  const single = selectedIds.length === 1 ? (nodes.find((n) => n.id === selectedIds[0]) ?? null) : null;
  const editingTextNode = editingTextId ? (nodes.find((n) => n.id === editingTextId && n.type === 'text') as TextNode | undefined) ?? null : null;
  const editingTableNode = editingTableId ? (nodes.find((n) => n.id === editingTableId && n.type === 'table') as TableNode | undefined) ?? null : null;

  /* ---------------- 路径贝塞尔节点解析 ---------------- */

  const MAX_ANCHOR_POINTS = 160;
  const parsedPath = useMemo(() => {
    if (tool !== 'select' || !single || single.type !== 'path' || single.locked) return null;
    const parsed = pathToBeziers(single.d);
    if (parsed.anchors.length === 0 || parsed.anchors.length > MAX_ANCHOR_POINTS) return null;
    return parsed;
  }, [tool, single]);

  /* ---------------- Alt 悬停实时测距 ---------------- */

  const measureLines: MeasureLine[] = useMemo(() => {
    if (!altDown || !selectionBounds || !hoverWorld || tool !== 'select') return [];
    const hit = hitDeepest(nodes, hoverWorld.x, hoverWorld.y, true);
    const targetRect: Rect = hit && !selectedIds.includes(hit.id) ? nodeBounds(hit) : { x: page.x, y: page.y, width: page.width, height: page.height };
    return computeMeasureGuides(selectionBounds, targetRect);
  }, [altDown, selectionBounds, hoverWorld, tool, nodes, selectedIds, page]);

  /* ---------------- 标尺刻度 ---------------- */

  const rulerX = useMemo(() => computeRulerTicks(view.x, zoom, area.w, rulerOriginX), [view.x, zoom, area.w, rulerOriginX]);
  const rulerY = useMemo(() => computeRulerTicks(view.y, zoom, area.h, rulerOriginY), [view.y, zoom, area.h, rulerOriginY]);

  /* ---------------- 自适应网格参数（解决缩放不可见与被画板背景遮挡的问题） ---------------- */

  const gridMajor = computeAdaptiveGridStep(prefs.grid, zoom, 22);
  const gridSub = Math.max(1, prefs.gridSubdivisions || 5);
  const gridMinor = gridMajor / gridSub;
  const showMinorGrid = prefs.showGrid && prefs.gridStyle === 'line' && gridSub > 1 && gridMinor * zoom >= 6;
  const showMajorGrid = prefs.showGrid;
  const pageBgIsDark = page?.background?.kind === 'solid' ? isDarkColor(page.background.color) : prefs.canvasDark;
  const gridMajorStroke = pageBgIsDark ? 'rgba(226, 232, 240, 0.28)' : 'rgba(71, 85, 105, 0.28)';
  const gridMinorStroke = pageBgIsDark ? 'rgba(226, 232, 240, 0.13)' : 'rgba(71, 85, 105, 0.13)';
  const gridDotFill = pageBgIsDark ? 'rgba(226, 232, 240, 0.45)' : 'rgba(71, 85, 105, 0.48)';

  const zoomBy = (factor: number) => {
    const cx = area.w / 2;
    const cy = area.h / 2;
    const z = Math.min(64, Math.max(0.02, zoom * factor));
    setView({ x: cx - ((cx - view.x) / zoom) * z, y: cy - ((cy - view.y) / zoom) * z, zoom: z });
  };

  const cursor = panning
    ? 'grabbing'
    : spaceDown
      ? 'grab'
      : tool === 'select'
        ? 'default'
        : tool === 'pen' || tool === 'eyedropper'
          ? 'crosshair'
          : 'crosshair';

  /* ---------------- 路径锚点 / 控制柄拖拽 ---------------- */

  const startBezierDrag = (
    e: React.PointerEvent,
    anchorIndex: number,
    part: 'anchor' | 'in' | 'out',
  ) => {
    if (!single || single.type !== 'path' || !parsedPath) return;
    e.stopPropagation();
    e.preventDefault();

    // Alt + 单击锚点直接删除锚点
    if (part === 'anchor' && e.altKey) {
      const nextD = removeAnchor(single.d, anchorIndex);
      if (nextD !== single.d) {
        storeRef.current.commit(
          (docNow) => withPageNodes(docNow, docNow.pages[pageIndex].nodes.map((n) => (n.id === single.id && n.type === 'path' ? { ...n, d: nextD } : n)), pageIndex),
          '删除路径锚点',
        );
      }
      return;
    }

    const snapshot = storeRef.current.doc;
    const origAnchors = parsedPath.anchors.map((a) => ({
      ...a,
      inHandle: a.inHandle ? { ...a.inHandle } : undefined,
      outHandle: a.outHandle ? { ...a.outHandle } : undefined,
    }));
    const closed = parsedPath.closed;
    let changed = false;

    const move = (ev: PointerEvent) => {
      const w = toWorld(ev.clientX, ev.clientY);
      const lx = round(w.x - single.x);
      const ly = round(w.y - single.y);
      const next = origAnchors.map((a) => ({
        ...a,
        inHandle: a.inHandle ? { ...a.inHandle } : undefined,
        outHandle: a.outHandle ? { ...a.outHandle } : undefined,
      }));
      const target = next[anchorIndex];
      if (!target) return;

      if (part === 'anchor') {
        const dx = lx - target.x;
        const dy = ly - target.y;
        target.x = lx;
        target.y = ly;
        if (target.inHandle) target.inHandle = { x: round(target.inHandle.x + dx), y: round(target.inHandle.y + dy) };
        if (target.outHandle) target.outHandle = { x: round(target.outHandle.x + dx), y: round(target.outHandle.y + dy) };
      } else if (part === 'in') {
        target.inHandle = { x: lx, y: ly };
        if (target.smooth && !ev.altKey && target.outHandle) {
          const outLen = Math.hypot(target.outHandle.x - target.x, target.outHandle.y - target.y);
          const inLen = Math.hypot(lx - target.x, ly - target.y);
          if (inLen > 0.01) {
            const k = outLen / inLen;
            target.outHandle = { x: round(target.x - (lx - target.x) * k), y: round(target.y - (ly - target.y) * k) };
          }
        }
      } else {
        target.outHandle = { x: lx, y: ly };
        if (target.smooth && !ev.altKey && target.inHandle) {
          const inLen = Math.hypot(target.inHandle.x - target.x, target.inHandle.y - target.y);
          const outLen = Math.hypot(lx - target.x, ly - target.y);
          if (outLen > 0.01) {
            const k = inLen / outLen;
            target.inHandle = { x: round(target.x - (lx - target.x) * k), y: round(target.y - (ly - target.y) * k) };
          }
        }
      }

      const d = beziersToPath(next, closed);
      changed = true;
      storeRef.current.live((docNow) =>
        withPageNodes(
          docNow,
          docNow.pages[pageIndex].nodes.map((n) => (n.id === single.id && n.type === 'path' ? { ...n, d } : n)),
          pageIndex,
        ),
      );
    };
    startWindowDrag({
      onMove: move,
      onUp: () => {
        if (changed) storeRef.current.pushHistory(snapshot, '编辑路径节点');
      },
    });
  };

  /* ---------------- 钢笔实时预览路径 ---------------- */

  const penPreviewD = useMemo(() => {
    if (penAnchors.length === 0) return '';
    const previewList = penHover ? [...penAnchors, { x: round(penHover.x), y: round(penHover.y) }] : penAnchors;
    return beziersToPath(previewList, false);
  }, [penAnchors, penHover]);

  const penSnapToStart = Boolean(
    tool === 'pen' && penAnchors.length >= 2 && penHover && Math.hypot(penHover.x - penAnchors[0].x, penHover.y - penAnchors[0].y) <= 10 / zoom,
  );

  return (
    <div
      className={`canvas-area${prefs.canvasDark ? ' canvas-dark' : ''}${prefs.outlineMode ? ' outline-mode' : ''}`}
      ref={areaRef}
      style={{ cursor: cadModal ? (cadModal.phase === 'select-objects' ? 'pointer' : 'crosshair') : cursor }}
      onDragOver={(e) => {
        if (
          e.dataTransfer.types.includes('application/x-artverse-asset') ||
          e.dataTransfer.types.includes('application/x-artverse-element')
        ) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          return;
        }
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          if (!fileDragActive) setFileDragActive(true);
        }
      }}
      onDragLeave={(e) => {
        if (!fileDragActive) return;
        const related = e.relatedTarget as Node | null;
        if (!related || !e.currentTarget.contains(related)) {
          setFileDragActive(false);
        }
      }}
      onDrop={(e) => {
        setFileDragActive(false);
        const elementId = e.dataTransfer.getData('application/x-artverse-element');
        if (elementId && actions.insertElementAt) {
          e.preventDefault();
          const w = toWorld(e.clientX, e.clientY);
          actions.insertElementAt(elementId, { x: round(w.x), y: round(w.y) });
          return;
        }
        const assetId = e.dataTransfer.getData('application/x-artverse-asset');
        if (assetId) {
          e.preventDefault();
          const w = toWorld(e.clientX, e.clientY);
          actions.insertAssetAt(assetId, { x: round(w.x), y: round(w.y) });
          return;
        }
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0 && actions.importFilesAt) {
          e.preventDefault();
          const w = toWorld(e.clientX, e.clientY);
          actions.importFilesAt(Array.from(e.dataTransfer.files), { x: round(w.x), y: round(w.y) });
        }
      }}
      onPointerMove={(e) => {
        if (areaRef.current && !areaRef.current.contains(e.target as Node)) return;
        const r = areaRef.current?.getBoundingClientRect();
        if (r) {
          setCursorScreen({ x: e.clientX - r.left, y: e.clientY - r.top });
        }
        const w = toWorld(e.clientX, e.clientY);
        setHoverWorld(w);
        onCursorWorld?.({ x: round((w.x - rulerOriginX) * scaleRatio), y: round((w.y - rulerOriginY) * scaleRatio) });
        if (tool === 'pen' && penAnchors.length > 0) {
          const lastAnchor = penAnchors[penAnchors.length - 1];
          const constrained = constrainPointWithOrtho(lastAnchor, w, {
            ortho: prefs.ortho,
            shiftKey: e.shiftKey,
            polar: prefs.polar,
            polarStepDeg: prefs.polarStep ?? 15,
          });
          setPenHover(constrained.point);
        }
        if (cadModalRef.current) {
          const active = cadModalRef.current;
          if (active.phase !== 'select-objects') {
            const snapped = snapCadModalWorldPoint(w, active);
            if (active.kind === 'trim') {
              const curNodes = storeRef.current.doc.pages[pageIndex]?.nodes ?? [];
              const trimPreview = computeTrimPreview(curNodes, w, 12 / zoom);
              setCadModal((prev) =>
                prev ? { ...prev, cursorPoint: snapped.pt, snappedPoint: snapped.osnap, trimPreview } : null,
              );
              return;
            }
            if (active.kind === 'extend') {
              const curNodes = storeRef.current.doc.pages[pageIndex]?.nodes ?? [];
              const extendPreview = computeExtendPreview(curNodes, w, 14 / zoom);
              setCadModal((prev) =>
                prev ? { ...prev, cursorPoint: snapped.pt, snappedPoint: snapped.osnap, extendPreview } : null,
              );
              return;
            }
            if (active.kind === 'area' && active.areaPoints.length >= 2) {
              const polyRes = measurePolygonAreaAndPerimeter([...active.areaPoints, snapped.pt], unit, scaleRatio);
              setCadModal((prev) =>
                prev
                  ? {
                      ...prev,
                      cursorPoint: snapped.pt,
                      snappedPoint: snapped.osnap,
                      areaResult: polyRes,
                    }
                  : null,
              );
              return;
            }
            setCadModal((prev) =>
              prev
                ? {
                    ...prev,
                    cursorPoint: snapped.pt,
                    snappedPoint: snapped.osnap,
                    shiftKey: e.shiftKey,
                    altKey: e.altKey,
                  }
                : null,
            );
          }
          return;
        }
        if (cadDraftRef.current && !cadDraftRef.current.isDragMode) {
          const snapped = snapDrawPoint(w);
          setSnapGuides({ v: snapped.gv, h: snapped.gh });
          setCadDraft((prev) =>
            prev && !prev.isDragMode
              ? { ...prev, cursor: snapped.pt, shiftKey: e.shiftKey, altKey: e.altKey }
              : prev,
          );
        } else if (isShapeDrawTool(tool) && prefs.osnap) {
          const hit = findNearestOsnap(w, nodes, { enabled: true, thresholdWorld: 10 / zoom }, { page });
          setDrawOsnap(hit);
        } else if (drawOsnap) {
          setDrawOsnap(null);
        }
      }}
      onPointerLeave={(e) => {
        if (areaRef.current && !areaRef.current.contains(e.target as Node)) return;
        setCursorScreen(null);
        setHoverWorld(null);
        onCursorWorld?.(null);
      }}
    >
      <svg
        width="100%"
        height="100%"
        style={{ display: 'block', position: 'absolute', inset: 0 }}
        onPointerDown={onBackgroundPointerDown}
        onContextMenu={(e) => {
          e.preventDefault();
          if (cadModalRef.current) {
            cancelCadModal();
            return;
          }
          if (cadDraftRef.current) {
            setCadDraft(null);
            setSnapGuides({ v: [], h: [] });
            return;
          }
          if (tool === 'pen' && penAnchors.length > 0) {
            setPenAnchors([]);
            return;
          }
          if (isShapeDrawTool(tool) || tool === 'pen') {
            onSelectTool('select');
            return;
          }
          onOpenContextMenu?.({ clientX: e.clientX, clientY: e.clientY, kind: 'canvas' });
        }}
      >
        <defs>
          {/* 画板柔和纸张投影与 Canva 圆润手柄微阴影 */}
          <filter id="artboard-shadow" x="-12%" y="-12%" width="124%" height="128%">
            <feDropShadow dx="0" dy={4 / zoom} stdDeviation={10 / zoom} floodColor="#0d1216" floodOpacity="0.09" />
          </filter>
          <filter id="handle-shadow" x="-120%" y="-120%" width="340%" height="340%">
            <feDropShadow dx="0" dy={1 / zoom} stdDeviation={1.8 / zoom} floodColor="#0d1216" floodOpacity="0.22" />
          </filter>
          <filter id="handle-shadow-px" x="-60%" y="-60%" width="220%" height="220%">
            <feDropShadow dx="0" dy="1.5" stdDeviation="2.4" floodColor="#0d1216" floodOpacity="0.18" />
          </filter>
          {/* 自适应缩放世界坐标主/次网格与点阵网格，严格对齐当前画板原点 */}
          {showMajorGrid && prefs.gridStyle === 'line' && (
            <pattern
              id="grid-pattern"
              x={page.x}
              y={page.y}
              width={gridMajor}
              height={gridMajor}
              patternUnits="userSpaceOnUse"
            >
              {showMinorGrid &&
                Array.from({ length: gridSub - 1 }, (_, i) => {
                  const pos = (i + 1) * gridMinor;
                  return (
                    <g key={i}>
                      <line x1={pos} y1={0} x2={pos} y2={gridMajor} strokeWidth={0.75 / zoom} stroke={gridMinorStroke} />
                      <line x1={0} y1={pos} x2={gridMajor} y2={pos} strokeWidth={0.75 / zoom} stroke={gridMinorStroke} />
                    </g>
                  );
                })}
              <path
                d={`M ${gridMajor} 0 L 0 0 0 ${gridMajor}`}
                fill="none"
                strokeWidth={1 / zoom}
                stroke={gridMajorStroke}
              />
            </pattern>
          )}
          {showMajorGrid && prefs.gridStyle === 'dot' && (
            <pattern
              id="grid-pattern"
              x={page.x}
              y={page.y}
              width={gridMajor}
              height={gridMajor}
              patternUnits="userSpaceOnUse"
            >
              <circle cx={0} cy={0} r={1.65 / zoom} fill={gridDotFill} />
            </pattern>
          )}
        </defs>

        <g transform={`translate(${view.x} ${view.y}) scale(${zoom})`}>
          {/* 画板 */}
          {doc.canvas.showArtboard &&
            doc.pages.map((p, i) => (
              <g key={p.id}>
                <rect
                  x={p.x}
                  y={p.y}
                  width={p.width}
                  height={p.height}
                  fill="#ffffff"
                  filter="url(#artboard-shadow)"
                  pointerEvents="none"
                />
                <rect
                  data-artboard={i === pageIndex ? '1' : undefined}
                  x={p.x}
                  y={p.y}
                  width={p.width}
                  height={p.height}
                  fill="transparent"
                  pointerEvents="none"
                />
                {/* 印刷出血线（Bleed） */}
                {i === pageIndex && prefs.showBleed && doc.canvas.bleed > 0 && (
                  <g data-bleed-frame="1" pointerEvents="none">
                    <rect
                      x={p.x - doc.canvas.bleed}
                      y={p.y - doc.canvas.bleed}
                      width={p.width + doc.canvas.bleed * 2}
                      height={p.height + doc.canvas.bleed * 2}
                      fill="none"
                      strokeWidth={1 / zoom}
                      strokeDasharray={`${5 / zoom} ${3 / zoom}`}
                      style={{ stroke: 'var(--c-danger)' }}
                    />
                    <text
                      x={p.x + p.width + doc.canvas.bleed}
                      y={p.y - doc.canvas.bleed - 4 / zoom}
                      textAnchor="end"
                      fontSize={10 / zoom}
                      style={{ fill: 'var(--c-danger)' }}
                    >
                      出血 {doc.canvas.bleed} {unit}
                    </text>
                  </g>
                )}
                <rect
                  x={p.x}
                  y={p.y}
                  width={p.width}
                  height={p.height}
                  fill="none"
                  strokeWidth={(i === pageIndex ? 1 : 0.75) / zoom}
                  style={{ stroke: i === pageIndex ? 'color-mix(in srgb, var(--c-brand) 36%, transparent)' : 'var(--c-line-strong)' }}
                  pointerEvents="none"
                />
                {i === pageIndex && doc.canvas.safeArea > 0 && (
                  <rect
                    x={p.x + doc.canvas.safeArea}
                    y={p.y + doc.canvas.safeArea}
                    width={Math.max(0, p.width - doc.canvas.safeArea * 2)}
                    height={Math.max(0, p.height - doc.canvas.safeArea * 2)}
                    fill="none"
                    strokeWidth={1 / zoom}
                    strokeDasharray={`${4 / zoom} ${4 / zoom}`}
                    style={{ stroke: 'var(--c-ok)' }}
                    pointerEvents="none"
                  />
                )}
                <text x={p.x} y={p.y - 6 / zoom} fontSize={11 / zoom} style={{ fill: 'var(--c-muted)' }} pointerEvents="none">
                  {p.name}
                </text>
              </g>
            ))}

          {/* 内容（线框模式通过 .canvas-content-layer 生效；多画板时自动视口剔除屏幕外画板） */}
          <g className="canvas-content-layer">
            {doc.pages.map((p) =>
              visiblePageIds.has(p.id) ? (
                <PageSvg key={p.id} page={p} doc={doc} idPrefix={`${p.id}_`} hiddenNodeId={editingTextId} />
              ) : (
                <rect
                  key={p.id}
                  x={p.x}
                  y={p.y}
                  width={p.width}
                  height={p.height}
                  fill="#ffffff"
                  stroke="#e2e8f0"
                  strokeWidth={1 / zoom}
                  pointerEvents="none"
                />
              ),
            )}
          </g>

          {/* 自适应网格叠加层（置于画板背景与内容之上，彻底解决被不透明画板背景盖住的问题） */}
          {showMajorGrid &&
            doc.pages.map((p) => (
              <rect
                key={`grid-${p.id}`}
                data-grid-overlay="1"
                x={p.x}
                y={p.y}
                width={p.width}
                height={p.height}
                fill="url(#grid-pattern)"
                pointerEvents="none"
              />
            ))}

          {/* 命中层（仅当前画板，大画板自动视口剔除；细直线自动扩展点击热区） */}
          {visibleHitNodes.map((node) => {
            if (node.visible === false) return null;
            const b = nodeBounds(node);
            const padX = node.type === 'line' && b.width * zoom < 10 ? 5 / zoom : 0;
            const padY = node.type === 'line' && b.height * zoom < 10 ? 5 / zoom : 0;
            return (
              <rect
                key={`hit-${node.id}`}
                pointerEvents={tool === 'select' ? 'all' : 'none'}
                data-node-id={node.id}
                x={b.x - padX}
                y={b.y - padY}
                width={Math.max(b.width + padX * 2, 0.5)}
                height={Math.max(b.height + padY * 2, 0.5)}
                fill="transparent"
                style={{ cursor: node.locked ? 'not-allowed' : tool === 'select' ? (altDown ? 'copy' : 'move') : 'crosshair' }}
                onPointerDown={(e) => onNodePointerDown(e, node)}
                onDoubleClick={(e) => onNodeDoubleClick(e as unknown as React.PointerEvent, node)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!selectedIds.includes(node.id)) onSelect([node.id]);
                  onOpenContextMenu?.({ clientX: e.clientX, clientY: e.clientY, kind: 'node', targetId: node.id });
                }}
              />
            );
          })}

          {/* 多选描边 */}
          {selectedIds.length > 1 &&
            selectedIds.map((id) => {
              const node = nodes.find((n) => n.id === id);
              if (!node) return null;
              const b = nodeBounds(node);
              return (
                <rect
                  key={`o-${id}`}
                  x={b.x}
                  y={b.y}
                  width={b.width}
                  height={b.height}
                  fill="none"
                  strokeWidth={1 / zoom}
                  strokeDasharray={`${3 / zoom} ${3 / zoom}`}
                  style={{ stroke: 'var(--c-brand)' }}
                  pointerEvents="none"
                />
              );
            })}

          {/* 选区 + 8 控制点（单选与多选均支持缩放） + 旋转柄 */}
          {selectionBounds && tool === 'select' && (
            <g>
              <rect
                x={selectionBounds.x}
                y={selectionBounds.y}
                width={selectionBounds.width}
                height={selectionBounds.height}
                fill="none"
                strokeWidth={1.5 / zoom}
                style={{ stroke: 'var(--c-brand)' }}
                pointerEvents="none"
              />
              {/* 文字溢出提示 */}
              {(() => {
                if (!single || single.type !== 'text') return null;
                const metrics = measureTextBlock(single);
                if (metrics.overflow <= 2) return null;
                return (
                  <g pointerEvents="none">
                    <rect
                      x={single.x}
                      y={single.y}
                      width={single.width}
                      height={metrics.height}
                      fill="none"
                      strokeWidth={1.5 / zoom}
                      strokeDasharray={`${6 / zoom} ${4 / zoom}`}
                      style={{ stroke: 'var(--c-danger)' }}
                    />
                    <text x={single.x} y={single.y - 6 / zoom} fontSize={11 / zoom} style={{ fill: 'var(--c-danger)' }}>
                      文字溢出 {Math.round(metrics.overflow)}px
                    </text>
                  </g>
                );
              })()}
              {canTransformSelection &&
                HANDLES.map((h, i) => {
                  const cx = selectionBounds.x + (selectionBounds.width * (h.sx + 1)) / 2;
                  const cy = selectionBounds.y + (selectionBounds.height * (h.sy + 1)) / 2;
                  const isCorner = h.sx !== 0 && h.sy !== 0;
                  if (isCorner) {
                    return (
                      <circle
                        key={i}
                        className="canva-resize-handle"
                        data-handle={`${h.sx},${h.sy}`}
                        cx={cx}
                        cy={cy}
                        r={5.8 / zoom}
                        strokeWidth={2 / zoom}
                        filter="url(#handle-shadow)"
                        style={{ cursor: h.cursor }}
                        onPointerDown={(e) => startMove(e, selectedIds, 'resize', { sx: h.sx, sy: h.sy })}
                      />
                    );
                  }
                  const isHoriz = h.sx === 0;
                  const pillW = isHoriz
                    ? Math.max(7 / zoom, Math.min(20 / zoom, selectionBounds.width * 0.42))
                    : 5.8 / zoom;
                  const pillH = isHoriz
                    ? 5.8 / zoom
                    : Math.max(7 / zoom, Math.min(20 / zoom, selectionBounds.height * 0.42));
                  const pillR = Math.min(pillW, pillH) / 2;
                  return (
                    <rect
                      key={i}
                      className="canva-resize-handle"
                      data-handle={`${h.sx},${h.sy}`}
                      x={cx - pillW / 2}
                      y={cy - pillH / 2}
                      width={pillW}
                      height={pillH}
                      rx={pillR}
                      ry={pillR}
                      strokeWidth={1.85 / zoom}
                      filter="url(#handle-shadow)"
                      style={{ cursor: h.cursor }}
                      onPointerDown={(e) => startMove(e, selectedIds, 'resize', { sx: h.sx, sy: h.sy })}
                    />
                  );
                })}
              {/* 单选矩形时：四角内部圆角拖拽控制圆点（直接拖调统一圆角，Alt+拖调单角独立圆角） */}
              {single &&
                single.type === 'rect' &&
                !single.locked &&
                single.width * zoom >= 36 &&
                single.height * zoom >= 36 &&
                (() => {
                  const baseR = single.cornerRadius ?? 0;
                  const radii: [number, number, number, number] = single.cornerRadii ?? [baseR, baseR, baseR, baseR];
                  const maxR = Math.min(single.width, single.height) / 2;
                  const corners: { idx: number; cx: number; cy: number; ix: 1 | -1; iy: 1 | -1; title: string }[] = [
                    { idx: 0, cx: single.x, cy: single.y, ix: 1, iy: 1, title: '左上圆角' },
                    { idx: 1, cx: single.x + single.width, cy: single.y, ix: -1, iy: 1, title: '右上圆角' },
                    { idx: 2, cx: single.x + single.width, cy: single.y + single.height, ix: -1, iy: -1, title: '右下圆角' },
                    { idx: 3, cx: single.x, cy: single.y + single.height, ix: 1, iy: -1, title: '左下圆角' },
                  ];
                  return corners.map((c) => {
                    const rVal = Math.max(0, Math.min(maxR, radii[c.idx]));
                    const inset = Math.max(10 / zoom, rVal * 0.72 + 5 / zoom);
                    const hx = c.cx + c.ix * Math.min(single.width * 0.42, inset);
                    const hy = c.cy + c.iy * Math.min(single.height * 0.42, inset);
                    return (
                      <circle
                        key={`cr-${c.idx}`}
                        data-corner-handle={c.idx}
                        cx={hx}
                        cy={hy}
                        r={3.8 / zoom}
                        strokeWidth={1.4 / zoom}
                        style={{ cursor: 'pointer', fill: 'var(--c-surface)', stroke: 'var(--c-brand)' }}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                          const snapshot = storeRef.current.doc;
                          const origRadii = [...radii] as [number, number, number, number];
                          const isSingleCorner = e.altKey || Boolean(single.cornerRadii);
                          let changed = false;
                          onInteractingChange?.(true);
                          const move = (ev: PointerEvent) => {
                            const w = toWorld(ev.clientX, ev.clientY);
                            const dx = (w.x - c.cx) * c.ix;
                            const dy = (w.y - c.cy) * c.iy;
                            const nextR = round(Math.max(0, Math.min(maxR, Math.min(dx, dy))));
                            changed = true;
                            const indep = ev.altKey || isSingleCorner;
                            const ar = areaRef.current?.getBoundingClientRect();
                            setLiveHud({
                              x: ev.clientX - (ar?.left ?? 0),
                              y: ev.clientY - (ar?.top ?? 0) + 18,
                              text: `${indep ? c.title : '圆角'} R ${formatCleanNumber(nextR)} ${unit}`,
                            });
                            storeRef.current.live((docNow) =>
                              withPageNodes(
                                docNow,
                                patchTree(docNow.pages[pageIndex].nodes, new Set([single.id]), (n) => {
                                  if (n.type !== 'rect') return n;
                                  if (indep) {
                                    const nr = [...origRadii] as [number, number, number, number];
                                    nr[c.idx] = nextR;
                                    return { ...n, cornerRadii: nr, cornerRadius: nr[0] };
                                  }
                                  return { ...n, cornerRadius: nextR, cornerRadii: undefined };
                                }),
                                pageIndex,
                              ),
                            );
                          };
                          startWindowDrag({
                            onMove: move,
                            onUp: () => {
                              if (changed) storeRef.current.pushHistory(snapshot, '调整圆角');
                            },
                            onCleanup: () => {
                              setLiveHud(null);
                              onInteractingChange?.(false);
                            },
                          });
                        }}
                      />
                    );
                  });
                })()}
              {single &&
                !single.locked &&
                (() => {
                  const rx = selectionBounds.x + selectionBounds.width / 2;
                  const ry = selectionBounds.y + selectionBounds.height + 26 / zoom;
                  const cx = selectionBounds.x + selectionBounds.width / 2;
                  const cy = selectionBounds.y + selectionBounds.height / 2;
                  return (
                    <g
                      className={`canva-rotate-handle${rotateAngle !== null ? ' is-active' : ''}`}
                      data-rotate-handle="1"
                      transform={`translate(${rx} ${ry}) scale(${1 / zoom})`}
                      style={{ cursor: rotateAngle !== null ? 'grabbing' : 'grab' }}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        const snapshot = storeRef.current.doc;
                        const w0 = toWorld(e.clientX, e.clientY);
                        const startAngle = Math.atan2(w0.y - cy, w0.x - cx) * (180 / Math.PI);
                        const baseRot = single.rotation ?? 0;
                        let changed = false;
                        onInteractingChange?.(true);
                        const move = (ev: PointerEvent) => {
                          const w = toWorld(ev.clientX, ev.clientY);
                          const curAngle = Math.atan2(w.y - cy, w.x - cx) * (180 / Math.PI);
                          let nextRot = baseRot + (curAngle - startAngle);
                          if (ev.shiftKey) nextRot = Math.round(nextRot / 15) * 15;
                          nextRot = ((nextRot % 360) + 360) % 360;
                          if (nextRot > 180) nextRot -= 360;
                          const rounded = round(nextRot);
                          changed = true;
                          setRotateAngle(rounded);
                          const ar = areaRef.current?.getBoundingClientRect();
                          setLiveHud({
                            x: ev.clientX - (ar?.left ?? 0),
                            y: ev.clientY - (ar?.top ?? 0) - 34,
                            text: `旋转 ${formatCleanNumber(rounded)}°`,
                          });
                          storeRef.current.live((docNow) =>
                            withPageNodes(
                              docNow,
                              patchTree(docNow.pages[pageIndex].nodes, new Set([single.id]), (n) => ({ ...n, rotation: rounded }) as SceneNode),
                              pageIndex,
                            ),
                          );
                        };
                        startWindowDrag({
                          onMove: move,
                          onUp: () => {
                            if (changed) storeRef.current.pushHistory(snapshot, '旋转对象');
                          },
                          onCleanup: () => {
                            setRotateAngle(null);
                            setLiveHud(null);
                            onInteractingChange?.(false);
                          },
                        });
                      }}
                    >
                      <circle cx={0} cy={0} r={14.5} className="canva-rotate-bg" filter="url(#handle-shadow-px)" />
                      <g
                        className="canva-rotate-icon"
                        fill="none"
                        strokeWidth="1.95"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        pointerEvents="none"
                      >
                        <path d="M -5 -1.3 A 5.2 5.2 0 0 1 4.4 -2.8" />
                        <path d="M 4.6 -5.7 L 4.6 -2.4 L 1.4 -2.4" />
                        <path d="M 5 1.3 A 5.2 5.2 0 0 1 -4.4 2.8" />
                        <path d="M -4.6 5.7 L -4.6 2.4 L -1.4 2.4" />
                      </g>
                      {rotateAngle !== null && (
                        <text
                          x={18}
                          y={4}
                          fontSize={11.5}
                          fontWeight={600}
                          style={{ fill: 'var(--c-brand-ink)' }}
                          pointerEvents="none"
                        >
                          {Math.round(rotateAngle)}°
                        </text>
                      )}
                    </g>
                  );
                })()}
            </g>
          )}

          {/* v0.8 扩展直接操纵手柄：星形内径 / 渐变控制杆 / Smart Selection 间距与换位 */}
          {tool === 'select' && selectedNodes.length > 0 && (
            <DirectHandles store={store} pageIndex={pageIndex} selectedNodes={selectedNodes} zoom={zoom} toWorld={toWorld} />
          )}

          {/* v1.0 辅助绘图尺叠加层（对称轴 / 万花筒 / 透视灭点 / 2.5D 等距） */}
          {drawRulerOverlay && (
            <g data-draw-ruler="1" pointerEvents="none">
              {drawRulerOverlay.lines.map((ln, idx) => (
                <line
                  key={`dr-${idx}`}
                  x1={ln.x1}
                  y1={ln.y1}
                  x2={ln.x2}
                  y2={ln.y2}
                  strokeWidth={(ln.accent ? 1.5 : 0.9) / zoom}
                  strokeDasharray={ln.accent ? `${8 / zoom} ${4 / zoom}` : `${3 / zoom} ${4 / zoom}`}
                  style={{ stroke: ln.accent ? 'var(--c-brand)' : 'var(--c-teal)', opacity: ln.accent ? 0.85 : 0.45 }}
                />
              ))}
              {drawRulerOverlay.points.map((pt, idx) => (
                <g key={`dp-${idx}`}>
                  <circle cx={pt.x} cy={pt.y} r={5 / zoom} style={{ fill: 'var(--c-brand)', stroke: 'var(--c-surface)' }} strokeWidth={1.5 / zoom} />
                  <text x={pt.x + 8 / zoom} y={pt.y - 6 / zoom} fontSize={10 / zoom} fontWeight={600} style={{ fill: 'var(--c-brand-ink)' }}>
                    {pt.label}
                  </text>
                </g>
              ))}
            </g>
          )}

          {/* 自由手绘 / 形状生成器实时预览轨迹 */}
          {freehandPreview && (
            <g data-freehand-preview="1" pointerEvents="none">
              {freehandPreview.paths.map((d, i) => (
                <path
                  key={`fh-${i}`}
                  d={d}
                  fill="none"
                  stroke={freehandPreview.color}
                  strokeWidth={freehandPreview.width}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={freehandPreview.dashed ? `${6 / zoom} ${4 / zoom}` : undefined}
                  opacity={0.78}
                />
              ))}
            </g>
          )}

          {/* 三次贝塞尔路径节点与控制柄编辑层 */}
          {single && single.type === 'path' && parsedPath && (
            <g data-path-editor="1">
              {/* 双击线段插入新锚点 */}
              {parsedPath.anchors.map((a, idx) => {
                const nextIdx = (idx + 1) % parsedPath.anchors.length;
                if (!parsedPath.closed && idx === parsedPath.anchors.length - 1) return null;
                const b = parsedPath.anchors[nextIdx];
                const segD =
                  a.outHandle || b.inHandle
                    ? `M ${single.x + a.x} ${single.y + a.y} C ${single.x + (a.outHandle?.x ?? a.x)} ${single.y + (a.outHandle?.y ?? a.y)} ${single.x + (b.inHandle?.x ?? b.x)} ${single.y + (b.inHandle?.y ?? b.y)} ${single.x + b.x} ${single.y + b.y}`
                    : `M ${single.x + a.x} ${single.y + a.y} L ${single.x + b.x} ${single.y + b.y}`;
                return (
                  <path
                    key={`seg-${idx}`}
                    d={segD}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={10 / zoom}
                    style={{ cursor: 'cell' }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      const nextD = insertAnchorOnSegment(single.d, idx, 0.5);
                      storeRef.current.commit(
                        (docNow) => withPageNodes(docNow, docNow.pages[pageIndex].nodes.map((n) => (n.id === single.id && n.type === 'path' ? { ...n, d: nextD } : n)), pageIndex),
                        '插入路径锚点',
                      );
                    }}
                  />
                );
              })}

              {/* 切线控制柄连线与圆点 */}
              {parsedPath.anchors.map((a, idx) => {
                const ax = single.x + a.x;
                const ay = single.y + a.y;
                return (
                  <g key={`anchor-${idx}`}>
                    {a.inHandle && (
                      <>
                        <line
                          x1={ax}
                          y1={ay}
                          x2={single.x + a.inHandle.x}
                          y2={single.y + a.inHandle.y}
                          strokeWidth={1 / zoom}
                          style={{ stroke: 'var(--c-brand)', opacity: 0.75 }}
                          pointerEvents="none"
                        />
                        <circle
                          data-path-handle={`in-${idx}`}
                          cx={single.x + a.inHandle.x}
                          cy={single.y + a.inHandle.y}
                          r={4 / zoom}
                          strokeWidth={1.5 / zoom}
                          style={{ cursor: 'grab', fill: 'var(--c-brand-weak-2)', stroke: 'var(--c-brand)' }}
                          onPointerDown={(e) => startBezierDrag(e, idx, 'in')}
                        />
                      </>
                    )}
                    {a.outHandle && (
                      <>
                        <line
                          x1={ax}
                          y1={ay}
                          x2={single.x + a.outHandle.x}
                          y2={single.y + a.outHandle.y}
                          strokeWidth={1 / zoom}
                          style={{ stroke: 'var(--c-brand)', opacity: 0.75 }}
                          pointerEvents="none"
                        />
                        <circle
                          data-path-handle={`out-${idx}`}
                          cx={single.x + a.outHandle.x}
                          cy={single.y + a.outHandle.y}
                          r={4 / zoom}
                          strokeWidth={1.5 / zoom}
                          style={{ cursor: 'grab', fill: 'var(--c-brand-weak-2)', stroke: 'var(--c-brand)' }}
                          onPointerDown={(e) => startBezierDrag(e, idx, 'out')}
                        />
                      </>
                    )}
                    {/* 锚点本体：平滑节点为圆形，尖角节点为方形；双击切换平滑/尖角，Alt+单击删除 */}
                    {a.smooth ? (
                      <circle
                        data-path-anchor={idx}
                        cx={ax}
                        cy={ay}
                        r={4.5 / zoom}
                        strokeWidth={1.75 / zoom}
                        style={{ cursor: altDown ? 'not-allowed' : 'grab', fill: 'var(--c-surface)', stroke: 'var(--c-brand)' }}
                        onPointerDown={(e) => startBezierDrag(e, idx, 'anchor')}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          const nextD = toggleAnchorSmooth(single.d, idx);
                          storeRef.current.commit(
                            (docNow) => withPageNodes(docNow, docNow.pages[pageIndex].nodes.map((n) => (n.id === single.id && n.type === 'path' ? { ...n, d: nextD } : n)), pageIndex),
                            '切换锚点平滑/尖角',
                          );
                        }}
                      />
                    ) : (
                      <rect
                        data-path-anchor={idx}
                        x={ax - 4.5 / zoom}
                        y={ay - 4.5 / zoom}
                        width={9 / zoom}
                        height={9 / zoom}
                        strokeWidth={1.75 / zoom}
                        style={{ cursor: altDown ? 'not-allowed' : 'grab', fill: 'var(--c-surface)', stroke: 'var(--c-brand)' }}
                        onPointerDown={(e) => startBezierDrag(e, idx, 'anchor')}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          const nextD = toggleAnchorSmooth(single.d, idx);
                          storeRef.current.commit(
                            (docNow) => withPageNodes(docNow, docNow.pages[pageIndex].nodes.map((n) => (n.id === single.id && n.type === 'path' ? { ...n, d: nextD } : n)), pageIndex),
                            '切换锚点平滑/尖角',
                          );
                        }}
                      />
                    )}
                  </g>
                );
              })}
            </g>
          )}

          {/* 参考线 */}
          {prefs.showGuides &&
            [...guides, ...draftGuides].map((g) => {
              const span = Math.max(page.width, page.height) * 4;
              const x1 = g.axis === 'x' ? g.position : page.x - span;
              const x2 = g.axis === 'x' ? g.position : page.x + page.width + span;
              const y1 = g.axis === 'x' ? page.y - span : g.position;
              const y2 = g.axis === 'x' ? page.y + page.height + span : g.position;
              const isLocked = Boolean(g.locked || prefs.lockGuides);
              const isSel = g.id === selectedGuideId;
              return (
                <g key={g.id}>
                  {/* 扩大可点击热区，避免 1px 线难以点中 */}
                  {g.id !== 'draft' && (
                    <line
                      data-guide-id={g.id}
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke="transparent"
                      strokeWidth={10 / zoom}
                      style={{ cursor: isLocked ? 'default' : g.axis === 'x' ? 'ew-resize' : 'ns-resize' }}
                      onPointerDown={(e) => startGuideDrag(e, g)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setSelectedGuideId(g.id);
                        onOpenContextMenu?.({ clientX: e.clientX, clientY: e.clientY, kind: 'guide', targetId: g.id });
                      }}
                    />
                  )}
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    pointerEvents="none"
                    strokeWidth={(isSel ? 1.75 : 1) / zoom}
                    strokeDasharray={isLocked ? `${2 / zoom} ${3 / zoom}` : `${6 / zoom} ${4 / zoom}`}
                    style={{
                      stroke: g.id === 'draft' || isSel ? 'var(--c-brand)' : isLocked ? 'var(--c-warn)' : 'var(--c-teal)',
                    }}
                  />
                </g>
              );
            })}

          {/* 自定义零点拖拽十字线 */}
          {originDraft && (
            <g pointerEvents="none">
              <line x1={originDraft.x} y1={page.y - 4000} x2={originDraft.x} y2={page.y + page.height + 4000} strokeWidth={1 / zoom} strokeDasharray={`${4 / zoom} ${4 / zoom}`} style={{ stroke: 'var(--c-brand)' }} />
              <line x1={page.x - 4000} y1={originDraft.y} x2={page.x + page.width + 4000} y2={originDraft.y} strokeWidth={1 / zoom} strokeDasharray={`${4 / zoom} ${4 / zoom}`} style={{ stroke: 'var(--c-brand)' }} />
            </g>
          )}

          <CanvasGuidesOverlay
            page={page}
            zoom={zoom}
            unit={unit}
            scaleRatio={scaleRatio}
            snapGuides={snapGuides}
            measureLines={measureLines}
            penAnchors={penAnchors}
            penPreviewD={penPreviewD}
            penSnapToStart={penSnapToStart}
            cadDraft={cadDraft}
            cadModal={cadModal}
            cadEvalOpts={cadEvalOpts}
            drawOsnap={drawOsnap}
            marquee={marquee}
          />
        </g>
      </svg>

      {/* 专业标尺（主/次刻度 + 选区投影高亮 + 实时游标指示 + 自定义零点原点） */}
      {prefs.showRulers && (
        <CanvasRulers
          unit={unit}
          view={view}
          scaleRatio={scaleRatio}
          selectionBounds={selectionBounds}
          rulerXTicks={rulerX.ticks}
          rulerYTicks={rulerY.ticks}
          cursorScreen={cursorScreen}
          originOffset={originOffset}
          onStartRulerDrag={startRulerDrag}
          onStartOriginDrag={startOriginDrag}
          onResetOrigin={() => setOriginOffset({ x: 0, y: 0 })}
        />
      )}

      {/* CAD 动态数值输入浮窗（两步自由绘制或按住拖拽时实时跟随光标） */}
      {cadDraft && (() => {
        const geom = computeCadShapeGeometry({
          tool: cadDraft.tool,
          start: cadDraft.start,
          cursor: cadDraft.cursor,
          shiftKey: cadDraft.shiftKey,
          altKey: cadDraft.altKey,
          ortho: prefs.ortho,
          polar: prefs.polar,
          polarStepDeg: prefs.polarStep ?? 15,
          lockedFirst: cadDraft.lockedFirst,
          lockedSecond: cadDraft.lockedSecond,
        });
        const sx = cursorScreen ? cursorScreen.x : geom.p2.x * zoom + view.x;
        const sy = cursorScreen ? cursorScreen.y : geom.p2.y * zoom + view.y;
        return (
          <CadDrawHud
            tool={cadDraft.tool}
            unit={unit}
            screenX={sx}
            screenY={sy}
            areaW={area.w}
            areaH={area.h}
            firstValue={cadDraft.tool === 'line' ? geom.length : geom.rect.width}
            secondValue={cadDraft.tool === 'line' ? geom.angleDeg : geom.rect.height}
            firstLocked={cadDraft.lockedFirst !== null}
            secondLocked={cadDraft.lockedSecond !== null}
            activeField={cadDraft.activeField}
            typingBuf={cadDraft.typingBuf}
            ortho={prefs.ortho}
            polar={prefs.polar}
            guideKind={geom.guideKind}
          />
        );
      })()}

      {/* AutoCAD 式光标旁动态命令窗口（敲字母弹出，Space/Enter 确认） */}
      {cursorCmd.open && (
        <CadCursorCommandBox
          value={cursorCmd.text}
          screenX={cursorScreen ? cursorScreen.x : area.w / 2 - 120}
          screenY={cursorScreen ? cursorScreen.y : Math.min(180, area.h / 3)}
          areaW={area.w}
          areaH={area.h}
          onChange={(next) => setCursorCmd((prev) => ({ ...prev, text: next }))}
          onExecute={(alias) => {
            setCursorCmd({ open: false, text: '' });
            onExecuteCadAlias?.(alias);
          }}
          onClose={() => setCursorCmd({ open: false, text: '' })}
        />
      )}

      {/* CAD 模态命令动态数值输入浮窗（M 移动 / CO 复制 / RO 旋转 / SC 缩放 / DI 测距） */}
      {cadModal && (() => {
        const evaluated = evaluateCadSession(cadModal, cadEvalOpts);
        const sx = cursorScreen ? cursorScreen.x : evaluated.target.x * zoom + view.x;
        const sy = cursorScreen ? cursorScreen.y : evaluated.target.y * zoom + view.y;
        return (
          <CadCommandHud
            session={cadModal}
            evaluated={evaluated}
            unit={unit}
            scaleRatio={scaleRatio}
            ortho={prefs.ortho}
            polar={prefs.polar}
            screenX={sx}
            screenY={sy}
            areaW={area.w}
            areaH={area.h}
            originWorld={{ x: rulerOriginX, y: rulerOriginY }}
          />
        );
      })()}

      {/* 移动 / 缩放 / 旋转 / 圆角拖拽实时 HUD 胶囊 */}
      {liveHud && (
        <div className="canvas-hud-pill" data-live-hud="1" style={{ left: liveHud.x, top: liveHud.y }}>
          {liveHud.text}
        </div>
      )}

      {/* 参考线 / 原点拖拽坐标气泡 */}
      {guideTip && (
        <div className="guide-tooltip" style={{ left: guideTip.x, top: guideTip.y }}>
          {guideTip.text}
        </div>
      )}

      {/* 本地文件拖拽落位提示蒙层 */}
      {fileDragActive && (
        <div className="canvas-drop-overlay" data-file-drop-overlay="1" aria-live="polite">
          <div className="canvas-drop-box">
            <strong>松手导入文件到画布</strong>
            <span>支持 PNG / JPG / WEBP / SVG 矢量 / DXF / DWG 图纸 / .artverse.json 源文件</span>
          </div>
        </div>
      )}

      {/* 轮廓模式轻提示 */}
      {prefs.outlineMode && (
        <div className="outline-badge" data-outline-badge="1">
          轮廓线框模式 · <kbd>Ctrl+Shift+O</kbd> 退出
        </div>
      )}

      {/* Word 式透明内联文字编辑 */}
      {editingTextNode && (
        <WordTextEditor
          node={editingTextNode}
          view={view}
          area={area}
          onPatchLive={(patch) => {
            editTextDirtyRef.current = true;
            storeRef.current.live((d) =>
              withPageNodes(
                d,
                patchTree(d.pages[pageIndex].nodes, new Set([editingTextNode.id]), (n) =>
                  n.type === 'text' ? ({ ...n, ...patch } as SceneNode) : n,
                ),
                pageIndex,
              ),
            );
          }}
          onCommit={(patch) => {
            if (Object.keys(patch).length > 0) {
              editTextDirtyRef.current = true;
              storeRef.current.live((d) =>
                withPageNodes(
                  d,
                  patchTree(d.pages[pageIndex].nodes, new Set([editingTextNode.id]), (n) =>
                    n.type === 'text' ? ({ ...n, ...patch } as SceneNode) : n,
                  ),
                  pageIndex,
                ),
              );
            }
          }}
          onClose={finishTextEdit}
          onUndo={() => storeRef.current.undo()}
        />
      )}

      {/* Excel 式画布内表格交互编辑层 */}
      {editingTableNode && (
        <ExcelTableOverlay
          node={editingTableNode}
          view={view}
          area={area}
          onPatchLive={(patch) => {
            storeRef.current.live((d) =>
              withPageNodes(
                d,
                patchTree(d.pages[pageIndex].nodes, new Set([editingTableNode.id]), (n) =>
                  n.type === 'table' ? ({ ...n, ...patch } as SceneNode) : n,
                ),
                pageIndex,
              ),
            );
          }}
          onPatch={(patch, label) => {
            storeRef.current.commit(
              (d) =>
                withPageNodes(
                  d,
                  patchTree(d.pages[pageIndex].nodes, new Set([editingTableNode.id]), (n) =>
                    n.type === 'table' ? ({ ...n, ...patch } as SceneNode) : n,
                  ),
                  pageIndex,
                ),
              label ?? '编辑表格',
            );
          }}
          onClose={finishTableEdit}
        />
      )}

      {isShapeDrawTool(tool) && (
        <div className="canvas-hint">
          {cadDraft && !cadDraft.isDragMode
            ? <>自由移动定第二点，或直接键入数值 · <kbd>Tab</kbd> 切字段 · <kbd>Enter</kbd> 确认 · <kbd>Shift</kbd> 正比/极轴 · <kbd>Alt</kbd> 中心 · <kbd>Esc</kbd>/右键 取消</>
            : <>单击定起点自由拖动（支持直接输数值），或按住直接拖拽 · 右键/<kbd>Esc</kbd> 退出</>}
        </div>
      )}
      {tool !== 'select' && tool !== 'pen' && !isShapeDrawTool(tool) && (
        <div className="canvas-hint">按住自由绘制 · <kbd>Esc</kbd> 退出</div>
      )}
      {tool === 'pen' && (
        <div className="canvas-hint">点按尖角 · 按住拖拽拉出贝塞尔曲线 · Backspace 退回 · <kbd>Enter</kbd> 完成 · <kbd>C</kbd> 闭合</div>
      )}
      {spaceDown && <div className="canvas-hint">拖动画布 · 滚轮{prefs.wheelMode === 'zoom' ? '缩放' : '平移'} · 中键双击适应画板</div>}

      {zoomDock &&
        createPortal(
          <ZoomDockBar
            view={view}
            area={area}
            selectionBounds={selectionBounds}
            onZoomBy={zoomBy}
            onSetView={setView}
            onFitPage={fitPage}
          />,
          zoomDock,
        )}
    </div>
  );
}
