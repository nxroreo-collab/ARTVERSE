/**
 * Canva 风格左侧元素与素材库面板（CanvaElementsPanel）：
 * - 顶部双模式切换：「元素」（Canva 聚合浏览 + 搜索 + 分类查看全部） / 「我的上传」（本地上传图片与收藏管理）
 * - 支持热搜词胶囊、最近使用、点击居中插入与拖拽到画布任意位置投放
 */
import { useMemo, useState } from 'react';
import type { Asset } from '../shared/api-types.ts';
import { deleteAsset, setAssetFavorite } from '../api.ts';
import { Icon, useDialog, useToast } from '../components/ui.tsx';
import {
  CANVA_CATEGORIES,
  CANVA_ELEMENTS,
  CANVA_HOT_TAGS,
  type CanvaCategoryId,
  type CanvaElementDef,
} from './elements-catalog.ts';

const RECENT_KEY = 'artverse.canva.recentElements.v1';

function loadRecentIds(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

export interface CanvaElementsPanelProps {
  assets: Asset[];
  onAssetsReload: () => void;
  onInsertAsset: (asset: Asset) => void;
  onInsertElement: (el: CanvaElementDef) => void;
  onUpload: () => void;
}

export function CanvaElementsPanel({
  assets,
  onAssetsReload,
  onInsertAsset,
  onInsertElement,
  onUpload,
}: CanvaElementsPanelProps) {
  const toast = useToast();
  const dialog = useDialog();

  const [subTab, setSubTab] = useState<'elements' | 'uploads'>('elements');
  const [query, setQuery] = useState('');
  const [activeCat, setActiveCat] = useState<CanvaCategoryId | null>(null);
  const [uploadScope, setUploadScope] = useState<'all' | 'fav'>('all');
  const [recentIds, setRecentIds] = useState<string[]>(() => loadRecentIds());

  const recordRecent = (id: string) => {
    setRecentIds((prev) => {
      const next = [id, ...prev.filter((x) => x !== id)].slice(0, 8);
      try {
        localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const handleClickElement = (el: CanvaElementDef) => {
    recordRecent(el.id);
    onInsertElement(el);
  };

  const recentElements = useMemo(
    () => recentIds.map((id) => CANVA_ELEMENTS.find((e) => e.id === id)).filter((x): x is CanvaElementDef => Boolean(x)),
    [recentIds],
  );

  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    return CANVA_ELEMENTS.filter(
      (e) => e.name.toLowerCase().includes(q) || e.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }, [query]);

  const filteredUploads = useMemo(() => {
    const q = query.trim().toLowerCase();
    return assets.filter((a) => {
      if (uploadScope === 'fav' && !a.favorite) return false;
      if (!q) return true;
      return a.name.toLowerCase().includes(q) || (a.tags ?? []).some((t) => t.toLowerCase().includes(q));
    });
  }, [assets, query, uploadScope]);

  const renderElementCard = (el: CanvaElementDef) => (
    <button
      key={el.id}
      type="button"
      className="canva-el-card"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-artverse-element', el.id);
        e.dataTransfer.effectAllowed = 'copy';
        recordRecent(el.id);
      }}
      onClick={() => handleClickElement(el)}
      title={`${el.name}（单击居中插入，或拖拽到画布任意位置）`}
    >
      <div className="canva-el-thumb">
        <img
          src={`data:image/svg+xml;utf8,${encodeURIComponent(el.previewSvg)}`}
          alt=""
          draggable={false}
          style={{ width: '100%', height: '100%', display: 'block', objectFit: 'contain' }}
        />
      </div>
      <span className="canva-el-name">{el.name}</span>
    </button>
  );

  return (
    <div className="canva-panel">
      {/* 顶部模式切换：元素 / 我的上传 */}
      <div className="canva-mode-tabs" role="tablist" aria-label="素材库视图">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'elements'}
          className={`canva-mode-tab${subTab === 'elements' ? ' active' : ''}`}
          onClick={() => setSubTab('elements')}
        >
          元素库
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'uploads'}
          className={`canva-mode-tab${subTab === 'uploads' ? ' active' : ''}`}
          onClick={() => setSubTab('uploads')}
        >
          我的上传{assets.length > 0 ? ` (${assets.length})` : ''}
        </button>
      </div>

      {/* Canva 风格圆角搜索框 */}
      <div className="canva-search-box">
        <Icon name="search" size={15} />
        <input
          className="canva-search-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={subTab === 'elements' ? '搜索形状、箭头、相框、徽章、表格…' : '搜索我上传的图片或标签…'}
        />
        {query && (
          <button type="button" className="canva-search-clear" title="清空搜索" onClick={() => setQuery('')}>
            <Icon name="x" size={13} />
          </button>
        )}
      </div>

      {subTab === 'elements' ? (
        <div className="canva-body">
          {/* 热搜标签胶囊 */}
          {!activeCat && (
            <div className="canva-tag-strip">
              {CANVA_HOT_TAGS.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className={`canva-tag-pill${query === tag ? ' active' : ''}`}
                  onClick={() => setQuery(query === tag ? '' : tag)}
                >
                  {tag}
                </button>
              ))}
            </div>
          )}

          {/* 搜索结果视图 */}
          {searchResults !== null ? (
            <div className="canva-section">
              <div className="canva-sec-head">
                <strong>搜索「{query}」({searchResults.length})</strong>
                <button type="button" className="canva-see-all" onClick={() => setQuery('')}>
                  返回全部
                </button>
              </div>
              {searchResults.length === 0 ? (
                <div className="canva-empty">没有找到匹配的可编辑元素，换个关键词试试。</div>
              ) : (
                <div className="canva-el-grid">{searchResults.map(renderElementCard)}</div>
              )}
            </div>
          ) : activeCat ? (
            /* 单个分类「查看全部」二级详情页 */
            (() => {
              const meta = CANVA_CATEGORIES.find((c) => c.id === activeCat)!;
              const list = CANVA_ELEMENTS.filter((e) => e.category === activeCat);
              return (
                <div className="canva-section">
                  <div className="canva-sec-head">
                    <button type="button" className="canva-back-btn" onClick={() => setActiveCat(null)}>
                      <Icon name="chevron-left" size={15} /> {meta.label}
                    </button>
                    <span className="canva-sec-count">{list.length} 个</span>
                  </div>
                  <div className="canva-sec-sub">{meta.subtitle}</div>
                  <div className="canva-el-grid">{list.map(renderElementCard)}</div>
                </div>
              );
            })()
          ) : (
            /* Canva 经典聚合瀑布流首页 */
            <>
              {recentElements.length > 0 && (
                <div className="canva-section">
                  <div className="canva-sec-head">
                    <strong>最近使用</strong>
                  </div>
                  <div className="canva-el-row">{recentElements.slice(0, 6).map(renderElementCard)}</div>
                </div>
              )}

              {CANVA_CATEGORIES.map((cat) => {
                const items = CANVA_ELEMENTS.filter((e) => e.category === cat.id);
                return (
                  <div key={cat.id} className="canva-section">
                    <div className="canva-sec-head">
                      <strong>{cat.label}</strong>
                      <button type="button" className="canva-see-all" onClick={() => setActiveCat(cat.id)}>
                        查看全部
                      </button>
                    </div>
                    <div className="canva-el-row">{items.slice(0, 6).map(renderElementCard)}</div>
                  </div>
                );
              })}
            </>
          )}
        </div>
      ) : (
        /* 我的上传标签页（本地 SQLite 干净素材库） */
        <div className="canva-body">
          <button type="button" className="btn btn-primary canva-upload-cta" onClick={onUpload}>
            <Icon name="upload" size={16} /> 上传本地素材（图片 / SVG）
          </button>

          <div className="canva-upload-filters">
            <button type="button" className={`chip${uploadScope === 'all' ? ' active' : ''}`} onClick={() => setUploadScope('all')}>
              全部 ({assets.length})
            </button>
            <button type="button" className={`chip${uploadScope === 'fav' ? ' active' : ''}`} onClick={() => setUploadScope('fav')}>
              收藏 ({assets.filter((a) => a.favorite).length})
            </button>
          </div>

          {filteredUploads.length === 0 ? (
            <div className="canva-empty">
              {assets.length === 0
                ? '你的素材库目前是空的。点击上方「上传本地素材」或直接把图片拖进画布即可使用。'
                : '没有匹配的已上传素材。'}
            </div>
          ) : (
            <div className="asset-grid">
              {filteredUploads.map((a) => (
                <div
                  key={a.id}
                  className="asset-cell"
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/x-artverse-asset', a.id);
                    e.dataTransfer.effectAllowed = 'copy';
                  }}
                  title={`${a.name}（单击居中插入，或拖拽到画布）`}
                >
                  <img src={a.url} alt={a.name} onClick={() => onInsertAsset(a)} style={{ cursor: 'pointer' }} draggable={false} />
                  <button
                    type="button"
                    className="asset-fav"
                    title={a.favorite ? '取消收藏' : '收藏'}
                    onClick={(e) => {
                      e.stopPropagation();
                      void setAssetFavorite(a.id, !a.favorite).then(onAssetsReload);
                    }}
                  >
                    {a.favorite ? '★' : '☆'}
                  </button>
                  <button
                    type="button"
                    className="asset-del-mini"
                    title="删除该素材"
                    onClick={async (e) => {
                      e.stopPropagation();
                      if (!(await dialog.confirm({ title: '删除素材', message: `确定删除「${a.name}」吗？`, confirmText: '删除', danger: true }))) return;
                      try {
                        await deleteAsset(a.id, { force: true });
                        toast('已删除素材', 'ok');
                        onAssetsReload();
                      } catch (err) {
                        toast(err instanceof Error ? err.message : '删除失败', 'error');
                      }
                    }}
                  >
                    <Icon name="x" size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
