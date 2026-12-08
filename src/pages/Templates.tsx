import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { TemplateDetail } from '../shared/api-types.ts';
import type { DesignDocument } from '../shared/design-schema.ts';
import { countNodes, createEmptyDocument } from '../shared/design-schema.ts';
import { deleteTemplate, listTemplateCategories, listTemplates, useTemplate } from '../api.ts';
import { TemplateTile } from '../components/cards.tsx';
import { DocumentPreview } from '../components/SvgRenderer.tsx';
import { EditTemplateDialog, SaveAsTemplateDialog } from '../components/TemplateDialogs.tsx';
import { EmptyState, Icon, Loading, Modal, SearchBox, Seg, useAsync, useDebounced, useDialog, useToast } from '../components/ui.tsx';

type Scope = 'all' | 'custom' | 'builtin';

const SCOPE_OPTIONS: { value: Scope; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'custom', label: '我的模板' },
  { value: 'builtin', label: '内置模板' },
];

/** 模板库首页「新建模板」没有设计稿上下文，先给一张方形空白画板作版式底稿 */
function blankTemplateDocument(): DesignDocument {
  return createEmptyDocument({ width: 1080, height: 1080, unit: 'px', title: '新模板' });
}

export function Templates() {
  const navigate = useNavigate();
  const toast = useToast();
  const dialog = useDialog();
  const [params] = useSearchParams();
  const projectId = params.get('projectId');

  const [scope, setScope] = useState<Scope>('all');
  const [category, setCategory] = useState('全部');
  const [query, setQuery] = useState('');
  const q = useDebounced(query);

  const [preview, setPreview] = useState<TemplateDetail | null>(null);
  const [usingId, setUsingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [editing, setEditing] = useState<TemplateDetail | null>(null);
  const [newDocument, setNewDocument] = useState<DesignDocument | null>(null);

  const { data: categories, reload: reloadCategories } = useAsync(() => listTemplateCategories(), []);
  const {
    data,
    loading,
    error,
    reload,
  } = useAsync(
    () => listTemplates({ category: category === '全部' ? undefined : category, q, scope }),
    [category, q, scope],
  );

  const categoryOptions = useMemo(
    () => [{ value: '全部', label: '全部' }, ...(categories ?? []).map((c) => ({ value: c.name, label: `${c.name} ${c.count || ''}`.trim() }))],
    [categories],
  );

  const filtered = q.trim() !== '' || category !== '全部' || scope !== 'all';
  const emptyCustomScope = scope === 'custom' && category === '全部' && q.trim() === '';

  function refresh() {
    reload();
    reloadCategories();
  }

  async function handleUse(tpl: TemplateDetail) {
    setUsingId(tpl.id);
    try {
      const design = await useTemplate(tpl.id, { name: tpl.name, projectId: projectId ?? undefined });
      toast(`已生成设计稿：${design.name}`, 'ok');
      setPreview(null);
      navigate(`/editor/${design.id}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : '创建失败', 'error');
    } finally {
      setUsingId(null);
    }
  }

  async function handleDelete(tpl: TemplateDetail) {
    if (!(await dialog.confirm({ title: '删除模板', message: `删除模板「${tpl.name}」？删除后不可恢复，已用它创建的设计稿不受影响。`, confirmText: '确认删除', danger: true }))) return;
    setDeletingId(tpl.id);
    try {
      await deleteTemplate(tpl.id);
      toast('模板已删除', 'ok');
      setPreview((cur) => (cur?.id === tpl.id ? null : cur));
      setEditing((cur) => (cur?.id === tpl.id ? null : cur));
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : '删除失败', 'error');
    } finally {
      setDeletingId(null);
    }
  }

  function handleSaved(tpl: TemplateDetail, mode: 'create' | 'edit') {
    toast(mode === 'create' ? `已创建模板「${tpl.name}」` : '模板信息已更新', 'ok');
    setEditing(null);
    setPreview((cur) => (cur?.id === tpl.id ? tpl : cur));
    refresh();
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">模板库</h1>
          <p className="page-desc">
            模板是可复用的版式起点。选中一个模板就会派生出一份独立的设计稿，所有文字、形状、图片都能在编辑器里改；也可以把自己的设计稿存成模板，随时复用。
          </p>
        </div>
      </div>

      {projectId && (
        <div
          className="card card-pad"
          style={{
            marginBottom: 14,
            background: 'var(--brand-weak)',
            borderColor: 'color-mix(in srgb, var(--c-brand) 42%, transparent)',
            fontSize: 13,
            color: 'var(--brand-ink)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <Icon name="folder" size={15} />
          从模板创建的设计会自动归属到当前项目。
        </div>
      )}

      <div className="toolbar">
        <Seg value={scope} options={SCOPE_OPTIONS} onChange={setScope} />
        <Seg value={category} options={categoryOptions} onChange={setCategory} />
        <div className="spacer" />
        <SearchBox value={query} onChange={setQuery} placeholder="搜模板名或标签…" />
        <button className="btn btn-primary" onClick={() => setNewDocument(blankTemplateDocument())}>
          <Icon name="plus" size={15} /> 新建模板
        </button>
      </div>

      {loading && <Loading />}
      {error && <EmptyState icon="x" title="模板加载失败" desc={error} />}

      {!loading && !error && data && data.length === 0 && (
        <>
          {emptyCustomScope ? (
            <EmptyState
              icon="layout"
              title="还没有自定义模板"
              desc="在编辑器里把满意的设计稿「存为模板」，或点「新建模板」从一张空白画布开始。"
              action={
                <button className="btn btn-primary btn-sm" onClick={() => setNewDocument(blankTemplateDocument())}>
                  <Icon name="plus" size={14} /> 新建模板
                </button>
              }
            />
          ) : filtered ? (
            <EmptyState
              icon="search"
              title="没有匹配的模板"
              desc="当前的分类、范围或关键词没有结果，换个条件试试。"
              action={
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    setScope('all');
                    setCategory('全部');
                    setQuery('');
                  }}
                >
                  清除筛选
                </button>
              }
            />
          ) : (
            <EmptyState
              icon="layout"
              title="模板库还是空的"
              desc="还没有任何模板。可以先从一张空白画布创建自己的模板。"
              action={
                <button className="btn btn-primary btn-sm" onClick={() => setNewDocument(blankTemplateDocument())}>
                  <Icon name="plus" size={14} /> 新建模板
                </button>
              }
            />
          )}
        </>
      )}

      {!loading && data && data.length > 0 && (
        <div className="grid grid-auto">
          {data.map((t) => (
            <div key={t.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <TemplateTile template={t} onUse={handleUse} onPreview={setPreview} />
              {!t.builtIn && (
                <div className="tile-actions" style={{ padding: 0 }}>
                  <button className="btn btn-sm" style={{ flex: 1 }} onClick={() => setEditing(t)}>
                    <Icon name="pencil" size={13} /> 编辑
                  </button>
                  <button
                    className="btn btn-sm btn-danger"
                    onClick={() => handleDelete(t)}
                    disabled={deletingId === t.id}
                    title="删除这个模板"
                  >
                    <Icon name="trash" size={13} /> 删除
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {newDocument && (
        <SaveAsTemplateDialog
          defaultName="我的模板"
          document={newDocument}
          onClose={() => setNewDocument(null)}
          onSaved={(tpl) => handleSaved(tpl, 'create')}
        />
      )}

      {editing && (
        <EditTemplateDialog template={editing} onClose={() => setEditing(null)} onSaved={(tpl) => handleSaved(tpl, 'edit')} />
      )}

      {preview && (
        <Modal
          title={preview.name}
          wide
          onClose={() => setPreview(null)}
          footer={
            <>
              <span className="hint" style={{ marginRight: 'auto' }}>
                使用后会生成一份独立的设计稿，文字、形状、图片都能在编辑器里改。
              </span>
              {!preview.builtIn && (
                <>
                  <button className="btn" onClick={() => setEditing(preview)} disabled={deletingId === preview.id}>
                    <Icon name="pencil" size={14} /> 编辑信息
                  </button>
                  <button className="btn btn-danger" onClick={() => handleDelete(preview)} disabled={deletingId === preview.id}>
                    <Icon name="trash" size={14} /> 删除
                  </button>
                </>
              )}
              <button className="btn" onClick={() => setPreview(null)}>
                关闭
              </button>
              <button className="btn btn-primary" onClick={() => handleUse(preview)} disabled={usingId === preview.id}>
                {usingId === preview.id ? '创建中…' : '使用这个模板'}
              </button>
            </>
          }
        >
          <div className="chip-row" style={{ justifyContent: 'center', marginBottom: 12 }}>
            <span className="chip active">{preview.category}</span>
            <span className="chip">
              {preview.width}×{preview.height} {preview.unit}
            </span>
            <span className="chip">{countNodes(preview.document)} 个元素</span>
            <span className="chip">{preview.builtIn ? '内置模板' : '我的模板'}</span>
          </div>
          <div
            className="thumb thumb-paper"
            style={{ aspectRatio: `${preview.width} / ${preview.height}`, maxHeight: '58vh', margin: '0 auto', width: 'auto' }}
          >
            <DocumentPreview doc={preview.document} />
          </div>
          {preview.tags.length > 0 && (
            <div className="chip-row" style={{ marginTop: 14, justifyContent: 'center' }}>
              {preview.tags.map((t) => (
                <span key={t} className="chip">
                  #{t}
                </span>
              ))}
            </div>
          )}
          {!preview.builtIn && preview.sourceDesignId && (
            <div className="hint" style={{ marginTop: 10, textAlign: 'center' }}>
              来源设计稿：{preview.sourceDesignId}
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
