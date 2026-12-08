/**
 * AutoCAD 式光标旁动态命令输入窗口（CadCursorCommandBox）：
 * - 跟随鼠标当前屏幕坐标弹出（自动防越界），键入命令字母即时匹配候选项
 * - 按 Space（空格）或 Enter 立即确认执行当前命令，按 ↑/↓/Tab 切换候选项，按 Esc 取消
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { matchCadAliasCatalog, type CadAliasCatalogItem } from '../cad/command-machine.ts';

export interface CadCursorCommandBoxProps {
  value: string;
  screenX: number;
  screenY: number;
  areaW: number;
  areaH: number;
  onChange: (next: string) => void;
  onExecute: (alias: string) => void;
  onClose: () => void;
}

export function CadCursorCommandBox({
  value,
  screenX,
  screenY,
  areaW,
  areaH,
  onChange,
  onExecute,
  onClose,
}: CadCursorCommandBoxProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const blurTimerRef = useRef<number | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    return () => {
      if (blurTimerRef.current !== null) {
        window.clearTimeout(blurTimerRef.current);
        blurTimerRef.current = null;
      }
    };
  }, []);

  const candidates = useMemo<CadAliasCatalogItem[]>(() => matchCadAliasCatalog(value, 6), [value]);

  useEffect(() => {
    setActiveIdx(0);
  }, [value]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    const len = el.value.length;
    el.setSelectionRange(len, len);
  }, []);

  const boxW = 264;
  const estH = 44 + candidates.length * 32 + 24;
  const left = Math.max(12, Math.min(Math.max(12, areaW - boxW - 12), screenX + 18));
  const top = Math.max(28, Math.min(Math.max(28, areaH - estH - 16), screenY + 18));

  const confirm = () => {
    const picked = candidates[activeIdx];
    if (picked) {
      onExecute(picked.alias);
    } else if (value.trim()) {
      onExecute(value.trim());
    } else {
      onClose();
    }
  };

  return (
    <div
      className="cad-cursor-cmd"
      data-cad-cursor-cmd="1"
      style={{ left, top, width: boxW }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="cad-cursor-cmd-head">
        <span className="cad-cursor-cmd-tag">CMD</span>
        <input
          ref={inputRef}
          type="text"
          className="cad-cursor-cmd-input"
          value={value}
          placeholder="输入命令别名 (L / PL / M / CO / TB…)"
          aria-label="CAD 光标旁命令输入"
          onChange={(e) => {
            const next = e.target.value;
            onChange(next);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
              return;
            }
            if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault();
              confirm();
              return;
            }
            if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) {
              e.preventDefault();
              if (candidates.length > 0) setActiveIdx((i) => (i + 1) % candidates.length);
              return;
            }
            if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) {
              e.preventDefault();
              if (candidates.length > 0) setActiveIdx((i) => (i - 1 + candidates.length) % candidates.length);
              return;
            }
            if (e.key === 'Backspace' && value.length === 0) {
              e.preventDefault();
              onClose();
            }
          }}
          onBlur={() => {
            // 延迟关闭以便点击候选项触发 onMouseDown/onClick
            if (blurTimerRef.current !== null) {
              window.clearTimeout(blurTimerRef.current);
            }
            blurTimerRef.current = window.setTimeout(() => {
              blurTimerRef.current = null;
              if (document.activeElement !== inputRef.current) onClose();
            }, 140);
          }}
        />
        <span className="cad-cursor-cmd-kbd">Space 确认</span>
      </div>

      {candidates.length > 0 ? (
        <div className="cad-cursor-cmd-list" role="listbox" aria-label="CAD 命令补全列表">
          {candidates.map((item, idx) => (
            <button
              key={item.alias}
              type="button"
              role="option"
              aria-selected={idx === activeIdx}
              className={`cad-cursor-cmd-item${idx === activeIdx ? ' active' : ''}`}
              onMouseEnter={() => setActiveIdx(idx)}
              onMouseDown={(e) => {
                e.preventDefault();
                onExecute(item.alias);
              }}
            >
              <span className="cad-cursor-alias">{item.alias}</span>
              <span className="cad-cursor-name">{item.label}</span>
              <span className="cad-cursor-desc">{item.desc}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="cad-cursor-cmd-empty">未匹配到命令「{value}」，按 Esc 取消</div>
      )}
    </div>
  );
}
