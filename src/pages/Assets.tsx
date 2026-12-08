import { useMemo, useRef, useState } from 'react';
import { ASSET_CATEGORIES, ASSET_LICENSES } from '../shared/api-types.ts';
import type { Asset } from '../shared/api-types.ts';
import { ApiError, clearAllAssets, deleteAsset, findSimilarAssets, listAssetCategories, listAssets, setAssetFavorite, updateAsset } from '../api.ts';
import { UploadDialog } from '../components/UploadDialog.tsx';
import { CustomSelect, EmptyState, Field, formatBytes, formatDate, Icon, Loading, Modal, SearchBox, Seg, useAsync, useDebounced, useDialog, useToast } from '../components/ui.tsx';
import { t } from '../lib/i18n.ts';

type Scope = 'all' | 'favorite' | 'recent';

/** 「全部分类」在本地状态里的哨兵值（不参与展示，也不发给接口） */
const ALL_CATEGORIES = '__all__';

/** /assets/similar 在 Asset 之外多带一个相似度 score（0~1），共享类型里没有，这里本地声明 */
type SimilarAsset = Asset & { score?: number };

/** 授权徽章的语义色：自有=蓝、平台=金、CC0=绿、商用已购=紫、仅内部=红（深浅色自适应） */
const LICENSE_ACCENTS = ['#3b82f6', '#f59e0b', '#10b981', '#a855f7', '#ef4444'];

function licenseAccent(license: string): string {
  const index = (ASSET_LICENSES as readonly string[]).indexOf(license);
  return index >= 0 ? LICENSE_ACCENTS[index] : '#64748b';
}

function LicenseBadge({ license }: { license: string }) {
  const accent = licenseAccent(license);
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        height: 20,
        padding: '0 7px',
        borderRadius: 999,
        fontSize: 11,
        fontWeight: 600,
        background: `color-mix(in srgb, ${accent} 16%, transparent)`,
        color: accent,
        border: `1px solid color-mix(in srgb, ${accent} 28%, transparent)`,
      }}
    >
      {license || t('assets.licenseUnlabeled')}
    </span>
  );
}

function FavoriteButton({ favorite, onToggle }: { favorite: boolean; onToggle: () => void }) {
  const label = favorite ? t('assets.unfavorite') : t('assets.favorite');
  return (
    <button
      type="button"
      onClick={onToggle}
      title={label}
      aria-label={label}
      style={{
        position: 'absolute',
        top: 8,
        right: 8,
        width: 28,
        height: 28,
        padding: 0,
        display: 'grid',
        placeItems: 'center',
        cursor: 'pointer',
        border: '1px solid var(--line)',
        borderRadius: 999,
        background: 'color-mix(in srgb, var(--c-surface) 88%, transparent)',
        color: favorite ? '#F59E0B' : 'var(--c-muted)',
      }}
    >
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill={favorite ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z" />
      </svg>
    </button>
  );
}

export function Assets() {
  const toast = useToast();
  const dialog = useDialog();
  const [category, setCategory] = useState(ALL_CATEGORIES);
  const [scope, setScope] = useState<Scope>('all');
  const [query, setQuery] = useState('');
  const q = useDebounced(query);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [editing, setEditing] = useState<Asset | null>(null);
  const [similarSource, setSimilarSource] = useState<Asset | null>(null);
  const [similarItems, setSimilarItems] = useState<SimilarAsset[] | null>(null);
  const [similarLoading, setSimilarLoading] = useState(false);
  const similarReqIdRef = useRef(0);

  const { data: categories, reload: reloadCategories } = useAsync(() => listAssetCategories(), []);
  const { data, loading, error, reload } = useAsync(
    () =>
      listAssets({
        category: category === ALL_CATEGORIES ? undefined : category,
        q,
        favorite: scope === 'favorite' ? true : undefined,
        recent: scope === 'recent' ? true : undefined,
      }),
    [category, q, scope],
  );

  const segOptions = useMemo(
    () => [{ value: ALL_CATEGORIES, label: t('filter.all') }, ...(categories ?? []).map((c) => ({ value: c.name, label: `${c.name} ${c.count || ''}`.trim() }))],
    [categories],
  );

  const scopeOptions: { value: Scope; label: string }[] = [
    { value: 'all', label: t('filter.all') },
    { value: 'favorite', label: t('assets.scope.favorite') },
    { value: 'recent', label: t('assets.scope.recent') },
  ];

  function refresh() {
    reload();
    reloadCategories();
  }

  async function handleDelete(asset: Asset) {
    if (!(await dialog.confirm({ title: t('assets.delete.title'), message: t('assets.delete.message').replace('{name}', asset.name), confirmText: t('common.confirmDelete'), danger: true }))) return;
    try {
      await deleteAsset(asset.id);
      toast(t('common.deleted'), 'ok');
      refresh();
    } catch (e) {
      const msg = e instanceof Error ? e.message : t('common.deleteFailed');
      if (msg.includes('引用')) {
        const forceOk = await dialog.confirm({
          title: t('assets.referenced.title'),
          message: t('assets.referenced.body').replace('{msg}', msg),
          confirmText: t('assets.forceDelete'),
          danger: true,
        });
        if (!forceOk) return;
        try {
          await deleteAsset(asset.id, { force: true });
          toast(t('assets.forceDeleted'), 'ok');
          refresh();
          return;
        } catch (err) {
          toast(err instanceof Error ? err.message : t('assets.forceDeleteFailed'), 'error');
          return;
        }
      }
      toast(msg, 'error');
    }
  }

  async function toggleFavorite(asset: Asset) {
    try {
      await setAssetFavorite(asset.id, !asset.favorite);
      reload();
      toast(asset.favorite ? t('assets.unfavorited') : t('assets.favorited'), 'ok');
    } catch (e) {
      toast(e instanceof Error ? e.message : t('common.actionFailed'), 'error');
    }
  }

  /** 以图搜图：拿当前素材的颜色签名找最像的 12 个；弹窗里点结果可继续以结果再搜 */
  async function openSimilar(asset: Asset) {
    const reqId = ++similarReqIdRef.current;
    setSimilarSource(asset);
    setSimilarItems(null);
    setSimilarLoading(true);
    try {
      const items = (await findSimilarAssets(asset.id)) as SimilarAsset[];
      if (reqId !== similarReqIdRef.current) return;
      setSimilarItems(items);
    } catch (e) {
      if (reqId !== similarReqIdRef.current) return;
      setSimilarSource(null);
      toast(e instanceof Error ? e.message : t('assets.similarFailed'), 'error');
    } finally {
      if (reqId === similarReqIdRef.current) setSimilarLoading(false);
    }
  }

  function closeSimilar() {
    similarReqIdRef.current += 1;
    setSimilarSource(null);
    setSimilarItems(null);
    setSimilarLoading(false);
  }

  const emptyTitle =
    scope === 'favorite' ? t('assets.emptyFavorite.title') : scope === 'recent' ? t('assets.emptyRecent.title') : query || category !== ALL_CATEGORIES ? t('assets.emptyFiltered.title') : t('assets.empty.title');
  const emptyDesc =
    scope === 'favorite'
      ? t('assets.emptyFavorite.desc')
      : scope === 'recent'
        ? t('assets.emptyRecent.desc')
        : query || category !== ALL_CATEGORIES
          ? t('assets.emptyFiltered.desc')
          : t('assets.empty.desc');

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('nav.assets')}</h1>
          <p className="page-desc">{t('assets.desc')}</p>
        </div>
        <div className="page-head-actions" style={{ display: 'flex', gap: 8 }}>
          {data && data.length > 0 && (
            <button
              className="btn btn-danger"
              onClick={async () => {
                if (
                  !(await dialog.confirm({
                    title: t('assets.clearAll'),
                    message: t('assets.clearAllConfirm.body'),
                    confirmText: t('assets.clearAllConfirm.ok'),
                    danger: true,
                  }))
                )
                  return;
                try {
                  const res = await clearAllAssets();
                  toast(t('assets.cleared').replace('{count}', String(res.deleted)), 'ok');
                  refresh();
                } catch (e) {
                  const msg = e instanceof Error ? e.message : t('assets.clearFailed');
                  if (e instanceof ApiError && e.status === 409) {
                    const forceOk = await dialog.confirm({
                      title: t('assets.partialReferenced.title'),
                      message: t('assets.partialReferenced.body').replace('{msg}', msg),
                      confirmText: t('assets.forceClear'),
                      danger: true,
                    });
                    if (!forceOk) return;
                    try {
                      const res = await clearAllAssets({ force: true });
                      toast(t('assets.forceCleared').replace('{count}', String(res.deleted)), 'ok');
                      refresh();
                      return;
                    } catch (err) {
                      toast(err instanceof Error ? err.message : t('assets.forceClearFailed'), 'error');
                      return;
                    }
                  }
                  toast(msg, 'error');
                }
              }}
            >
              <Icon name="trash" size={15} /> {t('assets.clearAll')}
            </button>
          )}
          <button className="btn btn-primary" onClick={() => setUploadOpen(true)}>
            <Icon name="upload" size={15} /> {t('assets.upload')}
          </button>
        </div>
      </div>

      <div className="toolbar">
        <Seg value={scope} options={scopeOptions} onChange={setScope} />
        <Seg value={category} options={segOptions} onChange={setCategory} />
        <div className="spacer" />
        <SearchBox value={query} onChange={setQuery} placeholder={t('assets.searchPlaceholder')} />
      </div>

      {loading && <Loading />}
      {error && <EmptyState icon="x" title={t('assets.loadFailed')} desc={error} />}
      {!loading && !error && data && data.length === 0 && (
        <EmptyState
          icon="image"
          title={emptyTitle}
          desc={emptyDesc}
          action={
            <button className="btn btn-primary btn-sm" onClick={() => setUploadOpen(true)}>
              {t('assets.upload')}
            </button>
          }
        />
      )}

      {!loading && data && data.length > 0 && (
        <div className="grid grid-auto">
          {data.map((a) => (
            <div key={a.id} className="tile">
              <div className="thumb asset-thumb-surface" style={{ aspectRatio: '1 / 1' }}>
                <img src={a.url} alt={a.name} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
                <FavoriteButton favorite={a.favorite} onToggle={() => void toggleFavorite(a)} />
              </div>
              <div className="tile-body">
                <div className="tile-title" title={a.name}>
                  {a.name}
                </div>
                <div className="tile-meta">
                  <span className="chip" style={{ height: 20, fontSize: 11 }}>{a.category}</span>
                  <LicenseBadge license={a.license} />
                  <span>{formatBytes(a.size)}</span>
                  <span>·</span>
                  <span>{formatDate(a.createdAt)}</span>
                </div>
                {a.usedAt && (
                  <div className="tile-meta" style={{ fontSize: 11 }}>
                    <span>{t('assets.recentUsed')} {formatDate(a.usedAt)}</span>
                  </div>
                )}
                {a.tags.length > 0 && (
                  <div className="tile-meta" style={{ gap: 4 }}>
                    {a.tags.slice(0, 4).map((tag) => (
                      <span key={tag} style={{ fontSize: 11, color: 'var(--muted-2)' }}>#{tag}</span>
                    ))}
                  </div>
                )}
              </div>
              <div className="tile-actions">
                <button className="btn btn-sm" style={{ flex: 1 }} onClick={() => setEditing(a)}>
                  {t('common.editInfo')}
                </button>
                <button className="btn btn-sm" title={t('assets.findSimilar')} aria-label={t('assets.findSimilar')} onClick={() => void openSimilar(a)}>
                  <Icon name="search" size={13} />
                </button>
                <button className="btn btn-sm btn-danger" onClick={() => void handleDelete(a)}>
                  <Icon name="trash" size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {uploadOpen && (
        <UploadDialog
          onClose={() => setUploadOpen(false)}
          onUploaded={() => {
            toast(t('assets.uploaded'), 'ok');
            refresh();
          }}
        />
      )}

      {editing && (
        <EditAssetDialog
          asset={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            toast(t('common.updated'), 'ok');
            setEditing(null);
            refresh();
          }}
        />
      )}

      {similarSource && (
        <Modal
          title={`${t('assets.findSimilar')} · ${similarSource.name}`}
          wide
          onClose={closeSimilar}
          footer={
            <button className="btn" onClick={closeSimilar}>
              {t('common.close')}
            </button>
          }
        >
          {similarLoading && <Loading text={t('assets.comparingColors')} />}
          {!similarLoading && similarItems && similarItems.length === 0 && (
            <EmptyState
              icon="search"
              title={t('assets.similarEmpty.title')}
              desc={t('assets.similarEmpty.desc')}
            />
          )}
          {!similarLoading && similarItems && similarItems.length > 0 && (
            <>
              <div className="hint" style={{ marginBottom: 12 }}>
                {t('assets.similarHint').replace('{count}', String(similarItems.length))}
              </div>
              <div className="grid grid-auto">
                {similarItems.map((item) => {
                  const pct = Math.round((item.score ?? 0) * 100);
                  const color = pct >= 80 ? 'var(--c-ok)' : pct >= 50 ? 'var(--c-warn)' : 'var(--c-danger)';
                  return (
                    <div
                      key={item.id}
                      className="tile"
                      style={{ cursor: 'pointer' }}
                      title={t('assets.similarCardTitle')}
                      onClick={() => void openSimilar(item)}
                    >
                      <div className="thumb asset-thumb-surface" style={{ aspectRatio: '1 / 1' }}>
                        <img src={item.url} alt={item.name} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
                      </div>
                      <div className="tile-body">
                        <div className="tile-title" title={item.name}>
                          {item.name}
                        </div>
                        <div className="tile-meta">
                          <span style={{ fontWeight: 700, color }}>{t('assets.similarity')} {pct}%</span>
                          <LicenseBadge license={item.license} />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </Modal>
      )}
    </div>
  );
}

function EditAssetDialog({ asset, onClose, onSaved }: { asset: Asset; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(asset.name);
  const [category, setCategory] = useState(asset.category);
  const [tags, setTags] = useState(asset.tags.join(', '));
  const [license, setLicense] = useState(asset.license || ASSET_LICENSES[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!name.trim()) {
      setError(t('assets.nameRequired'));
      return;
    }
    setBusy(true);
    try {
      await updateAsset(asset.id, {
        name: name.trim(),
        category,
        tags: tags.split(/[,，\s]+/).map((part) => part.trim()).filter(Boolean),
        license,
      });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('common.saveFailed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={t('assets.edit.title')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? t('common.saving') : t('common.save')}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
          <div className="thumb asset-thumb-surface" style={{ width: 84, height: 84, border: '1px solid var(--line)' }}>
            <img src={asset.url} alt={asset.name} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
          </div>
          <div className="hint">
            {asset.mimeType}
            <br />
            {formatBytes(asset.size)}
          </div>
        </div>
        <Field label={t('assets.field.name')}>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <div className="form-grid cols-2">
          <Field label={t('assets.field.category')}>
            <CustomSelect
              ariaLabel={t('assets.field.category')}
              value={category}
              options={[...new Set([...ASSET_CATEGORIES, category])].map((c) => ({ value: c, label: c }))}
              onChange={(v) => setCategory(v)}
            />
          </Field>
          <Field label={t('assets.field.license')}>
            <CustomSelect
              ariaLabel={t('assets.field.license')}
              value={license}
              options={ASSET_LICENSES.map((l) => ({ value: l, label: l }))}
              onChange={(v) => setLicense(v)}
            />
          </Field>
        </div>
        <Field label={t('assets.field.tags')} hint={t('assets.field.tagsHint')}>
          <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} />
        </Field>
        {error && <div style={{ color: 'var(--danger)', fontSize: 12.5 }}>{error}</div>}
      </div>
    </Modal>
  );
}
