/**
 * 画布智能右键上下文菜单（紧凑重构版）：
 * - 顶部 4 枚高频动作卡片（复制 / 副本 / 剪切 / 删除），列表不再重复出现
 * - 支持 inlineRow（一行多按钮紧凑排布，如层级 4 键、翻转 2 键），大幅压缩菜单高度、告别竖向溢出
 * - 所有快捷键角标统一从快捷键注册中心读取，随用户改键即时更新
 * - 自动按实际渲染尺寸防屏幕边缘裁切
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../components/ui.tsx';

export interface ContextInlineAction {
  id: string;
  label: string;
  icon?: string;
  shortcut?: string;
  disabled?: boolean;
  onSelect: () => void;
}

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: string;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  checked?: boolean;
  sep?: boolean;
  /** 分组小标题（轻量弱化文字，不占高） */
  groupLabel?: string;
  /** 紧凑横向按钮行（如：顶层 / 上移 / 下移 / 底层） */
  inlineActions?: ContextInlineAction[];
  onSelect?: () => void;
}

export interface ContextQuickAction {
  id: string;
  label: string;
  icon: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

interface Props {
  x: number;
  y: number;
  title?: string;
  quickActions?: ContextQuickAction[];
  items: ContextMenuItem[];
  onClose: () => void;
}

export function ContextMenu({ x, y, title, quickActions, items, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>(() => ({
    left: Math.min(Math.max(10, x), Math.max(10, window.innerWidth - 256)),
    top: Math.min(Math.max(10, y), Math.max(10, window.innerHeight - 360)),
  }));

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

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 10;
    const left = Math.min(Math.max(pad, x), Math.max(pad, window.innerWidth - rect.width - pad));
    const top = Math.min(Math.max(pad, y), Math.max(pad, window.innerHeight - rect.height - pad));
    setPos({ left, top });
  }, [x, y, items.length, quickActions?.length]);

  return (
    <div
      ref={ref}
      className="ctx-menu"
      role="menu"
      aria-label="画布快捷菜单"
      style={{ left: pos.left, top: pos.top, maxHeight: window.innerHeight - 20 }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {title && <div className="ctx-menu-title">{title}</div>}

      {quickActions && quickActions.length > 0 && (
        <>
          <div className="ctx-quick-grid">
            {quickActions.map((act) => (
              <button
                key={act.id}
                type="button"
                className={`ctx-quick-btn${act.danger ? ' danger' : ''}`}
                title={act.shortcut ? `${act.label} (${act.shortcut})` : act.label}
                disabled={act.disabled}
                onClick={() => {
                  if (act.disabled) return;
                  onClose();
                  act.onSelect();
                }}
              >
                <Icon name={act.icon} size={18} />
                <span>{act.label}</span>
              </button>
            ))}
          </div>
          <div className="ctx-menu-sep" role="separator" />
        </>
      )}

      <div className="ctx-menu-scroll">
        {items.map((item) => {
          if (item.sep) {
            return <div key={item.id} className="ctx-menu-sep" role="separator" />;
          }
          if (item.groupLabel) {
            return (
              <div key={item.id} className="ctx-menu-group-label">
                {item.groupLabel}
              </div>
            );
          }
          if (item.inlineActions && item.inlineActions.length > 0) {
            return (
              <div
                key={item.id}
                className="ctx-inline-row"
                style={{ gridTemplateColumns: `repeat(${item.inlineActions.length}, minmax(0, 1fr))` }}
                role="group"
                aria-label={item.label}
              >
                {item.inlineActions.map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    role="menuitem"
                    className="ctx-inline-btn"
                    title={sub.shortcut ? `${sub.label} (${sub.shortcut})` : sub.label}
                    disabled={sub.disabled}
                    onClick={() => {
                      if (sub.disabled) return;
                      onClose();
                      sub.onSelect();
                    }}
                  >
                    {sub.icon && <Icon name={sub.icon} size={16} />}
                    <span>{sub.label}</span>
                  </button>
                ))}
              </div>
            );
          }
          return (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              className={`ctx-menu-item${item.danger ? ' danger' : ''}${item.checked ? ' checked' : ''}`}
              disabled={item.disabled}
              onClick={() => {
                if (item.disabled) return;
                onClose();
                item.onSelect?.();
              }}
            >
              <span className="ctx-menu-ico" aria-hidden="true">
                {item.checked ? (
                  <Icon name="check" size={19} />
                ) : item.icon ? (
                  <Icon name={item.icon} size={19} />
                ) : null}
              </span>
              <span className="ctx-menu-label">{item.label}</span>
              {item.shortcut && <kbd className="ctx-menu-key">{item.shortcut}</kbd>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
