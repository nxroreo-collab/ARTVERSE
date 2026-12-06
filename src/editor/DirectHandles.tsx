/**
 * 画布内直接操纵手柄叠加层（On-Canvas Direct Manipulation）：
 * 1. 星形/多边形内径直接拖拽手柄（实时调整 innerRatio）
 * 2. 线性渐变画布内可视化拖拽控制杆（实时旋转 angle & 预览起止色标）
 * 3. Smart Selection 智能选区间距拖拽与位置交换手柄（3+ 对齐元素统一匀距与换位）
 */
import { useState } from 'react';
import type { Paint, PolygonNode, Rect, SceneNode } from '../shared/design-schema.ts';
import { nodeBounds } from '../shared/design-schema.ts';
import { moveNodes, patchTree, withPageNodes } from './ops.ts';
import type { EditorStore } from './store.ts';

const round = (v: number) => Math.round(v * 100) / 100;

export interface DirectHandlesProps {
  store: EditorStore;
  pageIndex: number;
  selectedNodes: SceneNode[];
  zoom: number;
  toWorld: (clientX: number, clientY: number) => { x: number; y: number };
}

/** 计算多选对象的 Smart Selection 布局（是否沿水平或垂直方向排成一列/一行） */
export function detectSmartLine(nodes: SceneNode[]): { axis: 'h' | 'v'; ordered: { node: SceneNode; bounds: Rect }[] } | null {
  if (nodes.length < 3) return null;
  if (nodes.some((n) => n.locked)) return null;
  const items = nodes.map((node) => ({ node, bounds: nodeBounds(node) }));

  const byX = [...items].sort((a, b) => a.bounds.x - b.bounds.x);
  const byY = [...items].sort((a, b) => a.bounds.y - b.bounds.y);

  const avgY = items.reduce((s, it) => s + it.bounds.y + it.bounds.height / 2, 0) / items.length;
  const avgH = items.reduce((s, it) => s + it.bounds.height, 0) / items.length;
  const isRow = byX.every((it, idx) => {
    const cy = it.bounds.y + it.bounds.height / 2;
    const alignedY = Math.abs(cy - avgY) <= Math.max(avgH * 0.85, 40);
    if (idx === 0) return alignedY;
    const prev = byX[idx - 1].bounds;
    return alignedY && it.bounds.x >= prev.x + prev.width * 0.4;
  });
  if (isRow) return { axis: 'h', ordered: byX };

  const avgX = items.reduce((s, it) => s + it.bounds.x + it.bounds.width / 2, 0) / items.length;
  const avgW = items.reduce((s, it) => s + it.bounds.width, 0) / items.length;
  const isCol = byY.every((it, idx) => {
    const cx = it.bounds.x + it.bounds.width / 2;
    const alignedX = Math.abs(cx - avgX) <= Math.max(avgW * 0.85, 40);
    if (idx === 0) return alignedX;
    const prev = byY[idx - 1].bounds;
    return alignedX && it.bounds.y >= prev.y + prev.height * 0.4;
  });
  if (isCol) return { axis: 'v', ordered: byY };

  return null;
}

export function DirectHandles({ store, pageIndex, selectedNodes, zoom, toWorld }: DirectHandlesProps) {
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const single = selectedNodes.length === 1 ? selectedNodes[0] : null;
  const smartLine = selectedNodes.length >= 3 ? detectSmartLine(selectedNodes) : null;

  /* ---------------- 1. 多边形 / 星形内径手柄 ---------------- */
  const starHandle = (() => {
    if (!single || single.locked || single.type !== 'polygon') return null;
    const poly = single as PolygonNode;
    const cx = poly.x + poly.width / 2;
    const cy = poly.y + poly.height / 2;
    const rx = poly.width / 2;
    const ry = poly.height / 2;
    if (rx * zoom < 18 || ry * zoom < 18) return null;

    const ratio = poly.innerRatio ?? 1;
    // 内径顶点位于第一个凹谷角（-PI/2 + PI/sides）
    const angle = -Math.PI / 2 + Math.PI / Math.max(3, poly.sides);
    const hx = cx + Math.cos(angle) * rx * ratio;
    const hy = cy + Math.sin(angle) * ry * ratio;

    return (
      <g data-direct-handle="star-ratio">
        <line
          x1={cx}
          y1={cy}
          x2={hx}
          y2={hy}
          strokeWidth={1 / zoom}
          strokeDasharray={`${3 / zoom} ${3 / zoom}`}
          style={{ stroke: 'var(--c-pink)' }}
          pointerEvents="none"
        />
        <polygon
          points={`${hx},${hy - 5 / zoom} ${hx + 5 / zoom},${hy} ${hx},${hy + 5 / zoom} ${hx - 5 / zoom},${hy}`}
          strokeWidth={1.5 / zoom}
          style={{ cursor: 'ew-resize', fill: 'var(--c-surface)', stroke: 'var(--c-pink)' }}
          onPointerDown={(e) => {
            e.stopPropagation();
            const snapshot = store.doc;
            let changed = false;
            const move = (ev: PointerEvent) => {
              const w = toWorld(ev.clientX, ev.clientY);
              const nx = (w.x - cx) / Math.max(1, rx);
              const ny = (w.y - cy) / Math.max(1, ry);
              const dist = Math.hypot(nx, ny);
              const nextRatio = round(Math.max(0.12, Math.min(1, dist)));
              changed = true;
              setTip({ x: w.x, y: w.y - 14 / zoom, text: `内径 ${Math.round(nextRatio * 100)}%` });
              store.live((docNow) =>
                withPageNodes(
                  docNow,
                  patchTree(docNow.pages[pageIndex].nodes, new Set([poly.id]), (n) =>
                    n.type === 'polygon' ? { ...n, innerRatio: nextRatio } : n,
                  ),
                  pageIndex,
                ),
              );
            };
            const up = () => {
              window.removeEventListener('pointermove', move);
              window.removeEventListener('pointerup', up);
              setTip(null);
              if (changed) store.pushHistory(snapshot, '调整星形内径');
            };
            window.addEventListener('pointermove', move);
            window.addEventListener('pointerup', up);
          }}
        />
      </g>
    );
  })();

  /* ---------------- 2. 线性渐变画布可视化控制杆 ---------------- */
  const gradientHandle = (() => {
    if (!single || single.locked || !('fill' in single)) return null;
    const fill = (single as { fill?: Paint }).fill;
    if (!fill || fill.kind !== 'linear' || fill.stops.length < 2) return null;
    const b = nodeBounds(single);
    if (b.width * zoom < 32 || b.height * zoom < 32) return null;

    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;
    const rad = (fill.angle * Math.PI) / 180;
    const halfLen = Math.min(b.width, b.height) * 0.42;
    const sx = cx - Math.cos(rad) * halfLen;
    const sy = cy - Math.sin(rad) * halfLen;
    const ex = cx + Math.cos(rad) * halfLen;
    const ey = cy + Math.sin(rad) * halfLen;
    const startColor = fill.stops[0]?.color ?? '#ffffff';
    const endColor = fill.stops[fill.stops.length - 1]?.color ?? '#000000';

    const startDragAngle = (e: React.PointerEvent, invert: boolean) => {
      e.stopPropagation();
      const snapshot = store.doc;
      let changed = false;
      const move = (ev: PointerEvent) => {
        const w = toWorld(ev.clientX, ev.clientY);
        const dx = invert ? cx - w.x : w.x - cx;
        const dy = invert ? cy - w.y : w.y - cy;
        let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
        if (ev.shiftKey) deg = Math.round(deg / 15) * 15;
        deg = ((Math.round(deg) % 360) + 360) % 360;
        changed = true;
        setTip({ x: w.x, y: w.y - 14 / zoom, text: `渐变 ${deg}°` });
        store.live((docNow) =>
          withPageNodes(
            docNow,
            patchTree(docNow.pages[pageIndex].nodes, new Set([single.id]), (n) => {
              if (!('fill' in n)) return n;
              const f = (n as { fill: Paint }).fill;
              if (f.kind !== 'linear') return n;
              return { ...n, fill: { ...f, angle: deg } } as SceneNode;
            }),
            pageIndex,
          ),
        );
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        setTip(null);
        if (changed) store.pushHistory(snapshot, '调整渐变角度');
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    };

    return (
      <g data-direct-handle="gradient-bar">
        <line x1={sx} y1={sy} x2={ex} y2={ey} strokeWidth={2 / zoom} style={{ stroke: 'var(--c-surface)' }} pointerEvents="none" />
        <line x1={sx} y1={sy} x2={ex} y2={ey} strokeWidth={1.2 / zoom} style={{ stroke: 'var(--c-brand)' }} pointerEvents="none" />
        <circle
          cx={sx}
          cy={sy}
          r={5 / zoom}
          strokeWidth={1.8 / zoom}
          style={{ fill: startColor, stroke: 'var(--c-surface)', cursor: 'grab' }}
          onPointerDown={(e) => startDragAngle(e, true)}
        />
        <circle
          cx={ex}
          cy={ey}
          r={5.5 / zoom}
          strokeWidth={1.8 / zoom}
          style={{ fill: endColor, stroke: 'var(--c-brand)', cursor: 'grab' }}
          onPointerDown={(e) => startDragAngle(e, false)}
        />
      </g>
    );
  })();

  /* ---------------- 3. Smart Selection 智能间距与交换手柄 ---------------- */
  const smartHandles = (() => {
    if (!smartLine) return null;
    const { axis, ordered } = smartLine;
    const gaps: { idx: number; mx: number; my: number; gap: number }[] = [];
    for (let i = 0; i < ordered.length - 1; i++) {
      const a = ordered[i].bounds;
      const b = ordered[i + 1].bounds;
      if (axis === 'h') {
        const gap = round(b.x - (a.x + a.width));
        gaps.push({ idx: i, mx: a.x + a.width + gap / 2, my: (a.y + a.height / 2 + b.y + b.height / 2) / 2, gap });
      } else {
        const gap = round(b.y - (a.y + a.height));
        gaps.push({ idx: i, mx: (a.x + a.width / 2 + b.x + b.width / 2) / 2, my: a.y + a.height + gap / 2, gap });
      }
    }

    const startGapDrag = (e: React.PointerEvent, gapIdx: number) => {
      e.stopPropagation();
      const snapshot = store.doc;
      const w0 = toWorld(e.clientX, e.clientY);
      const baseGap = gaps[gapIdx].gap;
      let changed = false;

      const move = (ev: PointerEvent) => {
        const w = toWorld(ev.clientX, ev.clientY);
        const delta = axis === 'h' ? w.x - w0.x : w.y - w0.y;
        const nextGap = round(Math.max(-40, baseGap + delta));
        changed = true;
        setTip({ x: w.x, y: w.y - 16 / zoom, text: `均匀间距 ${nextGap}` });

        store.live((docNow) => {
          let nodesNow = docNow.pages[pageIndex].nodes;
          let cursor = axis === 'h' ? ordered[0].bounds.x + ordered[0].bounds.width : ordered[0].bounds.y + ordered[0].bounds.height;
          for (let i = 1; i < ordered.length; i++) {
            const targetPos = cursor + nextGap;
            const orig = ordered[i].bounds;
            const curNode = nodesNow.find((n) => n.id === ordered[i].node.id);
            if (curNode) {
              const curB = nodeBounds(curNode);
              const dx = axis === 'h' ? targetPos - curB.x : 0;
              const dy = axis === 'v' ? targetPos - curB.y : 0;
              if (Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001) {
                nodesNow = moveNodes(nodesNow, [curNode.id], dx, dy);
              }
            }
            cursor = targetPos + (axis === 'h' ? orig.width : orig.height);
          }
          return withPageNodes(docNow, nodesNow, pageIndex);
        });
      };

      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        setTip(null);
        if (changed) store.pushHistory(snapshot, '调整智能选区间距');
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    };

    const swapPair = (i: number, j: number) => {
      const a = ordered[i];
      const b = ordered[j];
      if (!a || !b) return;
      const dxA = b.bounds.x - a.bounds.x;
      const dyA = b.bounds.y - a.bounds.y;
      const dxB = a.bounds.x - b.bounds.x;
      const dyB = a.bounds.y - b.bounds.y;
      store.commit((docNow) => {
        let next = moveNodes(docNow.pages[pageIndex].nodes, [a.node.id], dxA, dyA);
        next = moveNodes(next, [b.node.id], dxB, dyB);
        return withPageNodes(docNow, next, pageIndex);
      }, '交换对象位置');
    };

    return (
      <g data-direct-handle="smart-selection">
        {gaps.map((g) => (
          <g key={`gap-${g.idx}`}>
            {axis === 'h' ? (
              <line
                x1={g.mx}
                y1={g.my - 10 / zoom}
                x2={g.mx}
                y2={g.my + 10 / zoom}
                strokeWidth={3 / zoom}
                strokeLinecap="round"
                style={{ stroke: 'var(--c-pink)', cursor: 'ew-resize' }}
                onPointerDown={(e) => startGapDrag(e, g.idx)}
              />
            ) : (
              <line
                x1={g.mx - 10 / zoom}
                y1={g.my}
                x2={g.mx + 10 / zoom}
                y2={g.my}
                strokeWidth={3 / zoom}
                strokeLinecap="round"
                style={{ stroke: 'var(--c-pink)', cursor: 'ns-resize' }}
                onPointerDown={(e) => startGapDrag(e, g.idx)}
              />
            )}
          </g>
        ))}
        {/* 点击任意对象中心小圆点与下一个对象一键互换位置 */}
        {ordered.map((it, idx) => {
          const cx = it.bounds.x + it.bounds.width / 2;
          const cy = it.bounds.y + it.bounds.height / 2;
          const nextIdx = (idx + 1) % ordered.length;
          return (
            <circle
              key={`swap-${it.node.id}`}
              cx={cx}
              cy={cy}
              r={4 / zoom}
              strokeWidth={1.5 / zoom}
              style={{ fill: 'var(--c-surface)', stroke: 'var(--c-pink)', cursor: 'pointer' }}
              onClick={(e) => {
                e.stopPropagation();
                swapPair(idx, nextIdx);
              }}
            >
              <title>点击与相邻元素交换位置</title>
            </circle>
          );
        })}
      </g>
    );
  })();

  if (!starHandle && !gradientHandle && !smartHandles && !tip) return null;

  return (
    <g data-direct-handles="1">
      {starHandle}
      {gradientHandle}
      {smartHandles}
      {tip && (
        <text
          x={tip.x}
          y={tip.y}
          textAnchor="middle"
          fontSize={11 / zoom}
          fontWeight={600}
          style={{ fill: 'var(--c-pink)' }}
          pointerEvents="none"
        >
          {tip.text}
        </text>
      )}
    </g>
  );
}
