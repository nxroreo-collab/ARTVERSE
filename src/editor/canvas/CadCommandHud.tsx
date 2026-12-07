/**
 * CAD 模态命令光标跟随动态输入浮窗（Dynamic Command HUD）：
 * 完整支持 Phase 1（M/CO/RO/SC/DI）与 Phase 2（MI/O/C/PL/F/CHA）：
 * - 命令名称 + 激活状态徽标（X锁 / Y锁 / 正交 / 极轴 / 复制 / 圆弧段 / 半径直径 / 拐角样式 / OSNAP）
 * - 实时可盲打的动态数值字段
 */
import type { Unit } from '../../shared/design-schema.ts';
import {
  CAD_COMMAND_META,
  type CadEvaluatedState,
  type CadModalSession,
} from '../cad/command-machine.ts';
import { formatCleanNumber } from '../numeric-input.ts';

export interface CadCommandHudProps {
  session: CadModalSession;
  evaluated: CadEvaluatedState;
  unit: Unit;
  scaleRatio: number;
  ortho: boolean;
  polar: boolean;
  screenX: number;
  screenY: number;
  areaW: number;
  areaH: number;
  originWorld: { x: number; y: number };
}

export function CadCommandHud({
  session,
  evaluated,
  unit,
  scaleRatio,
  ortho,
  polar,
  screenX,
  screenY,
  areaW,
  areaH,
  originWorld,
}: CadCommandHudProps) {
  const meta = CAD_COMMAND_META[session.kind];
  const sr = scaleRatio > 0 ? scaleRatio : 1;
  const effectiveOrtho = ortho || session.shiftKey;

  const badges: { text: string; tone: string }[] = [];
  if (session.kind === 'mirror') {
    badges.push({ text: session.copyMode ? '保留原件' : '删除原件', tone: 'brand' });
  } else if (session.copyMode && ['move', 'copy', 'rotate', 'scale'].includes(session.kind)) {
    badges.push({ text: '复制', tone: 'brand' });
  }
  if (session.kind === 'circle') {
    badges.push({ text: session.circleInputMode === 'diameter' ? '直径Ø' : '半径R', tone: 'brand' });
  }
  if (session.kind === 'offset') {
    const j = session.offsetJoin === 'miter' ? '尖角' : session.offsetJoin === 'square' ? '斜切' : '圆角';
    badges.push({ text: j, tone: 'brand' });
  }
  if (session.kind === 'polyline') {
    badges.push({
      text: session.polySegKind === 'arc' ? (session.polyArcBulge >= 0 ? '圆弧↻' : '圆弧↺') : '直线',
      tone: 'brand',
    });
    if (session.polySegments.length > 0) {
      badges.push({ text: `${session.polySegments.length}段`, tone: 'cyan' });
    }
  }

  if (session.axisLock === 'x') badges.push({ text: 'X轴锁', tone: 'red' });
  else if (session.axisLock === 'y') badges.push({ text: 'Y轴锁', tone: 'green' });
  else if (effectiveOrtho && !['offset', 'fillet', 'chamfer', 'circle', 'trim', 'extend', 'area'].includes(session.kind)) {
    badges.push({ text: '正交', tone: 'cyan' });
  } else if (polar && evaluated.guideKind === 'polar') {
    badges.push({ text: '极轴', tone: 'cyan' });
  }
  if (session.kind === 'trim' && session.trimPreview) badges.push({ text: '点击剪除', tone: 'red' });
  if (session.kind === 'extend' && session.extendPreview) badges.push({ text: '点击延伸', tone: 'cyan' });
  if (session.snappedPoint) badges.push({ text: session.snappedPoint.label, tone: 'snap' });

  const isSpecialExpr =
    session.typingBuf.startsWith('#') ||
    session.typingBuf.startsWith('@') ||
    session.typingBuf.includes(',') ||
    session.typingBuf.includes('<');

  const hudW = 276;
  const hudH = session.phase === 'pick-target' ? 86 : 66;
  const left = Math.max(12, Math.min(Math.max(12, areaW - hudW - 12), screenX + 20));
  const top = Math.max(30, Math.min(Math.max(30, areaH - hudH - 16), screenY + 20));

  const renderBody = () => {
    if (session.phase === 'select-objects') {
      return (
        <div className="cad-hud-prompt">
          请点选对象，按 <kbd>Enter</kbd> 确认继续
        </div>
      );
    }
    if (session.phase === 'pick-base') {
      const rx = formatCleanNumber((session.cursorPoint.x - originWorld.x) * sr);
      const ry = formatCleanNumber((session.cursorPoint.y - originWorld.y) * sr);
      const lbl =
        session.kind === 'circle'
          ? '圆心 X'
          : session.kind === 'polyline'
            ? '起点 X'
            : session.kind === 'mirror'
              ? '轴点1 X'
              : '基点 X';
      return (
        <div className="cad-hud-row">
          <div className="cad-hud-cell active">
            <span className="cad-hud-lbl">{lbl}</span>
            <span className="cad-hud-val">{rx}</span>
            <span className="cad-hud-unit">{unit}</span>
          </div>
          <div className="cad-hud-cell">
            <span className="cad-hud-lbl">Y</span>
            <span className="cad-hud-val">{ry}</span>
            <span className="cad-hud-unit">{unit}</span>
          </div>
        </div>
      );
    }

    if (session.kind === 'rotate') {
      const disp = session.typingBuf !== '' ? session.typingBuf : formatCleanNumber(evaluated.rotateDeg);
      return (
        <div className="cad-hud-row">
          <div className={`cad-hud-cell active${session.lockedFirst !== null ? ' locked' : ''}`}>
            <span className="cad-hud-lbl">角度</span>
            <span className="cad-hud-val">{disp}</span>
            <span className="cad-hud-unit">°</span>
            {session.lockedFirst !== null && <span className="cad-hud-lock">●</span>}
          </div>
        </div>
      );
    }

    if (session.kind === 'scale') {
      const disp = session.typingBuf !== '' ? session.typingBuf : formatCleanNumber(evaluated.scaleFactor, 3);
      return (
        <div className="cad-hud-row">
          <div className={`cad-hud-cell active${session.lockedFirst !== null ? ' locked' : ''}`}>
            <span className="cad-hud-lbl">倍率</span>
            <span className="cad-hud-val">{disp}</span>
            <span className="cad-hud-unit">×</span>
            {session.lockedFirst !== null && <span className="cad-hud-lock">●</span>}
          </div>
        </div>
      );
    }

    if (session.kind === 'circle') {
      const isDia = session.circleInputMode === 'diameter';
      const val = isDia ? evaluated.circleRadius * 2 * sr : evaluated.circleRadius * sr;
      const disp = session.typingBuf !== '' ? session.typingBuf : formatCleanNumber(val);
      return (
        <div className="cad-hud-row">
          <div className={`cad-hud-cell active${session.lockedFirst !== null ? ' locked' : ''}`}>
            <span className="cad-hud-lbl">{isDia ? '直径 Ø' : '半径 R'}</span>
            <span className="cad-hud-val">{disp}</span>
            <span className="cad-hud-unit">{unit}</span>
            {session.lockedFirst !== null && <span className="cad-hud-lock">●</span>}
          </div>
        </div>
      );
    }

    if (session.kind === 'offset') {
      const disp = session.typingBuf !== '' ? session.typingBuf : formatCleanNumber(evaluated.offsetDistance * sr);
      return (
        <div className="cad-hud-row">
          <div className={`cad-hud-cell active${session.lockedFirst !== null ? ' locked' : ''}`}>
            <span className="cad-hud-lbl">偏移距</span>
            <span className="cad-hud-val">{disp}</span>
            <span className="cad-hud-unit">{unit}</span>
            {session.lockedFirst !== null && <span className="cad-hud-lock">●</span>}
          </div>
        </div>
      );
    }

    if (session.kind === 'fillet' || session.kind === 'chamfer') {
      const disp = session.typingBuf !== '' ? session.typingBuf : formatCleanNumber(evaluated.filletRadius * sr);
      return (
        <div className="cad-hud-row">
          <div className={`cad-hud-cell active${session.lockedFirst !== null ? ' locked' : ''}`}>
            <span className="cad-hud-lbl">{session.kind === 'fillet' ? '圆角 R' : '斜角 D'}</span>
            <span className="cad-hud-val">{disp}</span>
            <span className="cad-hud-unit">{unit}</span>
            {session.lockedFirst !== null && <span className="cad-hud-lock">●</span>}
          </div>
        </div>
      );
    }

    if (session.kind === 'trim') {
      return (
        <div className="cad-hud-prompt">
          {session.trimPreview ? '已锁定相交待剪段，点击左键立即剪除' : '将光标移至相交直线或折线段上'}
        </div>
      );
    }

    if (session.kind === 'extend') {
      return (
        <div className="cad-hud-prompt">
          {session.extendPreview ? '已找到延伸交点，点击左键延伸至边界' : '将光标移至直线或开放折线端点附近'}
        </div>
      );
    }

    if (session.kind === 'area') {
      const res = session.areaResult;
      if (!res) {
        return <div className="cad-hud-prompt">点击对象或逐点圈选区域以计算面积与切割周长</div>;
      }
      return (
        <div className="cad-hud-row">
          <div className="cad-hud-cell active">
            <span className="cad-hud-lbl">面积</span>
            <span className="cad-hud-val">{formatCleanNumber(res.areaSqMeters, 4)}</span>
            <span className="cad-hud-unit">㎡</span>
          </div>
          <div className="cad-hud-cell">
            <span className="cad-hud-lbl">周长</span>
            <span className="cad-hud-val">{formatCleanNumber(res.perimeterDocUnit)}</span>
            <span className="cad-hud-unit">{res.unit}</span>
          </div>
        </div>
      );
    }

    // move / copy / measure / mirror / polyline
    if (isSpecialExpr) {
      const lbl = session.typingBuf.startsWith('#') ? '绝对坐标' : session.typingBuf.includes('<') ? '极坐标' : '相对坐标';
      return (
        <div className="cad-hud-row">
          <div className="cad-hud-cell active">
            <span className="cad-hud-lbl">{lbl}</span>
            <span className="cad-hud-val">{session.typingBuf}</span>
            <span className="cad-hud-unit">{unit}</span>
          </div>
        </div>
      );
    }

    const isCart = session.inputMode === 'cartesian';
    const val0 = isCart ? evaluated.dx * sr : evaluated.distance * sr;
    const val1 = isCart ? evaluated.dy * sr : evaluated.angleDeg;
    const disp0 = session.activeField === 0 && session.typingBuf !== '' ? session.typingBuf : formatCleanNumber(val0);
    const disp1 = session.activeField === 1 && session.typingBuf !== '' ? session.typingBuf : formatCleanNumber(val1);

    return (
      <div className="cad-hud-row">
        <div className={`cad-hud-cell${session.activeField === 0 ? ' active' : ''}${session.lockedFirst !== null ? ' locked' : ''}`}>
          <span className="cad-hud-lbl">{isCart ? 'ΔX' : session.kind === 'mirror' ? '轴长' : '距离'}</span>
          <span className="cad-hud-val">{disp0}</span>
          <span className="cad-hud-unit">{unit}</span>
          {session.lockedFirst !== null && <span className="cad-hud-lock">●</span>}
        </div>
        <div className={`cad-hud-cell${session.activeField === 1 ? ' active' : ''}${session.lockedSecond !== null ? ' locked' : ''}`}>
          <span className="cad-hud-lbl">{isCart ? 'ΔY' : session.kind === 'mirror' ? '轴角' : '角度'}</span>
          <span className="cad-hud-val">{disp1}</span>
          <span className="cad-hud-unit">{isCart ? unit : '°'}</span>
          {session.lockedSecond !== null && <span className="cad-hud-lock">●</span>}
        </div>
      </div>
    );
  };

  const renderHint = () => {
    if (session.phase === 'pick-base') {
      const allowDefault = !['measure', 'circle', 'polyline', 'mirror'].includes(session.kind);
      return (
        <div className="cad-hud-hint">
          <span>单击定点</span>
          {allowDefault && (
            <span>
              <kbd>Enter</kbd> 中心基点
            </span>
          )}
          <span>
            <kbd>Esc</kbd> 取消
          </span>
        </div>
      );
    }
    if (session.kind === 'circle') {
      return (
        <div className="cad-hud-hint">
          <span>直接输数值</span>
          <span>
            <kbd>D</kbd> 半径/直径
          </span>
          <span>
            <kbd>Enter</kbd> 确认
          </span>
        </div>
      );
    }
    if (session.kind === 'offset') {
      return (
        <div className="cad-hud-hint">
          <span>移内外侧点击</span>
          <span>
            <kbd>J</kbd> 拐角
          </span>
          <span>
            <kbd>Esc</kbd> 结束
          </span>
        </div>
      );
    }
    if (session.kind === 'fillet' || session.kind === 'chamfer') {
      return (
        <div className="cad-hud-hint">
          <span>直接输数值预览</span>
          <span>
            <kbd>Enter</kbd> 确认
          </span>
          <span>
            <kbd>Esc</kbd> 取消
          </span>
        </div>
      );
    }
    if (session.kind === 'trim' || session.kind === 'extend') {
      return (
        <div className="cad-hud-hint">
          <span>左键连续{session.kind === 'trim' ? '修剪' : '延伸'}</span>
          <span>
            <kbd>Ctrl+Z</kbd> 撤回
          </span>
          <span>
            <kbd>Esc</kbd> 结束
          </span>
        </div>
      );
    }
    if (session.kind === 'area') {
      return (
        <div className="cad-hud-hint">
          <span>点对象或圈多点</span>
          <span>
            <kbd>P</kbd> 圈选
          </span>
          <span>
            <kbd>U</kbd> 撤点
          </span>
          <span>
            <kbd>Esc</kbd> 退出
          </span>
        </div>
      );
    }
    if (session.kind === 'polyline') {
      return (
        <div className="cad-hud-hint">
          <span>
            <kbd>A/L</kbd> 弧/线
          </span>
          {session.polySegKind === 'arc' && (
            <span>
              <kbd>R</kbd> 反向
            </span>
          )}
          <span>
            <kbd>U</kbd> 撤销
          </span>
          <span>
            <kbd>C</kbd> 闭合
          </span>
          <span>
            <kbd>Enter</kbd> 结束
          </span>
        </div>
      );
    }
    if (session.kind === 'rotate' || session.kind === 'scale') {
      return (
        <div className="cad-hud-hint">
          <span>直接输数值</span>
          <span>
            <kbd>C</kbd> 复制
          </span>
          <span>
            <kbd>Enter</kbd> 确认
          </span>
          <span>
            <kbd>Esc</kbd> 取消
          </span>
        </div>
      );
    }
    return (
      <div className="cad-hud-hint">
        <span>
          <kbd>X/Y</kbd> 锁轴
        </span>
        <span>
          <kbd>Tab</kbd> 切角
        </span>
        {session.kind !== 'measure' && (
          <span>
            <kbd>C</kbd> {session.kind === 'mirror' ? '删/留原件' : '复制'}
          </span>
        )}
        <span>
          <kbd>Enter</kbd> 确认
        </span>
      </div>
    );
  };

  return (
    <div className="cad-hud cad-modal-hud" data-cad-modal-hud={session.kind} style={{ left, top }}>
      <div className="cad-hud-head">
        <span className="cad-hud-cmd">
          {meta.label} <small>{meta.alias}</small>
        </span>
        <div className="cad-hud-badges">
          {badges.map((b) => (
            <span key={b.text} className={`cad-hud-badge tone-${b.tone}`}>
              {b.text}
            </span>
          ))}
        </div>
      </div>
      {renderBody()}
      {renderHint()}
    </div>
  );
}
