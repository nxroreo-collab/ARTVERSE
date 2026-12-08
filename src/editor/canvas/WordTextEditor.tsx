/**
 * Canva 风格透明画布内联富文本编辑器（WordTextEditor）：
 * - 彻底透明画布编辑层（无黑底、无重影），所见即所得与 SVG 导出 100% 一致
 * - 单行悬浮纯白大圆角胶囊属性条：字体胶囊 + 一体式 [ - 字号 + ] 微调框 + 文字颜色 A + B/I/U/S
 *   + 对齐/列表/行距微菜单 + 荧光高亮 + 格式刷 + 清除格式 + 完成
 * - 动态测量实际渲染宽度并按视口钳制定位，彻底消除工具栏裁切与右侧溢出
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TextNode, TextRun } from '../../shared/design-schema.ts';
import {
  adjustRunsForTextChange,
  applyStyleToRange,
  captureFormatBrush,
  clearRangeFormatting,
  handleListEnter,
  normalizeRuns,
  queryRangeStyle,
  toggleRangeFlag,
  type TextFormatBrush,
} from '../word-text-ops.ts';
import type { View } from '../types.ts';

const WORD_FONT_FAMILIES = [
  { value: '"Source Han Sans SC", "Noto Sans CJK SC", sans-serif', label: '思源黑体' },
  { value: '"Microsoft YaHei", "PingFang SC", sans-serif', label: '微软雅黑' },
  { value: '"SimSun", "Songti SC", serif', label: '宋体' },
  { value: '"SimHei", "Heiti SC", sans-serif', label: '黑体' },
  { value: '"KaiTi", "Kaiti SC", serif', label: '楷体' },
  { value: 'Georgia, "Times New Roman", serif', label: 'Georgia' },
  { value: 'Arial, Helvetica, sans-serif', label: 'Arial' },
  { value: '"JetBrains Mono", Consolas, monospace', label: '等宽代码体' },
];

const WORD_FONT_SIZES = [10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 42, 48, 56, 64, 72, 96];

const WORD_TEXT_COLORS = [
  '#0f172a', '#334155', '#64748b', '#94a3b8', '#cbd5e1', '#ffffff',
  '#dc2626', '#ea580c', '#d97706', '#16a34a', '#0284c7', '#2563eb',
  '#4f46e5', '#7c3aed', '#c026d3', '#e11d48', '#0d9488', '#65a30d',
];

const WORD_HIGHLIGHT_COLORS = [
  { value: '#fef08a', label: '荧光黄' },
  { value: '#bbf7d0', label: '薄荷绿' },
  { value: '#bae6fd', label: '天蓝' },
  { value: '#fbcfe8', label: '樱花粉' },
  { value: '#e9d5ff', label: '淡紫' },
  { value: '#fed7aa', label: '柔橙' },
  { value: '#e2e8f0', label: '浅灰' },
  { value: '', label: '无突出显示' },
];

const WORD_LINE_HEIGHTS = [1.0, 1.15, 1.25, 1.4, 1.5, 1.75, 2.0];

// 模块级格式刷缓存，支持跨文本框刷格式
let sharedFormatBrush: TextFormatBrush | null = null;

type ActivePopover = 'none' | 'font' | 'size' | 'textColor' | 'highlight' | 'align' | 'list' | 'paragraph';

export interface WordTextEditorProps {
  node: TextNode;
  view: View;
  area: { w: number; h: number };
  onPatchLive: (patch: Partial<TextNode>) => void;
  onCommit: (patch: Partial<TextNode>) => void;
  onClose: () => void;
  onUndo?: () => void;
}

interface RenderPiece {
  text: string;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: number;
  color?: string;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  highlight?: string;
  script?: 'sub' | 'sup';
}

function splitParagraphRuns(text: string, paraStart: number, paraEnd: number, runs: TextRun[]): RenderPiece[] {
  const pieces: RenderPiece[] = [];
  if (paraEnd <= paraStart) return [{ text: '' }];
  let cursor = paraStart;
  while (cursor < paraEnd) {
    const active = runs.filter((r) => cursor >= r.start && cursor < r.end);
    let next = paraEnd;
    for (const r of runs) {
      if (r.start > cursor && r.start < next) next = r.start;
      if (r.end > cursor && r.end < next) next = r.end;
    }
    const seg = text.slice(cursor, next);
    const merged: RenderPiece = { text: seg };
    for (const r of active) Object.assign(merged, r.style);
    pieces.push(merged);
    cursor = next;
  }
  return pieces;
}

function resolveFontDisplayName(fontFamily: string): string {
  const exact = WORD_FONT_FAMILIES.find((f) => f.value === fontFamily);
  if (exact) return exact.label;
  const first = fontFamily.split(',')[0].replace(/["']/g, '').trim();
  const fuzzy = WORD_FONT_FAMILIES.find((f) => f.value.toLowerCase().includes(first.toLowerCase()) || f.label === first);
  if (fuzzy) return fuzzy.label;
  return first || '默认字体';
}

/* ------------------------------------------------------------------ Word 专属 SVG 线性图标 */

function SvgChevron() {
  return (
    <svg width="12" height="12" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <path d="M2.2 3.5L5 6.4L7.8 3.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SvgMinus() {
  return (
    <svg width="14" height="14" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2.2 6H9.8" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}

function SvgPlus() {
  return (
    <svg width="14" height="14" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M6 2.2V9.8M2.2 6H9.8" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}

function SvgFormatPainter() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.8 2.4H11.6V6.2H2.8V2.4Z" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" />
      <path d="M11.6 4.3H13.4V8.3H7.5V10.2" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="6.1" y="10.2" width="2.8" height="3.8" rx="1" stroke="currentColor" strokeWidth="1.75" />
    </svg>
  );
}

function SvgClearFormat() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.4 3.4H10.6M6.5 3.4L4.5 12.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.6 12.3L13.5 8.4C14 7.9 14 7.1 13.5 6.6L12.2 5.3C11.7 4.8 10.9 4.8 10.4 5.3L6.8 8.9L9.6 12.3Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
      <path d="M8.4 12.7H13.9" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

function SvgHighlighter() {
  return (
    <svg width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M10.4 2.1L13.7 5.4L7.2 11.9H3.9V8.6L10.4 2.1Z" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" />
      <path d="M2.2 12.5L4.2 10.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

function SvgAlign({ kind }: { kind: 'left' | 'center' | 'right' | 'justify' }) {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      {kind === 'left' && (
        <>
          <path d="M2.2 3.3H13.8M2.2 6.7H10.2M2.2 10.1H13.8M2.2 13.4H9.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </>
      )}
      {kind === 'center' && (
        <>
          <path d="M2.2 3.3H13.8M4.1 6.7H11.9M2.2 10.1H13.8M4.6 13.4H11.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </>
      )}
      {kind === 'right' && (
        <>
          <path d="M2.2 3.3H13.8M5.8 6.7H13.8M2.2 10.1H13.8M6.8 13.4H13.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </>
      )}
      {kind === 'justify' && (
        <>
          <path d="M2.2 3.3H13.8M2.2 6.7H13.8M2.2 10.1H13.8M2.2 13.4H13.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

function SvgBulletList() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="3.1" cy="3.8" r="1.4" fill="currentColor" />
      <circle cx="3.1" cy="8" r="1.4" fill="currentColor" />
      <circle cx="3.1" cy="12.2" r="1.4" fill="currentColor" />
      <path d="M6.4 3.8H13.8M6.4 8H13.8M6.4 12.2H13.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function SvgNumberList() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.4 3.3L3.4 2.5V5.6M2.4 5.6H4.3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2.3 8.1C2.3 7.5 2.8 7.1 3.4 7.1C4 7.1 4.4 7.5 4.4 8C4.4 8.7 3.2 9.2 2.3 10.1H4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2.5 12.3H4.3M6.9 3.8H13.8M6.9 8H13.8M6.9 12.2H13.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function SvgLineSpacing() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.8 3V13M2 4.9L3.8 2.9L5.6 4.9M2 11.1L3.8 13.1L5.6 11.1" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M7.8 4H13.8M7.8 8H13.8M7.8 12H13.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function SvgCheck() {
  return (
    <svg width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3 8.4L6.4 11.8L13 4.6" stroke="currentColor" strokeWidth="2.15" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/* ------------------------------------------------------------------ 主组件 */

export function WordTextEditor({
  node,
  view,
  area,
  onPatchLive,
  onCommit,
  onClose,
  onUndo,
}: WordTextEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const isComposingRef = useRef(false);
  const hasEditedRef = useRef(false);
  const initialRef = useRef<{ text: string; runs: TextRun[] | undefined }>({
    text: node.text,
    runs: node.runs,
  });

  const [draftText, setDraftText] = useState<string | null>(null);
  const [sel, setSel] = useState<{ start: number; end: number }>({ start: 0, end: node.text.length });
  const [openPop, setOpenPop] = useState<ActivePopover>('none');
  const [hasBrush, setHasBrush] = useState(() => sharedFormatBrush !== null);
  const [sizeDraft, setSizeDraft] = useState(() => String(Math.round(node.fontSize)));
  const [barSize, setBarSize] = useState({ w: 548, h: 46 });

  useLayoutEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (w > 0 && (Math.abs(w - barSize.w) > 1 || Math.abs(h - barSize.h) > 1)) {
      setBarSize({ w, h });
    }
  }, [area.w, barSize.w, barSize.h, node.fontFamily]);

  const rangeStyle = useMemo(() => queryRangeStyle(node, sel.start, sel.end), [node, sel.start, sel.end]);
  const normalizedRuns = useMemo(() => normalizeRuns(node.runs, node.text.length), [node.runs, node.text.length]);

  useEffect(() => {
    setSizeDraft(String(Math.round(rangeStyle.fontSize)));
  }, [rangeStyle.fontSize]);

  // 打开时聚焦并全选默认占位文字，方便直接打字覆盖
  useEffect(() => {
    hasEditedRef.current = false;
    isComposingRef.current = false;
    setDraftText(null);
    initialRef.current = { text: node.text, runs: node.runs };
    const ta = textareaRef.current;
    if (!ta) return;
    ta.focus();
    if (node.text === '双击编辑文字') {
      ta.setSelectionRange(0, node.text.length);
      setSel({ start: 0, end: node.text.length });
    } else {
      ta.setSelectionRange(node.text.length, node.text.length);
      setSel({ start: node.text.length, end: node.text.length });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id]);

  // 点击编辑器与格式条之外时自动提交并退出
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (shellRef.current && shellRef.current.contains(e.target as Node)) return;
      onCommit({});
      onClose();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [onClose, onCommit]);

  const syncSelection = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    setSel({ start: ta.selectionStart ?? 0, end: ta.selectionEnd ?? 0 });
  }, []);

  const applyPatch = useCallback(
    (patch: Partial<TextNode>, restoreFocus = true) => {
      hasEditedRef.current = true;
      onPatchLive(patch);
      if (restoreFocus) {
        requestAnimationFrame(() => {
          const ta = textareaRef.current;
          if (!ta) return;
          ta.focus();
          ta.setSelectionRange(sel.start, sel.end);
        });
      }
    },
    [onPatchLive, sel.end, sel.start],
  );

  const commitFontSize = (raw: string | number) => {
    const num = typeof raw === 'number' ? raw : Number.parseFloat(raw);
    if (!Number.isFinite(num)) {
      setSizeDraft(String(Math.round(rangeStyle.fontSize)));
      return;
    }
    const clamped = Math.max(4, Math.min(800, Math.round(num)));
    setSizeDraft(String(clamped));
    applyPatch(applyStyleToRange(node, sel.start, sel.end, { fontSize: clamped }));
  };

  const zoom = view.zoom;
  const screenX = node.x * zoom + view.x;
  const screenY = node.y * zoom + view.y;
  const screenW = Math.max(72, node.width * zoom);
  const screenH = Math.max(Math.round(node.fontSize * node.lineHeight * zoom) + 8, node.height * zoom);
  const padPx = (node.padding ?? 0) * zoom;
  const listPrefixPx = node.listStyle && node.listStyle !== 'none' ? node.fontSize * 1.45 * zoom : 0;
  const indentPx = (node.textIndent ?? 0) * zoom;

  // Canva 单行悬浮胶囊动态精准定位（实测宽度自动居中，绝不溢出容器或视口边界）
  const barW = Math.min(barSize.w, Math.max(240, area.w - 24));
  const barH = barSize.h;
  const placeBelow = screenY < barH + 34;
  const ribbonTop = placeBelow
    ? Math.min(area.h - barH - 16, screenY + screenH + 14)
    : Math.max(24, screenY - barH - 14);
  const ribbonLeft = Math.max(12, Math.min(area.w - barW - 12, screenX + screenW / 2 - barW / 2));

  const paragraphs = useMemo(() => {
    const out: { start: number; end: number; index: number }[] = [];
    const parts = node.text.split('\n');
    let offset = 0;
    parts.forEach((p, idx) => {
      out.push({ start: offset, end: offset + p.length, index: idx });
      offset += p.length + 1;
    });
    return out;
  }, [node.text]);

  const handleTextChange = (nextText: string) => {
    hasEditedRef.current = true;
    const nextRuns = adjustRunsForTextChange(node.text, nextText, node.runs);
    const patch: Partial<TextNode> = { text: nextText, runs: nextRuns };
    const lineCount = nextText.split('\n').length;
    const minNeededH = lineCount * node.fontSize * node.lineHeight + (node.padding ?? 0) * 2;
    if (minNeededH > node.height) {
      patch.height = Math.round(minNeededH * 100) / 100;
    }
    onPatchLive(patch);
    requestAnimationFrame(syncSelection);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    e.stopPropagation();
    if (isComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
    const mod = e.ctrlKey || e.metaKey;
    const lower = e.key.toLowerCase();

    if (mod && !e.shiftKey && lower === 'z' && !hasEditedRef.current && node.text === initialRef.current.text && onUndo) {
      e.preventDefault();
      onClose();
      onUndo();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      if (openPop !== 'none') {
        setOpenPop('none');
        return;
      }
      onCommit({});
      onClose();
      return;
    }
    if (e.key === 'Enter' && mod) {
      e.preventDefault();
      onCommit({});
      onClose();
      return;
    }
    if (e.key === 'Enter' && !mod && !e.shiftKey && node.listStyle && node.listStyle !== 'none') {
      const caret = e.currentTarget.selectionStart ?? 0;
      if (handleListEnter(node.text, caret, node.listStyle).exitList) {
        e.preventDefault();
        applyPatch({ listStyle: 'none' });
        return;
      }
    }
    if (mod && !e.altKey) {
      if (lower === 'b') {
        e.preventDefault();
        applyPatch(toggleRangeFlag(node, sel.start, sel.end, 'bold'));
        return;
      }
      if (lower === 'i') {
        e.preventDefault();
        applyPatch(toggleRangeFlag(node, sel.start, sel.end, 'italic'));
        return;
      }
      if (lower === 'u') {
        e.preventDefault();
        applyPatch(toggleRangeFlag(node, sel.start, sel.end, 'underline'));
        return;
      }
      if (e.shiftKey && lower === 'x') {
        e.preventDefault();
        applyPatch(toggleRangeFlag(node, sel.start, sel.end, 'strikethrough'));
        return;
      }
      if (e.shiftKey && (e.key === '>' || e.key === '.')) {
        e.preventDefault();
        commitFontSize(rangeStyle.fontSize + 2);
        return;
      }
      if (e.shiftKey && (e.key === '<' || e.key === ',')) {
        e.preventDefault();
        commitFontSize(rangeStyle.fontSize - 2);
        return;
      }
    }
  };

  const togglePop = (target: ActivePopover) => {
    setOpenPop((prev) => (prev === target ? 'none' : target));
  };

  const currentFontLabel = resolveFontDisplayName(rangeStyle.fontFamily);

  return (
    <div ref={shellRef} className="word-editor-shell" onPointerDown={(e) => e.stopPropagation()}>
      {/* Canva 风格单行纯白悬浮胶囊文字工具栏 */}
      <div
        ref={barRef}
        className="word-mini-bar"
        data-word-toolbar="1"
        role="toolbar"
        aria-label="文字格式工具栏"
        style={{ left: ribbonLeft, top: ribbonTop }}
        onMouseDown={(e) => {
          const tag = (e.target as HTMLElement).tagName;
          if (tag !== 'INPUT') e.preventDefault();
        }}
      >
        <div className="wm-row">
          {/* 1. 字体选择胶囊 */}
          <div className="wm-pop-anchor">
            <button
              type="button"
              className={`wm-combo wm-font-combo${openPop === 'font' ? ' open' : ''}`}
              title="字体"
              aria-expanded={openPop === 'font'}
              onClick={() => togglePop('font')}
            >
              <span className="wm-combo-label" style={{ fontFamily: rangeStyle.fontFamily }}>
                {currentFontLabel}
              </span>
              <SvgChevron />
            </button>

            {openPop === 'font' && (
              <div className="wm-dropdown wm-font-dropdown" role="listbox" aria-label="选择字体">
                {WORD_FONT_FAMILIES.map((f) => {
                  const selected = rangeStyle.fontFamily === f.value || currentFontLabel === f.label;
                  return (
                    <button
                      key={f.value}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`wm-dd-item${selected ? ' active' : ''}`}
                      style={{ fontFamily: f.value }}
                      onClick={() => {
                        applyPatch(applyStyleToRange(node, sel.start, sel.end, { fontFamily: f.value }));
                        setOpenPop('none');
                      }}
                    >
                      <span>{f.label}</span>
                      {selected && <SvgCheck />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 2. Canva 一体式 [ - 字号 + ] 组合微调器 */}
          <div className="wm-pop-anchor">
            <div className={`wm-size-stepper${openPop === 'size' ? ' open' : ''}`} role="group" aria-label="字号调节">
              <button
                type="button"
                className="wm-size-step-btn"
                title="减小字号 (Ctrl+Shift+<)"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => commitFontSize(rangeStyle.fontSize - (e.shiftKey ? 10 : 2))}
              >
                <SvgMinus />
              </button>
              <input
                type="text"
                inputMode="numeric"
                className="wm-size-input"
                aria-label="字号"
                value={sizeDraft}
                onClick={() => setOpenPop('size')}
                onChange={(e) => setSizeDraft(e.target.value)}
                onBlur={() => commitFontSize(sizeDraft)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitFontSize(sizeDraft);
                    setOpenPop('none');
                  } else if (e.key === 'Escape') {
                    setSizeDraft(String(Math.round(rangeStyle.fontSize)));
                    setOpenPop('none');
                    textareaRef.current?.focus();
                  }
                }}
              />
              <button
                type="button"
                className="wm-size-step-btn"
                title="增大字号 (Ctrl+Shift+>)"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => commitFontSize(rangeStyle.fontSize + (e.shiftKey ? 10 : 2))}
              >
                <SvgPlus />
              </button>
            </div>

            {openPop === 'size' && (
              <div className="wm-dropdown wm-size-dropdown" role="listbox" aria-label="选择字号">
                {WORD_FONT_SIZES.map((sz) => {
                  const selected = Math.round(rangeStyle.fontSize) === sz;
                  return (
                    <button
                      key={sz}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`wm-dd-item${selected ? ' active' : ''}`}
                      onClick={() => {
                        commitFontSize(sz);
                        setOpenPop('none');
                      }}
                    >
                      <span>{sz}</span>
                      {selected && <SvgCheck />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 3. 文字颜色 A + 底部色彩条 */}
          <div className="wm-pop-anchor">
            <button
              type="button"
              className={`wm-icon-btn wm-color-btn${openPop === 'textColor' ? ' active' : ''}`}
              title="字体颜色"
              onClick={() => togglePop('textColor')}
            >
              <span className="wm-color-stack">
                <span className="wm-a-letter">A</span>
                <i className="wm-color-bar" style={{ background: rangeStyle.color }} />
              </span>
            </button>
            {openPop === 'textColor' && (
              <div className="wm-dropdown wm-color-panel">
                <div className="wm-panel-title">字体颜色</div>
                <div className="wm-color-grid">
                  {WORD_TEXT_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`wm-swatch${rangeStyle.color.toLowerCase() === c ? ' active' : ''}`}
                      style={{ background: c }}
                      title={c}
                      onClick={() => {
                        applyPatch(applyStyleToRange(node, sel.start, sel.end, { color: c }));
                        setOpenPop('none');
                      }}
                    />
                  ))}
                </div>
                <label className="wm-custom-color">
                  <span>自定义颜色…</span>
                  <input
                    type="color"
                    value={rangeStyle.color.startsWith('#') ? rangeStyle.color : '#0f172a'}
                    onChange={(e) => applyPatch(applyStyleToRange(node, sel.start, sel.end, { color: e.target.value }))}
                  />
                </label>
              </div>
            )}
          </div>

          {/* 4. 无边框字形组 B I U S */}
          <button
            type="button"
            className={`wm-icon-btn wm-typo-btn${rangeStyle.bold ? ' active' : ''}`}
            title="加粗 (Ctrl+B)"
            onClick={() => applyPatch(toggleRangeFlag(node, sel.start, sel.end, 'bold'))}
          >
            <strong>B</strong>
          </button>
          <button
            type="button"
            className={`wm-icon-btn wm-typo-btn${rangeStyle.italic ? ' active' : ''}`}
            title="倾斜 (Ctrl+I)"
            onClick={() => applyPatch(toggleRangeFlag(node, sel.start, sel.end, 'italic'))}
          >
            <em style={{ fontFamily: 'Georgia, serif' }}>I</em>
          </button>
          <button
            type="button"
            className={`wm-icon-btn wm-typo-btn${rangeStyle.underline ? ' active' : ''}`}
            title="下划线 (Ctrl+U)"
            onClick={() => applyPatch(toggleRangeFlag(node, sel.start, sel.end, 'underline'))}
          >
            <u>U</u>
          </button>
          <button
            type="button"
            className={`wm-icon-btn wm-typo-btn${rangeStyle.strikethrough ? ' active' : ''}`}
            title="删除线 (Ctrl+Shift+X)"
            onClick={() => applyPatch(toggleRangeFlag(node, sel.start, sel.end, 'strikethrough'))}
          >
            <s>S</s>
          </button>

          <span className="wm-sep" />

          {/* 5. 对齐方式下拉 */}
          <div className="wm-pop-anchor">
            <button
              type="button"
              className={`wm-icon-btn wm-para-btn${openPop === 'align' ? ' active' : ''}`}
              title="段落对齐"
              aria-expanded={openPop === 'align'}
              onClick={() => togglePop('align')}
            >
              <SvgAlign kind={node.align} />
              <SvgChevron />
            </button>
            {openPop === 'align' && (
              <div className="wm-dropdown wm-compact-dropdown" role="menu" aria-label="段落对齐">
                {([
                  ['left', '左对齐'],
                  ['center', '居中对齐'],
                  ['right', '右对齐'],
                  ['justify', '两端对齐'],
                ] as const).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    className={`wm-dd-item${node.align === val ? ' active' : ''}`}
                    onClick={() => {
                      applyPatch({ align: val });
                      setOpenPop('none');
                    }}
                  >
                    <span className="wm-dd-lead">
                      <SvgAlign kind={val} />
                      {label}
                    </span>
                    {node.align === val && <SvgCheck />}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 6. 列表样式下拉（项目符号 / 编号列表） */}
          <div className="wm-pop-anchor">
            <button
              type="button"
              className={`wm-icon-btn wm-para-btn${openPop === 'list' || (node.listStyle && node.listStyle !== 'none') ? ' active' : ''}`}
              title="列表样式"
              aria-expanded={openPop === 'list'}
              onClick={() => togglePop('list')}
            >
              {node.listStyle === 'number' ? <SvgNumberList /> : <SvgBulletList />}
              <SvgChevron />
            </button>
            {openPop === 'list' && (
              <div className="wm-dropdown wm-compact-dropdown" role="menu" aria-label="列表样式">
                <button
                  type="button"
                  className={`wm-dd-item${!node.listStyle || node.listStyle === 'none' ? ' active' : ''}`}
                  onClick={() => {
                    applyPatch({ listStyle: 'none' });
                    setOpenPop('none');
                  }}
                >
                  <span>无列表</span>
                  {(!node.listStyle || node.listStyle === 'none') && <SvgCheck />}
                </button>
                <button
                  type="button"
                  className={`wm-dd-item${node.listStyle === 'bullet' ? ' active' : ''}`}
                  onClick={() => {
                    applyPatch({ listStyle: node.listStyle === 'bullet' ? 'none' : 'bullet' });
                    setOpenPop('none');
                  }}
                >
                  <span className="wm-dd-lead">
                    <SvgBulletList />
                    项目符号
                  </span>
                  {node.listStyle === 'bullet' && <SvgCheck />}
                </button>
                <button
                  type="button"
                  className={`wm-dd-item${node.listStyle === 'number' ? ' active' : ''}`}
                  onClick={() => {
                    applyPatch({ listStyle: node.listStyle === 'number' ? 'none' : 'number' });
                    setOpenPop('none');
                  }}
                >
                  <span className="wm-dd-lead">
                    <SvgNumberList />
                    编号列表
                  </span>
                  {node.listStyle === 'number' && <SvgCheck />}
                </button>
              </div>
            )}
          </div>

          {/* 7. 行距与首行缩进 */}
          <div className="wm-pop-anchor">
            <button
              type="button"
              className={`wm-icon-btn wm-para-btn${openPop === 'paragraph' || (node.textIndent ?? 0) > 0 ? ' active' : ''}`}
              title={`行距 (${node.lineHeight}) 与首行缩进`}
              aria-expanded={openPop === 'paragraph'}
              onClick={() => togglePop('paragraph')}
            >
              <SvgLineSpacing />
              <SvgChevron />
            </button>
            {openPop === 'paragraph' && (
              <div className="wm-dropdown wm-para-dropdown">
                <div className="wm-panel-title">行距</div>
                {WORD_LINE_HEIGHTS.map((lh) => {
                  const selected = Math.abs(node.lineHeight - lh) < 0.04;
                  return (
                    <button
                      key={lh}
                      type="button"
                      className={`wm-dd-item${selected ? ' active' : ''}`}
                      onClick={() => {
                        applyPatch({ lineHeight: lh });
                        setOpenPop('none');
                      }}
                    >
                      <span>{lh.toFixed(lh % 1 === 0 ? 1 : 2).replace(/0$/, '')} 倍</span>
                      {selected && <SvgCheck />}
                    </button>
                  );
                })}
                <div className="wm-dd-sep" />
                <button
                  type="button"
                  className={`wm-dd-item${(node.textIndent ?? 0) > 0 ? ' active' : ''}`}
                  onClick={() => {
                    applyPatch({ textIndent: (node.textIndent ?? 0) > 0 ? 0 : Math.round(node.fontSize * 2) });
                    setOpenPop('none');
                  }}
                >
                  <span>首行缩进 2 字符</span>
                  {(node.textIndent ?? 0) > 0 && <SvgCheck />}
                </button>
              </div>
            )}
          </div>

          <span className="wm-sep" />

          {/* 8. 荧光高亮 */}
          <div className="wm-pop-anchor">
            <button
              type="button"
              className={`wm-icon-btn wm-color-btn${rangeStyle.highlight || openPop === 'highlight' ? ' active' : ''}`}
              title="文本突出显示颜色"
              onClick={() => togglePop('highlight')}
            >
              <span className="wm-color-stack">
                <SvgHighlighter />
                <i className="wm-color-bar" style={{ background: rangeStyle.highlight || '#fef08a' }} />
              </span>
            </button>
            {openPop === 'highlight' && (
              <div className="wm-dropdown wm-color-panel wm-para-dropdown">
                <div className="wm-panel-title">荧光高亮</div>
                <div className="wm-hl-grid">
                  {WORD_HIGHLIGHT_COLORS.map((item) => {
                    const selected = (rangeStyle.highlight || '') === item.value;
                    return (
                      <button
                        key={item.value || 'none'}
                        type="button"
                        className={`wm-swatch${selected ? ' active' : ''}${!item.value ? ' is-none' : ''}`}
                        style={{ background: item.value || 'transparent' }}
                        title={item.label}
                        onClick={() => {
                          applyPatch(applyStyleToRange(node, sel.start, sel.end, { highlight: item.value }));
                          setOpenPop('none');
                        }}
                      >
                        {!item.value && '×'}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* 9. 格式刷 */}
          <button
            type="button"
            className={`wm-icon-btn${hasBrush ? ' active' : ''}`}
            title={hasBrush ? '单击刷上已复制的格式（右键重新提取）' : '格式刷：复制当前格式'}
            onClick={() => {
              if (!sharedFormatBrush) {
                sharedFormatBrush = captureFormatBrush(node);
                setHasBrush(true);
              } else {
                applyPatch({ ...sharedFormatBrush });
                sharedFormatBrush = null;
                setHasBrush(false);
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              sharedFormatBrush = captureFormatBrush(node);
              setHasBrush(true);
            }}
          >
            <SvgFormatPainter />
          </button>

          {/* 10. 清除格式 */}
          <button
            type="button"
            className="wm-icon-btn"
            title="清除所有格式"
            onClick={() => applyPatch(clearRangeFormatting(node, sel.start, sel.end))}
          >
            <SvgClearFormat />
          </button>

          {/* 11. 完成编辑 */}
          <button
            type="button"
            className="wm-done-btn"
            title="完成编辑 (Ctrl+Enter)"
            onClick={() => {
              onCommit({});
              onClose();
            }}
          >
            <SvgCheck />
          </button>
        </div>
      </div>

      {/* 透明所见即所得文字编辑框（无黑底） */}
      <div
        className="word-text-box"
        data-word-text-editor="1"
        style={{
          left: screenX,
          top: screenY,
          width: screenW,
          minHeight: screenH,
          background: node.backgroundColor && node.backgroundColor !== 'transparent' ? node.backgroundColor : 'transparent',
          padding: padPx,
        }}
      >
        <div
          className="word-text-mirror"
          aria-hidden="true"
          style={{
            fontSize: node.fontSize * zoom,
            lineHeight: node.lineHeight,
            fontWeight: node.fontWeight,
            fontFamily: node.fontFamily,
            fontStyle: node.italic ? 'italic' : 'normal',
            color: node.color,
            textAlign: node.align,
            letterSpacing: node.letterSpacing ? `${node.letterSpacing * zoom}px` : undefined,
            paddingLeft: listPrefixPx,
          }}
        >
          {paragraphs.map((para) => {
            const pieces = splitParagraphRuns(node.text, para.start, para.end, normalizedRuns);
            const marker =
              node.listStyle === 'bullet' ? '•' : node.listStyle === 'number' ? `${para.index + 1}.` : null;
            return (
              <div
                key={para.index}
                className="word-text-para"
                style={{
                  position: 'relative',
                  textIndent: node.align === 'left' ? indentPx : 0,
                  marginBottom: node.paragraphSpacing ? node.paragraphSpacing * zoom : 0,
                }}
              >
                {marker && (
                  <span
                    className="word-list-marker"
                    style={{
                      position: 'absolute',
                      left: -listPrefixPx,
                      width: listPrefixPx,
                      textAlign: 'left',
                      color: node.color,
                      fontWeight: node.fontWeight,
                    }}
                  >
                    {marker}
                  </span>
                )}
                {pieces.map((p, pi) => {
                  const decs: string[] = [];
                  if (p.underline ?? node.underline) decs.push('underline');
                  if (p.strikethrough ?? node.strikethrough) decs.push('line-through');
                  return (
                    <span
                      key={pi}
                      style={{
                        fontFamily: p.fontFamily ?? node.fontFamily,
                        fontSize: p.fontSize ? p.fontSize * zoom : undefined,
                        fontWeight: p.fontWeight ?? node.fontWeight,
                        color: p.color ?? node.color,
                        fontStyle: (p.italic ?? node.italic) ? 'italic' : 'normal',
                        textDecoration: decs.length ? decs.join(' ') : undefined,
                        backgroundColor: p.highlight || undefined,
                        borderRadius: p.highlight ? 2 : undefined,
                      }}
                    >
                      {p.text || '\u200b'}
                    </span>
                  );
                })}
              </div>
            );
          })}
        </div>

        <textarea
          ref={textareaRef}
          className="text-editor word-text-input"
          value={draftText ?? node.text}
          onCompositionStart={(e) => {
            isComposingRef.current = true;
            setDraftText(e.currentTarget.value);
          }}
          onCompositionEnd={(e) => {
            isComposingRef.current = false;
            setDraftText(null);
            handleTextChange(e.currentTarget.value);
          }}
          onChange={(e) => {
            if (isComposingRef.current) {
              setDraftText(e.target.value);
              return;
            }
            handleTextChange(e.target.value);
          }}
          onSelect={syncSelection}
          onKeyUp={syncSelection}
          onMouseUp={syncSelection}
          onKeyDown={handleKeyDown}
          style={{
            fontSize: node.fontSize * zoom,
            lineHeight: node.lineHeight,
            fontWeight: node.fontWeight,
            fontFamily: node.fontFamily,
            fontStyle: node.italic ? 'italic' : 'normal',
            textAlign: node.align,
            letterSpacing: node.letterSpacing ? `${node.letterSpacing * zoom}px` : undefined,
            paddingLeft: listPrefixPx,
            textIndent: node.align === 'left' ? indentPx : 0,
            caretColor: node.color === '#ffffff' ? '#38bdf8' : 'var(--c-brand)',
          }}
        />
      </div>
    </div>
  );
}
