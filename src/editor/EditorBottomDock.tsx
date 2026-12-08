import { memo, useState } from 'react';
import { CustomSelect } from '../components/ui.tsx';
import type { Page, Unit } from '../shared/design-schema.ts';
import type { EditorPrefs } from './types.ts';

export interface EditorBottomDockProps {
  pages: Page[];
  pageIndex: number;
  unit: Unit;
  scaleRatio?: number;
  cursorWorld: { x: number; y: number } | null;
  prefs: EditorPrefs;
  onAddPage: () => void;
  onSelectPage: (index: number) => void;
  onChangePrefs: (next: EditorPrefs) => void;
  onZoomDockMount: (el: HTMLDivElement | null) => void;
}

/** 编辑器底部状态与画板栏（画板切换、实时坐标、捕捉/正交/极轴/线框开关、缩放插槽） */
export const EditorBottomDock = memo(function EditorBottomDock({
  pages,
  pageIndex,
  unit,
  scaleRatio,
  cursorWorld,
  prefs,
  onAddPage,
  onSelectPage,
  onChangePrefs,
  onZoomDockMount,
}: EditorBottomDockProps) {
  const [gridMenuOpen, setGridMenuOpen] = useState(false);

  return (
    <footer className="board-dock">
      <button className="btn btn-sm" title="新建画板" onClick={onAddPage}>
        ＋
      </button>
      <nav aria-label="画板列表">
        {pages.map((p, i) => (
          <button
            key={p.id}
            type="button"
            aria-current={i === pageIndex ? 'page' : undefined}
            title={`${p.name}（${Math.round(p.width)}×${Math.round(p.height)}）`}
            onClick={() => onSelectPage(i)}
          >
            {p.name}
          </button>
        ))}
      </nav>
      <CustomSelect
        size="sm"
        className="editor-top-select"
        style={{ width: 'auto', minWidth: 128 }}
        menuMinWidth={168}
        value={String(pageIndex)}
        title="切换画板"
        ariaLabel="切换画板"
        dataSelect="board-picker"
        options={pages.map((p, i) => ({
          value: String(i),
          label: `${p.name}（${Math.round(p.width)}×${Math.round(p.height)}）`,
        }))}
        onChange={(val) => onSelectPage(Number(val))}
      />

      <span
        className={`dock-coords${cursorWorld ? '' : ' is-empty'}`}
        data-cursor-coords={cursorWorld ? '1' : undefined}
        title="相对当前标尺零点的鼠标坐标"
      >
        {cursorWorld ? `X ${cursorWorld.x.toFixed(1)} · Y ${cursorWorld.y.toFixed(1)}` : 'X 0.0 · Y 0.0'}
      </span>
      <span className="dock-unit">
        {unit}
        {scaleRatio && scaleRatio > 1 ? ` · 1:${scaleRatio}` : ''}
      </span>

      <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
        <button
          type="button"
          data-grid-toggle-btn="1"
          aria-pressed={prefs.showGrid}
          title="显示/隐藏自适应网格（右键可切换线条/点阵与间距，快捷键 F7 / Ctrl+'）"
          onClick={() => onChangePrefs({ ...prefs, showGrid: !prefs.showGrid })}
          onContextMenu={(e) => {
            e.preventDefault();
            setGridMenuOpen((v) => !v);
          }}
        >
          网格{prefs.showGrid ? (prefs.gridStyle === 'dot' ? '·点' : '·线') : ''}
        </button>
        {gridMenuOpen && (
          <div className="dock-grid-popover" role="menu" aria-label="网格设置" onMouseLeave={() => setGridMenuOpen(false)}>
            <div className="dock-grid-pop-title">网格视图设置</div>
            <button
              type="button"
              className={prefs.showGrid ? 'active' : ''}
              onClick={() => onChangePrefs({ ...prefs, showGrid: !prefs.showGrid })}
            >
              <span>{prefs.showGrid ? '✓ ' : ''}显示画布网格</span>
              <kbd>F7</kbd>
            </button>
            <button
              type="button"
              className={prefs.snapGrid ? 'active' : ''}
              onClick={() => onChangePrefs({ ...prefs, snapGrid: !prefs.snapGrid, showGrid: !prefs.snapGrid ? true : prefs.showGrid })}
            >
              <span>{prefs.snapGrid ? '✓ ' : ''}吸附到网格</span>
            </button>
            <div className="dock-grid-pop-sep" />
            <div className="dock-grid-pop-row">
              <button
                type="button"
                className={prefs.gridStyle === 'line' ? 'active' : ''}
                onClick={() => onChangePrefs({ ...prefs, gridStyle: 'line', showGrid: true })}
              >
                线条网格
              </button>
              <button
                type="button"
                className={prefs.gridStyle === 'dot' ? 'active' : ''}
                onClick={() => onChangePrefs({ ...prefs, gridStyle: 'dot', showGrid: true })}
              >
                点阵网格
              </button>
            </div>
            <div className="dock-grid-pop-row">
              {[5, 10, 20, 50].map((step) => (
                <button
                  key={step}
                  type="button"
                  className={prefs.grid === step ? 'active' : ''}
                  onClick={() => onChangePrefs({ ...prefs, grid: step, showGrid: true })}
                >
                  {step}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      <button
        type="button"
        data-cad-osnap-btn="1"
        aria-pressed={prefs.osnap}
        title="几何对象特征点捕捉（端点 / 中点 / 圆心 / 象限点 / 交点，快捷键 F3）"
        onClick={() => onChangePrefs({ ...prefs, osnap: !prefs.osnap })}
      >
        捕捉
      </button>
      <button
        type="button"
        data-cad-ortho-btn="1"
        aria-pressed={prefs.ortho}
        title="正交模式（强制水平/垂直 0°/90° 方向锁定，快捷键 F8）"
        onClick={() => onChangePrefs({ ...prefs, ortho: !prefs.ortho })}
      >
        正交
      </button>
      <button
        type="button"
        data-cad-polar-btn="1"
        aria-pressed={prefs.polar}
        title={`极轴追踪（按 ${prefs.polarStep ?? 15}° 步进角吸附延长线，快捷键 F10）`}
        onClick={() => onChangePrefs({ ...prefs, polar: !prefs.polar })}
      >
        极轴
      </button>
      <button type="button" aria-pressed={prefs.snap} title="智能吸附对齐" onClick={() => onChangePrefs({ ...prefs, snap: !prefs.snap })}>
        吸附
      </button>
      <button
        type="button"
        aria-pressed={prefs.outlineMode}
        title="轮廓线框视图 (Ctrl+Shift+O)"
        onClick={() => onChangePrefs({ ...prefs, outlineMode: !prefs.outlineMode })}
      >
        线框
      </button>
      <div ref={onZoomDockMount} />
    </footer>
  );
});
