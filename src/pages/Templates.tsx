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
import { t } from '../lib/i18n.ts';

type Scope = 'all' | 'custom' | 'builtin';

/** 「全部分类」在本地状态里的哨兵值（不参与展示，也不发给接口） */
const ALL_CATEGORIES = '__all__';

const SCOPE_OPTIONS: { value: Scope; labelKey: string }[] = [
  { value: 'all', labelKey: 'filter.all' },
  { value: 'custom', labelKey: 'templates.scope.custom' },
  { value: 'builtin', labelKey: 'templates.scope.builtin' },
];

/** 模板库首页「新建模板」没有设计稿上下文，先给一张方形空白画板作版式底稿 */
function blankTemplateDocument(): DesignDocument {
  return createEmptyDocument({ width: 1080, height: 1080, unit: 'px', title: t('templates.blankDocumentTitle') });
}

export function Templates() {
  const navigate = useNavigate();
  const toast = useToast();
  const dialog = useDialog();
  const [params] = useSearchParams();
  const projectId = params.get('projectId');

  const [scope, setScope] = useState<Scope>('all');
  const [category, setCategory] = useState(ALL_CATEGORIES);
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
    () => listTemplates({ category: category === ALL_CATEGORIES ? undefined : category, q, scope }),
    [category, q, scope],
  );

  const categoryOptions = useMemo(
    () => [{ value: ALL_CATEGORIES, label: t('filter.all') }, ...(categories ?? []).map((c) => ({ value: c.name, label: `${c.name} ${c.count || ''}`.trim() }))],
    [categories],
  );

  const filtered = q.trim() !== '' || category !== ALL_CATEGORIES || scope !== 'all';
  const emptyCustomScope = scope === 'custom' && category === ALL_CATEGORIES && q.trim() === '';

  function refresh() {
    reload();
    reloadCategories();
  }

  async function handleUse(tpl: TemplateDetail) {
    setUsingId(tpl.id);
    try {
      const design = await useTemplate(tpl.id, { name: tpl.name, projectId: projectId ?? undefined });
      toast(t('templates.created').replace('{name}', design.name), 'ok');
      setPreview(null);
      navigate(`/editor/${design.id}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : t('common.createFailed'), 'error');
    } finally {
      setUsingId(null);
    }
  }

  async function handleDelete(tpl: TemplateDetail) {
    if (!(await dialog.confirm({ title: t('templates.delete.title'), message: t('templates.delete.message').replace('{name}', tpl.name), confirmText: t('common.confirmDelete'), danger: true }))) return;
    setDeletingId(tpl.id);
    try {
      await deleteTemplate(tpl.id);
      toast(t('templates.deleted'), 'ok');
      setPreview((cur) => (cur?.id === tpl.id ? null : cur));
      setEditing((cur) => (cur?.id === tpl.id ? null : cur));
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : t('common.deleteFailed'), 'error');
    } finally {
      setDeletingId(null);
    }
  }

  function handleSaved(tpl: TemplateDetail, mode: 'create' | 'edit') {
    toast(mode === 'create' ? t('templates.createdNamed').replace('{name}', tpl.name) : t('templates.updated'), 'ok');
    setEditing(null);
    setPreview((cur) => (cur?.id === tpl.id ? tpl : cur));
    refresh();
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('nav.templates')}</h1>
          <p className="page-desc">{t('templates.desc')}</p>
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
          {t('templates.projectBanner')}
        </div>
      )}

      <div className="toolbar">
        <Seg value={scope} options={SCOPE_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))} onChange={setScope} />
        <Seg value={category} options={categoryOptions} onChange={setCategory} />
        <div className="spacer" />
        <SearchBox value={query} onChange={setQuery} placeholder={t('templates.searchPlaceholder')} />
        <button className="btn btn-primary" onClick={() => setNewDocument(blankTemplateDocument())}>
          <Icon name="plus" size={15} /> {t('templates.new')}
        </button>
      </div>

      {loading && <Loading />}
      {error && <EmptyState icon="x" title={t('templates.loadFailed')} desc={error} />}

      {!loading && !error && data && data.length === 0 && (
        <>
          {emptyCustomScope ? (
            <EmptyState
              icon="layout"
              title={t('templates.emptyCustom.title')}
              desc={t('templates.emptyCustom.desc')}
              action={
                <button className="btn btn-primary btn-sm" onClick={() => setNewDocument(blankTemplateDocument())}>
                  <Icon name="plus" size={14} /> {t('templates.new')}
                </button>
              }
            />
          ) : filtered ? (
            <EmptyState
              icon="search"
              title={t('templates.emptyFiltered.title')}
              desc={t('templates.emptyFiltered.desc')}
              action={
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    setScope('all');
                    setCategory(ALL_CATEGORIES);
                    setQuery('');
                  }}
                >
                  {t('templates.clearFilters')}
                </button>
              }
            />
          ) : (
            <EmptyState
              icon="layout"
              title={t('templates.empty.title')}
              desc={t('templates.empty.desc')}
              action={
                <button className="btn btn-primary btn-sm" onClick={() => setNewDocument(blankTemplateDocument())}>
                  <Icon name="plus" size={14} /> {t('templates.new')}
                </button>
              }
            />
          )}
        </>
      )}

      {!loading && data && data.length > 0 && (
        <div className="grid grid-auto">
          {data.map((tpl) => (
            <div key={tpl.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <TemplateTile template={tpl} onUse={handleUse} onPreview={setPreview} />
              {!tpl.builtIn && (
                <div className="tile-actions" style={{ padding: 0 }}>
                  <button className="btn btn-sm" style={{ flex: 1 }} onClick={() => setEditing(tpl)}>
                    <Icon name="pencil" size={13} /> {t('common.edit')}
                  </button>
                  <button
                    className="btn btn-sm btn-danger"
                    onClick={() => handleDelete(tpl)}
                    disabled={deletingId === tpl.id}
                    title={t('templates.deleteTileTitle')}
                  >
                    <Icon name="trash" size={13} /> {t('common.delete')}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {newDocument && (
        <SaveAsTemplateDialog
          defaultName={t('templates.scope.custom')}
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
                {t('templates.previewHint')}
              </span>
              {!preview.builtIn && (
                <>
                  <button className="btn" onClick={() => setEditing(preview)} disabled={deletingId === preview.id}>
                    <Icon name="pencil" size={14} /> {t('common.editInfo')}
                  </button>
                  <button className="btn btn-danger" onClick={() => handleDelete(preview)} disabled={deletingId === preview.id}>
                    <Icon name="trash" size={14} /> {t('common.delete')}
                  </button>
                </>
              )}
              <button className="btn" onClick={() => setPreview(null)}>
                {t('common.close')}
              </button>
              <button className="btn btn-primary" onClick={() => handleUse(preview)} disabled={usingId === preview.id}>
                {usingId === preview.id ? t('common.creating') : t('templates.use')}
              </button>
            </>
          }
        >
          <div className="chip-row" style={{ justifyContent: 'center', marginBottom: 12 }}>
            <span className="chip active">{preview.category}</span>
            <span className="chip">
              {preview.width}×{preview.height} {preview.unit}
            </span>
            <span className="chip">{countNodes(preview.document)} {t('templates.elements')}</span>
            <span className="chip">{preview.builtIn ? t('templates.scope.builtin') : t('templates.scope.custom')}</span>
          </div>
          <div
            className="thumb thumb-paper"
            style={{ aspectRatio: `${preview.width} / ${preview.height}`, maxHeight: '58vh', margin: '0 auto', width: 'auto' }}
          >
            <DocumentPreview doc={preview.document} />
          </div>
          {preview.tags.length > 0 && (
            <div className="chip-row" style={{ marginTop: 14, justifyContent: 'center' }}>
              {preview.tags.map((tag) => (
                <span key={tag} className="chip">
                  #{tag}
                </span>
              ))}
            </div>
          )}
          {!preview.builtIn && preview.sourceDesignId && (
            <div className="hint" style={{ marginTop: 10, textAlign: 'center' }}>
              {t('templates.sourceDesign').replace('{id}', preview.sourceDesignId)}
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
