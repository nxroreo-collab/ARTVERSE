/** 画布底部悬浮缩放控制胶囊 */
import type { Rect } from '../../shared/design-schema.ts';
import { Icon } from '../../components/ui.tsx';

export interface ZoomDockBarProps {
  view: { x: number; y: number; zoom: number };
  area: { w: number; h: number };
  selectionBounds: Rect | null;
  onZoomBy: (factor: number) => void;
  onSetView: (next: { x: number; y: number; zoom: number }) => void;
  onFitPage: () => void;
}

export function ZoomDockBar({
  view,
  area,
  selectionBounds,
  onZoomBy,
  onSetView,
  onFitPage,
}: ZoomDockBarProps) {
  const { zoom } = view;

  const zoomToLevel = (targetZoom: number) => {
    const cx = area.w / 2;
    const cy = area.h / 2;
    onSetView({
      x: cx - ((cx - view.x) / zoom) * targetZoom,
      y: cy - ((cy - view.y) / zoom) * targetZoom,
      zoom: targetZoom,
    });
  };

  return (
    <div className="zoom-bar">
      <button className="btn btn-ghost btn-icon" title="缩小" onClick={() => onZoomBy(1 / 1.25)}>
        <Icon name="zoom-out" size={15} />
      </button>
      <button className="btn btn-ghost zoom-value" title="回到 100%" onClick={() => zoomToLevel(1)}>
        {Math.round(zoom * 100)}%
      </button>
      <button className="btn btn-ghost btn-icon" title="放大" onClick={() => onZoomBy(1.25)}>
        <Icon name="zoom-in" size={15} />
      </button>
      <div className="zoom-sep" />
      {[0.25, 0.5, 1, 2, 4].map((z) => (
        <button
          key={z}
          className="btn btn-ghost btn-icon zoom-step"
          title={`缩放到 ${Math.round(z * 100)}%`}
          onClick={() => zoomToLevel(z)}
        >
          {Math.round(z * 100)}
        </button>
      ))}
      <div className="zoom-sep" />
      <button className="btn btn-ghost btn-icon" title="适应画板 (Ctrl+0)" onClick={onFitPage}>
        <Icon name="fit" size={15} />
      </button>
      <button
        className="btn btn-ghost btn-icon"
        title="缩放到选中"
        disabled={!selectionBounds}
        onClick={() => {
          if (!selectionBounds) return;
          const pad = 120;
          const z = Math.max(
            0.02,
            Math.min((area.w - pad) / Math.max(1, selectionBounds.width), (area.h - pad) / Math.max(1, selectionBounds.height)),
          );
          onSetView({
            x: (area.w - selectionBounds.width * z) / 2 - selectionBounds.x * z,
            y: (area.h - selectionBounds.height * z) / 2 - selectionBounds.y * z,
            zoom: z,
          });
        }}
      >
        <Icon name="search" size={15} />
      </button>
    </div>
  );
}
