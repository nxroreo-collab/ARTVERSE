import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Guide, Rect, SceneNode } from '../shared/design-schema.ts';
import { nodeBounds } from '../shared/design-schema.ts';
import { measureTextBlock } from '../render/svg.ts';
import { PageSvg } from '../components/SvgRenderer.tsx';
import { Icon } from '../components/ui.tsx';
import { moveNodes, resizeNodeTo, withPageNodes } from './ops.ts';
import { pathPoints, pointsToPath, updatePathPoint } from './path.ts';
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

const round = (v: number) => Math.round(v * 100) / 100;

export interface StageActions {
  createNode: (tool: ShapeTool, world: { x: number; y: number }) => void;
  createPath: (d: string, bounds: Rect) => void;
  commitText: (id: string, text: string) => void;
  updatePath: (id: string, d: string, bounds: Rect) => void;
  addGuide: (axis: 'x' | 'y', pos: number) => void;
  moveGuide: (id: string, pos: number) => void;
  removeGuide: (id: string) => void;
  sampleColor: (color: string) => void;
  /** 从素材面板拖拽到画布：按落点插入 */
  insertAssetAt: (assetId: string, world: { x: number; y: number }) => void;
}

interface Props {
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

export function CanvasStage({ store, pageIndex, selectedIds, onSelect, tool, onSelectTool, view, setView, onViewport, prefs, actions }: Props) {
  const areaRef = useRef<HTMLDivElement>(null);
  const storeRef = useRef(store);
  storeRef.current = store;

  const [spaceDown, setSpaceDown] = useState(false);
  const [panning, setPanning] = useState(false);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [snapGuides, setSnapGuides] = useState<{ v: number[]; h: number[] }>({ v: [], h: [] });
  const [draftGuides, setDraftGuides] = useState<Guide[]>([]);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [area, setArea] = useState({ w: 900, h: 640 });
  const [penPoints, setPenPoints] = useState<{ x: number; y: number }[]>([]);
  const [penHover, setPenHover] = useState<{ x: number; y: number } | null>(null);

  const doc = store.doc;
  const page = doc.pages[Math.min(pageIndex, doc.pages.length - 1)] ?? doc.pages[0];
  const nodes = page?.nodes ?? [];
  const zoom = view.zoom;
  const guides = useMemo(() => (doc.guides ?? []).filter((g) => !g.pageId || g.pageId === page?.id), [doc.guides, page?.id]);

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

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (e.code === 'Space') {
        e.preventDefault();
        setSpaceDown(true);
      }
      if (tool === 'pen' && penPoints.length > 0) {
        if (e.key === 'Enter') {
          e.preventDefault();
          finishPen(false);
        } else if (e.key.toLowerCase() === 'c') {
          e.preventDefault();
          finishPen(true);
        } else if (e.key === 'Escape') {
          setPenPoints([]);
        }
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  });

  const toWorld = useCallback(
    (clientX: number, clientY: number) => {
      const r = areaRef.current?.getBoundingClientRect();
      return { x: (clientX - (r?.left ?? 0) - view.x) / view.zoom, y: (clientY - (r?.top ?? 0) - view.y) / view.zoom };
    },
    [view],
  );

  const onWheel = (e: React.WheelEvent) => {
    const r = areaRef.current?.getBoundingClientRect();
    if (!r) return;
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    if (e.ctrlKey || e.metaKey) {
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

  /* ---------------- 吸附 ---------------- */

  const computeSnap = (moving: Rect, targets: Rect[], guideLines: { v: number[]; h: number[] }, frame: Rect, threshold: number) => {
    const mv = [moving.x, moving.x + moving.width / 2, moving.x + moving.width];
    const mh = [moving.y, moving.y + moving.height / 2, moving.y + moving.height];
    const candV = [frame.x, frame.x + frame.width / 2, frame.x + frame.width, ...guideLines.v];
    const candH = [frame.y, frame.y + frame.height / 2, frame.y + frame.height, ...guideLines.h];
    for (const t of targets) {
      candV.push(t.x, t.x + t.width / 2, t.x + t.width);
      candH.push(t.y, t.y + t.height / 2, t.y + t.height);
    }
    let bv: { d: number; line: number } | null = null;
    for (const m of mv) for (const c of candV) {
      const d = c - m;
      if (Math.abs(d) <= threshold && (!bv || Math.abs(d) < Math.abs(bv.d))) bv = { d, line: c };
    }
    let bh: { d: number; line: number } | null = null;
    for (const m of mh) for (const c of candH) {
      const d = c - m;
      if (Math.abs(d) <= threshold && (!bh || Math.abs(d) < Math.abs(bh.d))) bh = { d, line: c };
    }
    return { dx: bv?.d ?? 0, dy: bh?.d ?? 0, gv: bv ? [bv.line] : [], gh: bh ? [bh.line] : [] };
  };

  /* ---------------- 移动 / 缩放 ---------------- */

  /** 等距吸附：与左右（或上下）相邻对象间距相等时吸附，并返回提示线坐标 */
  const equalSpacingSnap = (moving: Rect, others: Rect[], axis: 'h' | 'v', tol: number): { dx: number; dy: number; lines: number[] } | null => {
    if (axis === 'h') {
      const left = others.filter((r) => r.x + r.width <= moving.x + 0.01).sort((a, b) => b.x + b.width - (a.x + a.width))[0];
      const right = others.filter((r) => r.x >= moving.x + moving.width - 0.01).sort((a, b) => a.x - b.x)[0];
      if (!left || !right) return null;
      const targetX = (left.x + left.width + right.x - moving.width) / 2;
      const dx = targetX - moving.x;
      if (Math.abs(dx) > tol) return null;
      return { dx, dy: 0, lines: [left.x + left.width, targetX + moving.width, right.x] };
    }
    const top = others.filter((r) => r.y + r.height <= moving.y + 0.01).sort((a, b) => b.y + b.height - (a.y + a.height))[0];
    const bottom = others.filter((r) => r.y >= moving.y + moving.height - 0.01).sort((a, b) => a.y - b.y)[0];
    if (!top || !bottom) return null;
    const targetY = (top.y + top.height + bottom.y - moving.height) / 2;
    const dy = targetY - moving.y;
    if (Math.abs(dy) > tol) return null;
    return { dx: 0, dy, lines: [top.y + top.height, targetY + moving.height, bottom.y] };
  };

  const startMove = (e: React.PointerEvent, ids: string[], mode: 'move' | 'resize', dir?: { sx: -1 | 0 | 1; sy: -1 | 0 | 1 }) => {
    if (ids.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const snapshot = storeRef.current.doc;
    const startX = e.clientX;
    const startY = e.clientY;
    const snapshotNodes = snapshot.pages[pageIndex]?.nodes ?? [];
    const startRects = ids
      .map((id) => {
        const found = snapshotNodes.find((n) => n.id === id);
        return found ? { id, rect: nodeBounds(found) } : null;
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

    const others = topLevelRects(snapshotNodes)
      .filter((r) => !ids.includes(r.node.id))
      .map((r) => r.rect);
    const guideLines = {
      v: (snapshot.guides ?? []).filter((g) => g.axis === 'x').map((g) => g.position),
      h: (snapshot.guides ?? []).filter((g) => g.axis === 'y').map((g) => g.position),
    };
    const frame: Rect = { x: page.x, y: page.y, width: page.width, height: page.height };
    const threshold = 8 / zoom;
    let moved = false;
    // Shift 按住时等比缩放；对象自身开了「网格锁定」则强制按网格步长移动
    const aspectLock = e.shiftKey || prefs.aspectLock;
    const forceGrid = ids.some((id) => snapshotNodes.find((n) => n.id === id)?.gridLock === true);
    const gridStep = prefs.grid > 0 ? prefs.grid : 1;

    const move = (ev: PointerEvent) => {
      const rawDx = (ev.clientX - startX) / zoom;
      const rawDy = (ev.clientY - startY) / zoom;
      if (!moved && Math.abs(rawDx) * zoom < 2 && Math.abs(rawDy) * zoom < 2) return;
      moved = true;

      if (mode === 'move') {
        let dx = rawDx;
        let dy = rawDy;
        let gv: number[] = [];
        let gh: number[] = [];
        if (prefs.snap) {
          const s = computeSnap({ x: union.x + rawDx, y: union.y + rawDy, width: union.width, height: union.height }, others, guideLines, frame, threshold);
          dx += s.dx;
          dy += s.dy;
          gv = s.gv;
          gh = s.gh;
          // 未吸附到边缘时，尝试「与相邻对象等距」吸附
          if (s.gv.length === 0) {
            const eq = equalSpacingSnap({ x: union.x + dx, y: union.y, width: union.width, height: union.height }, others, 'h', threshold * 2);
            if (eq) {
              dx = eq.dx;
              gv = eq.lines;
            }
          }
          if (s.gh.length === 0) {
            const eq = equalSpacingSnap({ x: union.x, y: union.y + dy, width: union.width, height: union.height }, others, 'v', threshold * 2);
            if (eq) {
              dy = eq.dy;
              gh = eq.lines;
            }
          }
        }
        if (prefs.snapGrid || forceGrid) {
          const step = gridStep;
          dx = Math.round((union.x + dx) / step) * step - union.x;
          dy = Math.round((union.y + dy) / step) * step - union.y;
        }
        setSnapGuides({ v: gv, h: gh });
        storeRef.current.live((d) => withPageNodes(d, moveNodes(snapshotNodes, ids, round(dx), round(dy)), pageIndex));
      } else if (dir) {
        let x = union.x;
        let y = union.y;
        let w = union.width;
        let h = union.height;
        if (dir.sx === 1) w = Math.max(1, union.width + rawDx);
        if (dir.sx === -1) {
          const nw = Math.max(1, union.width - rawDx);
          x = union.x + (union.width - nw);
          w = nw;
        }
        if (dir.sy === 1) h = Math.max(1, union.height + rawDy);
        if (dir.sy === -1) {
          const nh = Math.max(1, union.height - rawDy);
          y = union.y + (union.height - nh);
          h = nh;
        }
        // Shift：四角拖拽保持宽高比
        if (aspectLock && dir.sx !== 0 && dir.sy !== 0 && union.width > 0 && union.height > 0) {
          const ratio = union.width / union.height;
          if (w / h > ratio) {
            const nh = Math.max(1, w / ratio);
            if (dir.sy === -1) y = union.y + (union.height - nh);
            h = nh;
          } else {
            const nw = Math.max(1, h * ratio);
            if (dir.sx === -1) x = union.x + (union.width - nw);
            w = nw;
          }
        }
        const sxr = union.width === 0 ? 1 : w / union.width;
        const syr = union.height === 0 ? 1 : h / union.height;
        let next = snapshotNodes;
        if (ids.length === 1) next = resizeNodeTo(snapshotNodes, ids[0], { x: round(x), y: round(y), width: round(w), height: round(h) });
        else {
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
      if (moved) storeRef.current.pushHistory(snapshot);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  /* ---------------- 背景 ---------------- */

  const finishPen = (close: boolean) => {
    if (penPoints.length < 2) {
      setPenPoints([]);
      return;
    }
    const pts = close ? penPoints : penPoints;
    const b = pts.reduce<Rect>(
      (acc, p) => {
        const minX = Math.min(acc.x, p.x);
        const minY = Math.min(acc.y, p.y);
        return { x: minX, y: minY, width: Math.max(acc.x + acc.width, p.x) - minX, height: Math.max(acc.y + acc.height, p.y) - minY };
      },
      { x: pts[0].x, y: pts[0].y, width: 0, height: 0 },
    );
    actions.createPath(pointsToPath(pts, close), { x: round(b.x), y: round(b.y), width: Math.max(1, round(b.width)), height: Math.max(1, round(b.height)) });
    setPenPoints([]);
    onSelectTool('select');
  };

  const onBackgroundPointerDown = (e: React.PointerEvent) => {
    if (spaceDown || e.button === 1) return startPan(e);
    if (e.button !== 0) return;

    const world = toWorld(e.clientX, e.clientY);

    if (tool === 'pen') {
      setPenPoints((p) => [...p, { x: round(world.x), y: round(world.y) }]);
      return;
    }
    if (tool === 'eyedropper') {
      const hit = hitDeepest(nodes, world.x, world.y, true);
      const color = hit ? colorOf(hit) : null;
      if (color) actions.sampleColor(color);
      onSelectTool('select');
      return;
    }
    if (tool !== 'select') {
      actions.createNode(tool as ShapeTool, { x: round(world.x), y: round(world.y) });
      return;
    }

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
      const hit = topLevelRects(storeRef.current.doc.pages[pageIndex]?.nodes ?? [])
        .filter(({ node, rect: b }) => node.locked !== true && b.x < rect.x + rect.width && b.x + b.width > rect.x && b.y < rect.y + rect.height && b.y + b.height > rect.y)
        .map(({ node }) => node.id);
      onSelect(hit);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const onNodePointerDown = (e: React.PointerEvent, node: SceneNode) => {
    e.stopPropagation();
    if (spaceDown) return startPan(e);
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

  /* ---------------- 参考线 ---------------- */

  const startGuideDrag = (e: React.PointerEvent, guide: Guide) => {
    e.preventDefault();
    e.stopPropagation();
    if (guide.locked) return;
    const move = (ev: PointerEvent) => {
      const w = toWorld(ev.clientX, ev.clientY);
      actions.moveGuide(guide.id, round(guide.axis === 'x' ? w.x : w.y));
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (ev.altKey) actions.removeGuide(guide.id);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const startRulerDrag = (e: React.PointerEvent, axis: 'x' | 'y') => {
    e.preventDefault();
    const move = (ev: PointerEvent) => {
      const w = toWorld(ev.clientX, ev.clientY);
      setDraftGuides([{ id: 'draft', axis, position: round(axis === 'x' ? w.x : w.y) }]);
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDraftGuides([]);
      const w = toWorld(ev.clientX, ev.clientY);
      actions.addGuide(axis, round(axis === 'x' ? w.x : w.y));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  /* ---------------- 选区 ---------------- */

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

  const single = selectedIds.length === 1 ? (nodes.find((n) => n.id === selectedIds[0]) ?? null) : null;
  const editingNode = editing ? (nodes.find((n) => n.id === editing.id) ?? null) : null;
  // 锚点覆盖层只对「少量点」的路径显示；转曲文字、复杂图标动辄上千点，
  // 全画出来会糊满画布（每个圆半径 8+ 单位），反而看不出内容。
  const MAX_ANCHOR_POINTS = 300;
  const rawAnchorPoints = single && single.type === 'path' ? pathPoints(single.d) : [];
  const anchorPoints = tool === 'select' && rawAnchorPoints.length <= MAX_ANCHOR_POINTS ? rawAnchorPoints : [];

  /* ---------------- 标尺 ---------------- */

  const ruler = useMemo(() => {
    const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000, 2000, 5000];
    const step = steps.find((c) => c * zoom >= 64) ?? 5000;
    const startX = -view.x / zoom;
    const startY = -view.y / zoom;
    const xs: number[] = [];
    const ys: number[] = [];
    for (let x = Math.floor(startX / step) * step; x < startX + area.w / zoom; x += step) xs.push(Math.round(x * 100) / 100);
    for (let y = Math.floor(startY / step) * step; y < startY + area.h / zoom; y += step) ys.push(Math.round(y * 100) / 100);
    return { xs, ys };
  }, [zoom, view.x, view.y, area.w, area.h]);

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

  const cursor = panning ? 'grabbing' : spaceDown ? 'grab' : tool === 'select' ? 'default' : tool === 'pen' || tool === 'eyedropper' ? 'crosshair' : 'copy';

  return (
    <div
      className={`canvas-area ${prefs.canvasDark ? 'canvas-dark' : ''}`}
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
        if (tool === 'pen' && penPoints.length > 0) setPenHover(toWorld(e.clientX, e.clientY));
      }}
    >
      <svg width="100%" height="100%" style={{ display: 'block', position: 'absolute', inset: 0 }} onPointerDown={onBackgroundPointerDown} onContextMenu={(e) => e.preventDefault()}>
        <defs>
          <filter id="ab-shadow" x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="12" stdDeviation="16" floodColor="#0f1015" floodOpacity="0.16" />
          </filter>
          {prefs.grid > 0 && (
            <pattern id="grid-pattern" width={prefs.grid * zoom} height={prefs.grid * zoom} patternUnits="userSpaceOnUse">
              <path d={`M ${prefs.grid * zoom} 0 L 0 0 0 ${prefs.grid * zoom}`} fill="none" strokeWidth="1" style={{ stroke: 'var(--c-line-strong)' }} />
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
                {prefs.showGrid && prefs.grid * zoom > 5 && <rect x={p.x} y={p.y} width={p.width} height={p.height} fill="url(#grid-pattern)" pointerEvents="none" />}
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

          {/* 内容 */}
          {doc.pages.map((p) => (
            <PageSvg key={p.id} page={p} doc={doc} idPrefix={`${p.id}_`} />
          ))}

          {/* 命中层（仅当前画板） */}
          {nodes.map((node) => {
            if (node.visible === false) return null;
            const b = nodeBounds(node);
            return (
              <rect
                key={`hit-${node.id}`}
                data-node-id={node.id}
                x={b.x}
                y={b.y}
                width={Math.max(b.width, 0.5)}
                height={Math.max(b.height, 0.5)}
                fill="transparent"
                style={{ cursor: node.locked ? 'not-allowed' : tool === 'select' ? 'move' : 'crosshair' }}
                onPointerDown={(e) => onNodePointerDown(e, node)}
                onDoubleClick={(e) => onNodeDoubleClick(e as unknown as React.PointerEvent, node)}
              />
            );
          })}

          {/* 多选描边 */}
          {selectedIds.length > 1 &&
            selectedIds.map((id) => {
              const node = nodes.find((n) => n.id === id);
              if (!node) return null;
              const b = nodeBounds(node);
              return <rect key={`o-${id}`} x={b.x} y={b.y} width={b.width} height={b.height} fill="none" strokeWidth={1 / zoom} strokeDasharray={`${3 / zoom} ${3 / zoom}`} style={{ stroke: 'var(--c-brand)' }} pointerEvents="none" />;
            })}

          {/* 选区 + 控制点 */}
          {selectionBounds && (
            <g>
              <rect x={selectionBounds.x} y={selectionBounds.y} width={selectionBounds.width} height={selectionBounds.height} fill="none" strokeWidth={1.5 / zoom} style={{ stroke: 'var(--c-brand)' }} pointerEvents="none" />
              {/* 文字溢出提示：内容高度超过文本框时用红色虚线标出真实占用范围 */}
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
              {single &&
                !single.locked &&
                HANDLES.map((h, i) => {
                  const cx = selectionBounds.x + (selectionBounds.width * (h.sx + 1)) / 2;
                  const cy = selectionBounds.y + (selectionBounds.height * (h.sy + 1)) / 2;
                  const size = 8 / zoom;
                  return (
                    <rect
                      key={i}
                      x={cx - size / 2}
                      y={cy - size / 2}
                      width={size}
                      height={size}
                      strokeWidth={1.5 / zoom}
                      style={{ cursor: h.cursor, fill: 'var(--c-surface)', stroke: 'var(--c-brand)' }}
                      onPointerDown={(e) => startMove(e, [single.id], 'resize', { sx: h.sx, sy: h.sy })}
                    />
                  );
                })}
            </g>
          )}

          {/* 路径节点编辑 */}
          {single &&
            single.type === 'path' &&
            anchorPoints.map((p, i) => (
              <circle
                key={i}
                cx={single.x + p.x}
                cy={single.y + p.y}
                r={5 / zoom}
                strokeWidth={2 / zoom}
                style={{
                  cursor: 'grab',
                  fill: p.role === 'anchor' ? 'var(--c-surface)' : 'var(--c-brand-weak-2)',
                  stroke: 'var(--c-brand)',
                }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  const snapshot = storeRef.current.doc;
                  const move = (ev: PointerEvent) => {
                    const w = toWorld(ev.clientX, ev.clientY);
                    const d = updatePathPoint(single.d, p.cmdIndex, p.pointIndex, round(w.x - single.x), round(w.y - single.y));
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
                    storeRef.current.pushHistory(snapshot);
                  };
                  window.addEventListener('pointermove', move);
                  window.addEventListener('pointerup', up);
                }}
              />
            ))}

          {/* 参考线 */}
          {prefs.showGuides &&
            [...guides, ...draftGuides].map((g) => {
              const span = Math.max(page.width, page.height) * 3;
              const x1 = g.axis === 'x' ? g.position : page.x - span;
              const x2 = g.axis === 'x' ? g.position : page.x + page.width + span;
              const y1 = g.axis === 'x' ? page.y - span : g.position;
              const y2 = g.axis === 'x' ? page.y + page.height + span : g.position;
              return (
                <line
                  key={g.id}
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  strokeWidth={1 / zoom}
                  strokeDasharray={`${5 / zoom} ${4 / zoom}`}
                  style={{ cursor: g.axis === 'x' ? 'ew-resize' : 'ns-resize', stroke: g.id === 'draft' ? 'var(--c-brand)' : 'var(--c-teal)' }}
                  onPointerDown={(e) => g.id !== 'draft' && startGuideDrag(e, g)}
                />
              );
            })}

          {/* 吸附提示线 */}
          {snapGuides.v.map((x, i) => (
            <line key={`sv-${i}`} x1={x} y1={page.y - 1000} x2={x} y2={page.y + page.height + 1000} strokeWidth={1 / zoom} pointerEvents="none" strokeDasharray={`${4 / zoom} ${3 / zoom}`} style={{ stroke: 'var(--c-pink)' }} />
          ))}
          {snapGuides.h.map((y, i) => (
            <line key={`sh-${i}`} x1={page.x - 1000} y1={y} x2={page.x + page.width + 1000} y2={y} strokeWidth={1 / zoom} pointerEvents="none" strokeDasharray={`${4 / zoom} ${3 / zoom}`} style={{ stroke: 'var(--c-pink)' }} />
          ))}

          {/* 钢笔草稿 */}
          {penPoints.length > 0 && (
            <g pointerEvents="none">
              <polyline points={penPoints.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" strokeWidth={2 / zoom} strokeDasharray={`${6 / zoom} ${4 / zoom}`} style={{ stroke: 'var(--c-brand)' }} />
              {penHover && <line x1={penPoints[penPoints.length - 1].x} y1={penPoints[penPoints.length - 1].y} x2={penHover.x} y2={penHover.y} strokeWidth={1 / zoom} style={{ stroke: 'var(--c-brand-weak-2)' }} />}
              {penPoints.map((p, i) => (
                <circle key={i} cx={p.x} cy={p.y} r={4 / zoom} strokeWidth={1.5 / zoom} style={{ fill: i === 0 ? 'var(--c-brand)' : 'var(--c-surface)', stroke: 'var(--c-brand)' }} />
              ))}
            </g>
          )}

          {/* 框选 */}
          {marquee && (
            <rect x={marquee.x} y={marquee.y} width={marquee.width} height={marquee.height} strokeWidth={1 / zoom} strokeDasharray={`${4 / zoom} ${3 / zoom}`} pointerEvents="none" style={{ fill: 'var(--c-brand-weak)', stroke: 'var(--c-brand)' }} />
          )}
        </g>
      </svg>

      {/* 标尺（可从标尺拖出参考线） */}
      {prefs.showRulers && (
        <>
          <div className="ruler ruler-h" onPointerDown={(e) => startRulerDrag(e, 'y')}>
            {ruler.xs.map((x) => (
              <div key={x} className="ruler-tick" style={{ left: x * zoom + view.x }}>
                <span>{x}</span>
              </div>
            ))}
          </div>
          <div className="ruler ruler-v" onPointerDown={(e) => startRulerDrag(e, 'x')}>
            {ruler.ys.map((y) => (
              <div key={y} className="ruler-tick" style={{ top: y * zoom + view.y }}>
                <span>{y}</span>
              </div>
            ))}
          </div>
          <div className="ruler-corner" />
        </>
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

      {tool !== 'select' && tool !== 'pen' && <div className="canvas-hint">在画布上点击放置元素 · <kbd>Esc</kbd> 退出</div>}
      {tool === 'pen' && <div className="canvas-hint">点按添加节点 · <kbd>Enter</kbd> 完成 · <kbd>C</kbd> 闭合 · <kbd>Esc</kbd> 取消</div>}
      {spaceDown && <div className="canvas-hint">拖动画布 · 滚轮平移 · <kbd>Ctrl</kbd>+滚轮缩放</div>}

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
        <button
          className="btn btn-ghost btn-icon"
          title="适应画板 (Ctrl+0)"
          onClick={() => {
            const z = Math.max(0.02, Math.min((area.w - 96) / page.width, (area.h - 96) / page.height));
            setView({ x: (area.w - page.width * z) / 2 - page.x * z, y: (area.h - page.height * z) / 2 - page.y * z, zoom: z });
          }}
        >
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
            setView({ x: (area.w - selectionBounds.width * z) / 2 - selectionBounds.x * z, y: (area.h - selectionBounds.height * z) / 2 - selectionBounds.y * z, zoom: z });
          }}
        >
          <Icon name="search" size={15} />
        </button>
      </div>
    </div>
  );
}
