/**
 * 画布内 Excel 式表格交互编辑层（ExcelTableOverlay）：
 * - 列标 (A/B/C…) 与行号 (1/2/3…)：点击选整列/整行，拖拽分隔线实时调列宽与行高
 * - 多格框选 + 单元格聚焦 + 右下角自动填充柄（Fill Handle）
 * - 完整 Excel 键盘逻辑：直接敲字输入、双击/F2 格内编辑、Enter/Shift+Enter、Tab/Shift+Tab、
 *   方向键导航、Delete 清空、Ctrl+C / Ctrl+V 与外部 Excel/WPS 双向互通
 * - 顶部浮动 Excel 公式栏与工具条：地址框、fx 公式编辑、行列增删、合并/拆分、自动求和 Σ、
 *   填充色/文字色/对齐/数字格式/表头斑马纹开关
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TableCell, TableNode } from '../../shared/design-schema.ts';
import { Icon } from '../../components/ui.tsx';
import {
  autoFillRange,
  cellAddress,
  colIndexToLetter,
  deleteTableCol,
  deleteTableRow,
  insertTableCol,
  insertTableRow,
  mergeTableRange,
  normalizeRange,
  pasteTsvAt,
  patchTableRangeStyle,
  serializeRangeToTsv,
  unmergeTableCell,
  updateTableCellInput,
  type CellCoord,
  type CellRange,
} from '../table-engine.ts';
import type { View } from '../types.ts';
import { useWindowDrag } from './useWindowDrag.ts';

const QUICK_FILL_SWATCHES = ['#ffffff', '#f8fafc', '#fef3c7', '#dcfce7', '#dbeafe', '#f3e8ff', '#fee2e2', '#1e293b'];
const HEADER_COL_H = 24;
const HEADER_ROW_W = 30;
const r2 = (v: number) => Math.round(v * 100) / 100;

export interface ExcelTableOverlayProps {
  node: TableNode;
  view: View;
  area: { w: number; h: number };
  onPatch: (patch: Partial<TableNode>, label?: string) => void;
  onPatchLive: (patch: Partial<TableNode>) => void;
  onClose: () => void;
}

export function ExcelTableOverlay({
  node,
  view,
  area,
  onPatch,
  onPatchLive,
  onClose,
}: ExcelTableOverlayProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const cellInputRef = useRef<HTMLInputElement>(null);
  const formulaInputRef = useRef<HTMLInputElement>(null);
  const startWindowDrag = useWindowDrag();

  const [anchor, setAnchor] = useState<CellCoord>({ r: 0, c: 0 });
  const [focus, setFocus] = useState<CellCoord>({ r: 0, c: 0 });
  const [editingCell, setEditingCell] = useState<{ r: number; c: number; value: string } | null>(null);
  const [fillTarget, setFillTarget] = useState<CellRange | null>(null);
  const [fillPopOpen, setFillPopOpen] = useState(false);
  const [fmtPopOpen, setFmtPopOpen] = useState(false);

  const rows = node.rowHeights.length;
  const cols = node.colWidths.length;
  const safeAnchor = useMemo(
    () => ({ r: Math.min(rows - 1, Math.max(0, anchor.r)), c: Math.min(cols - 1, Math.max(0, anchor.c)) }),
    [anchor.c, anchor.r, cols, rows],
  );
  const safeFocus = useMemo(
    () => ({ r: Math.min(rows - 1, Math.max(0, focus.r)), c: Math.min(cols - 1, Math.max(0, focus.c)) }),
    [cols, focus.c, focus.r, rows],
  );
  const range = useMemo(() => normalizeRange(safeAnchor, safeFocus), [safeAnchor, safeFocus]);

  const activeCell: TableCell = node.cells[safeAnchor.r]?.[safeAnchor.c] ?? { text: '' };
  const activeFormulaValue = editingCell
    ? editingCell.value
    : activeCell.formula ?? activeCell.text;

  // 点击外部退出 Excel 编辑态
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && rootRef.current.contains(e.target as Node)) return;
      if (editingCell) {
        onPatch(updateTableCellInput(node, editingCell.r, editingCell.c, editingCell.value), '编辑单元格');
      }
      onClose();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [editingCell, node, onClose, onPatch]);

  const commitInlineCell = useCallback(
    (override?: { r: number; c: number; value: string }) => {
      const target = override ?? editingCell;
      if (!target) return;
      onPatch(updateTableCellInput(node, target.r, target.c, target.value), '编辑单元格');
      setEditingCell(null);
    },
    [editingCell, node, onPatch],
  );

  const moveSelection = useCallback(
    (dr: number, dc: number, extend = false) => {
      if (dr === 0 && dc === 0) return;
      const base = extend ? safeFocus : safeAnchor;
      const baseMaster = node.cells[base.r]?.[base.c]?.mergedInto ?? base;
      let r = base.r + dr;
      let c = base.c + dc;
      // 若仍在同一合并块内，沿方向跨出合并块，避免落入不可见从格
      while (r >= 0 && r < rows && c >= 0 && c < cols) {
        const cur = node.cells[r]?.[c];
        const curMaster = cur?.mergedInto ?? { r, c };
        if (curMaster.r === baseMaster.r && curMaster.c === baseMaster.c) {
          r += dr;
          c += dc;
        } else {
          break;
        }
      }
      if (r < 0 || r >= rows || c < 0 || c >= cols) {
        r = baseMaster.r;
        c = baseMaster.c;
      } else {
        const landed = node.cells[r]?.[c];
        if (landed?.mergedInto) {
          r = landed.mergedInto.r;
          c = landed.mergedInto.c;
        }
      }
      const next: CellCoord = {
        r: Math.max(0, Math.min(rows - 1, r)),
        c: Math.max(0, Math.min(cols - 1, c)),
      };
      if (extend) {
        setFocus(next);
      } else {
        setAnchor(next);
        setFocus(next);
      }
    },
    [cols, node.cells, rows, safeAnchor, safeFocus],
  );

  // 弹窗打开或焦点位于表格覆盖层外部的输入控件时，不拦截全局键盘/粘贴事件
  const shouldBypassGlobalIntercept = useCallback((): boolean => {
    if (document.querySelector('[role="dialog"]')) return true;
    const activeEl = document.activeElement;
    if (
      activeEl instanceof HTMLElement &&
      (!rootRef.current || !rootRef.current.contains(activeEl)) &&
      (activeEl.tagName === 'INPUT' ||
        activeEl.tagName === 'TEXTAREA' ||
        activeEl.tagName === 'SELECT' ||
        activeEl.isContentEditable)
    ) {
      return true;
    }
    return false;
  }, []);

  // Excel 键盘导航（未在公式输入框或格内编辑时直接敲字输入）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || (e as unknown as { nativeEvent?: { isComposing?: boolean } }).nativeEvent?.isComposing || e.keyCode === 229) return;
      if (shouldBypassGlobalIntercept()) return;
      const activeEl = document.activeElement;
      if (activeEl === formulaInputRef.current) return;
      if (editingCell) return;

      const mod = e.ctrlKey || e.metaKey;
      const lower = e.key.toLowerCase();

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        moveSelection(0, e.shiftKey ? -1 : 1, false);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        moveSelection(e.shiftKey ? -1 : 1, 0, false);
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        const dr = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
        const dc = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
        moveSelection(dr, dc, e.shiftKey);
        return;
      }
      if (e.key === 'F2') {
        e.preventDefault();
        e.stopPropagation();
        setEditingCell({ r: safeAnchor.r, c: safeAnchor.c, value: activeCell.formula ?? activeCell.text });
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        onPatch(patchTableRangeStyle(node, range, { text: '', formula: undefined }), '清空单元格');
        return;
      }
      if (mod && lower === 'c') {
        e.preventDefault();
        e.stopPropagation();
        const tsv = serializeRangeToTsv(node, range);
        void navigator.clipboard?.writeText(tsv).catch(() => {});
        return;
      }
      if (mod && lower === 'b') {
        e.preventDefault();
        e.stopPropagation();
        onPatch(patchTableRangeStyle(node, range, { bold: !activeCell.bold }), '切换单元格加粗');
        return;
      }
      // 直接敲字或 = 立即进入编辑模式（正宗 Excel 手感）
      if (!mod && !e.altKey && e.key.length === 1) {
        e.preventDefault();
        e.stopPropagation();
        setEditingCell({ r: safeAnchor.r, c: safeAnchor.c, value: e.key });
      }
    };
    const onPaste = (e: ClipboardEvent) => {
      if (shouldBypassGlobalIntercept()) return;
      if (editingCell || document.activeElement === formulaInputRef.current) return;
      const text = e.clipboardData?.getData('text/plain');
      if (!text) return;
      e.preventDefault();
      e.stopPropagation();
      onPatch(pasteTsvAt(node, safeAnchor, text), '粘贴表格数据');
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('paste', onPaste, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('paste', onPaste, true);
    };
  }, [activeCell.bold, activeCell.formula, activeCell.text, editingCell, moveSelection, node, onClose, onPatch, range, safeAnchor, shouldBypassGlobalIntercept]);

  useEffect(() => {
    if (editingCell) {
      requestAnimationFrame(() => cellInputRef.current?.focus());
    }
  }, [editingCell]);

  const zoom = view.zoom;
  const tableLeft = node.x * zoom + view.x;
  const tableTop = node.y * zoom + view.y;
  const tableW = node.width * zoom;
  const tableH = node.height * zoom;

  const colOffsets = useMemo(() => {
    const out: number[] = [];
    let acc = 0;
    for (const w of node.colWidths) {
      out.push(acc);
      acc += w * zoom;
    }
    return out;
  }, [node.colWidths, zoom]);

  const rowOffsets = useMemo(() => {
    const out: number[] = [];
    let acc = 0;
    for (const h of node.rowHeights) {
      out.push(acc);
      acc += h * zoom;
    }
    return out;
  }, [node.rowHeights, zoom]);

  // 拖拽调整列宽
  const startColResize = (e: React.PointerEvent, colIndex: number) => {
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const origW = node.colWidths[colIndex];
    const origWidths = [...node.colWidths];
    let latestWidths = origWidths;

    startWindowDrag({
      onMove: (ev: PointerEvent) => {
        const dw = (ev.clientX - startX) / zoom;
        const nextW = Math.max(12, r2(origW + dw));
        latestWidths = origWidths.map((w, i) => (i === colIndex ? nextW : w));
        onPatchLive({ colWidths: latestWidths, width: r2(latestWidths.reduce((a, b) => a + b, 0)) });
      },
      onUp: () => {
        onPatch({ colWidths: latestWidths, width: r2(latestWidths.reduce((a, b) => a + b, 0)) }, '调整列宽');
      },
    });
  };

  // 拖拽调整行高
  const startRowResize = (e: React.PointerEvent, rowIndex: number) => {
    e.stopPropagation();
    e.preventDefault();
    const startY = e.clientY;
    const origH = node.rowHeights[rowIndex];
    const origHeights = [...node.rowHeights];
    let latestHeights = origHeights;

    startWindowDrag({
      onMove: (ev: PointerEvent) => {
        const dh = (ev.clientY - startY) / zoom;
        const nextH = Math.max(8, r2(origH + dh));
        latestHeights = origHeights.map((h, i) => (i === rowIndex ? nextH : h));
        onPatchLive({ rowHeights: latestHeights, height: r2(latestHeights.reduce((a, b) => a + b, 0)) });
      },
      onUp: () => {
        onPatch({ rowHeights: latestHeights, height: r2(latestHeights.reduce((a, b) => a + b, 0)) }, '调整行高');
      },
    });
  };

  // 从屏幕坐标反查命中的单元格
  const hitCellFromClient = useCallback(
    (clientX: number, clientY: number): CellCoord => {
      const parentRect = rootRef.current?.parentElement?.getBoundingClientRect();
      const lx = clientX - (parentRect?.left ?? 0) - tableLeft;
      const ly = clientY - (parentRect?.top ?? 0) - tableTop;
      let c = cols - 1;
      for (let i = 0; i < cols; i++) {
        if (lx <= colOffsets[i] + node.colWidths[i] * zoom) {
          c = i;
          break;
        }
      }
      if (lx < 0) c = 0;
      let r = rows - 1;
      for (let i = 0; i < rows; i++) {
        if (ly <= rowOffsets[i] + node.rowHeights[i] * zoom) {
          r = i;
          break;
        }
      }
      if (ly < 0) r = 0;
      return { r, c };
    },
    [colOffsets, cols, node.colWidths, node.rowHeights, rowOffsets, rows, tableLeft, tableTop, zoom],
  );

  // 拖拽框选多单元格
  const startCellSelect = (e: React.PointerEvent, r: number, c: number) => {
    e.stopPropagation();
    if (editingCell) commitInlineCell();
    const cell = node.cells[r]?.[c];
    const startCoord = cell?.mergedInto ?? { r, c };
    if (e.shiftKey) {
      setFocus(startCoord);
      return;
    }
    setAnchor(startCoord);
    setFocus(startCoord);

    startWindowDrag({
      onMove: (ev: PointerEvent) => {
        setFocus(hitCellFromClient(ev.clientX, ev.clientY));
      },
    });
  };

  // 拖拽 Excel 填充柄
  const startFillHandle = (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const srcRange = range;
    let latestTarget: CellRange = srcRange;
    setFillTarget(srcRange);

    startWindowDrag({
      onMove: (ev: PointerEvent) => {
        const hit = hitCellFromClient(ev.clientX, ev.clientY);
        const nextTarget: CellRange = {
          r1: Math.min(srcRange.r1, hit.r),
          c1: Math.min(srcRange.c1, hit.c),
          r2: Math.max(srcRange.r2, hit.r),
          c2: Math.max(srcRange.c2, hit.c),
        };
        latestTarget = nextTarget;
        setFillTarget(nextTarget);
      },
      onUp: () => {
        if (
          latestTarget.r1 !== srcRange.r1 ||
          latestTarget.r2 !== srcRange.r2 ||
          latestTarget.c1 !== srcRange.c1 ||
          latestTarget.c2 !== srcRange.c2
        ) {
          onPatch(autoFillRange(node, srcRange, latestTarget), 'Excel 智能填充');
          setAnchor({ r: latestTarget.r1, c: latestTarget.c1 });
          setFocus({ r: latestTarget.r2, c: latestTarget.c2 });
        }
      },
      onCleanup: () => {
        setFillTarget(null);
      },
    });
  };

  // 一键自动求和（Excel Σ）
  const handleAutoSum = () => {
    // 优先对当前格上方连续数值求和；如果当前选区跨多行，则在选区下一行生成求和公式
    const r = safeAnchor.r;
    const c = safeAnchor.c;
    if (range.r2 > range.r1) {
      const targetRow = range.r2 + 1 < rows ? range.r2 + 1 : range.r2;
      const sumEnd = targetRow === range.r2 ? range.r2 - 1 : range.r2;
      const formula = `=SUM(${cellAddress(range.r1, c)}:${cellAddress(sumEnd, c)})`;
      onPatch(updateTableCellInput(node, targetRow, c, formula), '自动求和');
      setAnchor({ r: targetRow, c });
      setFocus({ r: targetRow, c });
      return;
    }
    if (r > 0) {
      const startR = node.headerRow ? 1 : 0;
      const formula = `=SUM(${cellAddress(Math.min(startR, r - 1), c)}:${cellAddress(r - 1, c)})`;
      onPatch(updateTableCellInput(node, r, c, formula), '自动求和');
    }
  };

  // 选中区域在屏幕上的包围盒
  const selRect = useMemo(() => {
    const x1 = colOffsets[range.c1] ?? 0;
    const y1 = rowOffsets[range.r1] ?? 0;
    const x2 = (colOffsets[range.c2] ?? 0) + (node.colWidths[range.c2] ?? 0) * zoom;
    const y2 = (rowOffsets[range.r2] ?? 0) + (node.rowHeights[range.r2] ?? 0) * zoom;
    return { x: x1, y: y1, w: Math.max(2, x2 - x1), h: Math.max(2, y2 - y1) };
  }, [colOffsets, node.colWidths, node.rowHeights, range.c1, range.c2, range.r1, range.r2, rowOffsets, zoom]);

  const fillRect = useMemo(() => {
    if (!fillTarget) return null;
    const x1 = colOffsets[fillTarget.c1] ?? 0;
    const y1 = rowOffsets[fillTarget.r1] ?? 0;
    const x2 = (colOffsets[fillTarget.c2] ?? 0) + (node.colWidths[fillTarget.c2] ?? 0) * zoom;
    const y2 = (rowOffsets[fillTarget.r2] ?? 0) + (node.rowHeights[fillTarget.r2] ?? 0) * zoom;
    return { x: x1, y: y1, w: Math.max(2, x2 - x1), h: Math.max(2, y2 - y1) };
  }, [colOffsets, fillTarget, node.colWidths, node.rowHeights, rowOffsets, zoom]);

  const isMultiRange = range.r1 !== range.r2 || range.c1 !== range.c2;
  const isMergedActive = Boolean((activeCell.rowSpan ?? 1) > 1 || (activeCell.colSpan ?? 1) > 1 || activeCell.mergedInto);

  const toolbarW = Math.min(820, Math.max(420, area.w - 24));
  const toolbarTop = tableTop - HEADER_COL_H > 106 ? tableTop - HEADER_COL_H - 96 : Math.min(area.h - 102, tableTop + tableH + 14);
  const toolbarLeft = Math.max(12, Math.min(area.w - toolbarW - 12, tableLeft + tableW / 2 - toolbarW / 2));

  return (
    <div ref={rootRef} className="excel-overlay-root" data-excel-editor="1" onPointerDown={(e) => e.stopPropagation()}>
      {/* 顶部 Excel 公式栏与操作工具条 */}
      <div
        className="excel-toolbar"
        role="toolbar"
        aria-label="Excel 表格工具栏"
        style={{ left: toolbarLeft, top: Math.max(26, toolbarTop), maxWidth: area.w - 24 }}
      >
        <div className="excel-toolbar-row">
          <button type="button" className="excel-btn" title="在当前行上方插入行" onClick={() => onPatch(insertTableRow(node, safeAnchor.r), '上方插入行')}>
            +上行
          </button>
          <button type="button" className="excel-btn" title="在当前行下方插入行" onClick={() => onPatch(insertTableRow(node, safeAnchor.r + 1), '下方插入行')}>
            +下行
          </button>
          <button type="button" className="excel-btn" title="在当前列左侧插入列" onClick={() => onPatch(insertTableCol(node, safeAnchor.c), '左侧插入列')}>
            +左列
          </button>
          <button type="button" className="excel-btn" title="在当前列右侧插入列" onClick={() => onPatch(insertTableCol(node, safeAnchor.c + 1), '右侧插入列')}>
            +右列
          </button>
          <button
            type="button"
            className="excel-btn excel-btn-danger"
            disabled={rows <= 1}
            title="删除当前行"
            onClick={() => {
              const p = deleteTableRow(node, safeAnchor.r);
              if (p) onPatch(p, '删除行');
            }}
          >
            删行
          </button>
          <button
            type="button"
            className="excel-btn excel-btn-danger"
            disabled={cols <= 1}
            title="删除当前列"
            onClick={() => {
              const p = deleteTableCol(node, safeAnchor.c);
              if (p) onPatch(p, '删除列');
            }}
          >
            删列
          </button>

          <span className="excel-sep" />

          <button
            type="button"
            className={`excel-btn${isMergedActive ? ' active' : ''}`}
            disabled={!isMultiRange && !isMergedActive}
            title={isMergedActive ? '拆分已合并的单元格' : '合并选中的多个单元格'}
            onClick={() => {
              if (isMergedActive) {
                const p = unmergeTableCell(node, safeAnchor.r, safeAnchor.c);
                if (p) onPatch(p, '拆分单元格');
              } else {
                const p = mergeTableRange(node, range);
                if (p) {
                  onPatch(p, '合并单元格');
                  setFocus({ r: range.r1, c: range.c1 });
                }
              }
            }}
          >
            {isMergedActive ? '拆分' : '合并'}
          </button>

          <button type="button" className="excel-btn" title="Excel 自动求和 =SUM(...)" onClick={handleAutoSum}>
            Σ 求和
          </button>

          <span className="excel-sep" />

          <button
            type="button"
            className={`excel-btn${activeCell.bold ? ' active' : ''}`}
            title="加粗 (Ctrl+B)"
            onClick={() => onPatch(patchTableRangeStyle(node, range, { bold: !activeCell.bold }), '单元格加粗')}
          >
            <b>B</b>
          </button>
          <button
            type="button"
            className={`excel-btn${activeCell.italic ? ' active' : ''}`}
            title="斜体"
            onClick={() => onPatch(patchTableRangeStyle(node, range, { italic: !activeCell.italic }), '单元格斜体')}
          >
            <i>I</i>
          </button>
          {(['left', 'center', 'right'] as const).map((a) => (
            <button
              key={a}
              type="button"
              className={`excel-btn excel-btn-ico${(activeCell.align ?? 'left') === a ? ' active' : ''}`}
              title={a === 'left' ? '左对齐' : a === 'center' ? '水平居中' : '右对齐'}
              onClick={() => onPatch(patchTableRangeStyle(node, range, { align: a }), '单元格对齐')}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                {a === 'left' && <path d="M2.5 3.5H13.5M2.5 7.5H10M2.5 11.5H13.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />}
                {a === 'center' && <path d="M2.5 3.5H13.5M4.5 7.5H11.5M2.5 11.5H13.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />}
                {a === 'right' && <path d="M2.5 3.5H13.5M6 7.5H13.5M2.5 11.5H13.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />}
              </svg>
            </button>
          ))}

          {/* 单元格底色 */}
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              className={`excel-btn${fillPopOpen ? ' active' : ''}`}
              title="单元格填充背景色"
              onClick={() => {
                setFmtPopOpen(false);
                setFillPopOpen((v) => !v);
              }}
            >
              <span className="excel-color-dot" style={{ background: activeCell.fill || '#ffffff' }} />
              底色
            </button>
            {fillPopOpen && (
              <div className="excel-swatch-pop">
                {QUICK_FILL_SWATCHES.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className="wm-swatch"
                    style={{ background: c }}
                    title={c}
                    onClick={() => {
                      onPatch(patchTableRangeStyle(node, range, { fill: c, color: c === '#1e293b' ? '#ffffff' : undefined }), '设置单元格底色');
                      setFillPopOpen(false);
                    }}
                  />
                ))}
              </div>
            )}
          </div>

          {/* 自定义数字格式下拉（无原生 select） */}
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              className={`excel-btn${fmtPopOpen ? ' active' : ''}`}
              title="单元格数字格式"
              aria-expanded={fmtPopOpen}
              onClick={() => {
                setFillPopOpen(false);
                setFmtPopOpen((v) => !v);
              }}
            >
              {activeCell.numberFormat === 'number'
                ? '数值'
                : activeCell.numberFormat === 'currency'
                  ? '¥ 货币'
                  : activeCell.numberFormat === 'percent'
                    ? '% 百分比'
                    : '常规'}
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                <path d="M2.5 3.75L5 6.25L7.5 3.75" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            {fmtPopOpen && (
              <div className="wm-dropdown excel-fmt-dropdown" role="listbox" aria-label="数字格式">
                {([
                  ['general', '常规'],
                  ['number', '数值 (1,234.00)'],
                  ['currency', '¥ 货币'],
                  ['percent', '% 百分比'],
                ] as const).map(([val, label]) => {
                  const selected = (activeCell.numberFormat ?? 'general') === val;
                  return (
                    <button
                      key={val}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`wm-dd-item${selected ? ' active' : ''}`}
                      onClick={() => {
                        onPatch(patchTableRangeStyle(node, range, { numberFormat: val }), '设置数字格式');
                        setFmtPopOpen(false);
                      }}
                    >
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <button
            type="button"
            className={`excel-btn${node.headerRow !== false ? ' active' : ''}`}
            title="切换首行表头高亮"
            onClick={() => onPatch({ headerRow: node.headerRow === false }, '切换表头行')}
          >
            表头
          </button>
          <button
            type="button"
            className={`excel-btn${node.striped !== false ? ' active' : ''}`}
            title="切换隔行斑马纹"
            onClick={() => onPatch({ striped: node.striped === false }, '切换斑马纹')}
          >
            斑马纹
          </button>

          <button type="button" className="excel-btn excel-btn-done" title="完成表格编辑 (Esc)" onClick={onClose}>
            <Icon name="check" size={14} /> 完成
          </button>
        </div>

        {/* Excel 公式编辑栏 */}
        <div className="excel-formula-row">
          <span className="excel-addr-box" title="当前活动单元格地址">
            {isMultiRange ? `${cellAddress(range.r1, range.c1)}:${cellAddress(range.r2, range.c2)}` : cellAddress(safeAnchor.r, safeAnchor.c)}
          </span>
          <span className="excel-fx-badge">fx</span>
          <input
            ref={formulaInputRef}
            className="excel-formula-input"
            value={activeFormulaValue}
            placeholder="输入内容或公式（例如 =SUM(B2:B5)、=B2*C2）"
            onChange={(e) => setEditingCell({ r: safeAnchor.r, c: safeAnchor.c, value: e.target.value })}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.stopPropagation();
              if (e.key === 'Enter') {
                e.preventDefault();
                commitInlineCell({ r: safeAnchor.r, c: safeAnchor.c, value: e.currentTarget.value });
                formulaInputRef.current?.blur();
                moveSelection(1, 0, false);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setEditingCell(null);
                formulaInputRef.current?.blur();
              }
            }}
            onBlur={(e) => {
              if (editingCell) commitInlineCell({ r: safeAnchor.r, c: safeAnchor.c, value: e.currentTarget.value });
            }}
          />
        </div>
      </div>

      {/* 表格本体上的 Excel 交互框架（列标 + 行号 + 单元格命中层 + 选区框 + 填充柄） */}
      <div
        className="excel-stage-frame"
        style={{
          left: tableLeft - HEADER_ROW_W,
          top: tableTop - HEADER_COL_H,
          width: tableW + HEADER_ROW_W,
          height: tableH + HEADER_COL_H,
        }}
      >
        {/* 左上角全选按钮 */}
        <button
          type="button"
          className="excel-corner-btn"
          style={{ width: HEADER_ROW_W, height: HEADER_COL_H }}
          title="全选整张表格"
          onClick={() => {
            setAnchor({ r: 0, c: 0 });
            setFocus({ r: rows - 1, c: cols - 1 });
          }}
        >
          ◢
        </button>

        {/* 列标头 A / B / C … + 拖拽列宽柄 */}
        <div className="excel-col-headers" style={{ left: HEADER_ROW_W, width: tableW, height: HEADER_COL_H }}>
          {node.colWidths.map((cw, ci) => {
            const active = ci >= range.c1 && ci <= range.c2;
            return (
              <div
                key={`ch-${ci}`}
                className={`excel-col-head${active ? ' active' : ''}`}
                style={{ left: colOffsets[ci], width: cw * zoom, height: HEADER_COL_H }}
                onClick={() => {
                  setAnchor({ r: 0, c: ci });
                  setFocus({ r: rows - 1, c: ci });
                }}
              >
                <span>{colIndexToLetter(ci)}</span>
                <div
                  className="excel-col-resizer"
                  title="左右拖拽调整列宽"
                  onPointerDown={(e) => startColResize(e, ci)}
                />
              </div>
            );
          })}
        </div>

        {/* 行号头 1 / 2 / 3 … + 拖拽行高柄 */}
        <div className="excel-row-headers" style={{ top: HEADER_COL_H, width: HEADER_ROW_W, height: tableH }}>
          {node.rowHeights.map((rh, ri) => {
            const active = ri >= range.r1 && ri <= range.r2;
            return (
              <div
                key={`rh-${ri}`}
                className={`excel-row-head${active ? ' active' : ''}`}
                style={{ top: rowOffsets[ri], height: rh * zoom, width: HEADER_ROW_W }}
                onClick={() => {
                  setAnchor({ r: ri, c: 0 });
                  setFocus({ r: ri, c: cols - 1 });
                }}
              >
                <span>{ri + 1}</span>
                <div
                  className="excel-row-resizer"
                  title="上下拖拽调整行高"
                  onPointerDown={(e) => startRowResize(e, ri)}
                />
              </div>
            );
          })}
        </div>

        {/* 单元格透明交互层 */}
        <div className="excel-cells-layer" style={{ left: HEADER_ROW_W, top: HEADER_COL_H, width: tableW, height: tableH }}>
          {node.rowHeights.map((_, ri) =>
            node.colWidths.map((__, ci) => {
              const cell = node.cells[ri]?.[ci] ?? { text: '' };
              if (cell.mergedInto) return null;
              const rSpan = Math.max(1, Math.min(rows - ri, cell.rowSpan ?? 1));
              const cSpan = Math.max(1, Math.min(cols - ci, cell.colSpan ?? 1));
              let wPx = 0;
              for (let k = 0; k < cSpan; k++) wPx += (node.colWidths[ci + k] ?? 0) * zoom;
              let hPx = 0;
              for (let k = 0; k < rSpan; k++) hPx += (node.rowHeights[ri + k] ?? 0) * zoom;
              const isEditingThis = editingCell && editingCell.r === ri && editingCell.c === ci;
              return (
                <div
                  key={`c-${ri}-${ci}`}
                  className="excel-cell-hit"
                  data-excel-cell={`${ri},${ci}`}
                  style={{ left: colOffsets[ci], top: rowOffsets[ri], width: wPx, height: hPx }}
                  onPointerDown={(e) => startCellSelect(e, ri, ci)}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setAnchor({ r: ri, c: ci });
                    setFocus({ r: ri, c: ci });
                    setEditingCell({ r: ri, c: ci, value: cell.formula ?? cell.text });
                  }}
                >
                  {isEditingThis && (
                    <input
                      ref={cellInputRef}
                      className="excel-cell-input"
                      value={editingCell.value}
                      style={{
                        fontSize: Math.max(11, (cell.fontSize ?? node.fontSize ?? 14) * zoom),
                        fontFamily: node.fontFamily ?? 'sans-serif',
                        fontWeight: cell.bold || (node.headerRow && ri === 0) ? 700 : 400,
                        textAlign: cell.align ?? (node.headerRow && ri === 0 ? 'center' : 'left'),
                      }}
                      onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                      onBlur={() => commitInlineCell()}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        e.stopPropagation();
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitInlineCell({ ...editingCell, value: e.currentTarget.value });
                          moveSelection(e.shiftKey ? -1 : 1, 0, false);
                        } else if (e.key === 'Tab') {
                          e.preventDefault();
                          commitInlineCell({ ...editingCell, value: e.currentTarget.value });
                          moveSelection(0, e.shiftKey ? -1 : 1, false);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setEditingCell(null);
                        }
                      }}
                    />
                  )}
                </div>
              );
            }),
          )}

          {/* Excel 活动选区框与右下角填充柄 */}
          <div
            className="excel-sel-box"
            style={{ left: selRect.x, top: selRect.y, width: selRect.w, height: selRect.h }}
          >
            <div
              className="excel-fill-handle"
              title="拖拽自动填充序列或公式（Excel 填充柄）"
              onPointerDown={startFillHandle}
            />
          </div>

          {/* 填充柄预览虚线框 */}
          {fillRect && (
            <div
              className="excel-fill-preview"
              style={{ left: fillRect.x, top: fillRect.y, width: fillRect.w, height: fillRect.h }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
