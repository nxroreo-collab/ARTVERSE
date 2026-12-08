import { useMemo, useRef, useState } from 'react';
import { ASSET_CATEGORIES, ASSET_LICENSES } from '../shared/api-types.ts';
import type { Asset } from '../shared/api-types.ts';
import { ApiError, clearAllAssets, deleteAsset, findSimilarAssets, listAssetCategories, listAssets, setAssetFavorite, updateAsset } from '../api.ts';
import { UploadDialog } from '../components/UploadDialog.tsx';
import { CustomSelect, EmptyState, Field, formatBytes, formatDate, Icon, Loading, Modal, SearchBox, Seg, useAsync, useDebounced, useDialog, useToast } from '../components/ui.tsx';

type Scope = 'all' | 'favorite' | 'recent';

/** /assets/similar 在 Asset 之外多带一个相似度 score（0~1），共享类型里没有，这里本地声明 */
type SimilarAsset = Asset & { score?: number };

/** 授权徽章的语义色：自有=蓝、平台=金、CC0=绿、商用已购=紫、仅内部=红（深浅色自适应） */
const LICENSE_COLORS: Record<string, string> = {
  自有: '#3b82f6',
  平台: '#f59e0b',
  CC0: '#10b981',
  商用已购: '#a855f7',
  仅内部: '#ef4444',
};

function LicenseBadge({ license }: { license: string }) {
  const accent = LICENSE_COLORS[license] ?? '#64748b';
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
      {license || '未标注'}
    </span>
  );
}

function FavoriteButton({ favorite, onToggle }: { favorite: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      title={favorite ? '取消收藏' : '收藏'}
      aria-label={favorite ? '取消收藏' : '收藏'}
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
  const [category, setCategory] = useState('全部');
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
        category: category === '全部' ? undefined : category,
        q,
        favorite: scope === 'favorite' ? true : undefined,
        recent: scope === 'recent' ? true : undefined,
      }),
    [category, q, scope],
  );

  const segOptions = useMemo(
    () => [{ value: '全部', label: '全部' }, ...(categories ?? []).map((c) => ({ value: c.name, label: `${c.name} ${c.count || ''}`.trim() }))],
    [categories],
  );

  const scopeOptions: { value: Scope; label: string }[] = [
    { value: 'all', label: '全部' },
    { value: 'favorite', label: '收藏' },
    { value: 'recent', label: '最近使用' },
  ];

  function refresh() {
    reload();
    reloadCategories();
  }

  async function handleDelete(asset: Asset) {
    if (!(await dialog.confirm({ title: '删除素材', message: `删除素材「${asset.name}」？`, confirmText: '确认删除', danger: true }))) return;
    try {
      await deleteAsset(asset.id);
      toast('已删除', 'ok');
      refresh();
    } catch (e) {
      const msg = e instanceof Error ? e.message : '删除失败';
      if (msg.includes('引用')) {
        const forceOk = await dialog.confirm({
          title: '素材仍被引用',
          message: `${msg}\n\n确定仍要强制删除吗？`,
          confirmText: '强制删除',
          danger: true,
        });
        if (!forceOk) return;
        try {
          await deleteAsset(asset.id, { force: true });
          toast('已强制删除素材', 'ok');
          refresh();
          return;
        } catch (err) {
          toast(err instanceof Error ? err.message : '强制删除失败', 'error');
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
      toast(asset.favorite ? '已取消收藏' : '已加入收藏', 'ok');
    } catch (e) {
      toast(e instanceof Error ? e.message : '操作失败', 'error');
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
      toast(e instanceof Error ? e.message : '以图搜图失败', 'error');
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
    scope === 'favorite' ? '还没有收藏的素材' : scope === 'recent' ? '还没有使用记录' : query || category !== '全部' ? '没有匹配的素材' : '素材库还是空的';
  const emptyDesc =
    scope === 'favorite'
      ? '点卡片右上角的星标就能收藏，方便在大量素材里快速找回。'
      : scope === 'recent'
        ? '素材被插入画布后会自动记录使用时间，最近用过的会排在前面。'
        : query || category !== '全部'
          ? '换个分类或关键词试试。'
          : '上传第一张图片，之后就能在编辑器里随时复用。';

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">素材库</h1>
          <p className="page-desc">
            上传的图片、背景、装饰与纹理集中在这里。支持按分类和关键词检索、收藏星标、最近使用排序，也能用颜色签名「以图搜图」，在编辑器右侧「素材」面板里可以直接点选插入画布。
          </p>
        </div>
        <div className="page-head-actions" style={{ display: 'flex', gap: 8 }}>
          {data && data.length > 0 && (
            <button
              className="btn btn-danger"
              onClick={async () => {
                if (
                  !(await dialog.confirm({
                    title: '清空素材库',
                    message: '确定清空当前所有已上传的素材文件吗？此操作不可恢复。',
                    confirmText: '确认清空',
                    danger: true,
                  }))
                )
                  return;
                try {
                  const res = await clearAllAssets();
                  toast(`已清空 ${res.deleted} 条素材`, 'ok');
                  refresh();
                } catch (e) {
                  const msg = e instanceof Error ? e.message : '清空失败';
                  if (e instanceof ApiError && e.status === 409) {
                    const forceOk = await dialog.confirm({
                      title: '部分素材仍被引用',
                      message: `${msg}\n\n确定仍要强制清空所有素材吗？`,
                      confirmText: '强制清空',
                      danger: true,
                    });
                    if (!forceOk) return;
                    try {
                      const res = await clearAllAssets({ force: true });
                      toast(`已强制清空 ${res.deleted} 条素材`, 'ok');
                      refresh();
                      return;
                    } catch (err) {
                      toast(err instanceof Error ? err.message : '强制清空失败', 'error');
                      return;
                    }
                  }
                  toast(msg, 'error');
                }
              }}
            >
              <Icon name="trash" size={15} /> 清空素材库
            </button>
          )}
          <button className="btn btn-primary" onClick={() => setUploadOpen(true)}>
            <Icon name="upload" size={15} /> 上传素材
          </button>
        </div>
      </div>

      <div className="toolbar">
        <Seg value={scope} options={scopeOptions} onChange={setScope} />
        <Seg value={category} options={segOptions} onChange={setCategory} />
        <div className="spacer" />
        <SearchBox value={query} onChange={setQuery} placeholder="搜名称或标签…" />
      </div>

      {loading && <Loading />}
      {error && <EmptyState icon="x" title="素材加载失败" desc={error} />}
      {!loading && !error && data && data.length === 0 && (
        <EmptyState
          icon="image"
          title={emptyTitle}
          desc={emptyDesc}
          action={
            <button className="btn btn-primary btn-sm" onClick={() => setUploadOpen(true)}>
              上传素材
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
                    <span>最近使用 {formatDate(a.usedAt)}</span>
                  </div>
                )}
                {a.tags.length > 0 && (
                  <div className="tile-meta" style={{ gap: 4 }}>
                    {a.tags.slice(0, 4).map((t) => (
                      <span key={t} style={{ fontSize: 11, color: 'var(--muted-2)' }}>#{t}</span>
                    ))}
                  </div>
                )}
              </div>
              <div className="tile-actions">
                <button className="btn btn-sm" style={{ flex: 1 }} onClick={() => setEditing(a)}>
                  编辑信息
                </button>
                <button className="btn btn-sm" title="以图搜图" aria-label="以图搜图" onClick={() => void openSimilar(a)}>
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
            toast('素材已上传', 'ok');
            refresh();
          }}
        />
      )}

      {editing && (
        <EditAssetDialog
          asset={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            toast('已更新', 'ok');
            setEditing(null);
            refresh();
          }}
        />
      )}

      {similarSource && (
        <Modal
          title={`以图搜图 · ${similarSource.name}`}
          wide
          onClose={closeSimilar}
          footer={
            <button className="btn" onClick={closeSimilar}>
              关闭
            </button>
          }
        >
          {similarLoading && <Loading text="正在比对颜色签名…" />}
          {!similarLoading && similarItems && similarItems.length === 0 && (
            <EmptyState
              icon="search"
              title="没有找到相近素材"
              desc="其它素材需要在上传时成功计算颜色签名（前端 Canvas 取色），才会参与比对。"
            />
          )}
          {!similarLoading && similarItems && similarItems.length > 0 && (
            <>
              <div className="hint" style={{ marginBottom: 12 }}>
                按「3 段主色 RGB 距离 + 宽高比」综合相似度排序，共 {similarItems.length} 个；点卡片可继续以这张图搜相似。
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
                      title="以这张图继续搜相似"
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
                          <span style={{ fontWeight: 700, color }}>相似度 {pct}%</span>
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
  const [license, setLicense] = useState(asset.license || '自有');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!name.trim()) {
      setError('名称不能为空');
      return;
    }
    setBusy(true);
    try {
      await updateAsset(asset.id, {
        name: name.trim(),
        category,
        tags: tags.split(/[,，\s]+/).map((t) => t.trim()).filter(Boolean),
        license,
      });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="编辑素材信息"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? '保存中…' : '保存'}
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
        <Field label="名称">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <div className="form-grid cols-2">
          <Field label="分类">
            <CustomSelect
              ariaLabel="分类"
              value={category}
              options={[...new Set([...ASSET_CATEGORIES, category])].map((c) => ({ value: c, label: c }))}
              onChange={(v) => setCategory(v)}
            />
          </Field>
          <Field label="授权">
            <CustomSelect
              ariaLabel="授权"
              value={license}
              options={ASSET_LICENSES.map((l) => ({ value: l, label: l }))}
              onChange={(v) => setLicense(v)}
            />
          </Field>
        </div>
        <Field label="标签" hint="逗号或空格分隔">
          <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} />
        </Field>
        {error && <div style={{ color: 'var(--danger)', fontSize: 12.5 }}>{error}</div>}
      </div>
    </Modal>
  );
}
