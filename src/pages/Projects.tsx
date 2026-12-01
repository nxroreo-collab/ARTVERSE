import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Project, ProjectStatus } from '../shared/api-types.ts';
import { PROJECT_STATUS_LABELS } from '../shared/api-types.ts';
import { listProjects } from '../api.ts';
import { ProjectCard } from '../components/cards.tsx';
import { ProjectDialog } from '../components/ProjectDialog.tsx';
import { EmptyState, Icon, Loading, SearchBox, Seg, useAsync, useDebounced, useToast } from '../components/ui.tsx';

const STATUS_FILTERS: { value: string; label: string }[] = [
  { value: 'all', label: '全部' },
  ...(Object.keys(PROJECT_STATUS_LABELS) as ProjectStatus[])
    .filter((s) => s !== 'archived')
    .map((s) => ({ value: s, label: PROJECT_STATUS_LABELS[s] })),
  { value: 'archived', label: '已归档' },
];

export function Projects() {
  const navigate = useNavigate();
  const toast = useToast();
  const [status, setStatus] = useState('all');
  const [query, setQuery] = useState('');
  const q = useDebounced(query);
  const [createOpen, setCreateOpen] = useState(false);

  const { data, loading, error } = useAsync(
    () => listProjects({ status: status === 'all' ? undefined : status, q }),
    [status, q],
  );

  const grouped = useMemo(() => data ?? [], [data]);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">项目管理</h1>
          <p className="page-desc">
            按客户或门店归拢设计稿。项目串起「客户 → 设计稿 → 版本 → 交付」这条线，进项目就能直接开编辑器。
          </p>
        </div>
        <div className="page-head-actions">
          <button className="btn btn-primary" onClick={() => setCreateOpen(true)}>
            <Icon name="plus" size={15} /> 新建项目
          </button>
        </div>
      </div>

      <div className="toolbar">
        <Seg value={status} options={STATUS_FILTERS} onChange={setStatus} />
        <div className="spacer" />
        <SearchBox value={query} onChange={setQuery} placeholder="搜项目名或客户…" />
      </div>

      {loading && <Loading />}
      {error && <EmptyState icon="x" title="项目加载失败" desc={error} />}

      {!loading && !error && grouped.length === 0 && (
        <EmptyState
          icon="folder"
          title={query || status !== 'all' ? '没有匹配的项目' : '还没有项目'}
          desc={
            query || status !== 'all'
              ? '换个状态或关键词试试。'
              : '建一个项目，把客户的设计稿、模板与素材归到一处。'
          }
          action={
            <button className="btn btn-primary btn-sm" onClick={() => setCreateOpen(true)}>
              新建项目
            </button>
          }
        />
      )}

      {!loading && grouped.length > 0 && (
        <div className="grid grid-3">
          {grouped.map((p) => (
            <ProjectCard key={p.id} project={p} />
          ))}
        </div>
      )}

      {createOpen && (
        <ProjectDialog
          onClose={() => setCreateOpen(false)}
          onSaved={(p: Project) => {
            toast('项目已创建', 'ok');
            navigate(`/projects/${p.id}`);
          }}
        />
      )}

      {!loading && grouped.length > 0 && (
        <div className="hint" style={{ marginTop: 18 }}>
          共 {grouped.length} 个项目。归档的项目不在默认列表里显示。
        </div>
      )}
    </div>
  );
}
