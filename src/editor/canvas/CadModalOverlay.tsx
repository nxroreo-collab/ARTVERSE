/**
 * CAD 模态命令与 OSNAP 几何捕捉的 SVG 画布叠加层：
 * - OSNAP 特征点图标（端点 □ / 中点 △ / 圆心 ○ / 象限点 ◇ / 交点 ×，屏幕尺寸恒定）
 * - 原位半透明虚线幽灵外框
 * - 基点靶心、橡皮筋引导线、轴向锁定与极轴延长导轨
 * - Phase 2：镜像工程点划线对称轴、精准画圆预览、多段线（直线/圆弧段）连续预览
 * - 测距模式（DI）工程测距线与驻留标注
 */
import type { Unit } from '../../shared/design-schema.ts';
import type { CadEvaluatedState, CadModalSession } from '../cad/command-machine.ts';
import { buildPolylineWorldSvgD } from '../cad/geometry-ops.ts';
import type { OsnapPoint } from '../cad/osnap.ts';
import { formatCleanNumber } from '../numeric-input.ts';

export interface CadModalOverlayProps {
  session: CadModalSession | null;
  evaluated: CadEvaluatedState | null;
  osnapPoint: OsnapPoint | null;
  zoom: number;
  unit: Unit;
  scaleRatio: number;
}

/** 渲染单个 OSNAP 捕捉图标（独立组件，同时可供 cadDraft 复用） */
export function OsnapMarkerSvg({ point, zoom }: { point: OsnapPoint; zoom: number }) {
  const s = 5.5 / zoom;
  const sw = 1.7 / zoom;
  const fs = 10.5 / zoom;

  const colorMap: Record<OsnapPoint['kind'], string> = {
    endpoint: '#10b981',
    midpoint: '#10b981',
    center: '#06b6d4',
    quadrant: '#f59e0b',
    intersection: '#eab308',
  };
  const stroke = colorMap[point.kind];

  return (
    <g data-osnap-marker={point.kind} pointerEvents="none">
      {point.kind === 'endpoint' && (
        <rect x={point.x - s} y={point.y - s} width={s * 2} height={s * 2} fill="none" stroke={stroke} strokeWidth={sw} />
      )}
      {point.kind === 'midpoint' && (
        <polygon
          points={`${point.x},${point.y - s * 1.15} ${point.x - s * 1.1},${point.y + s * 0.95} ${point.x + s * 1.1},${point.y + s * 0.95}`}
          fill="none"
          stroke={stroke}
          strokeWidth={sw}
        />
      )}
      {point.kind === 'center' && (
        <>
          <circle cx={point.x} cy={point.y} r={s * 1.05} fill="none" stroke={stroke} strokeWidth={sw} />
          <line x1={point.x - s * 0.55} y1={point.y} x2={point.x + s * 0.55} y2={point.y} stroke={stroke} strokeWidth={sw * 0.8} />
          <line x1={point.x} y1={point.y - s * 0.55} x2={point.x} y2={point.y + s * 0.55} stroke={stroke} strokeWidth={sw * 0.8} />
        </>
      )}
      {point.kind === 'quadrant' && (
        <polygon
          points={`${point.x},${point.y - s * 1.2} ${point.x + s * 1.2},${point.y} ${point.x},${point.y + s * 1.2} ${point.x - s * 1.2},${point.y}`}
          fill="none"
          stroke={stroke}
          strokeWidth={sw}
        />
      )}
      {point.kind === 'intersection' && (
        <>
          <line x1={point.x - s} y1={point.y - s} x2={point.x + s} y2={point.y + s} stroke={stroke} strokeWidth={sw} />
          <line x1={point.x - s} y1={point.y + s} x2={point.x + s} y2={point.y - s} stroke={stroke} strokeWidth={sw} />
        </>
      )}
      <text
        x={point.x + s * 1.5}
        y={point.y - s * 1.1}
        fontSize={fs}
        fontWeight={600}
        fill={stroke}
        style={{ paintOrder: 'stroke', stroke: 'var(--c-surface)', strokeWidth: 3 / zoom }}
      >
        {point.label}
      </text>
    </g>
  );
}

export function CadModalOverlay({
  session,
  evaluated,
  osnapPoint,
  zoom,
  unit,
  scaleRatio,
}: CadModalOverlayProps) {
  const activeSnap = session?.snappedPoint ?? osnapPoint;
  const guideLen = Math.max(2000, 1800 / Math.max(zoom, 0.02));
  const scaled = (v: number) => formatCleanNumber(v * (scaleRatio > 0 ? scaleRatio : 1));
  const showGhostBox =
    session &&
    session.phase === 'pick-target' &&
    session.selectionBounds &&
    !['measure', 'circle', 'polyline', 'trim', 'extend', 'area'].includes(session.kind);

  return (
    <g data-cad-modal-overlay="1" pointerEvents="none">
      {/* 1. 原位虚影包围盒 */}
      {showGhostBox && session.selectionBounds && (
        <rect
          x={session.selectionBounds.x}
          y={session.selectionBounds.y}
          width={session.selectionBounds.width}
          height={session.selectionBounds.height}
          fill="none"
          strokeWidth={1.2 / zoom}
          strokeDasharray={`${5 / zoom} ${4 / zoom}`}
          style={{ stroke: 'var(--c-muted)', opacity: 0.65 }}
        />
      )}

      {/* 2. 轴向锁定 / 正交 / 极轴延长导轨线 */}
      {session &&
        session.phase === 'pick-target' &&
        session.basePoint &&
        evaluated &&
        evaluated.guideAngleDeg !== null &&
        evaluated.guideKind !== 'none' &&
        !['offset', 'fillet', 'chamfer', 'circle'].includes(session.kind) && (() => {
          const rad = (evaluated.guideAngleDeg * Math.PI) / 180;
          const cos = Math.cos(rad);
          const sin = Math.sin(rad);
          const bx = session.basePoint.x;
          const by = session.basePoint.y;
          const guideColor =
            evaluated.guideKind === 'axis-x'
              ? '#ef4444'
              : evaluated.guideKind === 'axis-y'
                ? '#10b981'
                : evaluated.guideKind === 'locked-angle'
                  ? '#f59e0b'
                  : '#06b6d4';
          return (
            <line
              data-cad-guide={evaluated.guideKind}
              x1={bx - cos * guideLen}
              y1={by - sin * guideLen}
              x2={bx + cos * guideLen}
              y2={by + sin * guideLen}
              stroke={guideColor}
              strokeWidth={1.1 / zoom}
              strokeDasharray={`${7 / zoom} ${5 / zoom}`}
              opacity={0.82}
            />
          );
        })()}

      {/* 3. Phase 2: 精准画圆实时预览（C） */}
      {session && session.kind === 'circle' && session.phase === 'pick-target' && session.basePoint && evaluated && (() => {
        const bp = session.basePoint;
        const r = Math.max(0.5, evaluated.circleRadius);
        const cross = 8 / zoom;
        return (
          <g data-cad-circle-preview="1">
            <circle
              cx={bp.x}
              cy={bp.y}
              r={r}
              fill="none"
              strokeWidth={1.8 / zoom}
              strokeDasharray={`${6 / zoom} ${3 / zoom}`}
              style={{ stroke: 'var(--c-brand)' }}
            />
            <line
              x1={bp.x}
              y1={bp.y}
              x2={evaluated.target.x}
              y2={evaluated.target.y}
              strokeWidth={1.3 / zoom}
              strokeDasharray={`${4 / zoom} ${3 / zoom}`}
              style={{ stroke: 'var(--c-brand)' }}
            />
            <circle cx={bp.x} cy={bp.y} r={4 / zoom} strokeWidth={1.5 / zoom} style={{ fill: 'var(--c-surface)', stroke: 'var(--c-brand)' }} />
            <line x1={bp.x - cross} y1={bp.y} x2={bp.x + cross} y2={bp.y} strokeWidth={1 / zoom} style={{ stroke: 'var(--c-brand)' }} />
            <line x1={bp.x} y1={bp.y - cross} x2={bp.x} y2={bp.y + cross} strokeWidth={1 / zoom} style={{ stroke: 'var(--c-brand)' }} />
          </g>
        );
      })()}

      {/* 4. Phase 2: 多段线实时预览（PL：已落折线/圆弧 + 当前动态预览段） */}
      {session && session.kind === 'polyline' && session.phase === 'pick-target' && session.polyStart && session.basePoint && evaluated && (() => {
        const committedD =
          session.polySegments.length > 0 ? buildPolylineWorldSvgD(session.polyStart, session.polySegments, false) : '';
        const previewD = buildPolylineWorldSvgD(
          session.basePoint,
          [
            {
              end: evaluated.target,
              kind: session.polySegKind,
              ...(session.polySegKind === 'arc' ? { arcBulge: session.polyArcBulge } : {}),
            },
          ],
          false,
        );
        return (
          <g data-cad-polyline-preview="1">
            {committedD && (
              <path
                d={committedD}
                fill="none"
                strokeWidth={2 / zoom}
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ stroke: 'var(--c-brand)' }}
              />
            )}
            <path
              d={previewD}
              fill="none"
              strokeWidth={1.7 / zoom}
              strokeDasharray={`${6 / zoom} ${3 / zoom}`}
              style={{ stroke: 'var(--c-brand)' }}
            />
            <circle
              cx={session.polyStart.x}
              cy={session.polyStart.y}
              r={4.8 / zoom}
              strokeWidth={1.6 / zoom}
              style={{ fill: 'var(--c-brand)', stroke: 'var(--c-surface)' }}
            />
            {session.polySegments.map((seg, i) => (
              <circle
                key={i}
                cx={seg.end.x}
                cy={seg.end.y}
                r={3.5 / zoom}
                strokeWidth={1.4 / zoom}
                style={{ fill: 'var(--c-surface)', stroke: 'var(--c-brand)' }}
              />
            ))}
            <circle
              cx={evaluated.target.x}
              cy={evaluated.target.y}
              r={3.5 / zoom}
              strokeWidth={1.4 / zoom}
              style={{ fill: 'var(--c-brand)', stroke: 'var(--c-surface)' }}
            />
          </g>
        );
      })()}

      {/* 5. Phase 2: 镜像工程点划线对称轴（MI） */}
      {session && session.kind === 'mirror' && session.phase === 'pick-target' && session.basePoint && evaluated && (() => {
        const bp = session.basePoint;
        const tp = evaluated.target;
        const dx = tp.x - bp.x;
        const dy = tp.y - bp.y;
        const len = Math.hypot(dx, dy);
        const ux = len > 1e-4 ? dx / len : 1;
        const uy = len > 1e-4 ? dy / len : 0;
        const ext = Math.max(120 / zoom, len * 0.45);
        return (
          <g data-cad-mirror-axis="1">
            <line
              x1={bp.x - ux * ext}
              y1={bp.y - uy * ext}
              x2={tp.x + ux * ext}
              y2={tp.y + uy * ext}
              stroke="#d946ef"
              strokeWidth={1.8 / zoom}
              strokeDasharray={`${10 / zoom} ${4 / zoom} ${2 / zoom} ${4 / zoom}`}
            />
            <circle cx={bp.x} cy={bp.y} r={4.5 / zoom} fill="#ffffff" stroke="#d946ef" strokeWidth={1.7 / zoom} />
            <circle cx={tp.x} cy={tp.y} r={4 / zoom} fill="#d946ef" stroke="#ffffff" strokeWidth={1.5 / zoom} />
          </g>
        );
      })()}

      {/* 6. 常规基点靶心与橡皮筋引导线（M / CO / RO / SC / DI） */}
      {session &&
        session.phase === 'pick-target' &&
        session.basePoint &&
        evaluated &&
        ['move', 'copy', 'rotate', 'scale', 'measure'].includes(session.kind) && (() => {
          const bp = session.basePoint;
          const tp = evaluated.target;
          const r = 4.5 / zoom;
          const cross = 8 / zoom;
          const lineColor = session.kind === 'measure' ? '#0ea5e9' : 'var(--c-brand)';
          return (
            <g>
              <line
                x1={bp.x}
                y1={bp.y}
                x2={tp.x}
                y2={tp.y}
                strokeWidth={session.kind === 'measure' ? 2 / zoom : 1.5 / zoom}
                strokeDasharray={session.kind === 'measure' ? undefined : `${5 / zoom} ${3 / zoom}`}
                style={{ stroke: lineColor }}
              />
              {session.kind === 'measure' && Math.abs(evaluated.dx) > 0.5 && Math.abs(evaluated.dy) > 0.5 && (
                <path
                  d={`M ${bp.x} ${bp.y} L ${tp.x} ${bp.y} L ${tp.x} ${tp.y}`}
                  fill="none"
                  stroke="#0ea5e9"
                  strokeWidth={1 / zoom}
                  strokeDasharray={`${3 / zoom} ${3 / zoom}`}
                  opacity={0.55}
                />
              )}
              <circle cx={bp.x} cy={bp.y} r={r} strokeWidth={1.6 / zoom} style={{ fill: 'var(--c-surface)', stroke: lineColor }} />
              <line x1={bp.x - cross} y1={bp.y} x2={bp.x + cross} y2={bp.y} strokeWidth={1.1 / zoom} style={{ stroke: lineColor }} />
              <line x1={bp.x} y1={bp.y - cross} x2={bp.x} y2={bp.y + cross} strokeWidth={1.1 / zoom} style={{ stroke: lineColor }} />
              <circle cx={tp.x} cy={tp.y} r={3.5 / zoom} strokeWidth={1.4 / zoom} style={{ fill: lineColor, stroke: 'var(--c-surface)' }} />
            </g>
          );
        })()}

      {/* 7. 测距完成后的驻留工程测距线与标签 */}
      {session && session.kind === 'measure' && session.lastMeasure && (() => {
        const m = session.lastMeasure;
        const mx = (m.p1.x + m.p2.x) / 2;
        const my = (m.p1.y + m.p2.y) / 2;
        const fs = 11.5 / zoom;
        const label = `D=${scaled(m.distance)} ${unit}  ΔX=${scaled(m.dx)}  ΔY=${scaled(m.dy)}  ∠${formatCleanNumber(m.angleDeg)}°`;
        return (
          <g data-cad-measure-result="1">
            <line x1={m.p1.x} y1={m.p1.y} x2={m.p2.x} y2={m.p2.y} stroke="#0284c7" strokeWidth={2 / zoom} />
            <circle cx={m.p1.x} cy={m.p1.y} r={4 / zoom} fill="#ffffff" stroke="#0284c7" strokeWidth={1.6 / zoom} />
            <circle cx={m.p2.x} cy={m.p2.y} r={4 / zoom} fill="#0284c7" stroke="#ffffff" strokeWidth={1.4 / zoom} />
            <text
              x={mx}
              y={my - 9 / zoom}
              textAnchor="middle"
              fontSize={fs}
              fontWeight={700}
              fill="#0284c7"
              style={{ paintOrder: 'stroke', stroke: 'var(--c-surface)', strokeWidth: 4 / zoom }}
            >
              {label}
            </text>
          </g>
        );
      })()}

      {/* 7.5 Phase 3: TR 修剪红色待剪段高亮预览 */}
      {session && session.kind === 'trim' && session.trimPreview && (() => {
        const tp = session.trimPreview;
        const mx = (tp.removeP1.x + tp.removeP2.x) / 2;
        const my = (tp.removeP1.y + tp.removeP2.y) / 2;
        const cs = 5 / zoom;
        return (
          <g data-cad-trim-preview="1">
            <line
              x1={tp.removeP1.x}
              y1={tp.removeP1.y}
              x2={tp.removeP2.x}
              y2={tp.removeP2.y}
              stroke="#ef4444"
              strokeWidth={3.2 / zoom}
              strokeDasharray={`${6 / zoom} ${4 / zoom}`}
              strokeLinecap="round"
            />
            <circle cx={tp.removeP1.x} cy={tp.removeP1.y} r={3.5 / zoom} fill="#ffffff" stroke="#ef4444" strokeWidth={1.6 / zoom} />
            <circle cx={tp.removeP2.x} cy={tp.removeP2.y} r={3.5 / zoom} fill="#ffffff" stroke="#ef4444" strokeWidth={1.6 / zoom} />
            {/* 中点叉号标记表示此段将被剪除 */}
            <line x1={mx - cs} y1={my - cs} x2={mx + cs} y2={my + cs} stroke="#ef4444" strokeWidth={2 / zoom} />
            <line x1={mx - cs} y1={my + cs} x2={mx + cs} y2={my - cs} stroke="#ef4444" strokeWidth={2 / zoom} />
          </g>
        );
      })()}

      {/* 7.6 Phase 3: EX 延伸青色延长段预览 */}
      {session && session.kind === 'extend' && session.extendPreview && (() => {
        const ep = session.extendPreview;
        return (
          <g data-cad-extend-preview="1">
            <line
              x1={ep.fromPoint.x}
              y1={ep.fromPoint.y}
              x2={ep.toPoint.x}
              y2={ep.toPoint.y}
              stroke="#06b6d4"
              strokeWidth={2.6 / zoom}
              strokeDasharray={`${6 / zoom} ${3 / zoom}`}
              strokeLinecap="round"
            />
            <circle cx={ep.fromPoint.x} cy={ep.fromPoint.y} r={3.5 / zoom} fill="#ffffff" stroke="#06b6d4" strokeWidth={1.6 / zoom} />
            <circle cx={ep.toPoint.x} cy={ep.toPoint.y} r={4.8 / zoom} fill="#06b6d4" stroke="#ffffff" strokeWidth={1.6 / zoom} />
          </g>
        );
      })()}

      {/* 7.7 Phase 3: AA 面积/周长圈选区域半透明填充与多边形预览 */}
      {session && session.kind === 'area' && session.areaPoints.length > 0 && (() => {
        const previewPts = [...session.areaPoints, session.cursorPoint];
        const polyStr = previewPts.map((p) => `${p.x},${p.y}`).join(' ');
        return (
          <g data-cad-area-preview="1">
            {previewPts.length >= 3 ? (
              <polygon
                points={polyStr}
                fill="#10b981"
                fillOpacity={0.14}
                stroke="#059669"
                strokeWidth={1.8 / zoom}
                strokeDasharray={`${5 / zoom} ${3 / zoom}`}
              />
            ) : (
              <polyline
                points={polyStr}
                fill="none"
                stroke="#059669"
                strokeWidth={1.8 / zoom}
                strokeDasharray={`${5 / zoom} ${3 / zoom}`}
              />
            )}
            {session.areaPoints.map((p, i) => (
              <circle key={i} cx={p.x} cy={p.y} r={3.8 / zoom} fill="#10b981" stroke="#ffffff" strokeWidth={1.4 / zoom} />
            ))}
          </g>
        );
      })()}

      {/* 8. OSNAP 几何捕捉标记 */}
      {activeSnap && <OsnapMarkerSvg point={activeSnap} zoom={zoom} />}
    </g>
  );
}
