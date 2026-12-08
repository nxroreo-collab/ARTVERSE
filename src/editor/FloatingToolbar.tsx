/**
 * 上下文悬浮交互工具栏（重构版 FloatingToolbar）：
 * - 移除冗余的快捷色点，聚焦高频上下文操作与清晰的功能分组
 * - 自动按模块分组并智能插入分隔线，避免首尾或连续出现多余分隔线
 * - 动态测量工具栏实际宽度进行边界防溢出定位，居中贴合选中对象
 * - 针对文字、表格、图片、矢量、多选与锁定状态提供分段式高热区交互
 */
import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Rect, SceneNode, TableNode, TextNode } from '../shared/design-schema.ts';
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
  toggleFlagCommand,
  ungroupCommand,
} from './commands.ts';
import { insertTableCol, insertTableRow } from './table-engine.ts';

export interface FloatingToolbarProps {
  store: EditorStore;
  pageIndex: number;
  selectedNodes: SceneNode[];
  selectionBounds: Rect | null;
  view: View;
  area: { w: number; h: number };
  onSelect: (ids: string[]) => void;
  onDelete: () => void;
  onEditText?: (id: string) => void;
  onEditTable?: (id: string) => void;
  onOpenMoreMenu?: (clientX: number, clientY: number, nodeId: string) => void;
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
  onEditText,
  onEditTable,
  onOpenMoreMenu,
  onOffsetPath,
  onFlattenBool,
  onOpenArray,
  onOpenAi,
  onTraceImage,
  onRemoveBg,
}: FloatingToolbarProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const [barWidth, setBarWidth] = useState(320);

  const ids = selectedNodes.map((n) => n.id);
  const single = selectedNodes.length === 1 ? selectedNodes[0] : null;
  const locked = selectedNodes.length > 0 && selectedNodes.every((n) => n.locked);
  const selectionKey = `${selectedNodes.length}:${single?.type ?? 'multi'}:${locked ? 1 : 0}`;

  useLayoutEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const w = el.offsetWidth;
    if (w > 0 && Math.abs(w - barWidth) > 1) {
      setBarWidth(w);
    }
  }, [selectionKey, barWidth]);

  if (!selectionBounds || selectedNodes.length === 0 || area.w <= 0) return null;

  // 屏幕坐标定位（留足上方空间，触顶自动翻转到下方，按实际宽度防左右溢出）
  const cx = (selectionBounds.x + selectionBounds.width / 2) * view.zoom + view.x;
  const topScreen = selectionBounds.y * view.zoom + view.y;
  const bottomScreen = (selectionBounds.y + selectionBounds.height) * view.zoom + view.y;

  const barY = topScreen > 90 ? topScreen - 56 : Math.min(area.h - 102, bottomScreen + 52);
  const halfW = Math.min(barWidth / 2 + 14, Math.max(80, area.w / 2 - 8));
  const clampedX = Math.max(halfW, Math.min(area.w - halfW, cx));

  const canVectorOp = Boolean(
    single &&
      (single.type === 'rect' ||
        single.type === 'ellipse' ||
        single.type === 'polygon' ||
        single.type === 'path' ||
        single.type === 'bool'),
  );

  const stepFontSize = (node: TextNode, delta: number, shiftKey: boolean) => {
    const step = shiftKey ? delta * 5 : delta;
    const next = Math.max(6, Math.min(800, Math.round(node.fontSize + step)));
    patchNodeCommand(store, node.id, { fontSize: next }, pageIndex);
  };

  const sections: Array<{ key: string; node: ReactNode }> = [];

  /* 1. 锁定态提示 */
  if (locked) {
    sections.push({
      key: 'locked-badge',
      node: (
        <span className="fctx-badge" title="对象已锁定">
          <Icon name="lock" size={13} /> 已锁定
        </span>
      ),
    });
  }

  /* 2. 文本专属快捷编辑 */
  if (single && single.type === 'text' && !locked) {
    const textNode = single as TextNode;
    sections.push({
      key: 'text-primary',
      node: (
        <div className="fctx-group">
          {onEditText && (
            <button
              type="button"
              className="fctx-btn fctx-primary"
              title="进入富文本编辑（双击也可编辑）"
              onClick={() => onEditText(textNode.id)}
            >
              <Icon name="edit" size={18} /> 编辑文字
            </button>
          )}
          <div className="fctx-stepper" role="group" aria-label="字号调节">
            <button
              type="button"
              className="fctx-seg-btn"
              title="减小字号（按住 Shift 步进 10）"
              aria-label="减小字号"
              onClick={(e) => stepFontSize(textNode, -2, e.shiftKey)}
            >
              −
            </button>
            <span className="fctx-num" title="当前字号">
              {Math.round(textNode.fontSize)}
            </span>
            <button
              type="button"
              className="fctx-seg-btn"
              title="增大字号（按住 Shift 步进 10）"
              aria-label="增大字号"
              onClick={(e) => stepFontSize(textNode, 2, e.shiftKey)}
            >
              +
            </button>
          </div>
          <div className="fctx-seg" role="group" aria-label="文字样式">
            <button
              type="button"
              className={`fctx-seg-btn${textNode.fontWeight >= 700 ? ' active' : ''}`}
              aria-pressed={textNode.fontWeight >= 700}
              title="加粗"
              onClick={() =>
                patchNodeCommand(store, textNode.id, { fontWeight: textNode.fontWeight >= 700 ? 400 : 700 }, pageIndex)
              }
            >
              <b>B</b>
            </button>
            <button
              type="button"
              className={`fctx-seg-btn${textNode.italic ? ' active' : ''}`}
              aria-pressed={Boolean(textNode.italic)}
              title="斜体"
              onClick={() => patchNodeCommand(store, textNode.id, { italic: !textNode.italic }, pageIndex)}
            >
              <i>I</i>
            </button>
            <button
              type="button"
              className={`fctx-seg-btn${textNode.underline ? ' active' : ''}`}
              aria-pressed={Boolean(textNode.underline)}
              title="下划线"
              onClick={() => patchNodeCommand(store, textNode.id, { underline: !textNode.underline }, pageIndex)}
            >
              <u>U</u>
            </button>
          </div>
        </div>
      ),
    });
  }

  /* 3. 表格专属快捷编辑 */
  if (single && single.type === 'table' && !locked) {
    const tableNode = single as TableNode;
    sections.push({
      key: 'table-ops',
      node: (
        <div className="fctx-group">
          {onEditTable && (
            <button
              type="button"
              className="fctx-btn fctx-primary"
              title="进入表格交互编辑（双击表格也可进入）"
              onClick={() => onEditTable(tableNode.id)}
            >
              <Icon name="grid" size={18} /> 编辑表格
            </button>
          )}
          <div className="fctx-seg" role="group" aria-label="表格结构">
            <button
              type="button"
              className="fctx-seg-btn fctx-seg-text"
              title="在表格末尾追加一行"
              onClick={() =>
                patchNodeCommand(store, tableNode.id, insertTableRow(tableNode, tableNode.rowHeights.length), pageIndex)
              }
            >
              + 行
            </button>
            <button
              type="button"
              className="fctx-seg-btn fctx-seg-text"
              title="在表格末尾追加一列"
              onClick={() =>
                patchNodeCommand(store, tableNode.id, insertTableCol(tableNode, tableNode.colWidths.length), pageIndex)
              }
            >
              + 列
            </button>
            <button
              type="button"
              className={`fctx-seg-btn fctx-seg-text${tableNode.headerRow !== false ? ' active' : ''}`}
              aria-pressed={tableNode.headerRow !== false}
              title="切换首行表头样式"
              onClick={() =>
                patchNodeCommand(store, tableNode.id, { headerRow: tableNode.headerRow === false }, pageIndex)
              }
            >
              表头
            </button>
          </div>
        </div>
      ),
    });
  }

  /* 4. 图片专属快捷处理 */
  if (single && single.type === 'image' && !locked && (onRemoveBg || onTraceImage)) {
    sections.push({
      key: 'image-ops',
      node: (
        <div className="fctx-group">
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
        </div>
      ),
    });
  }

  /* 5. 矢量 / 布尔路径操作 */
  if (!locked && ((canVectorOp && onOffsetPath) || (single?.type === 'bool' && onFlattenBool))) {
    sections.push({
      key: 'vector-ops',
      node: (
        <div className="fctx-group">
          {canVectorOp && onOffsetPath && (
            <button
              type="button"
              className="fctx-btn"
              title="路径外扩/内缩偏移（贴纸白边/刀线）"
              onClick={onOffsetPath}
            >
              偏移
            </button>
          )}
          {single?.type === 'bool' && onFlattenBool && (
            <button type="button" className="fctx-btn" title="展平布尔为实体矢量路径" onClick={onFlattenBool}>
              展平
            </button>
          )}
        </div>
      ),
    });
  }

  /* 6. 多选排版操作 */
  if (selectedNodes.length >= 2 && !locked) {
    sections.push({
      key: 'multi-ops',
      node: (
        <div className="fctx-seg" role="group" aria-label="多选排版">
          <button
            type="button"
            className="fctx-seg-btn fctx-seg-text"
            title="水平居中对齐"
            onClick={() => alignCommand(store, ids, 'hcenter', pageIndex, 'selection')}
          >
            居中
          </button>
          {selectedNodes.length >= 3 && (
            <button
              type="button"
              className="fctx-seg-btn fctx-seg-text"
              title="水平等距分布"
              onClick={() => distributeCommand(store, ids, 'h', pageIndex)}
            >
              匀距
            </button>
          )}
          <button
            type="button"
            className="fctx-seg-btn fctx-seg-text"
            title="编组 (Ctrl+G)"
            onClick={() => onSelect(groupCommand(store, ids, pageIndex))}
          >
            编组
          </button>
          <button
            type="button"
            className="fctx-seg-btn fctx-seg-text"
            title="布尔合并"
            onClick={() => onSelect(booleanCommand(store, ids, 'union', pageIndex))}
          >
            合并
          </button>
        </div>
      ),
    });
  }

  /* 7. 编组 / 布尔解组 */
  if (single && (single.type === 'group' || single.type === 'bool') && !locked) {
    sections.push({
      key: 'ungroup-op',
      node: (
        <button
          type="button"
          className="fctx-btn"
          title="取消编组 (Ctrl+Shift+G)"
          onClick={() => onSelect(ungroupCommand(store, ids, pageIndex))}
        >
          解组
        </button>
      ),
    });
  }

  /* 8. 创意增强动作（阵列 / AI） */
  if (!locked && (onOpenArray || onOpenAi)) {
    sections.push({
      key: 'creative-ops',
      node: (
        <div className="fctx-group">
          {onOpenArray && (
            <button type="button" className="fctx-btn" title="阵列复制（线性/网格/环形）" onClick={onOpenArray}>
              <Icon name="repeat" size={18} /> 阵列
            </button>
          )}
          {onOpenAi && (
            <button type="button" className="fctx-btn fctx-ai" title="AI 局部改稿 (Ctrl+J)" onClick={onOpenAi}>
              <Icon name="sparkles" size={18} /> AI
            </button>
          )}
        </div>
      ),
    });
  }

  /* 9. 通用基础动作（复制 / 锁定 / 删除 / 更多） */
  sections.push({
    key: 'utility-ops',
    node: (
      <div className="fctx-group fctx-utils">
        {!locked && (
          <button
            type="button"
            className="fctx-btn fctx-icon-only"
            title="就地复制 (Ctrl+D)"
            aria-label="就地复制"
            onClick={() => onSelect(duplicateCommand(store, ids, pageIndex, 16))}
          >
            <Icon name="copy" size={19} />
          </button>
        )}
        {single && (
          <button
            type="button"
            className={`fctx-btn fctx-icon-only${single.locked ? ' active' : ''}`}
            title={single.locked ? '解锁' : '锁定'}
            aria-label={single.locked ? '解锁' : '锁定'}
            onClick={() => toggleFlagCommand(store, single.id, { locked: !single.locked }, pageIndex)}
          >
            <Icon name={single.locked ? 'lock' : 'unlock'} size={19} />
          </button>
        )}
        {!locked && (
          <button
            type="button"
            className="fctx-btn fctx-icon-only fctx-danger"
            title="删除 (Delete)"
            aria-label="删除"
            onClick={onDelete}
          >
            <Icon name="trash" size={19} />
          </button>
        )}
        {onOpenMoreMenu && selectedNodes[0] && (
          <button
            type="button"
            className="fctx-btn fctx-icon-only"
            title="展开更多操作菜单"
            aria-label="更多操作"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              onOpenMoreMenu(rect.left, rect.bottom + 8, selectedNodes[0].id);
            }}
          >
            <Icon name="more" size={19} />
          </button>
        )}
      </div>
    ),
  });

  return (
    <div
      ref={barRef}
      className="floating-ctx-bar"
      data-floating-toolbar="1"
      role="toolbar"
      aria-label="快捷上下文操作"
      style={{ left: clampedX, top: Math.max(28, barY) }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {sections.map((sec, idx) => (
        <Fragment key={sec.key}>
          {idx > 0 && <span className="fctx-sep" aria-hidden="true" />}
          {sec.node}
        </Fragment>
      ))}
    </div>
  );
}
