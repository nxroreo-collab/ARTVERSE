/**
 * 全局命令面板（Ctrl+K Command Palette）：
 * 聚合工具切换、矢量工坊、工作区模式、视图控制、AI 与导入导出命令，支持中英文关键词模糊过滤与全键盘导航。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../components/ui.tsx';

export interface PaletteCommand {
  id: string;
  label: string;
  category: string;
  keywords?: string;
  shortcut?: string;
  disabled?: boolean;
  run: () => void;
}

export function CommandPalette({ commands, onClose }: { commands: PaletteCommand[]; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = commands.filter((c) => !c.disabled);
    if (!q) return list;
    return list.filter((c) => {
      const hay = `${c.label} ${c.category} ${c.keywords ?? ''} ${c.shortcut ?? ''}`.toLowerCase();
      return q.split(/\s+/).every((part) => hay.includes(part));
    });
  }, [commands, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  function exec(cmd: PaletteCommand | undefined) {
    if (!cmd || cmd.disabled) return;
    onClose();
    cmd.run();
  }

  return (
    <div className="cmd-palette-mask" data-command-palette="1" onMouseDown={onClose}>
      <div className="cmd-palette" role="dialog" aria-label="全局命令面板" onMouseDown={(e) => e.stopPropagation()}>
        <div className="cmd-palette-head">
          <Icon name="search" size={16} />
          <input
            ref={inputRef}
            className="cmd-palette-input"
            placeholder="输入命令、工具或功能名称（如：偏移、矢量、绘图、AI、延展、DXF）…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIdx((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                exec(filtered[activeIdx]);
              }
            }}
          />
          <kbd className="cmd-kbd">Esc</kbd>
        </div>

        <div className="cmd-palette-list" role="listbox">
          {filtered.length === 0 ? (
            <div className="cmd-palette-empty">未找到匹配「{query}」的命令</div>
          ) : (
            filtered.slice(0, 40).map((cmd, idx) => (
              <button
                key={cmd.id}
                type="button"
                role="option"
                aria-selected={idx === activeIdx}
                className={`cmd-palette-item${idx === activeIdx ? ' active' : ''}`}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => exec(cmd)}
              >
                <span className="cmd-cat">{cmd.category}</span>
                <span className="cmd-label">{cmd.label}</span>
                {cmd.shortcut && <kbd className="cmd-kbd">{cmd.shortcut}</kbd>}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
