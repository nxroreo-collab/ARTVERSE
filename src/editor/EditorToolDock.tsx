import { memo } from 'react';
import { Icon } from '../components/ui.tsx';
import { TOOL_META, type Tool } from './types.ts';

export interface EditorToolDockProps {
  tool: Tool;
  selectedCount: number;
  dimMenuOpen: boolean;
  onSelectTool: (t: Tool) => void;
  onGroup: () => void;
  onDelete: () => void;
  onOpenImport: () => void;
  onToggleDimMenu: () => void;
  onAddDimension: (mode: 'h' | 'v' | 'both' | 'callout') => void;
}

/** 画布底部中央悬浮工具条（绘图工具、编组、删除、导入与工程尺寸标注） */
export const EditorToolDock = memo(function EditorToolDock({
  tool,
  selectedCount,
  dimMenuOpen,
  onSelectTool,
  onGroup,
  onDelete,
  onOpenImport,
  onToggleDimMenu,
  onAddDimension,
}: EditorToolDockProps) {
  return (
    <div className="floating-tool-dock" role="toolbar" aria-label="绘图工具">
      {TOOL_META.map((t, i) => (
        <div key={t.tool} style={{ display: 'contents' }}>
          {(i === 1 || t.tool === 'text' || t.tool === 'eyedropper') && <span className="dock-sep" />}
          <button
            className={`tool-btn ${tool === t.tool ? 'active' : ''}`}
            title={`${t.label}（${t.key}）`}
            onClick={() => onSelectTool(t.tool)}
          >
            <Icon name={t.icon} size={20} />
            <span className="tool-key" aria-hidden="true">
              {t.key}
            </span>
          </button>
        </div>
      ))}
      <span className="dock-sep" />
      <button className="tool-btn" title="编组 (Ctrl+G)" disabled={selectedCount < 2} onClick={onGroup}>
        <Icon name="layers" size={20} />
      </button>
      <button className="tool-btn" title="删除选中 (Delete)" disabled={selectedCount === 0} onClick={onDelete}>
        <Icon name="trash" size={20} />
      </button>
      <button className="tool-btn" title="导入图片 / SVG / CAD / 源文件 (Ctrl+Shift+I)" onClick={onOpenImport}>
        <Icon name="upload" size={20} />
      </button>
      <div style={{ position: 'relative', display: 'inline-flex' }}>
        <button
          className={`tool-btn ${dimMenuOpen ? 'active' : ''}`}
          title="工程尺寸标注与工艺引线（水平 / 垂直 / 引出线）"
          aria-expanded={dimMenuOpen}
          onClick={onToggleDimMenu}
        >
          <Icon name="dimension" size={20} />
        </button>
        {dimMenuOpen && (
          <div className="dim-popover" role="menu" aria-label="工程标注工具">
            <button type="button" role="menuitem" onClick={() => onAddDimension('h')}>
              水平尺寸标注
            </button>
            <button type="button" role="menuitem" onClick={() => onAddDimension('v')}>
              垂直尺寸标注
            </button>
            <button type="button" role="menuitem" onClick={() => onAddDimension('both')}>
              水平 + 垂直双向标注
            </button>
            <button type="button" role="menuitem" onClick={() => onAddDimension('callout')}>
              工艺引出线标注
            </button>
          </div>
        )}
      </div>
    </div>
  );
});
