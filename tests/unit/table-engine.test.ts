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
  shiftFormulaRefs,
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

test('表格结构编辑跟随原单元格、缩小范围并报告被删引用', () => {
  let table = buildCustomTableNode({ x: 0, y: 0, rows: 4, cols: 3, unit: 'px' });
  for (const [r, c, input] of [[1, 0, '10'], [2, 0, '20'], [0, 1, '=$A$2'], [0, 2, '=SUM(A2:A3)']] as const) {
    table = { ...table, ...updateTableCellInput(table, r, c, input) };
  }
  table = { ...table, ...insertTableRow(table, 1) };
  assert.equal(table.cells[0][1].formula, '=$A$3');
  assert.equal(table.cells[0][2].formula, '=SUM(A3:A4)');
  assert.equal(table.cells[0][2].text, '30');
  table = { ...table, ...deleteTableRow(table, 2) };
  assert.equal(table.cells[0][1].text, '#REF!');
  assert.equal(table.cells[0][2].text, '20');
  table = { ...table, ...insertTableCol(table, 0) };
  assert.equal(table.cells[0][3].formula, '=SUM(B3:B3)');
  table = { ...table, ...deleteTableCol(table, 1) };
  assert.equal(table.cells[0][2].text, '#REF!');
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

test('Excel 表格：30 层菱形依赖公式记忆化（毫秒级完成）与错误值 #CYCLE! / #REF!', () => {
  let tbl = buildCustomTableNode({ x: 0, y: 0, rows: 30, cols: 3, unit: 'px' });
  tbl = { ...tbl, ...updateTableCellInput(tbl, 0, 0, '1') };
  for (let r = 1; r < 30; r++) {
    const prev = `A${r}`;
    tbl = { ...tbl, ...updateTableCellInput(tbl, r, 0, `=${prev}+${prev}`) };
  }
  const t0 = performance.now();
  tbl = { ...tbl, ...updateTableCellInput(tbl, 0, 0, '2') };
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 100, `30 层菱形重算应毫秒级完成，实际 ${elapsed.toFixed(2)}ms`);
  assert.equal(tbl.cells[29][0].text, String(2 ** 30));

  // 循环引用 -> #CYCLE!
  tbl = { ...tbl, ...updateTableCellInput(tbl, 0, 1, '=C1') };
  tbl = { ...tbl, ...updateTableCellInput(tbl, 0, 2, '=B1') };
  assert.equal(tbl.cells[0][1].text, '#CYCLE!');
  assert.equal(tbl.cells[0][2].text, '#CYCLE!');

  // 越界公式引用生成 #REF!（shiftFormulaRefs 越界不静默 clamp 到 A1）
  tbl = { ...tbl, ...updateTableCellInput(tbl, 1, 1, '=Z999') };
  assert.equal(tbl.cells[1][1].text, '0');
  assert.equal(shiftFormulaRefs('=A1+1', -2, 0), '=#REF!+1');
});

test('Excel 表格：SUM(A1+1, B1) 表达式参数与 MAX / MIN / COUNT 函数', () => {
  let tbl = buildCustomTableNode({ x: 0, y: 0, rows: 3, cols: 4, unit: 'px' });
  tbl = { ...tbl, ...updateTableCellInput(tbl, 0, 0, '10') };
  tbl = { ...tbl, ...updateTableCellInput(tbl, 0, 1, '20') };
  tbl = { ...tbl, ...updateTableCellInput(tbl, 0, 2, '文本') };
  tbl = { ...tbl, ...updateTableCellInput(tbl, 1, 0, '=SUM(A1+1, B1)') };
  tbl = { ...tbl, ...updateTableCellInput(tbl, 1, 1, '=MAX(A1:B1)') };
  tbl = { ...tbl, ...updateTableCellInput(tbl, 1, 2, '=MIN(A1:B1)') };
  tbl = { ...tbl, ...updateTableCellInput(tbl, 1, 3, '=COUNT(A1:C1)') };

  assert.equal(tbl.cells[1][0].text, '31');
  assert.equal(tbl.cells[1][1].text, '20');
  assert.equal(tbl.cells[1][2].text, '10');
  assert.equal(tbl.cells[1][3].text, '2');
});

test('Excel 表格：合并单元格跨行/列增删拓扑、越界填充 #REF! 与 pasteTsvAt 上限截断', () => {
  // 构建 4x4，合并 (1,1)..(2,2)（2x2 合并块）
  let tbl = buildCustomTableNode({ x: 0, y: 0, rows: 4, cols: 4, unit: 'px' });
  const m = mergeTableRange(tbl, { r1: 1, c1: 1, r2: 2, c2: 2 });
  assert.ok(m);
  tbl = { ...tbl, ...m };
  assert.equal(tbl.cells[1][1].rowSpan, 2);
  assert.equal(tbl.cells[1][1].colSpan, 2);

  // 在合并块内部插入一行（atIndex=2）-> 主格 rowSpan 应增至 3
  tbl = { ...tbl, ...insertTableRow(tbl, 2) };
  assert.equal(tbl.cells[1][1].rowSpan, 3);
  assert.deepEqual(tbl.cells[3][2].mergedInto, { r: 1, c: 1 });

  // 在合并块内部插入一列（atIndex=2）-> 主格 colSpan 应增至 3
  tbl = { ...tbl, ...insertTableCol(tbl, 2) };
  assert.equal(tbl.cells[1][1].colSpan, 3);
  assert.deepEqual(tbl.cells[3][3].mergedInto, { r: 1, c: 1 });

  // 删除合并块最后一行（row=3）-> rowSpan 减回 2
  const delR = deleteTableRow(tbl, 3);
  assert.ok(delR);
  tbl = { ...tbl, ...delR };
  assert.equal(tbl.cells[1][1].rowSpan, 2);

  // 删除合并块主格所在列（col=1）-> 主格迁移到新 col=1，colSpan 减为 2
  const delC = deleteTableCol(tbl, 1);
  assert.ok(delC);
  tbl = { ...tbl, ...delC };
  assert.equal(tbl.cells[1][1].colSpan, 2);
  assert.deepEqual(tbl.cells[2][2].mergedInto, { r: 1, c: 1 });

  // 向上填充导致公式引用行号越界 -> 公式生成 #REF!（不静默 clamp 到 A1）
  let tblFill = buildCustomTableNode({ x: 0, y: 0, rows: 4, cols: 2, unit: 'px' });
  tblFill = { ...tblFill, ...updateTableCellInput(tblFill, 2, 1, '=A1+1') };
  tblFill = { ...tblFill, ...autoFillRange(tblFill, { r1: 2, c1: 1, r2: 2, c2: 1 }, { r1: 0, c1: 1, r2: 2, c2: 1 }) };
  assert.equal(tblFill.cells[0][1].formula, '=#REF!+1');
  assert.ok(tblFill.cells[0][1].text === '#REF!' || tblFill.cells[0][1].text === '#ERR');

  // pasteTsvAt 上限截断（120 行 x 60 列 -> 截断为 100 行 x 50 列）
  const bigLines = Array.from({ length: 120 }, () => Array.from({ length: 60 }, () => '1').join('\t')).join('\n');
  const baseTbl = buildCustomTableNode({ x: 0, y: 0, rows: 2, cols: 2, unit: 'px' });
  const bigPasted = pasteTsvAt(baseTbl, { r: 0, c: 0 }, bigLines);
  assert.equal(bigPasted.rowHeights?.length, 100);
  assert.equal(bigPasted.colWidths?.length, 50);
});
