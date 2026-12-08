import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Project } from '../shared/api-types.ts';
import { PROJECT_STATUSES } from '../shared/api-types.ts';
import { listProjects } from '../api.ts';
import { ProjectCard } from '../components/cards.tsx';
import { ProjectDialog } from '../components/ProjectDialog.tsx';
import { EmptyState, Icon, Loading, SearchBox, Seg, useAsync, useDebounced, useToast } from '../components/ui.tsx';
import { t } from '../lib/i18n.ts';

const STATUS_FILTERS: { value: string; labelKey: string }[] = [
  { value: 'all', labelKey: 'filter.all' },
  ...PROJECT_STATUSES.filter((s) => s !== 'archived').map((s) => ({ value: s, labelKey: `status.${s}` })),
  { value: 'archived', labelKey: 'status.archived' },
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
  const filtered = Boolean(query) || status !== 'all';

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('nav.projects')}</h1>
          <p className="page-desc">{t('projects.desc')}</p>
        </div>
        <div className="page-head-actions">
          <button className="btn btn-primary" onClick={() => setCreateOpen(true)}>
            <Icon name="plus" size={15} /> {t('projects.new')}
          </button>
        </div>
      </div>

      <div className="toolbar">
        <Seg value={status} options={STATUS_FILTERS.map((f) => ({ value: f.value, label: t(f.labelKey) }))} onChange={setStatus} />
        <div className="spacer" />
        <SearchBox value={query} onChange={setQuery} placeholder={t('projects.searchPlaceholder')} />
      </div>

      {loading && <Loading />}
      {error && <EmptyState icon="x" title={t('projects.loadFailed')} desc={error} />}

      {!loading && !error && grouped.length === 0 && (
        <EmptyState
          icon="folder"
          title={filtered ? t('projects.emptyFiltered.title') : t('projects.empty.title')}
          desc={filtered ? t('projects.emptyFiltered.desc') : t('projects.empty.desc')}
          action={
            <button className="btn btn-primary btn-sm" onClick={() => setCreateOpen(true)}>
              {t('projects.new')}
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
            toast(t('projects.created'), 'ok');
            navigate(`/projects/${p.id}`);
          }}
        />
      )}

      {!loading && grouped.length > 0 && (
        <div className="hint" style={{ marginTop: 18 }}>
          {t('projects.countHint').replace('{count}', String(grouped.length))}
        </div>
      )}
    </div>
  );
}
