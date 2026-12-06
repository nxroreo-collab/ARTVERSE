/**
 * 上下文悬浮迷你工具栏（Floating Context Toolbar）：
 * 选中元素后浮现在选区正上方（触顶自动翻转到下方），让 80% 高频微操无需移眼到右侧面板。
 */
import type { Paint, Rect, SceneNode, TextNode } from '../shared/design-schema.ts';
import { Icon } from '../components/ui.tsx';
import type { EditorStore } from './store.ts';
import type { View } from './types.ts';
import {
  alignCommand,
  booleanCommand,
  distributeCommand,
  duplicateCommand,
  groupCommand,
  patchNodeCommand,
  setFillCommand,
  toggleFlagCommand,
  ungroupCommand,
} from './commands.ts';

const QUICK_SWATCHES = ['#0f172a', '#ef4444', '#f59e0b', '#10b981', '#2563eb', '#7c3aed', '#ffffff'];

export interface FloatingToolbarProps {
  store: EditorStore;
  pageIndex: number;
  selectedNodes: SceneNode[];
  selectionBounds: Rect | null;
  view: View;
  area: { w: number; h: number };
  onSelect: (ids: string[]) => void;
  onDelete: () => void;
  onOffsetPath?: () => void;
  onFlattenBool?: () => void;
  onOpenArray?: () => void;
  onOpenAi?: () => void;
  onTraceImage?: () => void;
  onRemoveBg?: () => void;
}

export function FloatingToolbar({
  store,
  pageIndex,
  selectedNodes,
  selectionBounds,
  view,
  area,
  onSelect,
  onDelete,
  onOffsetPath,
  onFlattenBool,
  onOpenArray,
  onOpenAi,
  onTraceImage,
  onRemoveBg,
}: FloatingToolbarProps) {
  if (!selectionBounds || selectedNodes.length === 0 || area.w <= 0) return null;
  const ids = selectedNodes.map((n) => n.id);
  const single = selectedNodes.length === 1 ? selectedNodes[0] : null;
  const locked = selectedNodes.every((n) => n.locked);

  // 屏幕坐标定位（自动避让顶部标尺与边界）
  const cx = (selectionBounds.x + selectionBounds.width / 2) * view.zoom + view.x;
  const topScreen = selectionBounds.y * view.zoom + view.y;
  const bottomScreen = (selectionBounds.y + selectionBounds.height) * view.zoom + view.y;

  const barY = topScreen > 84 ? topScreen - 48 : Math.min(area.h - 92, bottomScreen + 16);
  const clampedX = Math.max(180, Math.min(area.w - 180, cx));

  const currentColor = (() => {
    if (!single) return null;
    if (single.type === 'text') return single.color;
    if ('fill' in single) {
      const f = (single as { fill?: Paint }).fill;
      if (f && f.kind === 'solid') return f.color;
    }
    return null;
  })();

  const applyQuickColor = (color: string) => {
    if (single?.type === 'text') {
      patchNodeCommand(store, single.id, { color }, pageIndex);
    } else {
      setFillCommand(store, ids, { kind: 'solid', color }, pageIndex);
    }
  };

  const canVectorOp = Boolean(
    single && (single.type === 'rect' || single.type === 'ellipse' || single.type === 'polygon' || single.type === 'path' || single.type === 'bool'),
  );

  return (
    <div
      className="floating-ctx-bar"
      data-floating-toolbar="1"
      role="toolbar"
      aria-label="快捷上下文操作"
      style={{ left: clampedX, top: Math.max(30, barY) }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* 快捷色块 */}
      {!locked && (single?.type === 'text' || selectedNodes.some((n) => 'fill' in n)) && (
        <div className="fctx-swatches" aria-label="快捷换色">
          {QUICK_SWATCHES.map((c) => (
            <button
              key={c}
              type="button"
              className={`fctx-dot${currentColor?.toLowerCase() === c ? ' active' : ''}`}
              style={{ background: c }}
              title={`设为 ${c}`}
              onClick={() => applyQuickColor(c)}
            />
          ))}
        </div>
      )}

      {/* 文本专属微操 */}
      {single && single.type === 'text' && !locked && (
        <>
          <span className="fctx-sep" />
          <button
            type="button"
            className="fctx-btn"
            title="减小字号"
            onClick={() => patchNodeCommand(store, single.id, { fontSize: Math.max(6, Math.round(single.fontSize - 2)) }, pageIndex)}
          >
            A-
          </button>
          <span className="fctx-num">{Math.round((single as TextNode).fontSize)}</span>
          <button
            type="button"
            className="fctx-btn"
            title="增大字号"
            onClick={() => patchNodeCommand(store, single.id, { fontSize: Math.min(800, Math.round(single.fontSize + 2)) }, pageIndex)}
          >
            A+
          </button>
          <button
            type="button"
            className={`fctx-btn${single.fontWeight >= 700 ? ' active' : ''}`}
            title="加粗"
            onClick={() => patchNodeCommand(store, single.id, { fontWeight: single.fontWeight >= 700 ? 400 : 700 }, pageIndex)}
          >
            <b>B</b>
          </button>
        </>
      )}

      {/* 图片专属微操 */}
      {single && single.type === 'image' && !locked && (
        <>
          <span className="fctx-sep" />
          {onRemoveBg && (
            <button type="button" className="fctx-btn" title="智能去除背景（抠图）" onClick={onRemoveBg}>
              抠图
            </button>
          )}
          {onTraceImage && (
            <button type="button" className="fctx-btn" title="位图描摹转为可编辑矢量路径" onClick={onTraceImage}>
              转矢量
            </button>
          )}
        </>
      )}

      {/* 矢量工坊微操 */}
      {canVectorOp && !locked && onOffsetPath && (
        <>
          <span className="fctx-sep" />
          <button type="button" className="fctx-btn" title="路径外扩/内缩偏移（贴纸白边/刀线）" onClick={onOffsetPath}>
            偏移
          </button>
        </>
      )}
      {single?.type === 'bool' && !locked && onFlattenBool && (
        <button type="button" className="fctx-btn" title="展平布尔为实体矢量路径" onClick={onFlattenBool}>
          展平
        </button>
      )}

      {/* 多选排版微操 */}
      {selectedNodes.length >= 2 && !locked && (
        <>
          <span className="fctx-sep" />
          <button type="button" className="fctx-btn" title="水平居中对齐" onClick={() => alignCommand(store, ids, 'hcenter', pageIndex, 'selection')}>
            居中
          </button>
          {selectedNodes.length >= 3 && (
            <button type="button" className="fctx-btn" title="水平等距分布" onClick={() => distributeCommand(store, ids, 'h', pageIndex)}>
              匀距
            </button>
          )}
          <button type="button" className="fctx-btn" title="编组 (Ctrl+G)" onClick={() => onSelect(groupCommand(store, ids, pageIndex))}>
            编组
          </button>
          <button type="button" className="fctx-btn" title="布尔合并" onClick={() => onSelect(booleanCommand(store, ids, 'union', pageIndex))}>
            合并
          </button>
        </>
      )}

      {single && (single.type === 'group' || single.type === 'bool') && !locked && (
        <>
          <span className="fctx-sep" />
          <button type="button" className="fctx-btn" title="取消编组 (Ctrl+Shift+G)" onClick={() => onSelect(ungroupCommand(store, ids, pageIndex))}>
            解组
          </button>
        </>
      )}

      {/* 通用高频动作 */}
      <span className="fctx-sep" />
      {!locked && onOpenArray && (
        <button type="button" className="fctx-btn" title="阵列复制（线性/网格/环形）" onClick={onOpenArray}>
          阵列
        </button>
      )}
      {!locked && onOpenAi && (
        <button type="button" className="fctx-btn fctx-ai" title="AI 局部改稿 (Ctrl+J)" onClick={onOpenAi}>
          <Icon name="sparkles" size={13} /> AI
        </button>
      )}
      {!locked && (
        <button type="button" className="fctx-btn" title="就地复制 (Ctrl+D)" onClick={() => onSelect(duplicateCommand(store, ids, pageIndex, 16))}>
          <Icon name="copy" size={13} />
        </button>
      )}
      {single && (
        <button
          type="button"
          className={`fctx-btn${single.locked ? ' active' : ''}`}
          title={single.locked ? '解锁' : '锁定'}
          onClick={() => toggleFlagCommand(store, single.id, { locked: !single.locked }, pageIndex)}
        >
          <Icon name={single.locked ? 'lock' : 'unlock'} size={13} />
        </button>
      )}
      {!locked && (
        <button type="button" className="fctx-btn fctx-danger" title="删除 (Delete)" onClick={onDelete}>
          <Icon name="trash" size={13} />
        </button>
      )}
    </div>
  );
}
