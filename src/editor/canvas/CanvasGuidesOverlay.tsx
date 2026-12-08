import { memo } from 'react';
import type { Page, Rect, Unit } from '../../shared/design-schema.ts';
import { computeCadShapeGeometry, formatCleanNumber } from '../numeric-input.ts';
import type { ShapeTool } from '../types.ts';
import type { MeasureLine } from '../geometry-aids.ts';
import type { BezierAnchor } from '../path.ts';
import { evaluateCadSession, type CadEvalOptions, type CadModalSession } from '../cad/command-machine.ts';
import type { OsnapPoint } from '../cad/osnap.ts';
import { CadModalOverlay } from './CadModalOverlay.tsx';

export interface CadDraftPreviewState {
  tool: ShapeTool;
  start: { x: number; y: number };
  cursor: { x: number; y: number };
  lockedFirst: number | null;
  lockedSecond: number | null;
  shiftKey: boolean;
  altKey: boolean;
}

export interface CanvasGuidesOverlayProps {
  page: Page;
  zoom: number;
  unit: Unit;
  scaleRatio?: number;
  snapGuides: { v: number[]; h: number[] };
  measureLines: MeasureLine[];
  penAnchors: BezierAnchor[];
  penPreviewD: string;
  penSnapToStart: boolean;
  cadDraft: CadDraftPreviewState | null;
  cadModal: CadModalSession | null;
  cadEvalOpts: CadEvalOptions;
  drawOsnap: OsnapPoint | null;
  marquee: Rect | null;
}

const round = (v: number) => Math.round(v * 100) / 100;

function regularPolygonPreviewPoints(rect: Rect, sides = 6): string {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const rx = rect.width / 2;
  const ry = rect.height / 2;
  const pts: string[] = [];
  for (let i = 0; i < sides; i++) {
    const a = -Math.PI / 2 + (i * Math.PI * 2) / sides;
    pts.push(`${round(cx + rx * Math.cos(a))},${round(cy + ry * Math.sin(a))}`);
  }
  return pts.join(' ');
}

/**
 * 画布交互辅助叠加层（纯展示、独立 memo）：
 * 包含智能吸附参考线、Alt 悬停测距标尺、钢笔贝塞尔草稿、CAD 图形绘制预览、CAD 模态叠加层与框选矩形。
 */
export const CanvasGuidesOverlay = memo(function CanvasGuidesOverlay({
  page,
  zoom,
  unit,
  scaleRatio,
  snapGuides,
  measureLines,
  penAnchors,
  penPreviewD,
  penSnapToStart,
  cadDraft,
  cadModal,
  cadEvalOpts,
  drawOsnap,
  marquee,
}: CanvasGuidesOverlayProps) {
  return (
    <>
      {/* 吸附提示线 */}
      {snapGuides.v.map((x, i) => (
        <line
          key={`sv-${i}`}
          x1={x}
          y1={page.y - 1000}
          x2={x}
          y2={page.y + page.height + 1000}
          strokeWidth={1 / zoom}
          pointerEvents="none"
          strokeDasharray={`${4 / zoom} ${3 / zoom}`}
          style={{ stroke: 'var(--c-pink)' }}
        />
      ))}
      {snapGuides.h.map((y, i) => (
        <line
          key={`sh-${i}`}
          x1={page.x - 1000}
          y1={y}
          x2={page.x + page.width + 1000}
          y2={y}
          strokeWidth={1 / zoom}
          pointerEvents="none"
          strokeDasharray={`${4 / zoom} ${3 / zoom}`}
          style={{ stroke: 'var(--c-pink)' }}
        />
      ))}

      {/* Alt 悬停实时测距标尺 */}
      {measureLines.length > 0 && (
        <g data-measure-guides="1" pointerEvents="none">
          {measureLines.map((m, i) => {
            const mx = (m.x1 + m.x2) / 2;
            const my = (m.y1 + m.y2) / 2;
            const tick = 4 / zoom;
            const label = `${formatCleanNumber(m.distance)} ${unit}`;
            const pillW = (label.length * 6.4 + 10) / zoom;
            const pillH = 16 / zoom;
            const lx = m.axis === 'v' ? mx + 6 / zoom + pillW / 2 : mx;
            const ly = m.axis === 'h' ? my - 11 / zoom : my;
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
                <rect x={lx - pillW / 2} y={ly - pillH / 2} width={pillW} height={pillH} rx={4 / zoom} style={{ fill: 'var(--c-pink)' }} />
                <text x={lx} y={ly + 3.6 / zoom} textAnchor="middle" fontSize={10 / zoom} fontWeight={600} style={{ fill: '#ffffff' }}>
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

      {/* CAD 风格图形绘制实时预览 */}
      {cadDraft &&
        (() => {
          const geom = computeCadShapeGeometry({
            tool: cadDraft.tool,
            start: cadDraft.start,
            cursor: cadDraft.cursor,
            shiftKey: cadDraft.shiftKey,
            altKey: cadDraft.altKey,
            ortho: cadEvalOpts.ortho,
            polar: cadEvalOpts.polar,
            polarStepDeg: cadEvalOpts.polarStepDeg,
            lockedFirst: cadDraft.lockedFirst,
            lockedSecond: cadDraft.lockedSecond,
          });
          const guideRad = geom.guideAngleDeg !== null && geom.guideAngleDeg !== undefined ? (geom.guideAngleDeg * Math.PI) / 180 : null;
          const guideSpan = Math.max(page.width, page.height, geom.length) * 1.6 + 200;
          return (
            <g data-cad-preview="1" pointerEvents="none">
              {cadDraft.tool === 'line' && guideRad !== null && (geom.guideKind === 'ortho' || geom.guideKind === 'polar') && (
                <line
                  x1={cadDraft.start.x - Math.cos(guideRad) * guideSpan}
                  y1={cadDraft.start.y - Math.sin(guideRad) * guideSpan}
                  x2={cadDraft.start.x + Math.cos(guideRad) * guideSpan}
                  y2={cadDraft.start.y + Math.sin(guideRad) * guideSpan}
                  strokeWidth={1 / zoom}
                  strokeDasharray={`${5 / zoom} ${4 / zoom}`}
                  style={{ stroke: '#06b6d4', opacity: 0.72 }}
                />
              )}
              {cadDraft.tool === 'ellipse' ? (
                <ellipse
                  cx={geom.rect.x + geom.rect.width / 2}
                  cy={geom.rect.y + geom.rect.height / 2}
                  rx={Math.max(0.5, geom.rect.width / 2)}
                  ry={Math.max(0.5, geom.rect.height / 2)}
                  fill="none"
                  strokeWidth={1.6 / zoom}
                  strokeDasharray={`${5 / zoom} ${3 / zoom}`}
                  style={{ stroke: 'var(--c-brand)' }}
                />
              ) : cadDraft.tool === 'polygon' ? (
                <polygon
                  points={regularPolygonPreviewPoints({
                    ...geom.rect,
                    width: Math.max(1, geom.rect.width),
                    height: Math.max(1, geom.rect.height),
                  })}
                  fill="none"
                  strokeWidth={1.6 / zoom}
                  strokeDasharray={`${5 / zoom} ${3 / zoom}`}
                  style={{ stroke: 'var(--c-brand)' }}
                />
              ) : cadDraft.tool === 'table' ? (
                (() => {
                  const rw = Math.max(1, geom.rect.width);
                  const rh = Math.max(1, geom.rect.height);
                  const cols = Math.max(2, Math.min(8, Math.round(rw / (unit === 'px' ? 110 : 32))));
                  const rows = Math.max(2, Math.min(8, Math.round(rh / (unit === 'px' ? 38 : 12))));
                  return (
                    <g>
                      <rect
                        x={geom.rect.x}
                        y={geom.rect.y}
                        width={rw}
                        height={rh}
                        fill="rgba(59,130,246,0.06)"
                        strokeWidth={1.6 / zoom}
                        strokeDasharray={`${5 / zoom} ${3 / zoom}`}
                        style={{ stroke: 'var(--c-brand)' }}
                      />
                      {Array.from({ length: cols - 1 }, (_, i) => {
                        const lx = geom.rect.x + (rw * (i + 1)) / cols;
                        return <line key={`tc-${i}`} x1={lx} y1={geom.rect.y} x2={lx} y2={geom.rect.y + rh} strokeWidth={1 / zoom} style={{ stroke: 'var(--c-brand)', opacity: 0.6 }} />;
                      })}
                      {Array.from({ length: rows - 1 }, (_, i) => {
                        const ly = geom.rect.y + (rh * (i + 1)) / rows;
                        return <line key={`tr-${i}`} x1={geom.rect.x} y1={ly} x2={geom.rect.x + rw} y2={ly} strokeWidth={1 / zoom} style={{ stroke: 'var(--c-brand)', opacity: 0.6 }} />;
                      })}
                    </g>
                  );
                })()
              ) : cadDraft.tool === 'line' ? (
                <>
                  <line
                    x1={geom.p1.x}
                    y1={geom.p1.y}
                    x2={geom.p1.x + Math.max(24 / zoom, geom.length * 0.45)}
                    y2={geom.p1.y}
                    strokeWidth={0.9 / zoom}
                    strokeDasharray={`${3 / zoom} ${3 / zoom}`}
                    style={{ stroke: 'var(--c-muted)', opacity: 0.65 }}
                  />
                  <line x1={geom.p1.x} y1={geom.p1.y} x2={geom.p2.x} y2={geom.p2.y} strokeWidth={2 / zoom} style={{ stroke: 'var(--c-brand)' }} />
                </>
              ) : (
                <rect
                  x={geom.rect.x}
                  y={geom.rect.y}
                  width={Math.max(0.5, geom.rect.width)}
                  height={Math.max(0.5, geom.rect.height)}
                  fill="none"
                  strokeWidth={1.6 / zoom}
                  strokeDasharray={`${5 / zoom} ${3 / zoom}`}
                  style={{ stroke: 'var(--c-brand)' }}
                />
              )}
              <circle cx={cadDraft.start.x} cy={cadDraft.start.y} r={3.5 / zoom} strokeWidth={1.5 / zoom} style={{ fill: 'var(--c-surface)', stroke: 'var(--c-brand)' }} />
              {cadDraft.tool === 'line' && (
                <circle cx={geom.p2.x} cy={geom.p2.y} r={3.5 / zoom} strokeWidth={1.5 / zoom} style={{ fill: 'var(--c-brand)', stroke: 'var(--c-surface)' }} />
              )}
            </g>
          );
        })()}

      {/* CAD 模态命令叠加层 */}
      {(cadModal || drawOsnap) && (
        <CadModalOverlay
          session={cadModal}
          evaluated={cadModal ? evaluateCadSession(cadModal, cadEvalOpts) : null}
          osnapPoint={cadModal ? cadModal.snappedPoint : drawOsnap}
          zoom={zoom}
          unit={unit}
          scaleRatio={scaleRatio ?? 1}
        />
      )}

      {/* 框选 */}
      {marquee && (
        <rect
          x={marquee.x}
          y={marquee.y}
          width={marquee.width}
          height={marquee.height}
          fillOpacity={0.08}
          strokeWidth={1 / zoom}
          strokeDasharray={`${4 / zoom} ${3 / zoom}`}
          pointerEvents="none"
          style={{ fill: 'var(--c-brand)', stroke: 'var(--c-brand)' }}
        />
      )}
    </>
  );
});
