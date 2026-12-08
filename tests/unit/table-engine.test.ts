import test from 'node:test';
import assert from 'node:assert/strict';
import {
  autoFillRange,
  buildCustomTableNode,
  cellAddress,
  colIndexToLetter,
  deleteTableCol,
  deleteTableRow,
  insertTableCol,
  insertTableRow,
  mergeTableRange,
  pasteTsvAt,
  serializeRangeToTsv,
  unmergeTableCell,
  updateTableCellInput,
} from '../../src/editor/table-engine.ts';

test('Excel 表格：列标地址、公式计算 SUM/AVERAGE/四则运算与级联重算', () => {
  assert.equal(colIndexToLetter(0), 'A');
  assert.equal(colIndexToLetter(25), 'Z');
  assert.equal(colIndexToLetter(26), 'AA');
  assert.equal(cellAddress(1, 2), 'C2');

  let tbl = buildCustomTableNode({ x: 0, y: 0, rows: 4, cols: 3, unit: 'px' });
  tbl = { ...tbl, ...updateTableCellInput(tbl, 1, 0, '10') };
  tbl = { ...tbl, ...updateTableCellInput(tbl, 1, 1, '5') };
  tbl = { ...tbl, ...updateTableCellInput(tbl, 1, 2, '=A2*B2') };
  tbl = { ...tbl, ...updateTableCellInput(tbl, 2, 0, '20') };
  tbl = { ...tbl, ...updateTableCellInput(tbl, 2, 1, '3') };
  tbl = { ...tbl, ...updateTableCellInput(tbl, 2, 2, '=A3*B3') };
  tbl = { ...tbl, ...updateTableCellInput(tbl, 3, 2, '=SUM(C2:C3)') };

  assert.equal(tbl.cells[1][2].text, '50');
  assert.equal(tbl.cells[2][2].text, '60');
  assert.equal(tbl.cells[3][2].text, '110');

  // 修改源数据 B2=8 -> C2 与 C4 应自动联动重算
  tbl = { ...tbl, ...updateTableCellInput(tbl, 1, 1, '8') };
  assert.equal(tbl.cells[1][2].text, '80');
  assert.equal(tbl.cells[3][2].text, '140');
});

test('Excel 表格：行列增删、合并与拆分单元格', () => {
  let tbl = buildCustomTableNode({ x: 0, y: 0, rows: 3, cols: 3, unit: 'px' });
  tbl = { ...tbl, ...insertTableRow(tbl, 1) };
  assert.equal(tbl.rowHeights.length, 4);
  tbl = { ...tbl, ...insertTableCol(tbl, 2) };
  assert.equal(tbl.colWidths.length, 4);

  const merged = mergeTableRange(tbl, { r1: 0, c1: 0, r2: 0, c2: 1 });
  assert.ok(merged);
  tbl = { ...tbl, ...merged };
  assert.equal(tbl.cells[0][0].colSpan, 2);
  assert.deepEqual(tbl.cells[0][1].mergedInto, { r: 0, c: 0 });

  const unmerged = unmergeTableCell(tbl, 0, 1);
  assert.ok(unmerged);
  tbl = { ...tbl, ...unmerged };
  assert.equal(tbl.cells[0][0].colSpan, undefined);
  assert.equal(tbl.cells[0][1].mergedInto, undefined);

  const delR = deleteTableRow(tbl, 3);
  assert.ok(delR);
  tbl = { ...tbl, ...delR };
  assert.equal(tbl.rowHeights.length, 3);

  const delC = deleteTableCol(tbl, 3);
  assert.ok(delC);
  tbl = { ...tbl, ...delC };
  assert.equal(tbl.colWidths.length, 3);
});

test('Excel 表格：自动填充柄（等差数列 & 公式相对偏移）与 TSV 复制粘贴', () => {
  let tbl = buildCustomTableNode({ x: 0, y: 0, rows: 5, cols: 3, unit: 'px' });
  tbl = { ...tbl, ...updateTableCellInput(tbl, 1, 0, '10') };
  tbl = { ...tbl, ...updateTableCellInput(tbl, 2, 0, '20') };
  tbl = { ...tbl, ...updateTableCellInput(tbl, 1, 1, '=A2*2') };

  // A2:A3 向下填充到 A5 -> 等差 30, 40
  tbl = { ...tbl, ...autoFillRange(tbl, { r1: 1, c1: 0, r2: 2, c2: 0 }, { r1: 1, c1: 0, r2: 4, c2: 0 }) };
  assert.equal(tbl.cells[3][0].text, '30');
  assert.equal(tbl.cells[4][0].text, '40');

  // B2 公式向下填充到 B5 -> 自动偏移 =A3*2, =A4*2, =A5*2
  tbl = { ...tbl, ...autoFillRange(tbl, { r1: 1, c1: 1, r2: 1, c2: 1 }, { r1: 1, c1: 1, r2: 4, c2: 1 }) };
  assert.equal(tbl.cells[2][1].formula, '=A3*2');
  assert.equal(tbl.cells[4][1].text, '80');

  // TSV 序列化与粘贴（自动扩容行列）
  const tsv = serializeRangeToTsv(tbl, { r1: 1, c1: 0, r2: 2, c2: 1 });
  assert.equal(tsv, '10\t=A2*2\n20\t=A3*2');
  const pasted = pasteTsvAt(tbl, { r: 4, c: 2 }, 'X\tY\nZ\tW');
  assert.equal(pasted.rowHeights?.length, 6);
  assert.equal(pasted.colWidths?.length, 4);
  assert.equal(pasted.cells?.[5][3].text, 'W');
});
