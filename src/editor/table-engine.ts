/**
 * Excel 式表格核心纯函数引擎（零 React 依赖，100% 可单测）：
 * - A1 坐标与列标转换（0 -> A, 25 -> Z, 26 -> AA）
 * - 安全公式求值引擎：SUM / AVERAGE / MAX / MIN / COUNT + 单元格引用 + 四则表达式
 * - 行列增删、合并与拆分单元格、拖拽自动填充柄（序列递增 + 公式相对偏移）
 * - TSV 剪贴板双向转换（与真实 Excel / WPS 无缝复制粘贴）
 */
import type { TableCell, TableNode, Unit } from '../shared/design-schema.ts';
import { newId } from '../shared/design-schema.ts';
import { evaluateNumericExpr, formatCleanNumber } from './numeric-input.ts';

export interface CellCoord {
  r: number;
  c: number;
}

export interface CellRange {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

export function colIndexToLetter(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out || 'A';
}

export function letterToColIndex(letters: string): number {
  const s = letters.toUpperCase().trim();
  let res = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i) - 64;
    if (code < 1 || code > 26) return -1;
    res = res * 26 + code;
  }
  return res - 1;
}

export function cellAddress(r: number, c: number): string {
  return `${colIndexToLetter(c)}${r + 1}`;
}

export function parseCellRef(ref: string): CellCoord | null {
  const m = /^\$?([A-Za-z]+)\$?(\d+)$/.exec(ref.trim());
  if (!m) return null;
  const c = letterToColIndex(m[1]);
  const r = Number(m[2]) - 1;
  if (c < 0 || !Number.isInteger(r) || r < 0) return null;
  return { r, c };
}

export function normalizeRange(a: CellCoord, b: CellCoord): CellRange {
  return {
    r1: Math.min(a.r, b.r),
    c1: Math.min(a.c, b.c),
    r2: Math.max(a.r, b.r),
    c2: Math.max(a.c, b.c),
  };
}

/** 格式化数字单元格展示文本 */
export function formatCellNumber(value: number, fmt: TableCell['numberFormat']): string {
  if (!Number.isFinite(value)) return '#ERR';
  switch (fmt) {
    case 'currency':
      return `¥${value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    case 'percent':
      return `${formatCleanNumber(value * 100, 2)}%`;
    case 'number':
      return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
    default:
      return formatCleanNumber(value, 2);
  }
}

function parseCellNumeric(cell: TableCell | undefined): number | null {
  if (!cell) return null;
  const raw = cell.text.trim().replace(/[¥$,，\s]/g, '');
  if (!raw) return null;
  if (raw.endsWith('%')) {
    const n = Number(raw.slice(0, -1));
    return Number.isFinite(n) ? n / 100 : null;
  }
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/** 计算单个 Excel 公式字符串 */
export function evaluateTableFormula(
  formula: string,
  cells: TableCell[][],
  visited = new Set<string>(),
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = formula.trim();
  if (!trimmed.startsWith('=')) {
    const n = evaluateNumericExpr(trimmed);
    return n !== null ? { ok: true, value: n } : { ok: false, error: '#ERR' };
  }

  let expr = trimmed.slice(1).trim();
  if (!expr) return { ok: false, error: '#ERR' };

  const getCellNumber = (r: number, c: number): number => {
    if (r < 0 || c < 0 || r >= cells.length || c >= (cells[r]?.length ?? 0)) return 0;
    const key = `${r},${c}`;
    if (visited.has(key)) throw new Error('#CYCLE!');
    const cell = cells[r][c];
    if (cell.formula && cell.formula.trim().startsWith('=')) {
      const nextVisited = new Set(visited);
      nextVisited.add(key);
      const res = evaluateTableFormula(cell.formula, cells, nextVisited);
      if (!res.ok) throw new Error(res.error);
      return res.value;
    }
    return parseCellNumeric(cell) ?? 0;
  };

  try {
    // 1. 解析聚合函数：SUM / AVERAGE / AVG / MAX / MIN / COUNT
    const fnPattern = /\b(SUM|AVERAGE|AVG|MAX|MIN|COUNT)\s*\(([^()]*)\)/gi;
    let safety = 0;
    while (fnPattern.test(expr) && safety < 24) {
      safety++;
      expr = expr.replace(fnPattern, (_all, rawFn: string, rawArgs: string) => {
        const fn = rawFn.toUpperCase();
        const nums: number[] = [];
        const parts = rawArgs.split(',').map((p) => p.trim()).filter(Boolean);
        for (const p of parts) {
          if (p.includes(':')) {
            const [sRef, eRef] = p.split(':');
            const a = parseCellRef(sRef);
            const b = parseCellRef(eRef);
            if (!a || !b) throw new Error('#REF!');
            const rng = normalizeRange(a, b);
            for (let r = rng.r1; r <= rng.r2; r++) {
              for (let c = rng.c1; c <= rng.c2; c++) {
                const cell = cells[r]?.[c];
                if (!cell) continue;
                if (cell.formula && cell.formula.trim().startsWith('=')) {
                  nums.push(getCellNumber(r, c));
                } else {
                  const v = parseCellNumeric(cell);
                  if (v !== null) nums.push(v);
                }
              }
            }
          } else {
            const ref = parseCellRef(p);
            if (ref) {
              const cell = cells[ref.r]?.[ref.c];
              if (cell?.formula?.trim().startsWith('=')) nums.push(getCellNumber(ref.r, ref.c));
              else {
                const v = parseCellNumeric(cell);
                if (v !== null) nums.push(v);
              }
            } else {
              const v = evaluateNumericExpr(p);
              if (v !== null) nums.push(v);
            }
          }
        }
        let val = 0;
        if (fn === 'SUM') val = nums.reduce((a, b) => a + b, 0);
        else if (fn === 'AVERAGE' || fn === 'AVG') val = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
        else if (fn === 'MAX') val = nums.length ? Math.max(...nums) : 0;
        else if (fn === 'MIN') val = nums.length ? Math.min(...nums) : 0;
        else if (fn === 'COUNT') val = nums.length;
        return String(val);
      });
    }

    // 2. 替换单个单元格引用（如 B2、$C$3）
    expr = expr.replace(/\$?[A-Za-z]+\$?\d+/g, (tok) => {
      const ref = parseCellRef(tok);
      if (!ref) throw new Error('#REF!');
      return `(${getCellNumber(ref.r, ref.c)})`;
    });

    const value = evaluateNumericExpr(expr);
    if (value === null || !Number.isFinite(value)) return { ok: false, error: '#ERR' };
    return { ok: true, value };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '#ERR' };
  }
}

/** 重算整张表格中的所有公式单元格，并按 numberFormat 格式化文本 */
export function recalcTableCells(cells: TableCell[][]): TableCell[][] {
  const cloned = cells.map((row) => row.map((c) => ({ ...c })));
  for (let r = 0; r < cloned.length; r++) {
    for (let c = 0; c < cloned[r].length; c++) {
      const cell = cloned[r][c];
      if (cell.formula && cell.formula.trim().startsWith('=')) {
        const res = evaluateTableFormula(cell.formula, cloned, new Set([`${r},${c}`]));
        cell.text = res.ok ? formatCellNumber(res.value, cell.numberFormat) : res.error;
      } else if (cell.numberFormat && cell.numberFormat !== 'general') {
        const numVal = parseCellNumeric(cell);
        if (numVal !== null) {
          cell.text = formatCellNumber(numVal, cell.numberFormat);
        }
      }
    }
  }
  return cloned;
}

/** 写入单个单元格（自动识别 = 开头为公式并重算整表） */
export function updateTableCellInput(node: TableNode, r: number, c: number, rawInput: string): Partial<TableNode> {
  const nextCells = node.cells.map((row) => row.map((cell) => ({ ...cell })));
  if (!nextCells[r]?.[c]) return {};
  const trimmed = rawInput.trim();
  if (trimmed.startsWith('=')) {
    nextCells[r][c] = { ...nextCells[r][c], formula: trimmed, text: trimmed };
  } else {
    const nextCell: TableCell = { ...nextCells[r][c], text: rawInput };
    delete nextCell.formula;
    nextCells[r][c] = nextCell;
  }
  return { cells: recalcTableCells(nextCells) };
}

/** 批量应用样式到选区 */
export function patchTableRangeStyle(node: TableNode, range: CellRange, patch: Partial<TableCell>): Partial<TableNode> {
  const nextCells = node.cells.map((row, r) =>
    row.map((cell, c) => {
      if (r < range.r1 || r > range.r2 || c < range.c1 || c > range.c2) return cell;
      if (cell.mergedInto) return cell;
      return { ...cell, ...patch };
    }),
  );
  return { cells: recalcTableCells(nextCells) };
}

/** 合并选区单元格 */
export function mergeTableRange(node: TableNode, range: CellRange): Partial<TableNode> | null {
  if (range.r1 === range.r2 && range.c1 === range.c2) return null;
  const rows = node.cells.length;
  const cols = node.colWidths.length;
  const r1 = Math.max(0, Math.min(rows - 1, range.r1));
  const r2 = Math.max(0, Math.min(rows - 1, range.r2));
  const c1 = Math.max(0, Math.min(cols - 1, range.c1));
  const c2 = Math.max(0, Math.min(cols - 1, range.c2));
  if (r1 === r2 && c1 === c2) return null;

  const nextCells = node.cells.map((row) => row.map((cell) => ({ ...cell })));
  // 收集非空文本（保留主格或第一个非空格内容）
  let leadText = nextCells[r1][c1].text;
  let leadFormula = nextCells[r1][c1].formula;
  for (let r = r1; r <= r2; r++) {
    for (let c = c1; c <= c2; c++) {
      if (!leadText && nextCells[r][c].text) {
        leadText = nextCells[r][c].text;
        leadFormula = nextCells[r][c].formula;
      }
      if (r === r1 && c === c1) {
        nextCells[r][c] = {
          ...nextCells[r][c],
          text: leadText,
          ...(leadFormula ? { formula: leadFormula } : {}),
          rowSpan: r2 - r1 + 1,
          colSpan: c2 - c1 + 1,
          mergedInto: undefined,
        };
      } else {
        nextCells[r][c] = {
          text: '',
          mergedInto: { r: r1, c: c1 },
        };
      }
    }
  }
  return { cells: recalcTableCells(nextCells) };
}

/** 拆分合并单元格 */
export function unmergeTableCell(node: TableNode, r: number, c: number): Partial<TableNode> | null {
  const target = node.cells[r]?.[c];
  if (!target) return null;
  const anchor = target.mergedInto ?? { r, c };
  const main = node.cells[anchor.r]?.[anchor.c];
  if (!main || ((main.rowSpan ?? 1) <= 1 && (main.colSpan ?? 1) <= 1)) return null;

  const rSpan = main.rowSpan ?? 1;
  const cSpan = main.colSpan ?? 1;
  const nextCells = node.cells.map((row) => row.map((cell) => ({ ...cell })));
  for (let rr = anchor.r; rr < anchor.r + rSpan && rr < nextCells.length; rr++) {
    for (let cc = anchor.c; cc < anchor.c + cSpan && cc < nextCells[rr].length; cc++) {
      const cell = { ...nextCells[rr][cc] };
      delete cell.rowSpan;
      delete cell.colSpan;
      delete cell.mergedInto;
      nextCells[rr][cc] = cell;
    }
  }
  return { cells: recalcTableCells(nextCells) };
}

/** 插入行（在 atIndex 处） */
export function insertTableRow(node: TableNode, atIndex: number): Partial<TableNode> {
  const idx = Math.max(0, Math.min(node.rowHeights.length, atIndex));
  const refH = node.rowHeights[Math.min(idx, node.rowHeights.length - 1)] ?? 36;
  const nextRowHeights = [...node.rowHeights.slice(0, idx), refH, ...node.rowHeights.slice(idx)];
  const emptyRow: TableCell[] = node.colWidths.map(() => ({ text: '' }));
  const nextCells = [
    ...node.cells.slice(0, idx).map((r) => r.map((c) => ({ ...c }))),
    emptyRow,
    ...node.cells.slice(idx).map((r) =>
      r.map((c) => (c.mergedInto && c.mergedInto.r >= idx ? { ...c, mergedInto: { r: c.mergedInto.r + 1, c: c.mergedInto.c } } : { ...c })),
    ),
  ];
  return {
    rowHeights: nextRowHeights,
    cells: recalcTableCells(nextCells),
    height: r2(nextRowHeights.reduce((a, b) => a + b, 0)),
  };
}

/** 删除行（至少保留 1 行） */
export function deleteTableRow(node: TableNode, atIndex: number): Partial<TableNode> | null {
  if (node.rowHeights.length <= 1) return null;
  const idx = Math.max(0, Math.min(node.rowHeights.length - 1, atIndex));
  const nextRowHeights = node.rowHeights.filter((_, i) => i !== idx);
  const nextCells = node.cells
    .filter((_, i) => i !== idx)
    .map((r) =>
      r.map((c) => {
        const copy = { ...c };
        if (copy.mergedInto) {
          if (copy.mergedInto.r === idx) delete copy.mergedInto;
          else if (copy.mergedInto.r > idx) copy.mergedInto = { r: copy.mergedInto.r - 1, c: copy.mergedInto.c };
        }
        return copy;
      }),
    );
  return {
    rowHeights: nextRowHeights,
    cells: recalcTableCells(nextCells),
    height: r2(nextRowHeights.reduce((a, b) => a + b, 0)),
  };
}

/** 插入列（在 atIndex 处） */
export function insertTableCol(node: TableNode, atIndex: number): Partial<TableNode> {
  const idx = Math.max(0, Math.min(node.colWidths.length, atIndex));
  const refW = node.colWidths[Math.min(idx, node.colWidths.length - 1)] ?? 100;
  const nextColWidths = [...node.colWidths.slice(0, idx), refW, ...node.colWidths.slice(idx)];
  const nextCells = node.cells.map((row) => [
    ...row.slice(0, idx).map((c) => ({ ...c })),
    { text: '' },
    ...row.slice(idx).map((c) => (c.mergedInto && c.mergedInto.c >= idx ? { ...c, mergedInto: { r: c.mergedInto.r, c: c.mergedInto.c + 1 } } : { ...c })),
  ]);
  return {
    colWidths: nextColWidths,
    cells: recalcTableCells(nextCells),
    width: r2(nextColWidths.reduce((a, b) => a + b, 0)),
  };
}

/** 删除列（至少保留 1 列） */
export function deleteTableCol(node: TableNode, atIndex: number): Partial<TableNode> | null {
  if (node.colWidths.length <= 1) return null;
  const idx = Math.max(0, Math.min(node.colWidths.length - 1, atIndex));
  const nextColWidths = node.colWidths.filter((_, i) => i !== idx);
  const nextCells = node.cells.map((row) =>
    row
      .filter((_, i) => i !== idx)
      .map((c) => {
        const copy = { ...c };
        if (copy.mergedInto) {
          if (copy.mergedInto.c === idx) delete copy.mergedInto;
          else if (copy.mergedInto.c > idx) copy.mergedInto = { r: copy.mergedInto.r, c: copy.mergedInto.c - 1 };
        }
        return copy;
      }),
  );
  return {
    colWidths: nextColWidths,
    cells: recalcTableCells(nextCells),
    width: r2(nextColWidths.reduce((a, b) => a + b, 0)),
  };
}

/** 偏移公式中的相对单元格引用（用于 Excel 填充柄下拉/右拉） */
export function shiftFormulaRefs(formula: string, dr: number, dc: number): string {
  return formula.replace(/(\$?)([A-Za-z]+)(\$?)(\d+)/g, (_m, colLock: string, colStr: string, rowLock: string, rowStr: string) => {
    const colIdx = letterToColIndex(colStr);
    const rowIdx = Number(rowStr) - 1;
    const nextCol = colLock ? colIdx : Math.max(0, colIdx + dc);
    const nextRow = rowLock ? rowIdx : Math.max(0, rowIdx + dr);
    return `${colLock}${colIndexToLetter(nextCol)}${rowLock}${nextRow + 1}`;
  });
}

/** Excel 智能填充柄：按源选区向目标区域自动填充数字序列、带序号文本或偏移公式 */
export function autoFillRange(node: TableNode, source: CellRange, target: CellRange): Partial<TableNode> {
  const nextCells = node.cells.map((row) => row.map((c) => ({ ...c })));
  const srcH = source.r2 - source.r1 + 1;
  const srcW = source.c2 - source.c1 + 1;

  for (let r = target.r1; r <= target.r2; r++) {
    for (let c = target.c1; c <= target.c2; c++) {
      if (r >= source.r1 && r <= source.r2 && c >= source.c1 && c <= source.c2) continue;
      if (!nextCells[r]?.[c]) continue;
      const sr = source.r1 + (((r - source.r1) % srcH) + srcH) % srcH;
      const sc = source.c1 + (((c - source.c1) % srcW) + srcW) % srcW;
      const srcCell = node.cells[sr]?.[sc];
      if (!srcCell) continue;

      const stepRow = r - sr;
      const stepCol = c - sc;
      const stepIdx = stepRow !== 0 ? Math.floor((r - source.r1) / srcH) : Math.floor((c - source.c1) / srcW);

      if (srcCell.formula && srcCell.formula.trim().startsWith('=')) {
        const shifted = shiftFormulaRefs(srcCell.formula, stepRow, stepCol);
        nextCells[r][c] = { ...srcCell, formula: shifted, text: shifted, rowSpan: undefined, colSpan: undefined, mergedInto: undefined };
      } else {
        // 检查是否为纯数字（若源区有 2 格及以上则按等差，否则 +1 递增）
        const num = parseCellNumeric(srcCell);
        if (num !== null && /^\s*-?\d+(\.\d+)?\s*$/.test(srcCell.text)) {
          let delta = 1;
          if (stepRow !== 0 && srcH >= 2) {
            const a = parseCellNumeric(node.cells[source.r1]?.[sc]);
            const b = parseCellNumeric(node.cells[source.r1 + 1]?.[sc]);
            if (a !== null && b !== null) delta = (b - a) * srcH;
          } else if (stepCol !== 0 && srcW >= 2) {
            const a = parseCellNumeric(node.cells[sr]?.[source.c1]);
            const b = parseCellNumeric(node.cells[sr]?.[source.c1 + 1]);
            if (a !== null && b !== null) delta = (b - a) * srcW;
          }
          nextCells[r][c] = {
            ...srcCell,
            text: formatCleanNumber(num + delta * stepIdx, 2),
            formula: undefined,
            rowSpan: undefined,
            colSpan: undefined,
            mergedInto: undefined,
          };
        } else {
          // 带尾部数字文本（如 "项目1" -> "项目2"）
          const m = /^(.*?)(\d+)$/.exec(srcCell.text);
          if (m) {
            const nextNum = Number(m[2]) + stepIdx;
            nextCells[r][c] = {
              ...srcCell,
              text: `${m[1]}${nextNum}`,
              formula: undefined,
              rowSpan: undefined,
              colSpan: undefined,
              mergedInto: undefined,
            };
          } else {
            nextCells[r][c] = { ...srcCell, formula: undefined, rowSpan: undefined, colSpan: undefined, mergedInto: undefined };
          }
        }
      }
    }
  }
  return { cells: recalcTableCells(nextCells) };
}

/** 选区序列化为 Excel 兼容的 TSV 文本 */
export function serializeRangeToTsv(node: TableNode, range: CellRange): string {
  const lines: string[] = [];
  for (let r = range.r1; r <= range.r2; r++) {
    const cols: string[] = [];
    for (let c = range.c1; c <= range.c2; c++) {
      const cell = node.cells[r]?.[c];
      cols.push(cell?.formula || cell?.text || '');
    }
    lines.push(cols.join('\t'));
  }
  return lines.join('\n');
}

/** 将外部 Excel / WPS 复制的 TSV 粘贴到指定起始单元格（不足的行列自动扩展） */
export function pasteTsvAt(node: TableNode, start: CellCoord, tsv: string): Partial<TableNode> {
  const rowsData = tsv
    .replace(/\r\n/g, '\n')
    .replace(/\n$/, '')
    .split('\n')
    .map((line) => line.split('\t'));
  if (rowsData.length === 0) return {};

  const needRows = Math.max(node.rowHeights.length, start.r + rowsData.length);
  const maxPasteCols = Math.max(1, ...rowsData.map((r) => r.length));
  const needCols = Math.max(node.colWidths.length, start.c + maxPasteCols);

  const defaultW = node.colWidths[node.colWidths.length - 1] ?? 100;
  const defaultH = node.rowHeights[node.rowHeights.length - 1] ?? 36;
  const colWidths = Array.from({ length: needCols }, (_, i) => node.colWidths[i] ?? defaultW);
  const rowHeights = Array.from({ length: needRows }, (_, i) => node.rowHeights[i] ?? defaultH);
  const nextCells: TableCell[][] = Array.from({ length: needRows }, (_, r) =>
    Array.from({ length: needCols }, (_, c) => ({ ...(node.cells[r]?.[c] ?? { text: '' }) })),
  );

  rowsData.forEach((line, ri) => {
    line.forEach((val, ci) => {
      const r = start.r + ri;
      const c = start.c + ci;
      const trimmed = val.trim();
      if (trimmed.startsWith('=')) {
        nextCells[r][c] = { ...nextCells[r][c], formula: trimmed, text: trimmed };
      } else {
        const nextCell: TableCell = { ...nextCells[r][c], text: val };
        delete nextCell.formula;
        nextCells[r][c] = nextCell;
      }
    });
  });

  return {
    colWidths,
    rowHeights,
    cells: recalcTableCells(nextCells),
    width: r2(colWidths.reduce((a, b) => a + b, 0)),
    height: r2(rowHeights.reduce((a, b) => a + b, 0)),
  };
}

/** 快捷创建指定行列数与目标矩形的原生表格节点 */
export function buildCustomTableNode(opts: {
  x: number;
  y: number;
  rows: number;
  cols: number;
  width?: number;
  height?: number;
  unit: Unit;
  name?: string;
  headerFill?: string;
  headerColor?: string;
  borderColor?: string;
  striped?: boolean;
}): TableNode {
  const isPx = opts.unit === 'px';
  const rows = Math.max(1, Math.min(30, Math.round(opts.rows)));
  const cols = Math.max(1, Math.min(20, Math.round(opts.cols)));
  const defaultColW = isPx ? 116 : 34;
  const defaultRowH = isPx ? 38 : 11;
  const totalW = opts.width && opts.width > 10 ? opts.width : defaultColW * cols;
  const totalH = opts.height && opts.height > 10 ? opts.height : defaultRowH * rows;
  const colW = r2(totalW / cols);
  const rowH = r2(totalH / rows);
  const colWidths = Array.from({ length: cols }, () => colW);
  const rowHeights = Array.from({ length: rows }, () => rowH);
  const cells: TableCell[][] = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => ({
      text: r === 0 ? `列 ${colIndexToLetter(c)}` : '',
      ...(r === 0 ? { bold: true, align: 'center' as const } : {}),
    })),
  );
  return {
    id: newId('tbl'),
    type: 'table',
    name: opts.name ?? `表格 ${rows}×${cols}`,
    x: r2(opts.x),
    y: r2(opts.y),
    width: r2(colWidths.reduce((a, b) => a + b, 0)),
    height: r2(rowHeights.reduce((a, b) => a + b, 0)),
    colWidths,
    rowHeights,
    cells,
    headerRow: true,
    striped: opts.striped ?? true,
    borderColor: opts.borderColor ?? '#cbd5e1',
    borderWidth: isPx ? 1 : 0.35,
    fontSize: isPx ? 14 : 4.2,
    fontFamily: '"Microsoft YaHei", "PingFang SC", sans-serif',
    headerFill: opts.headerFill ?? '#1e293b',
    headerColor: opts.headerColor ?? '#ffffff',
    cellColor: '#0f172a',
  };
}
