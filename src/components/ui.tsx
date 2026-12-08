import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CSSProperties, ReactNode } from 'react';
import { Icon } from './icons.tsx';

/* ------------------------------------------------------------------ 图标 */

/*
 * 图标实现集中在 ./icons.tsx（填充式 + 圆润线性两套体系），
 * 这里保持原来的导出位置不变，调用方（应用、编辑器、页面）无需改动：
 *   import { Icon } from '../components/ui.tsx';
 */
export { Icon } from './icons.tsx';
export type { IconName } from './icons.tsx';

/* ------------------------------------------------------------------ 提示 */

type ToastKind = 'info' | 'ok' | 'error';
interface ToastItem {
  id: number;
  kind: ToastKind;
  text: string;
}

const ToastContext = createContext<(text: string, kind?: ToastKind) => void>(() => {});
export const useToast = () => useContext(ToastContext);

/* ------------------------------------------------------------------ 统一确认/输入/提醒弹窗 */

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

export interface PromptOptions {
  title: string;
  message?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmText?: string;
  cancelText?: string;
}

export interface AlertOptions {
  title?: string;
  message: string;
  confirmText?: string;
}

export interface DialogApi {
  confirm: (opts: ConfirmOptions | string) => Promise<boolean>;
  prompt: (opts: PromptOptions) => Promise<string | null>;
  alert: (opts: AlertOptions | string) => Promise<void>;
}

type ActiveDialog =
  | { kind: 'confirm'; opts: ConfirmOptions; resolve: (ok: boolean) => void }
  | { kind: 'prompt'; opts: PromptOptions; resolve: (value: string | null) => void }
  | { kind: 'alert'; opts: AlertOptions; resolve: () => void };

const DialogContext = createContext<DialogApi>({
  confirm: async () => false,
  prompt: async () => null,
  alert: async () => {},
});
export const useDialog = () => useContext(DialogContext);

function UnifiedDialogView({
  dialog,
  onDone,
}: {
  dialog: ActiveDialog;
  onDone: () => void;
}) {
  const [inputVal, setInputVal] = useState(dialog.kind === 'prompt' ? (dialog.opts.defaultValue ?? '') : '');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (dialog.kind === 'prompt') {
      setInputVal(dialog.opts.defaultValue ?? '');
      window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 20);
    }
  }, [dialog]);

  const cancel = useCallback(() => {
    if (dialog.kind === 'confirm') dialog.resolve(false);
    else if (dialog.kind === 'prompt') dialog.resolve(null);
    else dialog.resolve();
    onDone();
  }, [dialog, onDone]);

  const submit = useCallback(() => {
    if (dialog.kind === 'confirm') dialog.resolve(true);
    else if (dialog.kind === 'prompt') dialog.resolve(inputVal);
    else dialog.resolve();
    onDone();
  }, [dialog, inputVal, onDone]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      } else if (e.key === 'Enter' && dialog.kind !== 'prompt') {
        e.preventDefault();
        e.stopPropagation();
        submit();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [cancel, submit, dialog.kind]);

  const isDanger = dialog.kind === 'confirm' && Boolean(dialog.opts.danger);
  const title =
    dialog.opts.title ??
    (dialog.kind === 'confirm' ? (isDanger ? '确认删除' : '请确认') : dialog.kind === 'alert' ? '提示' : '请输入');

  return createPortal(
    <div
      className="modal-mask ui-dialog-mask"
      data-ui-dialog="1"
      onMouseDown={(e) => e.target === e.currentTarget && cancel()}
    >
      <div className="modal ui-dialog-modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <div className={`ui-dialog-icon${isDanger ? ' danger' : ''}`} aria-hidden="true">
            <Icon name={isDanger ? 'trash' : dialog.kind === 'prompt' ? 'edit' : 'sparkles'} size={15} />
          </div>
          <div className="modal-title">{title}</div>
          <button type="button" className="btn btn-ghost btn-icon modal-close" onClick={cancel} aria-label="关闭">
            <Icon name="x" size={16} />
          </button>
        </div>
        <div className="modal-body ui-dialog-body">
          {dialog.opts.message && <p className="ui-dialog-message">{dialog.opts.message}</p>}
          {dialog.kind === 'prompt' && (
            <input
              ref={inputRef}
              className="input"
              value={inputVal}
              placeholder={dialog.opts.placeholder}
              onChange={(e) => setInputVal(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  submit();
                }
              }}
            />
          )}
        </div>
        <div className="modal-foot ui-dialog-foot">
          {dialog.kind !== 'alert' && (
            <button type="button" className="btn" onClick={cancel}>
              {dialog.opts.cancelText ?? '取消'}
            </button>
          )}
          <button
            type="button"
            className={`btn ${isDanger ? 'btn-danger-solid' : 'btn-primary'}`}
            data-ui-dialog-confirm="1"
            onClick={submit}
          >
            {dialog.opts.confirmText ?? (isDanger ? '确认删除' : '确定')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const [dialogQueue, setDialogQueue] = useState<ActiveDialog[]>([]);
  const seq = useRef(0);
  const activeDialog = dialogQueue[0] ?? null;

  const push = useCallback((text: string, kind: ToastKind = 'info') => {
    const id = ++seq.current;
    setItems((prev) => [...prev, { id, kind, text }]);
    const duration = kind === 'error' ? 4600 : 3000;
    window.setTimeout(() => setItems((prev) => prev.filter((t) => t.id !== id)), duration);
  }, []);

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const dialogApi = useMemo<DialogApi>(
    () => ({
      confirm: (raw) =>
        new Promise<boolean>((resolve) => {
          const opts: ConfirmOptions = typeof raw === 'string' ? { message: raw, danger: /删除|清空|撤销/.test(raw) } : raw;
          setDialogQueue((prev) => [...prev, { kind: 'confirm', opts, resolve }]);
        }),
      prompt: (opts) =>
        new Promise<string | null>((resolve) => {
          setDialogQueue((prev) => [...prev, { kind: 'prompt', opts, resolve }]);
        }),
      alert: (raw) =>
        new Promise<void>((resolve) => {
          const opts: AlertOptions = typeof raw === 'string' ? { message: raw } : raw;
          setDialogQueue((prev) => [...prev, { kind: 'alert', opts, resolve }]);
        }),
    }),
    [],
  );

  return (
    <ToastContext.Provider value={push}>
      <DialogContext.Provider value={dialogApi}>
        {children}
        {activeDialog && (
          <UnifiedDialogView
            dialog={activeDialog}
            onDone={() => setDialogQueue((prev) => prev.slice(1))}
          />
        )}
        <div className="toast-stack" aria-live="polite">
          {items.map((t) => (
            <div key={t.id} className={`toast ${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
              <span className="toast-icon" aria-hidden="true">
                {t.kind === 'error' ? '!' : t.kind === 'ok' ? '✓' : 'i'}
              </span>
              <span className="toast-text">{t.text}</span>
              <button type="button" className="toast-close" aria-label="关闭提示" onClick={() => dismiss(t.id)}>
                ×
              </button>
            </div>
          ))}
        </div>
      </DialogContext.Provider>
    </ToastContext.Provider>
  );
}

/* ------------------------------------------------------------------ 统一自定义下拉选择框 */

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export function CustomSelect<T extends string = string>({
  value,
  options,
  onChange,
  placeholder = '请选择…',
  disabled,
  className,
  style,
  ariaLabel,
  title,
  size = 'md',
  menuMinWidth,
  dataSelect,
}: {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  ariaLabel?: string;
  title?: string;
  size?: 'md' | 'sm' | 'pill';
  menuMinWidth?: number;
  dataSelect?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; width: number; flip: boolean }>({
    top: 0,
    left: 0,
    width: 120,
    flip: false,
  });
  const [activeIdx, setActiveIdx] = useState(-1);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const valueRef = useRef(value);
  valueRef.current = value;

  const selectedOpt = options.find((o) => o.value === value);

  const updatePos = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const estH = Math.min(280, optionsRef.current.length * 32 + 12);
    const spaceBelow = window.innerHeight - r.bottom - 8;
    const flip = spaceBelow < estH && r.top > spaceBelow;
    const w = Math.max(r.width, menuMinWidth ?? 0);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
    const top = flip ? Math.max(8, r.top - estH - 4) : Math.min(window.innerHeight - 40, r.bottom + 4);
    setPos({ top, left, width: w, flip });
  }, [menuMinWidth]);

  const updatePosRef = useRef(updatePos);
  updatePosRef.current = updatePos;

  useEffect(() => {
    if (!open) return;
    updatePosRef.current();
    const opts = optionsRef.current;
    const curVal = valueRef.current;
    const cur = opts.findIndex((o) => o.value === curVal && !o.disabled);
    setActiveIdx(cur >= 0 ? cur : opts.findIndex((o) => !o.disabled));

    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onResize = () => updatePosRef.current();
    const onScroll = (e: Event) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  const pick = (opt: SelectOption<T>) => {
    if (opt.disabled) return;
    setOpen(false);
    onChange(opt.value);
    triggerRef.current?.focus();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={title}
        disabled={disabled}
        data-custom-select={dataSelect ?? '1'}
        data-value={value}
        value={value}
        style={style}
        className={`ui-select-trigger size-${size}${open ? ' is-open' : ''}${!selectedOpt ? ' is-placeholder' : ''}${className ? ` ${className}` : ''}`}
        onClick={() => !disabled && setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (disabled) return;
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            setOpen(true);
            return;
          }
          if (!open) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
            triggerRef.current?.blur();
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            for (let step = 1; step <= options.length; step++) {
              const next = (activeIdx + step) % options.length;
              if (!options[next]?.disabled) {
                setActiveIdx(next);
                break;
              }
            }
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            for (let step = 1; step <= options.length; step++) {
              const next = (activeIdx - step + options.length) % options.length;
              if (!options[next]?.disabled) {
                setActiveIdx(next);
                break;
              }
            }
          } else if (e.key === 'Enter') {
            e.preventDefault();
            const item = options[activeIdx];
            if (item && !item.disabled) pick(item);
          }
        }}
      >
        <span className="ui-select-label">{selectedOpt ? selectedOpt.label : placeholder}</span>
        <svg className="ui-select-caret" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className={`ui-select-menu${pos.flip ? ' is-flip' : ''}`}
            role="listbox"
            aria-label={ariaLabel || title || '选项列表'}
            style={{ top: pos.top, left: pos.left, minWidth: pos.width }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isHighlighted = idx === activeIdx;
              return (
                <button
                  key={`${opt.value}-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={opt.disabled}
                  data-option-value={opt.value}
                  className={`ui-select-opt${isSelected ? ' is-selected' : ''}${isHighlighted ? ' is-highlighted' : ''}`}
                  onMouseEnter={() => !opt.disabled && setActiveIdx(idx)}
                  onClick={() => pick(opt)}
                >
                  <span className="ui-select-opt-label">{opt.label}</span>
                  {isSelected && <span className="ui-select-check" aria-hidden="true">✓</span>}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}

/* ------------------------------------------------------------------ 弹窗 */

export function Modal({
  title,
  children,
  onClose,
  footer,
  wide,
  dismissible = true,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  wide?: boolean;
  dismissible?: boolean;
}) {
  const maskRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!dismissible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const masks = document.querySelectorAll('.modal-mask');
      if (masks.length > 0 && masks[masks.length - 1] !== maskRef.current) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dismissible, onClose]);

  return (
    <div
      ref={maskRef}
      className="modal-mask"
      onMouseDown={(e) => dismissible && e.target === e.currentTarget && onClose()}
    >
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <div className="modal-title">{title}</div>
          {dismissible && (
            <button type="button" className="btn btn-ghost btn-icon modal-close" onClick={onClose} aria-label="关闭">
              <Icon name="x" size={16} />
            </button>
          )}
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ 状态块 */

export function Loading({ text = '加载中…' }: { text?: string }) {
  return (
    <div className="loading">
      <span className="spinner" /> {text}
    </div>
  );
}

export function EmptyState({ icon = 'file', title, desc, action }: { icon?: string; title: string; desc?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon name={icon} size={22} />
      </div>
      <div className="empty-title">{title}</div>
      {desc && <div className="empty-desc">{desc}</div>}
      {action}
    </div>
  );
}

export function Badge({ status, label }: { status: string; label: string }) {
  return <span className={`badge badge-${status}`}>{label}</span>;
}

export function Seg<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="seg" role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          role="tab"
          aria-selected={o.value === value}
          className={`seg-item ${o.value === value ? 'active' : ''}`}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function SearchBox({ value, onChange, placeholder = '搜索…' }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div className="search">
      <Icon name="search" size={14} />
      <input className="input" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

export function useDebounced<T>(value: T, delay = 260): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), delay);
    return () => window.clearTimeout(t);
  }, [value, delay]);
  return v;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const now = Date.now();
  const diff = now - d.getTime();
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | null; error: string | null; loading: boolean; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    fnRef
      .current()
      .then((res) => {
        if (alive) setData(res);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : '加载失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  return useMemo(() => ({ data, error, loading, reload: () => setTick((t) => t + 1) }), [data, error, loading]);
}
