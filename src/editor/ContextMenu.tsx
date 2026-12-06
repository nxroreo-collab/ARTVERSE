/**
 * 画布智能右键上下文菜单（对齐 CorelDRAW / Adobe Illustrator）
 * 根据右键目标（对象 / 多选 / 参考线 / 画布空白）动态呈现对应专业操作。
 */
import { useEffect, useRef } from 'react';

export interface ContextMenuItem {
  id: string;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  checked?: boolean;
  sep?: boolean;
  onSelect?: () => void;
}

interface Props {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

export function ContextMenu({ x, y, items, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  // 防止菜单超出视口右下边界
  const estH = items.reduce((acc, it) => acc + (it.sep ? 9 : 30), 12);
  const left = Math.min(Math.max(8, x), Math.max(8, window.innerWidth - 228));
  const top = Math.min(Math.max(8, y), Math.max(8, window.innerHeight - estH - 8));

  return (
    <div
      ref={ref}
      className="ctx-menu"
      role="menu"
      aria-label="画布快捷菜单"
      style={{ left, top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item) =>
        item.sep ? (
          <div key={item.id} className="ctx-menu-sep" role="separator" />
        ) : (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            className={`ctx-menu-item${item.danger ? ' danger' : ''}`}
            disabled={item.disabled}
            onClick={() => {
              if (item.disabled) return;
              onClose();
              item.onSelect?.();
            }}
          >
            <span className="ctx-menu-check" aria-hidden="true">
              {item.checked ? '✓' : ''}
            </span>
            <span className="ctx-menu-label">{item.label}</span>
            {item.shortcut && <kbd className="ctx-menu-key">{item.shortcut}</kbd>}
          </button>
        ),
      )}
    </div>
  );
}
