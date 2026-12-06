/** 图层面板：搜索 / 过滤 / 拖拽排序 / 显隐锁定 / 批量操作 */
import { useMemo, useState } from 'react';
import type { SceneNode } from '../../shared/design-schema.ts';
import { Icon } from '../../components/ui.tsx';
import {
  clipMaskCommand,
  deleteCommand,
  groupCommand,
  reorderByDropCommand,
  renameCommand,
  toggleCollapseCommand,
  toggleFlagCommand,
} from '../commands.ts';
import { buildLayerRows } from '../ops.ts';
import type { EditorStore } from '../store.ts';

const ICON_BY_TYPE: Record<string, string> = {
  rect: 'square',
  ellipse: 'circle',
  line: 'line',
  text: 'text',
  image: 'image',
  polygon: 'hexagon',
  path: 'pen',
  brushPath: 'sparkles',
  raster: 'palette',
  table: 'grid',
  bool: 'layers',
  group: 'layers',
};

const TYPE_LABEL: Record<string, string> = {
  rect: '矩形',
  ellipse: '椭圆',
  line: '直线',
  text: '文字',
  image: '图片',
  polygon: '多边形',
  path: '路径',
  brushPath: '压感笔触',
  raster: '像素层',
  table: '表格',
  bool: '布尔',
  group: '编组',
};

function layerDisplayName(node: SceneNode): string {
  const generic = new Set(['', '文本', '文字', '矩形', '椭圆', '路径', '直线', '多边形', '图片']);
  if (node.type === 'text' && (!node.name || generic.has(node.name.trim()))) {
    const snippet = node.text.replace(/\s+/g, ' ').trim();
    if (snippet) return snippet.length > 14 ? `${snippet.slice(0, 14)}…` : snippet;
  }
  return node.name || TYPE_LABEL[node.type] || node.type;
}

function layerSwatchStyle(node: SceneNode): { background?: string; border?: string } | null {
  if (node.type === 'text') return { background: node.color };
  if (node.type === 'line') return { background: node.stroke.color };
  if ('fill' in node) {
    const f = node.fill;
    const strokeColor = 'stroke' in node && node.stroke ? node.stroke.color : undefined;
    if (f?.kind === 'solid') return { background: f.color, border: strokeColor ? `1.5px solid ${strokeColor}` : undefined };
    if (f?.kind === 'linear' && f.stops.length >= 2) {
      return { background: `linear-gradient(135deg, ${f.stops[0].color}, ${f.stops[f.stops.length - 1].color})` };
    }
    if (f?.kind === 'radial' && f.stops.length >= 2) {
      return { background: `radial-gradient(circle, ${f.stops[0].color}, ${f.stops[f.stops.length - 1].color})` };
    }
    if (strokeColor) return { background: 'transparent', border: `2px solid ${strokeColor}` };
  }
  return null;
}

type Filter = 'all' | 'locked' | 'hidden' | 'text' | 'image' | 'shape';

export function LayersPanel({
  store,
  pageIndex,
  selectedIds,
  onSelect,
}: {
  store: EditorStore;
  pageIndex: number;
  selectedIds: string[];
  onSelect: (ids: string[]) => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; pos: 'before' | 'after' } | null>(null);

  const rows = useMemo(() => buildLayerRows(store.doc.pages[pageIndex]?.nodes ?? [], 0, [], pageIndex, selectedIds, Boolean(query)), [store.doc, pageIndex, selectedIds, query]);

  const visible = rows.filter((r) => {
    const n: SceneNode = r.node;
    const display = layerDisplayName(n).toLowerCase();
    const rawText = n.type === 'text' ? n.text.toLowerCase() : '';
    if (query && !display.includes(query.toLowerCase()) && !rawText.includes(query.toLowerCase())) return false;
    if (filter === 'locked') return n.locked === true;
    if (filter === 'hidden') return n.visible === false;
    if (filter === 'text') return n.type === 'text';
    if (filter === 'image') return n.type === 'image';
    if (filter === 'shape') return ['rect', 'ellipse', 'polygon', 'path', 'line'].includes(n.type);
    return true;
  });

  const toggled = (id: string) => selectedIds.includes(id);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' }}>
      <div className="layer-toolbar">
        <input className="input" placeholder="搜索图层名…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="chip-row" style={{ marginTop: 8 }}>
          {(['all', 'shape', 'text', 'image', 'locked', 'hidden'] as Filter[]).map((f) => (
            <button key={f} className={`chip ${filter === f ? 'active' : ''}`} onClick={() => setFilter(f)}>
              {{ all: '全部', shape: '形状', text: '文字', image: '图片', locked: '锁定', hidden: '隐藏' }[f]}
            </button>
          ))}
        </div>
      </div>

      {selectedIds.length > 1 && (
        <div className="layer-batch">
          <span className="hint" style={{ fontSize: 12, marginRight: 2 }}>已选 {selectedIds.length}：</span>
          <button className="btn btn-sm" onClick={() => onSelect(groupCommand(store, selectedIds, pageIndex))}>
            编组
          </button>
          <button className="btn btn-sm" title="以底层对象形状创建剪贴蒙版 (Ctrl+7)" onClick={() => onSelect(clipMaskCommand(store, selectedIds, pageIndex))}>
            蒙版
          </button>
          <button className="btn btn-sm" onClick={() => selectedIds.forEach((id) => toggleFlagCommand(store, id, { visible: false }, pageIndex))}>
            隐藏
          </button>
          <button className="btn btn-sm" onClick={() => selectedIds.forEach((id) => toggleFlagCommand(store, id, { locked: true }, pageIndex))}>
            锁定
          </button>
          <button
            className="btn btn-sm btn-danger"
            onClick={() => {
              deleteCommand(store, selectedIds, pageIndex);
              onSelect([]);
            }}
          >
            删除
          </button>
        </div>
      )}

      <div className="layer-list" style={{ overflowY: 'auto', flex: 1 }}>
        {visible.length === 0 && <div className="hint" style={{ padding: 14 }}>{rows.length === 0 ? '还没有图层。用左侧工具添加第一个元素。' : '没有匹配的图层。'}</div>}
        {visible.map((row) => {
          const node = row.node;
          const active = toggled(node.id);
          return (
            <div
              key={node.id}
              className={`layer-item ${active ? 'active' : ''}`}
              style={{ paddingLeft: 8 + row.depth * 14, opacity: node.visible === false ? 0.45 : 1 }}
              draggable
              onDragStart={() => setDragId(node.id)}
              onDragOver={(e) => {
                e.preventDefault();
                if (!dragId || dragId === node.id) return;
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                setDropTarget({ id: node.id, pos: e.clientY - r.top < r.height / 2 ? 'before' : 'after' });
              }}
              onDragLeave={() => setDropTarget(null)}
              onDrop={(e) => {
                e.preventDefault();
                if (dragId && dropTarget) reorderByDropCommand(store, dragId, dropTarget.id, dropTarget.pos, pageIndex);
                setDragId(null);
                setDropTarget(null);
              }}
              onClick={(e) => {
                if (e.shiftKey) onSelect(active ? selectedIds.filter((id) => id !== node.id) : [...selectedIds, node.id]);
                else onSelect([node.id]);
              }}
              onDoubleClick={() => {
                setRenaming(node.id);
                setDraft(node.name ?? '');
              }}
              title={[node.name || TYPE_LABEL[node.type], `id: ${node.id}`, node.note ? `备注：${node.note}` : ''].filter(Boolean).join(' · ')}
            >
              {dropTarget?.id === node.id && <span style={{ position: 'absolute', left: 6, right: 6, height: 2, background: 'var(--brand)', top: dropTarget.pos === 'before' ? 0 : 'auto', bottom: dropTarget.pos === 'after' ? 0 : 'auto' }} />}
              {row.hasChildren ? (
                <button
                  className="layer-caret"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleCollapseCommand(store, node.id, pageIndex);
                  }}
                  title={node.type === 'group' && node.collapsed ? '展开' : '折叠'}
                >
                  <Icon name="chevron-left" size={11} className={node.type === 'group' && node.collapsed ? 'caret-collapsed' : 'caret-open'} />
                </button>
              ) : (
                <span style={{ width: 13, flex: 'none' }} />
              )}
              <span className="ico">
                <Icon name={ICON_BY_TYPE[node.type] ?? 'square'} size={14} />
              </span>
              {(() => {
                const sw = layerSwatchStyle(node);
                return sw ? <span className="layer-swatch" style={sw} aria-hidden="true" /> : null;
              })()}
              {renaming === node.id ? (
                <input
                  className="layer-rename"
                  autoFocus
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onClick={(e) => e.stopPropagation()}
                  onBlur={() => {
                    renameCommand(store, node.id, draft, pageIndex);
                    setRenaming(null);
                  }}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    if (e.key === 'Escape') setRenaming(null);
                  }}
                />
              ) : (
                <span className="name" title={layerDisplayName(node)}>
                  {layerDisplayName(node)}
                </span>
              )}
              {node.note ? <span title="有备注" style={{ color: 'var(--muted-2)', fontSize: 10 }}>✎</span> : null}
              <button
                className={`layer-act${node.visible === false ? ' is-on' : ''}`}
                title={node.visible === false ? '显示' : '隐藏'}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleFlagCommand(store, node.id, { visible: node.visible === false }, pageIndex);
                }}
              >
                <Icon name={node.visible === false ? 'x' : 'eye'} size={13} />
              </button>
              <button
                className={`layer-act${node.locked ? ' is-on' : ''}`}
                title={node.locked ? '解锁' : '锁定'}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleFlagCommand(store, node.id, { locked: !node.locked }, pageIndex);
                }}
              >
                <Icon name={node.locked ? 'lock' : 'unlock'} size={13} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
