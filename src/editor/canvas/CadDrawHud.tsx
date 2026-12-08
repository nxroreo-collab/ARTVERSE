/**
 * CAD 光标跟随动态数值输入浮窗（Dynamic Input HUD）：
 * 在两步自由绘制图形时跟随光标显示宽/高（或直线的长度/角度），支持直接盲打数字、
 * Tab / 逗号切换字段、Enter 确认落图与 Esc 取消。
 */
import type { Unit } from '../../shared/design-schema.ts';
import type { ShapeTool } from '../types.ts';
import { formatCleanNumber } from '../numeric-input.ts';

export interface CadDrawHudProps {
  tool: ShapeTool;
  unit: Unit;
  screenX: number;
  screenY: number;
  areaW: number;
  areaH: number;
  firstValue: number;
  secondValue: number;
  firstLocked: boolean;
  secondLocked: boolean;
  activeField: 0 | 1;
  typingBuf: string;
  ortho?: boolean;
  polar?: boolean;
  guideKind?: 'none' | 'ortho' | 'polar' | 'locked-angle';
}

export function CadDrawHud({
  tool,
  unit,
  screenX,
  screenY,
  areaW,
  areaH,
  firstValue,
  secondValue,
  firstLocked,
  secondLocked,
  activeField,
  typingBuf,
  ortho,
  polar,
  guideKind,
}: CadDrawHudProps) {
  const isLine = tool === 'line';
  const label0 = isLine ? '长' : '宽';
  const label1 = isLine ? '角' : '高';
  const unit0 = unit;
  const unit1 = isLine ? '°' : unit;

  const display0 = activeField === 0 && typingBuf !== '' ? typingBuf : formatCleanNumber(firstValue);
  const display1 = activeField === 1 && typingBuf !== '' ? typingBuf : formatCleanNumber(secondValue);

  const hudW = 248;
  const hudH = ortho || guideKind === 'polar' ? 76 : 56;
  const left = Math.max(12, Math.min(Math.max(12, areaW - hudW - 12), screenX + 18));
  const top = Math.max(30, Math.min(Math.max(30, areaH - hudH - 16), screenY + 18));

  return (
    <div
      className="cad-hud"
      data-cad-hud="1"
      style={{ left, top }}
    >
      {(ortho || (polar && guideKind === 'polar')) && (
        <div className="cad-hud-head">
          <span className="cad-hud-cmd">{tool === 'line' ? '直线' : tool === 'table' ? '表格' : '绘制'}</span>
          <div className="cad-hud-badges">
            {ortho && <span className="cad-hud-badge tone-cyan">正交</span>}
            {!ortho && polar && guideKind === 'polar' && <span className="cad-hud-badge tone-cyan">极轴</span>}
          </div>
        </div>
      )}
      <div className="cad-hud-row">
        <div
          className={`cad-hud-cell${activeField === 0 ? ' active' : ''}${firstLocked ? ' locked' : ''}`}
          data-cad-field="0"
        >
          <span className="cad-hud-lbl">{label0}</span>
          <span className="cad-hud-val">{display0}</span>
          <span className="cad-hud-unit">{unit0}</span>
          {firstLocked && <span className="cad-hud-lock" aria-label="已锁定">●</span>}
        </div>
        <div
          className={`cad-hud-cell${activeField === 1 ? ' active' : ''}${secondLocked ? ' locked' : ''}`}
          data-cad-field="1"
        >
          <span className="cad-hud-lbl">{label1}</span>
          <span className="cad-hud-val">{display1}</span>
          <span className="cad-hud-unit">{unit1}</span>
          {secondLocked && <span className="cad-hud-lock" aria-label="已锁定">●</span>}
        </div>
      </div>
      <div className="cad-hud-hint">
        <span>直接输数值</span>
        <span>
          <kbd>Tab</kbd> 切换
        </span>
        <span>
          <kbd>Enter</kbd> 确认
        </span>
        <span>
          <kbd>Esc</kbd> 取消
        </span>
      </div>
    </div>
  );
}
