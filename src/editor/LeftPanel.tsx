import { useState } from 'react';
import type { Asset } from '../shared/api-types.ts';
import type { EditorStore } from './store.ts';
import { CanvaElementsPanel } from './CanvaElementsPanel.tsx';
import type { CanvaElementDef } from './elements-catalog.ts';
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
  onInsertElement: (el: CanvaElementDef) => void;
  onUpload: () => void;
  activeTab?: LeftTab;
  onTabChange?: (tab: LeftTab) => void;
}

export function LeftPanel({
  store,
  pageIndex,
  onPageSelect,
  selectedIds,
  onSelect,
  assets,
  onAssetsReload,
  onInsertAsset,
  onInsertElement,
  onUpload,
  activeTab,
  onTabChange,
}: Props) {
  const [innerTab, setInnerTab] = useState<LeftTab>('layers');
  const tab = activeTab ?? innerTab;
  const setTab = (next: LeftTab) => {
    setInnerTab(next);
    onTabChange?.(next);
  };

  const doc = store.doc;
  const nodes = doc.pages[pageIndex]?.nodes ?? [];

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
      </div>

      <div className="panel-body">
        {tab === 'layers' && <LayersPanel store={store} pageIndex={pageIndex} selectedIds={selectedIds} onSelect={onSelect} />}

        {tab === 'pages' && <PagesPanel store={store} pageIndex={pageIndex} onPageSelect={onPageSelect} />}

        {tab === 'components' && <ComponentsPanel store={store} pageIndex={pageIndex} selectedIds={selectedIds} onSelect={onSelect} />}

        {tab === 'assets' && (
          <CanvaElementsPanel
            assets={assets}
            onAssetsReload={onAssetsReload}
            onInsertAsset={onInsertAsset}
            onInsertElement={onInsertElement}
            onUpload={onUpload}
          />
        )}
      </div>
    </aside>
  );
}
