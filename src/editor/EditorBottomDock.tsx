import { memo, type RefObject } from 'react';
import { CustomSelect } from '../components/ui.tsx';
import type { Page, Unit } from '../shared/design-schema.ts';
import type { CadCommandKind } from './cad/command-machine.ts';
import type { EditorPrefs } from './types.ts';

export interface EditorBottomDockProps {
  pages: Page[];
  pageIndex: number;
  unit: Unit;
  scaleRatio?: number;
  cursorWorld: { x: number; y: number } | null;
  cadPrompt: { active: boolean; kind?: CadCommandKind; prompt: string } | null;
  cadCmdText: string;
  cadCmdInputRef: RefObject<HTMLInputElement | null>;
  prefs: EditorPrefs;
  onAddPage: () => void;
  onSelectPage: (index: number) => void;
  onCadCmdTextChange: (value: string) => void;
  onSubmitCadAlias: (raw: string) => void;
  onChangePrefs: (next: EditorPrefs) => void;
  onZoomDockMount: (el: HTMLDivElement | null) => void;
}

/** 编辑器底部状态与画板栏（画板切换、实时坐标、CAD 命令行、捕捉/正交/极轴/线框开关、缩放插槽） */
export const EditorBottomDock = memo(function EditorBottomDock({
  pages,
  pageIndex,
  unit,
  scaleRatio,
  cursorWorld,
  cadPrompt,
  cadCmdText,
  cadCmdInputRef,
  prefs,
  onAddPage,
  onSelectPage,
  onCadCmdTextChange,
  onSubmitCadAlias,
  onChangePrefs,
  onZoomDockMount,
}: EditorBottomDockProps) {
  return (
    <footer className="board-dock">
      <button className="btn btn-sm" title="新建画板" onClick={onAddPage}>
        ＋
      </button>
      <nav aria-label="画板标签">
        {pages.map((p, i) => (
          <button key={p.id} aria-current={pageIndex === i ? 'page' : undefined} onClick={() => onSelectPage(i)}>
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

      {cursorWorld && (
        <span className="dock-coords" data-cursor-coords="1" title="相对当前标尺零点的鼠标坐标">
          X {cursorWorld.x.toFixed(1)} · Y {cursorWorld.y.toFixed(1)}
        </span>
      )}
      <span className="dock-unit">
        {unit}
        {scaleRatio && scaleRatio > 1 ? ` · 1:${scaleRatio}` : ''}
      </span>

      <form
        className={`cad-dock-cmd${cadPrompt?.active ? ' is-active' : ''}`}
        data-cad-cmdbar="1"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmitCadAlias(cadCmdText);
        }}
      >
        <span className="cad-dock-prefix" title="按 / 聚焦 CAD 命令输入">
          {cadPrompt?.active ? 'CAD' : '⌘'}
        </span>
        {cadPrompt?.active ? (
          <span className="cad-dock-prompt" title={cadPrompt.prompt}>
            {cadPrompt.prompt}
          </span>
        ) : (
          <input
            ref={cadCmdInputRef}
            type="text"
            className="cad-dock-input"
            value={cadCmdText}
            onChange={(e) => onCadCmdTextChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                onCadCmdTextChange('');
                e.currentTarget.blur();
              } else if (e.key === ' ' && cadCmdText.trim()) {
                e.preventDefault();
                onSubmitCadAlias(cadCmdText);
              }
            }}
            placeholder="CAD命令 (/) M·CO·RO·SC·MI·O·PL·TR·EX·AA"
            aria-label="CAD 命令输入"
          />
        )}
      </form>

      <button
        type="button"
        data-cad-osnap-btn="1"
        aria-pressed={prefs.osnap}
        title="CAD 几何对象特征点捕捉（端点 / 中点 / 圆心 / 象限点 / 交点，快捷键 F3）"
        onClick={() => onChangePrefs({ ...prefs, osnap: !prefs.osnap })}
      >
        捕捉
      </button>
      <button
        type="button"
        data-cad-ortho-btn="1"
        aria-pressed={prefs.ortho}
        title="CAD 正交模式（强制水平/垂直 0°/90° 方向锁定，快捷键 F8）"
        onClick={() => onChangePrefs({ ...prefs, ortho: !prefs.ortho })}
      >
        正交
      </button>
      <button
        type="button"
        data-cad-polar-btn="1"
        aria-pressed={prefs.polar}
        title={`CAD 极轴追踪（按 ${prefs.polarStep ?? 15}° 步进角吸附延长线，快捷键 F10）`}
        onClick={() => onChangePrefs({ ...prefs, polar: !prefs.polar })}
      >
        极轴
      </button>
      <button type="button" aria-pressed={prefs.snap} title="智能吸附对齐" onClick={() => onChangePrefs({ ...prefs, snap: !prefs.snap })}>
        吸附
      </button>
      <button
        type="button"
        data-wheel-mode={prefs.wheelMode}
        aria-pressed={prefs.wheelMode === 'zoom'}
        title={
          prefs.wheelMode === 'zoom'
            ? '当前：CAD 滚轮直接缩放（点击切换为滚轮平移）'
            : '当前：滚轮平移、Ctrl+滚轮缩放（点击切换为 CAD 滚轮缩放）'
        }
        onClick={() => onChangePrefs({ ...prefs, wheelMode: prefs.wheelMode === 'zoom' ? 'pan' : 'zoom' })}
      >
        {prefs.wheelMode === 'zoom' ? '滚轮:缩放' : '滚轮:平移'}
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
