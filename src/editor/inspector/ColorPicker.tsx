/** 编辑器自定义取色器控件（HSV 饱和度/明度面板 + 色相滑块 + HEX/RGB 输入 + 常用色板 + 吸管） */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const PRESET_SWATCHES = [
  '#0f172a', '#334155', '#64748b', '#cbd5e1', '#f8fafc', '#ffffff',
  '#ef4444', '#f97316', '#f59e0b', '#eab308', '#22c55e', '#10b981',
  '#06b6d4', '#3b82f6', '#2563eb', '#6366f1', '#8b5cf6', '#ec4899',
];

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function normalizeHex(raw: string): string | null {
  const s = raw.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(s)) {
    return '#' + s.split('').map((c) => c + c).join('').toLowerCase();
  }
  if (/^[0-9a-f]{6}$/i.test(s)) {
    return '#' + s.toLowerCase();
  }
  return null;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const norm = normalizeHex(hex) ?? '#000000';
  return {
    r: parseInt(norm.slice(1, 3), 16),
    g: parseInt(norm.slice(3, 5), 16),
    b: parseInt(norm.slice(5, 7), 16),
  };
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

function hsvToRgb(h: number, s: number, v: number): { r: number; g: number; b: number } {
  const c = v * s;
  const hh = ((h % 360) + 360) % 360 / 60;
  const x = c * (1 - Math.abs((hh % 2) - 1));
  const m = v - c;
  let rn = 0;
  let gn = 0;
  let bn = 0;
  if (hh < 1) [rn, gn, bn] = [c, x, 0];
  else if (hh < 2) [rn, gn, bn] = [x, c, 0];
  else if (hh < 3) [rn, gn, bn] = [0, c, x];
  else if (hh < 4) [rn, gn, bn] = [0, x, c];
  else if (hh < 5) [rn, gn, bn] = [x, 0, c];
  else [rn, gn, bn] = [c, 0, x];
  return {
    r: Math.round((rn + m) * 255),
    g: Math.round((gn + m) * 255),
    b: Math.round((bn + m) * 255),
  };
}

function hsvToHex(h: number, s: number, v: number): string {
  const { r, g, b } = hsvToRgb(h, s, v);
  return rgbToHex(r, g, b);
}

function rgbToCmyk(r: number, g: number, b: number): { c: number; m: number; y: number; k: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const k = 1 - Math.max(rn, gn, bn);
  if (k >= 1) return { c: 0, m: 0, y: 0, k: 100 };
  const c = (1 - rn - k) / (1 - k);
  const m = (1 - gn - k) / (1 - k);
  const y = (1 - bn - k) / (1 - k);
  return {
    c: Math.round(c * 100),
    m: Math.round(m * 100),
    y: Math.round(y * 100),
    k: Math.round(k * 100),
  };
}

function cmykToRgb(c: number, m: number, y: number, k: number): { r: number; g: number; b: number } {
  const cn = clamp(c, 0, 100) / 100;
  const mn = clamp(m, 0, 100) / 100;
  const yn = clamp(y, 0, 100) / 100;
  const kn = clamp(k, 0, 100) / 100;
  return {
    r: Math.round(255 * (1 - cn) * (1 - kn)),
    g: Math.round(255 * (1 - mn) * (1 - kn)),
    b: Math.round(255 * (1 - yn) * (1 - kn)),
  };
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d !== 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) };
}

function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  const hn = ((h % 360) + 360) % 360;
  const sn = clamp(s, 0, 100) / 100;
  const ln = clamp(l, 0, 100) / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = ln - c / 2;
  let rn = 0;
  let gn = 0;
  let bn = 0;
  if (hn < 60) [rn, gn, bn] = [c, x, 0];
  else if (hn < 120) [rn, gn, bn] = [x, c, 0];
  else if (hn < 180) [rn, gn, bn] = [0, c, x];
  else if (hn < 240) [rn, gn, bn] = [0, x, c];
  else if (hn < 300) [rn, gn, bn] = [x, 0, c];
  else [rn, gn, bn] = [c, 0, x];
  return {
    r: Math.round((rn + m) * 255),
    g: Math.round((gn + m) * 255),
    b: Math.round((bn + m) * 255),
  };
}

type ColorSpaceMode = 'cmyk' | 'rgb' | 'hsl' | 'hex';
const MODE_STORAGE_KEY = 'artverse.colorPicker.mode';

function loadColorMode(): ColorSpaceMode {
  try {
    const v = localStorage.getItem(MODE_STORAGE_KEY);
    if (v === 'cmyk' || v === 'rgb' || v === 'hsl' || v === 'hex') return v;
  } catch {
    /* ignore */
  }
  return 'cmyk';
}

interface EyeDropperResult {
  sRGBHex: string;
}

interface EyeDropperCtor {
  new (): { open: () => Promise<EyeDropperResult> };
}

export interface ColorFieldProps {
  label: string;
  value: string;
  onLive: (v: string) => void;
  onCommit: (v: string) => void;
}

export function ColorField({ label, value, onLive, onCommit }: ColorFieldProps) {
  const safeHex = normalizeHex(value) ?? '#000000';
  const [open, setOpen] = useState(false);
  const [colorMode, setColorMode] = useState<ColorSpaceMode>(() => loadColorMode());
  const [textDraft, setTextDraft] = useState(value);
  const [hsv, setHsv] = useState(() => {
    const { r, g, b } = hexToRgb(safeHex);
    return rgbToHsv(r, g, b);
  });
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const svRef = useRef<HTMLDivElement>(null);
  const hueRef = useRef<HTMLDivElement>(null);
  const lastHexRef = useRef(safeHex);

  useEffect(() => {
    setTextDraft(value);
    const norm = normalizeHex(value);
    if (norm && norm !== lastHexRef.current) {
      lastHexRef.current = norm;
      const { r, g, b } = hexToRgb(norm);
      const next = rgbToHsv(r, g, b);
      setHsv((prev) => ({
        h: next.s === 0 ? prev.h : next.h,
        s: next.s,
        v: next.v,
      }));
    }
  }, [value]);

  const updatePos = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const popW = 264;
    const popH = 356;
    const margin = 10;
    let left = r.left - popW - 10;
    if (left < margin) left = Math.min(window.innerWidth - popW - margin, Math.max(margin, r.left));
    let top = r.top;
    if (top + popH > window.innerHeight - margin) {
      top = Math.max(margin, window.innerHeight - popH - margin);
    }
    setPos({ top, left });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePos();
    const onResize = () => updatePos();
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onResize, true);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onResize, true);
    };
  }, [open, updatePos]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const applyHsv = useCallback(
    (next: { h: number; s: number; v: number }, commit: boolean) => {
      setHsv(next);
      const hex = hsvToHex(next.h, next.s, next.v);
      lastHexRef.current = hex;
      setTextDraft(hex);
      if (commit) onCommit(hex);
      else onLive(hex);
    },
    [onCommit, onLive],
  );

  const handleSvPointer = (e: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
    const rect = svRef.current?.getBoundingClientRect();
    if (!rect) return;
    const s = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    const v = clamp(1 - (e.clientY - rect.top) / rect.height, 0, 1);
    applyHsv({ ...hsv, s, v }, commit);
  };

  const handleHuePointer = (e: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
    const rect = hueRef.current?.getBoundingClientRect();
    if (!rect) return;
    const h = clamp(((e.clientX - rect.left) / rect.width) * 360, 0, 359.9);
    applyHsv({ ...hsv, h }, commit);
  };

  const rgb = hsvToRgb(hsv.h, hsv.s, hsv.v);
  const cmyk = rgbToCmyk(rgb.r, rgb.g, rgb.b);
  const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const currentHex = hsvToHex(hsv.h, hsv.s, hsv.v);
  const hueHex = hsvToHex(hsv.h, 1, 1);
  const eyeDropperCtor = (typeof window !== 'undefined' ? (window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper : undefined);

  const switchColorMode = (next: ColorSpaceMode) => {
    setColorMode(next);
    try {
      localStorage.setItem(MODE_STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  };

  const commitRgb = (r: number, g: number, b: number) => {
    const hex = rgbToHex(r, g, b);
    lastHexRef.current = hex;
    setHsv(rgbToHsv(r, g, b));
    setTextDraft(hex);
    onCommit(hex);
  };

  const commitText = () => {
    const norm = normalizeHex(textDraft);
    if (norm) {
      lastHexRef.current = norm;
      const { r, g, b } = hexToRgb(norm);
      setHsv(rgbToHsv(r, g, b));
      setTextDraft(norm);
      onCommit(norm);
    } else {
      setTextDraft(value);
    }
  };

  return (
    <div className="field">
      <span>{label}</span>
      <div className="color-field-box">
        <button
          ref={triggerRef}
          type="button"
          className={`color-swatch-btn${open ? ' is-open' : ''}`}
          aria-label={`选择${label}`}
          aria-expanded={open}
          title="点击打开取色面板"
          onClick={() => setOpen((v) => !v)}
        >
          <span className="color-swatch-fill" style={{ backgroundColor: value }} />
        </button>
        <input
          type="text"
          className="color-hex-input"
          value={textDraft}
          spellCheck={false}
          aria-label={`${label}十六进制色值`}
          onChange={(e) => {
            const raw = e.target.value;
            setTextDraft(raw);
            const norm = normalizeHex(raw);
            if (norm) {
              lastHexRef.current = norm;
              const { r, g, b } = hexToRgb(norm);
              setHsv(rgbToHsv(r, g, b));
              onLive(norm);
            }
          }}
          onBlur={commitText}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              commitText();
              e.currentTarget.blur();
            } else if (e.key === 'Escape') {
              setTextDraft(value);
              e.currentTarget.blur();
            }
          }}
        />
      </div>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            className="color-picker-popover"
            style={{ top: pos.top, left: pos.left }}
            role="dialog"
            aria-label={`${label}取色器`}
          >
            <div
              ref={svRef}
              className="cp-sv-box"
              style={{ backgroundColor: hueHex }}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                handleSvPointer(e, false);
              }}
              onPointerMove={(e) => {
                if (e.buttons & 1) handleSvPointer(e, false);
              }}
              onPointerUp={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
                handleSvPointer(e, true);
              }}
            >
              <div className="cp-sv-white" />
              <div className="cp-sv-black" />
              <div
                className="cp-sv-thumb"
                style={{
                  left: `${hsv.s * 100}%`,
                  top: `${(1 - hsv.v) * 100}%`,
                  backgroundColor: currentHex,
                }}
              />
            </div>

            <div className="cp-hue-row">
              {eyeDropperCtor && (
                <button
                  type="button"
                  className="cp-eyedropper-btn"
                  title="屏幕吸管取色"
                  onClick={async () => {
                    try {
                      const res = await new eyeDropperCtor().open();
                      const norm = normalizeHex(res.sRGBHex);
                      if (norm) {
                        lastHexRef.current = norm;
                        const { r, g, b } = hexToRgb(norm);
                        setHsv(rgbToHsv(r, g, b));
                        setTextDraft(norm);
                        onCommit(norm);
                      }
                    } catch {
                      /* 用户取消吸管 */
                    }
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m2 22 1-1h3l9-9" />
                    <path d="M3 21v-3l9-9" />
                    <path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z" />
                  </svg>
                </button>
              )}
              <div
                ref={hueRef}
                className="cp-hue-track"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  handleHuePointer(e, false);
                }}
                onPointerMove={(e) => {
                  if (e.buttons & 1) handleHuePointer(e, false);
                }}
                onPointerUp={(e) => {
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                  handleHuePointer(e, true);
                }}
              >
                <div
                  className="cp-hue-thumb"
                  style={{ left: `${(hsv.h / 360) * 100}%`, backgroundColor: hueHex }}
                />
              </div>
            </div>

            <div className="cp-mode-tabs" role="tablist" aria-label="色彩模式">
              {(
                [
                  { id: 'cmyk', label: 'CMYK' },
                  { id: 'rgb', label: 'RGB' },
                  { id: 'hsl', label: 'HSL' },
                  { id: 'hex', label: 'HEX' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="tab"
                  aria-selected={colorMode === m.id}
                  className={colorMode === m.id ? 'active' : ''}
                  onClick={() => switchColorMode(m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {colorMode === 'cmyk' && (
              <div className="cp-channels-row cols-4">
                {(['c', 'm', 'y', 'k'] as const).map((ch) => (
                  <label key={ch} className="cp-rgb-cell">
                    <span>{ch.toUpperCase()}</span>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={cmyk[ch]}
                      onChange={(e) => {
                        const val = clamp(Number(e.target.value) || 0, 0, 100);
                        const next = { ...cmyk, [ch]: val };
                        const out = cmykToRgb(next.c, next.m, next.y, next.k);
                        commitRgb(out.r, out.g, out.b);
                      }}
                    />
                  </label>
                ))}
              </div>
            )}

            {colorMode === 'rgb' && (
              <div className="cp-channels-row cols-3">
                {(['r', 'g', 'b'] as const).map((ch) => (
                  <label key={ch} className="cp-rgb-cell">
                    <span>{ch.toUpperCase()}</span>
                    <input
                      type="number"
                      min={0}
                      max={255}
                      value={rgb[ch]}
                      onChange={(e) => {
                        const val = clamp(Number(e.target.value) || 0, 0, 255);
                        const next = { ...rgb, [ch]: val };
                        commitRgb(next.r, next.g, next.b);
                      }}
                    />
                  </label>
                ))}
              </div>
            )}

            {colorMode === 'hsl' && (
              <div className="cp-channels-row cols-3">
                {(
                  [
                    { ch: 'h', label: 'H', max: 360 },
                    { ch: 's', label: 'S', max: 100 },
                    { ch: 'l', label: 'L', max: 100 },
                  ] as const
                ).map(({ ch, label: chLabel, max }) => (
                  <label key={ch} className="cp-rgb-cell">
                    <span>{chLabel}</span>
                    <input
                      type="number"
                      min={0}
                      max={max}
                      value={hsl[ch]}
                      onChange={(e) => {
                        const val = clamp(Number(e.target.value) || 0, 0, max);
                        const next = { ...hsl, [ch]: val };
                        const out = hslToRgb(next.h, next.s, next.l);
                        commitRgb(out.r, out.g, out.b);
                      }}
                    />
                  </label>
                ))}
              </div>
            )}

            {colorMode === 'hex' && (
              <label className="cp-rgb-cell cp-hex-cell">
                <span>HEX</span>
                <input
                  type="text"
                  value={textDraft}
                  spellCheck={false}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setTextDraft(raw);
                    const norm = normalizeHex(raw);
                    if (norm) {
                      lastHexRef.current = norm;
                      const { r, g, b } = hexToRgb(norm);
                      setHsv(rgbToHsv(r, g, b));
                      onLive(norm);
                    }
                  }}
                  onBlur={commitText}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      commitText();
                      e.currentTarget.blur();
                    }
                  }}
                />
              </label>
            )}

            <div className="cp-swatches">
              {PRESET_SWATCHES.map((sw) => (
                <button
                  key={sw}
                  type="button"
                  className={`cp-swatch-chip${currentHex === sw ? ' is-active' : ''}`}
                  style={{ backgroundColor: sw }}
                  title={sw}
                  onClick={() => {
                    lastHexRef.current = sw;
                    const { r, g, b } = hexToRgb(sw);
                    setHsv(rgbToHsv(r, g, b));
                    setTextDraft(sw);
                    onCommit(sw);
                  }}
                />
              ))}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
