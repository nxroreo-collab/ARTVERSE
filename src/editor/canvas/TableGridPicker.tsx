/**
 * Excel / Word 式 8×8 行列悬停快捷网格选择器（TableGridPicker）：
 * 鼠标划过即时预览目标行列数（如 4 行 × 5 列），单击立即插入表格并进入 Excel 编辑态。
 */
import { useState } from 'react';

export interface TableGridPickerProps {
  onPick: (rows: number, cols: number) => void;
  onDrawOnCanvas?: () => void;
}

const MAX_ROWS = 8;
const MAX_COLS = 8;

export function TableGridPicker({ onPick, onDrawOnCanvas }: TableGridPickerProps) {
  const [hover, setHover] = useState<{ r: number; c: number }>({ r: 3, c: 4 });

  return (
    <div className="table-grid-picker" role="dialog" aria-label="快捷插入表格">
      <div className="tgp-header">
        <strong>快捷插入表格</strong>
        <span className="tgp-dim">
          {hover.r} 行 × {hover.c} 列
        </span>
      </div>
      <div className="tgp-matrix" onMouseLeave={() => setHover({ r: 3, c: 4 })}>
        {Array.from({ length: MAX_ROWS }, (_, ri) =>
          Array.from({ length: MAX_COLS }, (_, ci) => {
            const active = ri < hover.r && ci < hover.c;
            return (
              <button
                key={`${ri}-${ci}`}
                type="button"
                className={`tgp-cell${active ? ' active' : ''}`}
                aria-label={`插入 ${ri + 1} 行 ${ci + 1} 列表格`}
                onMouseEnter={() => setHover({ r: ri + 1, c: ci + 1 })}
                onClick={() => onPick(ri + 1, ci + 1)}
              />
            );
          }),
        )}
      </div>
      {onDrawOnCanvas && (
        <button type="button" className="tgp-draw-btn" onClick={onDrawOnCanvas}>
          在画布上拖拽绘制表格…
        </button>
      )}
    </div>
  );
}
