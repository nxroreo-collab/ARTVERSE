/** 属性面板共用的小控件 */
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Icon } from '../../components/ui.tsx';

export function NumField({
  label,
  value,
  onCommit,
  step = 1,
  min,
  max,
  disabled,
  width,
}: {
  label: string;
  value: number;
  onCommit: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  disabled?: boolean;
  width?: number | string;
}) {
  const [draft, setDraft] = useState(String(Math.round(value * 100) / 100));
  useEffect(() => setDraft(String(Math.round(value * 100) / 100)), [value]);
  const commit = () => {
    const n = Number(draft);
    if (!Number.isFinite(n)) {
      setDraft(String(value));
      return;
    }
    let v = n;
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    onCommit(v);
  };
  return (
    <label className="field" style={{ width }}>
      <span>{label}</span>
      <input
        className="input"
        type="number"
        step={step}
        disabled={disabled}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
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
      <select
        className="select"
        value={value}
        onChange={(e) => {
          onCommit(e.target.value as T);
          e.currentTarget.blur();
        }}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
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
