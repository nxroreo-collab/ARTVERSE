import { useMemo, useState } from 'react';
import { Icon, Modal } from '../components/ui.tsx';
import type { DesignDocument, Page, SceneNode } from '../shared/design-schema.ts';

export interface SearchTarget {
  pageIndex: number;
  object: Page | SceneNode;
  selection: string[];
  label: string;
  context: string;
  searchable: string;
}

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().trim();

export function searchIndex(doc: DesignDocument): SearchTarget[] {
  const entries: SearchTarget[] = [];
  doc.pages.forEach((page, pageIndex) => {
    entries.push({ pageIndex, object: page, selection: [], label: page.name, context: '画板', searchable: normalize(page.name) });
    function visit(node: SceneNode, root: SceneNode, trail: string, locked: boolean) {
      if (node.visible === false) return;
      const label = (node.type === 'text' && node.text.trim()) || node.name || node.type;
      const context = [trail, node.name !== label ? node.name : '', locked ? '已锁定' : ''].filter(Boolean).join(' / ');
      entries.push({ pageIndex, object: node, selection: locked ? [] : [root.id], label, context, searchable: normalize([label, node.name, trail].join(' ')) });
      if ('children' in node) {
        for (const child of node.children) visit(child, root, trail + ' / ' + (node.name || '编组'), locked || !!child.locked);
      }
    }
    for (const node of page.nodes) visit(node, node, page.name, !!node.locked);
  });
  return entries;
}

export function DesignSearch({ entries, onLocate, onClose }: {entries: SearchTarget[]; onLocate: (target: SearchTarget) => void; onClose: () => void}) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(40);
  const matches = useMemo(() => {
    const terms = normalize(query).split(/\s+/).filter(Boolean);
    return entries.filter(hit => terms.length ? terms.every(term => hit.searchable.includes(term)) : 'nodes' in hit.object);
  }, [entries, query]);
  return <Modal title="查找设计内容" onClose={onClose}>
    <input className="input design-search-input" aria-label="搜索关键词" autoFocus placeholder="搜索画板、图层或文字" value={query}
      onChange={e => {setQuery(e.target.value);setLimit(40);}}
      onKeyDown={e => {
        if(e.nativeEvent.isComposing) return;
        if(e.key==='Enter' && matches[0]) {e.preventDefault();onLocate(matches[0]);}
        if(e.key==='ArrowDown') {e.preventDefault();document.querySelector<HTMLButtonElement>('.design-search-hit')?.focus();}
      }}/>
    <p className="hint" role="status">{matches.length ? (query.trim() ? '匹配结果' : '画板') + ' · ' + matches.length : '没有匹配项，请换一个关键词'}</p>
    <div className="design-search-list" onKeyDown={e=>{
      const button=e.target as HTMLButtonElement;
      if(e.key==='ArrowDown' || e.key==='ArrowUp'){
        e.preventDefault();
        const next=e.key==='ArrowDown'?button.nextElementSibling:button.previousElementSibling;
        if(next instanceof HTMLButtonElement) next.focus();
        else if(e.key==='ArrowUp') document.querySelector<HTMLInputElement>('.design-search-input')?.focus();
      }
    }}>
      {matches.slice(0,limit).map(hit=><button className="design-search-hit" key={hit.pageIndex+':'+('nodes' in hit.object?'page':'node')+hit.object.id} onClick={()=>onLocate(hit)}>
        <Icon name={'nodes' in hit.object?'layout':hit.object.type==='text'?'text':'layers'} size={16}/>
        <span><strong>{hit.label}</strong><small>{hit.context}</small></span></button>)}
      {matches.length>limit && <button className="btn" onClick={()=>setLimit(limit+40)}>显示更多</button>}
    </div>
  </Modal>;
}
