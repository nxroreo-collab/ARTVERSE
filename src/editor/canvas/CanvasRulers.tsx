/** 编辑器专业标尺覆盖层（主/次刻度 + 选区投影高亮 + 游标指示 + 原点重设） */
import type React from 'react';
import type { Rect } from '../../shared/design-schema.ts';
import type { RulerTick } from '../geometry-aids.ts';

const round = (v: number) => Math.round(v * 100) / 100;

export interface CanvasRulersProps {
  unit: string;
  view: { x: number; y: number; zoom: number };
  scaleRatio: number;
  selectionBounds: Rect | null;
  rulerXTicks: RulerTick[];
  rulerYTicks: RulerTick[];
  cursorScreen: { x: number; y: number } | null;
  originOffset: { x: number; y: number };
  onStartRulerDrag: (e: React.PointerEvent, axis: 'x' | 'y') => void;
  onStartOriginDrag: (e: React.PointerEvent) => void;
  onResetOrigin: () => void;
}

export function CanvasRulers({
  unit,
  view,
  scaleRatio,
  selectionBounds,
  rulerXTicks,
  rulerYTicks,
  cursorScreen,
  originOffset,
  onStartRulerDrag,
  onStartOriginDrag,
  onResetOrigin,
}: CanvasRulersProps) {
  const { zoom } = view;
  return (
    <>
      <div className="ruler ruler-h" data-ruler="h" onPointerDown={(e) => onStartRulerDrag(e, 'y')}>
        {selectionBounds && (
          <div
            className="ruler-sel-h"
            style={{
              left: selectionBounds.x * zoom + view.x,
              width: Math.max(2, selectionBounds.width * zoom),
            }}
          />
        )}
        {rulerXTicks.map((tk, idx) => (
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

      <div className="ruler ruler-v" data-ruler="v" onPointerDown={(e) => onStartRulerDrag(e, 'x')}>
        {selectionBounds && (
          <div
            className="ruler-sel-v"
            style={{
              top: selectionBounds.y * zoom + view.y,
              height: Math.max(2, selectionBounds.height * zoom),
            }}
          />
        )}
        {rulerYTicks.map((tk, idx) => (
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
        onPointerDown={onStartOriginDrag}
        onDoubleClick={onResetOrigin}
      >
        {unit}
      </div>
    </>
  );
}
