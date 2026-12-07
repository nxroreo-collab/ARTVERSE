/** 画板（页面）面板与组件面板 */
import { newId } from '../../shared/design-schema.ts';
import { useState } from 'react';
import { DocumentPreview, PageThumb } from '../../components/SvgRenderer.tsx';
import { CustomSelect, Icon, useDialog } from '../../components/ui.tsx';
import {
  addPageCommand,
  addVariantCommand,
  createComponentCommand,
  deleteComponentCommand,
  duplicatePageCommand,
  insertInstanceCommand,
  removePageCommand,
  renameComponentCommand,
  switchVariantCommand,
  syncInstanceCommand,
} from '../commands.ts';
import { groupComponentsByFamily, withPage } from '../ops.ts';
import type { EditorStore } from '../store.ts';
import { ColorField, Group, NumField, Row, TextField } from './controls.tsx';

export function PagesPanel({ store, pageIndex, onPageSelect }: { store: EditorStore; pageIndex: number; onPageSelect: (i: number) => void }) {
  const dialog = useDialog();
  const doc = store.doc;
  return (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span className="card-title" style={{ fontSize: 13.5 }}>画板 {doc.pages.length}</span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          <button className="btn btn-sm" title="复制当前画板" onClick={() => onPageSelect(duplicatePageCommand(store, pageIndex))}>
            <Icon name="copy" size={14} />
          </button>
          <button className="btn btn-sm btn-primary" title="新建画板" onClick={() => onPageSelect(addPageCommand(store))}>
            <Icon name="plus" size={14} />
          </button>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        {doc.pages.map((p, i) => (
          <div
            key={p.id}
            onClick={() => onPageSelect(i)}
            className={`page-card ${i === pageIndex ? 'is-active' : ''}`}
          >
            <div className="page-thumb">
              <PageThumb doc={doc} pageIndex={i} />
            </div>
            <div style={{ padding: '7px 9px', fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
              <span style={{ color: 'var(--muted-2)', fontSize: 11.5 }}>
                {Math.round(p.width)}×{Math.round(p.height)}
              </span>
            </div>
          </div>
        ))}
      </div>

      <Group
        title="当前画板设置"
        right={
          doc.pages.length > 1 ? (
            <button
              className="btn btn-xs btn-danger"
              onClick={async () => {
                if (await dialog.confirm({ title: '删除画板', message: '删除这个画板？画板内的元素会一起删除。', confirmText: '确认删除', danger: true })) {
                  onPageSelect(removePageCommand(store, pageIndex));
                }
              }}
            >
              删除画板
            </button>
          ) : undefined
        }
      >
        <button className="btn btn-sm" title="在当前画板宽度的三分之一、三分之二处加入非印刷参考线"
          onClick={()=>store.commit(d=>{
            const page=d.pages[pageIndex];
            const guides=d.guides ?? [];
            const additions=[1,2].map(n=>page.x+page.width*n/3)
              .filter(position=>!guides.some(g=>g.axis==='x' && (!g.pageId || g.pageId===page.id) && Math.abs(g.position-position)<0.001))
              .map(position=>({id:newId('gd'),axis:'x' as const,position,pageId:page.id}));
            return additions.length ? {...d,guides:[...guides,...additions]} : d;
          })}>添加三等分折页参考线</button>
        <TextField label="画板名称" value={doc.pages[pageIndex]?.name ?? ''} onCommit={(v) => store.commit((d) => withPage(d, pageIndex, { name: v }))} />
        <div style={{ marginTop: 6 }}>
          <Row>
            <NumField label="X" value={doc.pages[pageIndex]?.x ?? 0} onCommit={(v) => store.commit((d) => withPage(d, pageIndex, { x: v }))} />
            <NumField label="Y" value={doc.pages[pageIndex]?.y ?? 0} onCommit={(v) => store.commit((d) => withPage(d, pageIndex, { y: v }))} />
            <NumField label="宽" value={doc.pages[pageIndex]?.width ?? 0} min={1} onCommit={(v) => store.commit((d) => withPage(d, pageIndex, { width: v }))} />
            <NumField label="高" value={doc.pages[pageIndex]?.height ?? 0} min={1} onCommit={(v) => store.commit((d) => withPage(d, pageIndex, { height: v }))} />
          </Row>
        </div>
        <div style={{ marginTop: 6 }}>
          <ColorField
            label="画板背景"
            value={(() => {
              const bg = doc.pages[pageIndex]?.background;
              return bg && bg.kind === 'solid' ? bg.color : '#ffffff';
            })()}
            onLive={(v) => store.live((d) => withPage(d, pageIndex, { background: { kind: 'solid', color: v } }))}
            onCommit={(v) => store.commit((d) => withPage(d, pageIndex, { background: { kind: 'solid', color: v } }))}
          />
        </div>
        <div style={{ marginTop: 6 }}>
          <Row>
            <NumField label="出血" value={doc.canvas.bleed} min={0} onCommit={(v) => store.commit((d) => ({ ...d, canvas: { ...d.canvas, bleed: v } }))} />
            <NumField label="安全区" value={doc.canvas.safeArea} min={0} onCommit={(v) => store.commit((d) => ({ ...d, canvas: { ...d.canvas, safeArea: v } }))} />
          </Row>
        </div>
      </Group>
    </div>
  );
}

export function ComponentsPanel({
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
  const dialog = useDialog();
  const [name, setName] = useState('');
  const [variantFor, setVariantFor] = useState<string | null>(null);
  const [variantName, setVariantName] = useState('');

  const components = store.doc.components ?? [];
  const families = groupComponentsByFamily(components);
  const nodes = store.doc.pages[pageIndex]?.nodes ?? [];
  const selected = selectedIds.length === 1 ? (nodes.find((n) => n.id === selectedIds[0]) ?? null) : null;
  const instance = selected && selected.type === 'group' && selected.componentId ? selected : null;
  const instComp = instance ? (components.find((c) => c.id === instance.componentId) ?? null) : null;
  const instFamily = instComp ? instComp.family || instComp.name : null;
  const instVariants = instFamily ? (families.find((f) => f.family === instFamily)?.items ?? []) : [];

  return (
    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <Group title="创建组件">
        <div className="hint" style={{ fontSize: 11.5, marginBottom: 6 }}>
          选中对象存为组件；之后插入的是「实例」，改主组件后可同步。同族可建多个变体。
        </div>
        <div style={{ display: 'flex', gap: 5 }}>
          <input className="input" style={{ flex: 1 }} placeholder="组件名（即组件族）" value={name} onChange={(e) => setName(e.target.value)} />
          <button
            className="btn btn-sm btn-primary"
            disabled={selectedIds.length === 0}
            onClick={() => {
              const id = createComponentCommand(store, selectedIds, name.trim() || '组件', pageIndex);
              // 注意：返回的是「组件 id」，不是页面节点 id，不能拿它设置选区
              if (id) setName('');
            }}
          >
            创建
          </button>
        </div>
      </Group>

      {instance && instComp && (
        <Group title="当前实例">
          <div className="hint" style={{ fontSize: 11.5, marginBottom: 6 }}>
            族：{instFamily}　当前变体：{instComp.variant || '默认'}
          </div>
          {instVariants.length > 1 && (
            <label className="field" style={{ gap: 3 }}>
              <span className="hint" style={{ fontSize: 11 }}>切换变体</span>
              <CustomSelect
                size="sm"
                ariaLabel="切换变体"
                value={instComp.id}
                options={instVariants.map((v) => ({ value: v.id, label: v.variant || '默认' }))}
                onChange={(val) => switchVariantCommand(store, instance.id, val)}
              />
            </label>
          )}
          <button className="btn btn-sm" style={{ marginTop: 6, width: '100%' }} onClick={() => syncInstanceCommand(store, instance.id)}>
            <Icon name="undo" size={12} /> 同步到主组件
          </button>
        </Group>
      )}

      <Group title={`组件库 ${families.length} 族 / ${components.length} 个`}>
        {families.length === 0 && <div className="hint" style={{ fontSize: 11.5 }}>还没有组件。</div>}
        {families.map((f) => {
          const first = f.items[0];
          const row = store.doc.pages[pageIndex];
          return (
            <div key={f.family} className="component-card">
              <div className="component-thumb">
                <DocumentPreview doc={{ ...store.doc, pages: [{ ...row, nodes: [first.node], x: 0, y: 0, background: { kind: 'none' } }] }} />
              </div>
              <div style={{ padding: '5px 7px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
                  <input
                    className="input"
                    style={{ flex: 1 }}
                    defaultValue={f.family}
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      if (v && v !== f.family) f.items.forEach((c) => renameComponentCommand(store, c.id, v));
                    }}
                  />
                  <button className="btn btn-sm" title="用当前选区新建一个变体" onClick={() => setVariantFor(variantFor === f.family ? null : f.family)}>
                    <Icon name="plus" size={11} /> 变体
                  </button>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {f.items.map((c) => (
                    <div key={c.id} className="variant-chip">
                      <button
                        className="btn btn-ghost"
                        style={{ height: 24, fontSize: 12, padding: '0 6px' }}
                        title={`插入变体「${c.variant || '默认'}」`}
                        onClick={() => {
                          const p = store.doc.pages[pageIndex];
                          const id = insertInstanceCommand(store, c, { x: p.x + p.width / 2, y: p.y + p.height / 2 }, pageIndex);
                          onSelect([id]);
                        }}
                      >
                        {c.variant || '默认'}
                      </button>
                      <button
                        className="btn btn-ghost btn-icon"
                        style={{ width: 20, height: 22 }}
                        title="删除这个变体"
                        onClick={async () => {
                          if (await dialog.confirm({ title: '删除组件变体', message: `删除变体「${c.variant || '默认'}」？已插入的实例会保留但不再同步。`, confirmText: '确认删除', danger: true })) {
                            deleteComponentCommand(store, c.id);
                          }
                        }}
                      >
                        <Icon name="x" size={11} />
                      </button>
                    </div>
                  ))}
                </div>
                {variantFor === f.family && (
                  <div style={{ display: 'flex', gap: 4, marginTop: 5 }}>
                    <input className="input" style={{ flex: 1 }} placeholder="变体名，如 大号 / 深色" value={variantName} onChange={(e) => setVariantName(e.target.value)} />
                    <button
                      className="btn btn-sm"
                      disabled={!variantName.trim() || selectedIds.length === 0}
                      onClick={() => {
                        const id = addVariantCommand(store, selectedIds, f.family, variantName.trim());
                        if (id) {
                          setVariantFor(null);
                          setVariantName('');
                        }
                      }}
                    >
                      用当前选区创建
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </Group>
    </div>
  );
}
