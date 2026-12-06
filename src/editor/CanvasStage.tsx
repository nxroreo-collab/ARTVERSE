import { createPortal } from 'react-dom';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Guide, RasterNode, Rect, SceneNode } from '../shared/design-schema.ts';
import { cloneNodeWithNewIds, newId, nodeBounds } from '../shared/design-schema.ts';
import { measureTextBlock } from '../render/svg.ts';
import { PageSvg } from '../components/SvgRenderer.tsx';
import { Icon } from '../components/ui.tsx';
import { saveRasterLayer } from '../api.ts';
import { DirectHandles } from './DirectHandles.tsx';
import { SpatialIndex } from './spatial-index.ts';
import { applyShapeBuilder } from './vector-engine.ts';
import { RopeStabilizer, type StrokeSample } from '../drawing/stroke-stabilizer.ts';
import { samplesToBrushPathNode, samplesToPencilPathNode } from '../drawing/vector-brush.ts';
import { buildRulerOverlaySegments, expandSymmetricSamples, snapPointToRuler } from '../drawing/rulers.ts';
import { SparseTileCanvas } from '../drawing/pixel-layer.ts';
import { moveNodes, patchTree, resizeNodeTo, withPageNodes } from './ops.ts';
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
  createNode: (tool: ShapeTool, world: { x: number; y: number }, rect?: Rect) => void;
  createPath: (d: string, bounds: Rect, closed?: boolean) => void;
  commitText: (id: string, text: string) => void;
  updatePath: (id: string, d: string, bounds: Rect) => void;
  addGuide: (axis: 'x' | 'y', pos: number) => void;
  moveGuideLive: (id: string, pos: number) => void;
  removeGuide: (id: string) => void;
  sampleColor: (color: string) => void;
  /** 从素材面板拖拽到画布：按落点插入 */
  insertAssetAt: (assetId: string, world: { x: number; y: number }) => void;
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
}: Props) {
  const areaRef = useRef<HTMLDivElement>(null);
  const storeRef = useRef(store);
  storeRef.current = store;

  const [spaceDown, setSpaceDown] = useState(false);
  const [altDown, setAltDown] = useState(false);
  const [panning, setPanning] = useState(false);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [drawDraft, setDrawDraft] = useState<{ tool: ShapeTool; rect: Rect } | null>(null);
  const [snapGuides, setSnapGuides] = useState<{ v: number[]; h: number[] }>({ v: [], h: [] });
  const [draftGuides, setDraftGuides] = useState<Guide[]>([]);
  const [guideTip, setGuideTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const [selectedGuideId, setSelectedGuideId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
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
  const rasterCacheRef = useRef<Map<string, SparseTileCanvas>>(new Map());

  const doc = store.doc;
  const page = doc.pages[Math.min(pageIndex, doc.pages.length - 1)] ?? doc.pages[0];
  const nodes = page?.nodes ?? [];
  const zoom = view.zoom;
  const unit = doc.canvas.unit;
  const scaleRatio = doc.canvas.scaleRatio && doc.canvas.scaleRatio > 0 ? doc.canvas.scaleRatio : 1;
  const rulerOriginX = (page?.x ?? 0) + originOffset.x;
  const rulerOriginY = (page?.y ?? 0) + originOffset.y;

  const guides = useMemo(() => (doc.guides ?? []).filter((g) => !g.pageId || g.pageId === page?.id), [doc.guides, page?.id]);

  // 节点较多时自动构建空间哈希索引加速框选/点选命中
  const spatialIndex = useMemo(() => (nodes.length >= 60 ? new SpatialIndex(nodes) : null), [nodes]);

  // 辅助绘图尺叠加参考线（对称轴 / 万花筒 / 透视灭点 / 2.5D 等距）
  const drawRulerOverlay = useMemo(() => {
    const mode = prefs.draw?.rulerMode ?? 'none';
    if (mode === 'none' || !page) return null;
    return buildRulerOverlaySegments(mode, { x: page.x, y: page.y, width: page.width, height: page.height }, prefs.draw?.radialSegments ?? 8);
  }, [prefs.draw?.rulerMode, prefs.draw?.radialSegments, page]);

  // 切换画板时复位自定义标尺原点与选中参考线
  useEffect(() => {
    setOriginOffset({ x: 0, y: 0 });
    setSelectedGuideId(null);
  }, [page?.id]);

  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const size = { w: el.clientWidth, h: el.clientHeight };
      setArea(size);
      onViewport(size);
    });
    ro.observe(el);
    const size = { w: el.clientWidth, h: el.clientHeight };
    setArea(size);
    onViewport(size);
    return () => ro.disconnect();
  }, [onViewport]);

  const toWorld = useCallback(
    (clientX: number, clientY: number) => {
      const r = areaRef.current?.getBoundingClientRect();
      return { x: (clientX - (r?.left ?? 0) - view.x) / view.zoom, y: (clientY - (r?.top ?? 0) - view.y) / view.zoom };
    },
    [view],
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

  /* ---------------- 键盘监听 ---------------- */

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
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
          setPenAnchors([]);
        }
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false);
      if (e.key === 'Alt') setAltDown(false);
    };
    const blur = () => {
      setSpaceDown(false);
      setAltDown(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, [tool, penAnchors, finishPen, selectedGuideId, actions]);

  /* ---------------- 滚轮缩放与平移 ---------------- */

  const onWheel = (e: React.WheelEvent) => {
    const r = areaRef.current?.getBoundingClientRect();
    if (!r) return;
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const nextZoom = Math.min(64, Math.max(0.02, view.zoom * Math.exp(-e.deltaY * 0.0016)));
      const wx = (mx - view.x) / view.zoom;
      const wy = (my - view.y) / view.zoom;
      setView({ x: mx - wx * nextZoom, y: my - wy * nextZoom, zoom: nextZoom });
    } else if (e.shiftKey) setView((v) => ({ ...v, x: v.x - e.deltaY }));
    else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
  };

  const startPan = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const sx = e.clientX;
    const sy = e.clientY;
    const origin = { ...view };
    setPanning(true);
    const move = (ev: PointerEvent) => setView({ x: origin.x + (ev.clientX - sx), y: origin.y + (ev.clientY - sy), zoom: origin.zoom });
    const up = () => {
      setPanning(false);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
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
      moved = true;

      if (mode === 'move') {
        if (ev.shiftKey) {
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

    const up = () => {
      setSnapGuides({ v: [], h: [] });
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (moved) storeRef.current.pushHistory(snapshot, isAltDuplicate ? '复制并移动对象' : mode === 'move' ? '移动对象' : '缩放对象');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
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

    // 钢笔工具：点击加尖角，按住拖拽拉出三次贝塞尔控制柄，靠近起点自动闭合
    if (tool === 'pen') {
      e.preventDefault();
      const px = round(world.x);
      const py = round(world.y);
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
        const w = toWorld(ev.clientX, ev.clientY);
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
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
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
          let canvasTiles = rasterCacheRef.current.get(target.rasterId);
          if (!canvasTiles) {
            canvasTiles = new SparseTileCanvas(target.pixelWidth, target.pixelHeight);
            rasterCacheRef.current.set(target.rasterId, canvasTiles);
          }
          const sx = target.pixelWidth / Math.max(1, target.width);
          const sy = target.pixelHeight / Math.max(1, target.height);
          for (const branch of branches) {
            const localSamples: StrokeSample[] = branch.map((s) => ({
              ...s,
              x: (s.x - target!.x) * sx,
              y: (s.y - target!.y) * sy,
            }));
            canvasTiles.drawStroke(localSamples, {
              color: drawCfg.strokeColor,
              size: Math.max(2, drawCfg.strokeWidth * ((sx + sy) / 2)),
              hardness: drawCfg.pixelHardness,
              opacity: drawCfg.pixelOpacity,
              eraser: tool === 'pixelEraser',
            });
          }
          const dataUrl = canvasTiles.toPngDataUrl();
          const finalNode: RasterNode = { ...target, src: dataUrl };
          storeRef.current.commit((d) => {
            const list = d.pages[pageIndex].nodes;
            const next = isNew ? [...list, finalNode] : list.map((n) => (n.id === finalNode.id ? finalNode : n));
            return withPageNodes(d, next, pageIndex);
          }, tool === 'pixelEraser' ? '像素层擦除' : '像素层涂绘');
          if (isNew) onSelect([finalNode.id]);
          // 异步无感落盘到后端文件存储，失败不影响画布实时显示
          if (dataUrl.startsWith('data:image/')) {
            void saveRasterLayer(finalNode.rasterId, dataUrl).catch(() => {});
          }
        }
      };

      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      return;
    }

    // 图形绘制工具：支持按住拖拽拉出自定义宽高（Shift 正方/正圆，Alt 从中心），单击则放置默认尺寸
    if (tool !== 'select') {
      e.preventDefault();
      const shapeTool = tool as ShapeTool;
      const sx = e.clientX;
      const sy = e.clientY;
      const startW = { x: round(world.x), y: round(world.y) };
      let dragged = false;
      let lastRect: Rect = { x: startW.x, y: startW.y, width: 0, height: 0 };

      const move = (ev: PointerEvent) => {
        if (!dragged && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
        dragged = true;
        const now = toWorld(ev.clientX, ev.clientY);
        let dx = now.x - startW.x;
        let dy = now.y - startW.y;
        if (ev.shiftKey) {
          const m = Math.max(Math.abs(dx), Math.abs(dy));
          dx = (dx < 0 ? -1 : 1) * m;
          dy = (dy < 0 ? -1 : 1) * m;
        }
        let x: number;
        let y: number;
        let w: number;
        let h: number;
        if (ev.altKey) {
          w = Math.abs(dx) * 2;
          h = Math.abs(dy) * 2;
          x = startW.x - w / 2;
          y = startW.y - h / 2;
        } else {
          x = dx < 0 ? startW.x + dx : startW.x;
          y = dy < 0 ? startW.y + dy : startW.y;
          w = Math.abs(dx);
          h = Math.abs(dy);
        }
        lastRect = { x: round(x), y: round(y), width: Math.max(1, round(w)), height: Math.max(1, round(h)) };
        setDrawDraft({ tool: shapeTool, rect: lastRect });
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        setDrawDraft(null);
        if (dragged && (lastRect.width >= 2 || lastRect.height >= 2)) {
          actions.createNode(shapeTool, startW, lastRect);
        } else {
          actions.createNode(shapeTool, startW);
        }
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      return;
    }

    // 框选
    const start = world;
    onSelect([]);
    let dragging = false;
    let last = start;
    const move = (ev: PointerEvent) => {
      const now = toWorld(ev.clientX, ev.clientY);
      last = now;
      const rect = { x: Math.min(start.x, now.x), y: Math.min(start.y, now.y), width: Math.abs(now.x - start.x), height: Math.abs(now.y - start.y) };
      if (rect.width * zoom > 3 || rect.height * zoom > 3) dragging = true;
      setMarquee(rect);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setMarquee(null);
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
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const onNodePointerDown = (e: React.PointerEvent, node: SceneNode) => {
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
      setEditing({ id: deepest.id, text: deepest.text });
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
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setGuideTip(null);
      if (ev.altKey || isInsideRuler(ev, guide.axis)) {
        actions.removeGuide(guide.id);
        setSelectedGuideId(null);
      } else if (moved) {
        storeRef.current.pushHistory(snapshot, '移动参考线');
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const startRulerDrag = (e: React.PointerEvent, axis: 'x' | 'y') => {
    if (e.button !== 0) return;
    e.preventDefault();
    const move = (ev: PointerEvent) => {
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
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDraftGuides([]);
      setGuideTip(null);
      if (isInsideRuler(ev, axis)) return;
      const w = toWorld(ev.clientX, ev.clientY);
      const pos = snapGuidePos(axis, axis === 'x' ? w.x : w.y, ev.shiftKey);
      actions.addGuide(axis, pos);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  /** 从标尺左上角拖出自定义零点（Origin） */
  const startOriginDrag = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    let dragged = false;
    const sx = e.clientX;
    const sy = e.clientY;
    const move = (ev: PointerEvent) => {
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
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setOriginDraft(null);
      setGuideTip(null);
      if (!dragged) return;
      const w = toWorld(ev.clientX, ev.clientY);
      setOriginOffset({ x: round(w.x - page.x), y: round(w.y - page.y) });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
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
  const editingNode = editing ? (nodes.find((n) => n.id === editing.id) ?? null) : null;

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

  /* ---------------- 网格参数（修复双重 zoom 乘算 Bug，精确世界坐标） ---------------- */

  const gridMajor = Math.max(1, prefs.grid);
  const gridSub = Math.max(1, prefs.gridSubdivisions || 5);
  const gridMinor = gridMajor / gridSub;
  const showMinorGrid = prefs.gridStyle === 'line' && gridSub > 1 && gridMinor * zoom >= 6;
  const showMajorGrid = prefs.showGrid && gridMajor * zoom >= 4;

  const commitText = () => {
    if (!editing) return;
    const node = nodes.find((n) => n.id === editing.id);
    if (node && node.type === 'text' && node.text !== editing.text) actions.commitText(editing.id, editing.text);
    setEditing(null);
  };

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
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (changed) storeRef.current.pushHistory(snapshot, '编辑路径节点');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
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
      onWheel={onWheel}
      style={{ cursor }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/x-artverse-asset')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDrop={(e) => {
        const assetId = e.dataTransfer.getData('application/x-artverse-asset');
        if (!assetId) return;
        e.preventDefault();
        const w = toWorld(e.clientX, e.clientY);
        actions.insertAssetAt(assetId, { x: round(w.x), y: round(w.y) });
      }}
      onPointerMove={(e) => {
        const r = areaRef.current?.getBoundingClientRect();
        if (r) {
          setCursorScreen({ x: e.clientX - r.left, y: e.clientY - r.top });
        }
        const w = toWorld(e.clientX, e.clientY);
        setHoverWorld(w);
        onCursorWorld?.({ x: round((w.x - rulerOriginX) * scaleRatio), y: round((w.y - rulerOriginY) * scaleRatio) });
        if (tool === 'pen' && penAnchors.length > 0) setPenHover(w);
      }}
      onPointerLeave={() => {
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
          onOpenContextMenu?.({ clientX: e.clientX, clientY: e.clientY, kind: 'canvas' });
        }}
      >
        <defs>
          <filter id="ab-shadow" x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="12" stdDeviation="16" floodColor="#0f1015" floodOpacity="0.16" />
          </filter>
          {/* 修复后的世界坐标主/次网格与点阵网格，严格对齐当前画板原点 */}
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
                      <line x1={pos} y1={0} x2={pos} y2={gridMajor} strokeWidth={0.75 / zoom} style={{ stroke: 'var(--c-line)', opacity: 0.65 }} />
                      <line x1={0} y1={pos} x2={gridMajor} y2={pos} strokeWidth={0.75 / zoom} style={{ stroke: 'var(--c-line)', opacity: 0.65 }} />
                    </g>
                  );
                })}
              <path
                d={`M ${gridMajor} 0 L 0 0 0 ${gridMajor}`}
                fill="none"
                strokeWidth={1 / zoom}
                style={{ stroke: 'var(--c-line-strong)' }}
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
              <circle cx={0} cy={0} r={1.25 / zoom} style={{ fill: 'var(--c-muted)' }} />
            </pattern>
          )}
        </defs>

        <g transform={`translate(${view.x} ${view.y}) scale(${zoom})`}>
          {/* 画板 */}
          {doc.canvas.showArtboard &&
            doc.pages.map((p, i) => (
              <g key={p.id}>
                <rect
                  data-artboard={i === pageIndex ? '1' : undefined}
                  x={p.x}
                  y={p.y}
                  width={p.width}
                  height={p.height}
                  fill="#fff"
                  filter="url(#ab-shadow)"
                  opacity={0.001}
                />
                {showMajorGrid && <rect data-grid-overlay="1" x={p.x} y={p.y} width={p.width} height={p.height} fill="url(#grid-pattern)" pointerEvents="none" />}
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
                  strokeWidth={(i === pageIndex ? 1.5 : 1) / zoom}
                  style={{ stroke: i === pageIndex ? 'var(--c-brand)' : 'var(--c-muted-2)' }}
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

          {/* 内容（线框模式通过 .canvas-content-layer 生效） */}
          <g className="canvas-content-layer">
            {doc.pages.map((p) => (
              <PageSvg key={p.id} page={p} doc={doc} idPrefix={`${p.id}_`} />
            ))}
          </g>

          {/* 命中层（仅当前画板） */}
          {nodes.map((node) => {
            if (node.visible === false) return null;
            const b = nodeBounds(node);
            return (
              <rect
                key={`hit-${node.id}`}
                pointerEvents={tool === 'select' ? 'all' : 'none'}
                data-node-id={node.id}
                x={b.x}
                y={b.y}
                width={Math.max(b.width, 0.5)}
                height={Math.max(b.height, 0.5)}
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
                  const size = 8 / zoom;
                  return (
                    <rect
                      key={i}
                      data-handle={`${h.sx},${h.sy}`}
                      x={cx - size / 2}
                      y={cy - size / 2}
                      width={size}
                      height={size}
                      strokeWidth={1.5 / zoom}
                      style={{ cursor: h.cursor, fill: 'var(--c-surface)', stroke: 'var(--c-brand)' }}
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
                          const move = (ev: PointerEvent) => {
                            const w = toWorld(ev.clientX, ev.clientY);
                            const dx = (w.x - c.cx) * c.ix;
                            const dy = (w.y - c.cy) * c.iy;
                            const nextR = round(Math.max(0, Math.min(maxR, Math.min(dx, dy))));
                            changed = true;
                            const indep = ev.altKey || isSingleCorner;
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
                          const up = () => {
                            window.removeEventListener('pointermove', move);
                            window.removeEventListener('pointerup', up);
                            if (changed) storeRef.current.pushHistory(snapshot, '调整圆角');
                          };
                          window.addEventListener('pointermove', move);
                          window.addEventListener('pointerup', up);
                        }}
                      />
                    );
                  });
                })()}
              {single &&
                !single.locked &&
                (() => {
                  const rx = selectionBounds.x + selectionBounds.width / 2;
                  const ry = selectionBounds.y - 22 / zoom;
                  const cx = selectionBounds.x + selectionBounds.width / 2;
                  const cy = selectionBounds.y + selectionBounds.height / 2;
                  return (
                    <g>
                      <line
                        x1={rx}
                        y1={selectionBounds.y}
                        x2={rx}
                        y2={ry}
                        strokeWidth={1.25 / zoom}
                        style={{ stroke: 'var(--c-brand)' }}
                        pointerEvents="none"
                      />
                      <circle
                        cx={rx}
                        cy={ry}
                        r={4.5 / zoom}
                        strokeWidth={1.5 / zoom}
                        style={{ cursor: 'grab', fill: 'var(--c-surface)', stroke: 'var(--c-brand)' }}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          const snapshot = storeRef.current.doc;
                          const w0 = toWorld(e.clientX, e.clientY);
                          const startAngle = Math.atan2(w0.y - cy, w0.x - cx) * (180 / Math.PI);
                          const baseRot = single.rotation ?? 0;
                          let changed = false;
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
                            storeRef.current.live((docNow) =>
                              withPageNodes(
                                docNow,
                                patchTree(docNow.pages[pageIndex].nodes, new Set([single.id]), (n) => ({ ...n, rotation: rounded }) as SceneNode),
                                pageIndex,
                              ),
                            );
                          };
                          const up = () => {
                            window.removeEventListener('pointermove', move);
                            window.removeEventListener('pointerup', up);
                            setRotateAngle(null);
                            if (changed) storeRef.current.pushHistory(snapshot, '旋转对象');
                          };
                          window.addEventListener('pointermove', move);
                          window.addEventListener('pointerup', up);
                        }}
                      />
                      {rotateAngle !== null && (
                        <text
                          x={rx + 10 / zoom}
                          y={ry + 4 / zoom}
                          fontSize={11 / zoom}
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

          {/* 吸附提示线 */}
          {snapGuides.v.map((x, i) => (
            <line key={`sv-${i}`} x1={x} y1={page.y - 1000} x2={x} y2={page.y + page.height + 1000} strokeWidth={1 / zoom} pointerEvents="none" strokeDasharray={`${4 / zoom} ${3 / zoom}`} style={{ stroke: 'var(--c-pink)' }} />
          ))}
          {snapGuides.h.map((y, i) => (
            <line key={`sh-${i}`} x1={page.x - 1000} y1={y} x2={page.x + page.width + 1000} y2={y} strokeWidth={1 / zoom} pointerEvents="none" strokeDasharray={`${4 / zoom} ${3 / zoom}`} style={{ stroke: 'var(--c-pink)' }} />
          ))}

          {/* Alt 悬停实时测距标尺 */}
          {measureLines.length > 0 && (
            <g data-measure-guides="1" pointerEvents="none">
              {measureLines.map((m, i) => {
                const mx = (m.x1 + m.x2) / 2;
                const my = (m.y1 + m.y2) / 2;
                const tick = 4 / zoom;
                const label = `${m.distance} ${unit}`;
                return (
                  <g key={i}>
                    <line x1={m.x1} y1={m.y1} x2={m.x2} y2={m.y2} strokeWidth={1.25 / zoom} style={{ stroke: 'var(--c-pink)' }} />
                    {m.axis === 'h' ? (
                      <>
                        <line x1={m.x1} y1={m.y1 - tick} x2={m.x1} y2={m.y1 + tick} strokeWidth={1.25 / zoom} style={{ stroke: 'var(--c-pink)' }} />
                        <line x1={m.x2} y1={m.y2 - tick} x2={m.x2} y2={m.y2 + tick} strokeWidth={1.25 / zoom} style={{ stroke: 'var(--c-pink)' }} />
                      </>
                    ) : (
                      <>
                        <line x1={m.x1 - tick} y1={m.y1} x2={m.x1 + tick} y2={m.y1} strokeWidth={1.25 / zoom} style={{ stroke: 'var(--c-pink)' }} />
                        <line x1={m.x2 - tick} y1={m.y2} x2={m.x2 + tick} y2={m.y2} strokeWidth={1.25 / zoom} style={{ stroke: 'var(--c-pink)' }} />
                      </>
                    )}
                    <text
                      x={mx + (m.axis === 'v' ? 6 / zoom : 0)}
                      y={my - (m.axis === 'h' ? 5 / zoom : 0)}
                      textAnchor={m.axis === 'h' ? 'middle' : 'start'}
                      fontSize={10.5 / zoom}
                      fontWeight={600}
                      style={{ fill: 'var(--c-pink)' }}
                    >
                      {label}
                    </text>
                  </g>
                );
              })}
            </g>
          )}

          {/* 钢笔贝塞尔实时草稿 */}
          {penAnchors.length > 0 && (
            <g pointerEvents="none">
              <path d={penPreviewD} fill="none" strokeWidth={2 / zoom} strokeDasharray={`${6 / zoom} ${4 / zoom}`} style={{ stroke: 'var(--c-brand)' }} />
              {penAnchors.map((a, i) => (
                <g key={i}>
                  {a.inHandle && (
                    <>
                      <line x1={a.x} y1={a.y} x2={a.inHandle.x} y2={a.inHandle.y} strokeWidth={1 / zoom} style={{ stroke: 'var(--c-brand-weak-2)' }} />
                      <circle cx={a.inHandle.x} cy={a.inHandle.y} r={3.5 / zoom} strokeWidth={1.25 / zoom} style={{ fill: 'var(--c-brand-weak-2)', stroke: 'var(--c-brand)' }} />
                    </>
                  )}
                  {a.outHandle && (
                    <>
                      <line x1={a.x} y1={a.y} x2={a.outHandle.x} y2={a.outHandle.y} strokeWidth={1 / zoom} style={{ stroke: 'var(--c-brand-weak-2)' }} />
                      <circle cx={a.outHandle.x} cy={a.outHandle.y} r={3.5 / zoom} strokeWidth={1.25 / zoom} style={{ fill: 'var(--c-brand-weak-2)', stroke: 'var(--c-brand)' }} />
                    </>
                  )}
                  <circle
                    cx={a.x}
                    cy={a.y}
                    r={(i === 0 && penSnapToStart ? 6.5 : 4) / zoom}
                    strokeWidth={1.5 / zoom}
                    style={{
                      fill: i === 0 ? 'var(--c-brand)' : 'var(--c-surface)',
                      stroke: i === 0 && penSnapToStart ? 'var(--c-ok)' : 'var(--c-brand)',
                    }}
                  />
                </g>
              ))}
            </g>
          )}

          {/* 拖拽绘制图形预览 */}
          {drawDraft && (
            <g pointerEvents="none">
              {drawDraft.tool === 'ellipse' ? (
                <ellipse
                  cx={drawDraft.rect.x + drawDraft.rect.width / 2}
                  cy={drawDraft.rect.y + drawDraft.rect.height / 2}
                  rx={drawDraft.rect.width / 2}
                  ry={drawDraft.rect.height / 2}
                  strokeWidth={1.5 / zoom}
                  strokeDasharray={`${4 / zoom} ${3 / zoom}`}
                  style={{ fill: 'var(--c-brand-weak)', stroke: 'var(--c-brand)' }}
                />
              ) : drawDraft.tool === 'line' ? (
                <line
                  x1={drawDraft.rect.x}
                  y1={drawDraft.rect.y}
                  x2={drawDraft.rect.x + drawDraft.rect.width}
                  y2={drawDraft.rect.y + drawDraft.rect.height}
                  strokeWidth={2 / zoom}
                  style={{ stroke: 'var(--c-brand)' }}
                />
              ) : (
                <rect
                  x={drawDraft.rect.x}
                  y={drawDraft.rect.y}
                  width={drawDraft.rect.width}
                  height={drawDraft.rect.height}
                  strokeWidth={1.5 / zoom}
                  strokeDasharray={`${4 / zoom} ${3 / zoom}`}
                  style={{ fill: 'var(--c-brand-weak)', stroke: 'var(--c-brand)' }}
                />
              )}
              <text
                x={drawDraft.rect.x + drawDraft.rect.width + 6 / zoom}
                y={drawDraft.rect.y + drawDraft.rect.height + 12 / zoom}
                fontSize={11 / zoom}
                fontWeight={600}
                style={{ fill: 'var(--c-brand-ink)' }}
              >
                {drawDraft.rect.width} × {drawDraft.rect.height} {unit}
              </text>
            </g>
          )}

          {/* 框选 */}
          {marquee && (
            <rect
              x={marquee.x}
              y={marquee.y}
              width={marquee.width}
              height={marquee.height}
              strokeWidth={1 / zoom}
              strokeDasharray={`${4 / zoom} ${3 / zoom}`}
              pointerEvents="none"
              style={{ fill: 'var(--c-brand-weak)', stroke: 'var(--c-brand)' }}
            />
          )}
        </g>
      </svg>

      {/* 专业标尺（主/次刻度 + 选区投影高亮 + 实时游标指示 + 自定义零点原点） */}
      {prefs.showRulers && (
        <>
          <div className="ruler ruler-h" data-ruler="h" onPointerDown={(e) => startRulerDrag(e, 'y')}>
            {selectionBounds && (
              <div
                className="ruler-sel-h"
                style={{
                  left: selectionBounds.x * zoom + view.x,
                  width: Math.max(2, selectionBounds.width * zoom),
                }}
              />
            )}
            {rulerX.ticks.map((tk, idx) => (
              <div
                key={`rx-${idx}-${tk.value}`}
                className={`ruler-tick${tk.major ? ' major' : ' minor'}`}
                style={{ left: tk.world * zoom + view.x }}
              >
                {tk.major && <span>{round(tk.value * scaleRatio)}</span>}
              </div>
            ))}
            {cursorScreen && <div className="ruler-cursor-h" style={{ left: cursorScreen.x }} />}
          </div>
          <div className="ruler ruler-v" data-ruler="v" onPointerDown={(e) => startRulerDrag(e, 'x')}>
            {selectionBounds && (
              <div
                className="ruler-sel-v"
                style={{
                  top: selectionBounds.y * zoom + view.y,
                  height: Math.max(2, selectionBounds.height * zoom),
                }}
              />
            )}
            {rulerY.ticks.map((tk, idx) => (
              <div
                key={`ry-${idx}-${tk.value}`}
                className={`ruler-tick${tk.major ? ' major' : ' minor'}`}
                style={{ top: tk.world * zoom + view.y }}
              >
                {tk.major && <span>{round(tk.value * scaleRatio)}</span>}
              </div>
            ))}
            {cursorScreen && <div className="ruler-cursor-v" style={{ top: cursorScreen.y }} />}
          </div>
          <div
            className={`ruler-corner${originOffset.x !== 0 || originOffset.y !== 0 ? ' custom-origin' : ''}`}
            data-ruler-origin="1"
            title="拖拽可重设标尺零点 (0,0)，双击复位到画板左上角"
            onPointerDown={startOriginDrag}
            onDoubleClick={() => setOriginOffset({ x: 0, y: 0 })}
          >
            {unit}
          </div>
        </>
      )}

      {/* 参考线 / 原点拖拽坐标气泡 */}
      {guideTip && (
        <div className="guide-tooltip" style={{ left: guideTip.x, top: guideTip.y }}>
          {guideTip.text}
        </div>
      )}

      {/* 轮廓模式轻提示 */}
      {prefs.outlineMode && (
        <div className="outline-badge" data-outline-badge="1">
          轮廓线框模式 · <kbd>Ctrl+Shift+O</kbd> 退出
        </div>
      )}

      {/* 内联文字编辑 */}
      {editing && editingNode && editingNode.type === 'text' && (
        <textarea
          className="text-editor"
          autoFocus
          value={editing.text}
          onChange={(e) => setEditing({ ...editing, text: e.target.value })}
          onBlur={commitText}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') {
              e.preventDefault();
              setEditing(null);
            }
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              commitText();
            }
          }}
          style={{
            left: editingNode.x * zoom + view.x,
            top: editingNode.y * zoom + view.y,
            width: Math.max(40, editingNode.width * zoom),
            height: Math.max(24, editingNode.height * zoom),
            fontSize: editingNode.fontSize * zoom,
            lineHeight: editingNode.lineHeight,
            fontWeight: editingNode.fontWeight,
            color: editingNode.color,
            fontFamily: editingNode.fontFamily,
            textAlign: editingNode.align,
          }}
        />
      )}

      {tool !== 'select' && tool !== 'pen' && (
        <div className="canvas-hint">拖拽拉出尺寸或单击放置 · Shift 正比 · Alt 中心绘制 · <kbd>Esc</kbd> 退出</div>
      )}
      {tool === 'pen' && (
        <div className="canvas-hint">点按尖角 · 按住拖拽拉出贝塞尔曲线 · Backspace 退回 · <kbd>Enter</kbd> 完成 · <kbd>C</kbd> 闭合</div>
      )}
      {spaceDown && <div className="canvas-hint">拖动画布 · 滚轮平移 · <kbd>Ctrl</kbd>+滚轮缩放</div>}

      {zoomDock &&
        createPortal(
          <div className="zoom-bar">
            <button className="btn btn-ghost btn-icon" title="缩小" onClick={() => zoomBy(1 / 1.25)}>
              <Icon name="zoom-out" size={15} />
            </button>
            <button
              className="btn btn-ghost zoom-value"
              title="回到 100%"
              onClick={() => {
                const cx = area.w / 2;
                const cy = area.h / 2;
                setView({ x: cx - ((cx - view.x) / zoom) * 1, y: cy - ((cy - view.y) / zoom) * 1, zoom: 1 });
              }}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button className="btn btn-ghost btn-icon" title="放大" onClick={() => zoomBy(1.25)}>
              <Icon name="zoom-in" size={15} />
            </button>
            <div className="zoom-sep" />
            {[0.25, 0.5, 1, 2, 4].map((z) => (
              <button
                key={z}
                className="btn btn-ghost btn-icon zoom-step"
                title={`缩放到 ${Math.round(z * 100)}%`}
                onClick={() => {
                  const cx = area.w / 2;
                  const cy = area.h / 2;
                  setView({ x: cx - ((cx - view.x) / zoom) * z, y: cy - ((cy - view.y) / zoom) * z, zoom: z });
                }}
              >
                {Math.round(z * 100)}
              </button>
            ))}
            <div className="zoom-sep" />
            <button className="btn btn-ghost btn-icon" title="适应画板 (Ctrl+0)" onClick={fitPage}>
              <Icon name="fit" size={15} />
            </button>
            <button
              className="btn btn-ghost btn-icon"
              title="缩放到选中"
              disabled={!selectionBounds}
              onClick={() => {
                if (!selectionBounds) return;
                const pad = 120;
                const z = Math.max(0.02, Math.min((area.w - pad) / Math.max(1, selectionBounds.width), (area.h - pad) / Math.max(1, selectionBounds.height)));
                setView({
                  x: (area.w - selectionBounds.width * z) / 2 - selectionBounds.x * z,
                  y: (area.h - selectionBounds.height * z) / 2 - selectionBounds.y * z,
                  zoom: z,
                });
              }}
            >
              <Icon name="search" size={15} />
            </button>
          </div>,
          zoomDock,
        )}
    </div>
  );
}
