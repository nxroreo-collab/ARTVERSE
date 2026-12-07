/** 属性面板共用的小控件 */
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { CustomSelect, Icon } from '../../components/ui.tsx';
import { evaluateNumericExpr, formatCleanNumber } from '../numeric-input.ts';

export function NumField({
  label,
  value,
  onCommit,
  onLive,
  step = 1,
  min,
  max,
  disabled,
  width,
  compact,
  suffix,
  title,
  ariaLabel,
  dataField,
}: {
  label: string;
  value: number;
  onCommit: (v: number) => void;
  onLive?: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  disabled?: boolean;
  width?: number | string;
  compact?: boolean;
  suffix?: string;
  title?: string;
  ariaLabel?: string;
  dataField?: string;
}) {
  const formatted = formatCleanNumber(value);
  const [draft, setDraft] = useState(formatted);
  const [focused, setFocused] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const skipBlurCommitRef = useRef(false);

  useEffect(() => {
    if (!focused && !scrubbing) setDraft(formatted);
  }, [formatted, focused, scrubbing]);

  const clampVal = (n: number) => {
    let v = Math.round(n * 100) / 100;
    if (Object.is(v, -0)) v = 0;
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    return v;
  };

  const commit = (rawOverride?: string) => {
    const raw = rawOverride ?? draft;
    const parsed = evaluateNumericExpr(raw);
    if (parsed === null) {
      setDraft(formatted);
      return;
    }
    const v = clampVal(parsed);
    setDraft(formatCleanNumber(v));
    if (Math.abs(v - value) > 1e-6) onCommit(v);
  };

  const startScrub = (e: React.PointerEvent) => {
    if (disabled || e.button !== 0 || !label) return;
    e.preventDefault();
    const startX = e.clientX;
    const baseVal = Number.isFinite(value) ? value : 0;
    let moved = false;
    let latest = baseVal;
    setScrubbing(true);
    const prevCursor = document.body.style.cursor;
    document.body.style.cursor = 'ew-resize';

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (!moved && Math.abs(dx) < 3) return;
      moved = true;
      const mult = ev.shiftKey ? 10 : ev.altKey ? 0.1 : 1;
      const next = clampVal(baseVal + Math.round(dx / 2) * step * mult);
      if (Math.abs(next - latest) < 1e-6) return;
      latest = next;
      setDraft(formatCleanNumber(next));
      onLive?.(next);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.style.cursor = prevCursor;
      setScrubbing(false);
      if (!moved) {
        inputRef.current?.focus();
        inputRef.current?.select();
        return;
      }
      if (Math.abs(latest - baseVal) > 1e-6) {
        onCommit(latest);
      } else {
        setDraft(formatted);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const fieldClass = compact
    ? `field num-field-compact${focused ? ' is-focused' : ''}${scrubbing ? ' is-scrubbing' : ''}${disabled ? ' is-disabled' : ''}`
    : `field num-field${scrubbing ? ' is-scrubbing' : ''}`;

  return (
    <label
      className={fieldClass}
      style={{ width }}
      title={title ?? (label ? `${label}（可输入算式如 200/2，或按住标签左右拖动微调）` : undefined)}
      data-num-field={dataField}
    >
      {label && (
        <span
          className={disabled ? undefined : 'num-scrub-label'}
          onPointerDown={startScrub}
        >
          {label}
        </span>
      )}
      <input
        ref={inputRef}
        className="input"
        type="text"
        inputMode="decimal"
        spellCheck={false}
        autoComplete="off"
        aria-label={ariaLabel ?? (label || undefined)}
        disabled={disabled}
        value={draft}
        onFocus={(e) => {
          setFocused(true);
          e.currentTarget.select();
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setFocused(false);
          if (skipBlurCommitRef.current) {
            skipBlurCommitRef.current = false;
            return;
          }
          commit();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
            skipBlurCommitRef.current = true;
            e.currentTarget.blur();
            return;
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            skipBlurCommitRef.current = true;
            setDraft(formatted);
            e.currentTarget.blur();
            return;
          }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const base = evaluateNumericExpr(draft) ?? value;
            const mult = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
            const delta = (e.key === 'ArrowUp' ? 1 : -1) * step * mult;
            const next = clampVal(base + delta);
            setDraft(formatCleanNumber(next));
            onCommit(next);
          }
        }}
      />
      {suffix && <em className="num-suffix">{suffix}</em>}
    </label>
  );
}

export function TextField({ label, value, onCommit, placeholder }: { label: string; value: string; onCommit: (v: string) => void; placeholder?: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <label className="field">
      <span>{label}</span>
      <input className="input" value={draft} placeholder={placeholder} onChange={(e) => setDraft(e.target.value)} onBlur={() => draft !== value && onCommit(draft)} />
    </label>
  );
}

export function TextArea({ label, value, onCommit, rows = 3 }: { label: string; value: string; onCommit: (v: string) => void; rows?: number }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <label className="field">
      <span>{label}</span>
      <textarea className="textarea" style={{ minHeight: rows * 22 }} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={() => draft !== value && onCommit(draft)} />
    </label>
  );
}

export function ColorField({ label, value, onLive, onCommit }: { label: string; value: string; onLive: (v: string) => void; onCommit: (v: string) => void }) {
  const safe = /^#[0-9a-f]{6}$/i.test(value) ? value : '#000000';
  return (
    <label className="field">
      <span>{label}</span>
      <div className="color-row">
        <span className="swatch" style={{ background: value }}>
          <input type="color" value={safe} onInput={(e) => onLive((e.target as HTMLInputElement).value)} onChange={(e) => onCommit((e.target as HTMLInputElement).value)} />
        </span>
        <input className="input" value={value} onChange={(e) => onLive(e.target.value)} onBlur={(e) => onCommit(e.target.value)} />
      </div>
    </label>
  );
}

export function SelectField<T extends string>({ label, value, options, onCommit }: { label: string; value: T; options: { value: T; label: string }[]; onCommit: (v: T) => void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <CustomSelect
        value={value}
        options={options}
        ariaLabel={label}
        onChange={(v) => onCommit(v)}
      />
    </label>
  );
}

export function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="switch">
      <span>{label}</span>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function Group({
  title,
  children,
  right,
  collapsible = false,
  defaultOpen = true,
}: {
  title: string;
  children: ReactNode;
  right?: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`group${collapsible && !open ? ' is-collapsed' : ''}`}>
      <div className="group-title">
        {collapsible ? (
          <button type="button" className="group-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            <Icon name="chevron-right" size={14} className={open ? 'group-caret open' : 'group-caret'} />
            <span>{title}</span>
          </button>
        ) : (
          <span>{title}</span>
        )}
        {right && <span className="group-right" onClick={(e) => e.stopPropagation()}>{right}</span>}
      </div>
      {(!collapsible || open) && children}
    </div>
  );
}

export function Row({ cols = 2, children }: { cols?: number; children: ReactNode }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))`, gap: 8 }}>
      {children}
    </div>
  );
}
