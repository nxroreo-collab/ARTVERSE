import { useMemo, useState } from 'react';
import type { Asset } from '../shared/api-types.ts';
import { setAssetFavorite } from '../api.ts';
import { Icon } from '../components/ui.tsx';
import type { EditorStore } from './store.ts';
import { LayersPanel } from './inspector/LayersPanel.tsx';
import { ComponentsPanel, PagesPanel } from './inspector/panels.tsx';

export type LeftTab = 'layers' | 'pages' | 'components' | 'assets';

interface Props {
  store: EditorStore;
  pageIndex: number;
  onPageSelect: (i: number) => void;
  selectedIds: string[];
  onSelect: (ids: string[]) => void;
  assets: Asset[];
  onAssetsReload: () => void;
  onInsertAsset: (a: Asset) => void;
  onSearch: () => void;
  onUpload: () => void;
  onImport?: () => void;
  onInsertShape: (kind: 'rect' | 'ellipse' | 'polygon' | 'star' | 'line' | 'text') => void;
  onInsertTable?: () => void;
  onInsertQrCode?: () => void;
  activeTab?: LeftTab;
  onTabChange?: (tab: LeftTab) => void;
}

const ASSET_FILTERS = ['全部', '收藏', '图标', '装饰', '图片'] as const;

export function LeftPanel({
  store,
  pageIndex,
  onPageSelect,
  selectedIds,
  onSelect,
  assets,
  onAssetsReload,
  onInsertAsset,
  onSearch,
  onUpload,
  onImport,
  onInsertShape,
  onInsertTable,
  onInsertQrCode,
  activeTab,
  onTabChange,
}: Props) {
  const [innerTab, setInnerTab] = useState<LeftTab>('layers');
  const tab = activeTab ?? innerTab;
  const setTab = (next: LeftTab) => {
    setInnerTab(next);
    onTabChange?.(next);
  };
  const [assetQuery, setAssetQuery] = useState('');
  const [assetFilter, setAssetFilter] = useState<(typeof ASSET_FILTERS)[number]>('全部');

  const doc = store.doc;
  const nodes = doc.pages[pageIndex]?.nodes ?? [];

  const filteredAssets = useMemo(() => {
    const q = assetQuery.trim().toLowerCase();
    return assets.filter((a) => {
      if (assetFilter === '收藏' && !a.favorite) return false;
      if (assetFilter !== '全部' && assetFilter !== '收藏' && a.category !== assetFilter) return false;
      if (!q) return true;
      const inName = a.name.toLowerCase().includes(q);
      const inTags = (a.tags ?? []).some((t) => t.toLowerCase().includes(q));
      return inName || inTags;
    });
  }, [assets, assetQuery, assetFilter]);

  return (
    <aside className="left-panel" aria-label="资源与结构面板">
      <div className="panel-tabs">
        {([
          ['layers', '图层'],
          ['pages', '画板'],
          ['components', '组件'],
          ['assets', '素材'],
        ] as [LeftTab, string][]).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={`panel-tab ${tab === k ? 'active' : ''}`}
            onClick={() => setTab(k)}
          >
            {label}
            {k === 'layers' && nodes.length > 0 ? <span className="tab-count">{nodes.length}</span> : null}
            {k === 'pages' && doc.pages.length > 1 ? <span className="tab-count">{doc.pages.length}</span> : null}
          </button>
        ))}
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-sm"
          style={{ marginLeft: 'auto', width: 30, height: 30 }}
          title="跨画板查找设计内容"
          onClick={onSearch}
        >
          <Icon name="search" size={15} />
        </button>
      </div>

      <div className="panel-body">
        {tab === 'layers' && <LayersPanel store={store} pageIndex={pageIndex} selectedIds={selectedIds} onSelect={onSelect} />}

        {tab === 'pages' && <PagesPanel store={store} pageIndex={pageIndex} onPageSelect={onPageSelect} />}

        {tab === 'components' && <ComponentsPanel store={store} pageIndex={pageIndex} selectedIds={selectedIds} onSelect={onSelect} />}

        {tab === 'assets' && (
          <div className="assets-pane">
            <div className="assets-shape-strip">
              <div className="assets-section-label">基础图形与常用元件</div>
              <div className="shape-quick-grid">
                {([
                  ['rect', '矩形'],
                  ['ellipse', '椭圆'],
                  ['polygon', '多边形'],
                  ['star', '星形'],
                  ['line', '直线'],
                  ['text', '文字'],
                ] as const).map(([k, label]) => (
                  <button key={k} type="button" className="btn btn-sm" onClick={() => onInsertShape(k)}>
                    {label}
                  </button>
                ))}
                {onInsertTable && (
                  <button type="button" className="btn btn-sm" onClick={onInsertTable}>
                    表格
                  </button>
                )}
                {onInsertQrCode && (
                  <button type="button" className="btn btn-sm" onClick={onInsertQrCode}>
                    二维码
                  </button>
                )}
                {onImport && (
                  <button type="button" className="btn btn-sm" onClick={onImport} title="导入图片 / SVG / CAD / 源文件">
                    导入…
                  </button>
                )}
              </div>
            </div>

            <div className="assets-search-bar">
              <div className="assets-search-wrap">
                <Icon name="search" size={14} />
                <input
                  className="input assets-search-input"
                  placeholder="搜索素材名称或标签…"
                  value={assetQuery}
                  onChange={(e) => setAssetQuery(e.target.value)}
                />
                {assetQuery && (
                  <button
                    type="button"
                    className="assets-clear-btn"
                    title="清空搜索"
                    onClick={() => setAssetQuery('')}
                  >
                    <Icon name="x" size={13} />
                  </button>
                )}
              </div>
              <button type="button" className="btn btn-sm" onClick={onUpload} title="上传本地素材">
                <Icon name="upload" size={14} /> 上传
              </button>
            </div>

            <div className="assets-filter-row">
              {ASSET_FILTERS.map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`chip ${assetFilter === f ? 'active' : ''}`}
                  onClick={() => setAssetFilter(f)}
                >
                  {f}
                </button>
              ))}
            </div>

            {filteredAssets.length === 0 ? (
              <div className="hint" style={{ fontSize: 12, padding: '16px 4px', textAlign: 'center' }}>
                {assets.length === 0 ? '素材库是空的，先上传一张图片。' : '没有匹配的素材。'}
              </div>
            ) : (
              <div className="asset-grid">
                {filteredAssets.map((a) => (
                  <div
                    key={a.id}
                    className="asset-cell"
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/x-artverse-asset', a.id);
                      e.dataTransfer.effectAllowed = 'copy';
                    }}
                    title={`${a.name}${a.license ? ' · ' + a.license : ''}${a.tags?.length ? ' · ' + a.tags.join(' ') : ''}`}
                    style={{ position: 'relative' }}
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
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
