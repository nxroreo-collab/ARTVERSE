/** 画布底部合并缩放下拉选择器 */
import { useEffect, useRef, useState } from 'react';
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

const ZOOM_PRESETS = [0.25, 0.5, 1, 2, 4] as const;

export function ZoomDockBar({
  view,
  area,
  selectionBounds,
  onZoomBy,
  onSetView,
  onFitPage,
}: ZoomDockBarProps) {
  const { zoom } = view;
  const pct = Math.round(zoom * 100);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const zoomToLevel = (targetZoom: number) => {
    const cx = area.w / 2;
    const cy = area.h / 2;
    onSetView({
      x: cx - ((cx - view.x) / zoom) * targetZoom,
      y: cy - ((cy - view.y) / zoom) * targetZoom,
      zoom: targetZoom,
    });
    setOpen(false);
  };

  const zoomToSelection = () => {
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
    setOpen(false);
  };

  return (
    <div className="zoom-bar" ref={rootRef}>
      <button
        type="button"
        className="zoom-value zoom-trigger"
        aria-expanded={open}
        aria-haspopup="menu"
        title="缩放比例（点击选择）"
        onClick={() => setOpen((v) => !v)}
      >
        <span>{pct}%</span>
        <svg className="zoom-caret" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2.2 3.6L5 6.4L7.8 3.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div className="zoom-popover" role="menu" aria-label="缩放选项">
          <div className="zoom-pop-row">
            <button type="button" title="缩小" onClick={() => onZoomBy(1 / 1.25)}>
              <Icon name="zoom-out" size={14} />
              <span>缩小</span>
            </button>
            <button type="button" title="放大" onClick={() => onZoomBy(1.25)}>
              <Icon name="zoom-in" size={14} />
              <span>放大</span>
            </button>
          </div>
          <div className="dock-grid-pop-sep" />
          <div className="zoom-pop-presets">
            {ZOOM_PRESETS.map((z) => {
              const label = Math.round(z * 100);
              return (
                <button
                  key={z}
                  type="button"
                  role="menuitem"
                  className={pct === label ? 'active' : ''}
                  onClick={() => zoomToLevel(z)}
                >
                  <span>{label}%</span>
                  {label === 100 && <kbd>1:1</kbd>}
                </button>
              );
            })}
          </div>
          <div className="dock-grid-pop-sep" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onFitPage();
              setOpen(false);
            }}
          >
            <span className="zoom-pop-item-label">
              <Icon name="fit" size={14} />
              适应画板
            </span>
            <kbd>Ctrl+0</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!selectionBounds}
            onClick={zoomToSelection}
          >
            <span className="zoom-pop-item-label">
              <Icon name="search" size={14} />
              缩放到选中
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
