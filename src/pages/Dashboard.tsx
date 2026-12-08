import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { createDesign, getWorkbench, listProjects, useTemplate } from '../api.ts';
import { PageThumb } from '../components/SvgRenderer.tsx';
import { EmptyState, Icon, Loading, Modal, formatDate, useAsync, useToast } from '../components/ui.tsx';
import { ProjectDialog } from '../components/ProjectDialog.tsx';
import type { Design, TemplateDetail } from '../shared/api-types.ts';
import { lastBoardIndex } from '../lib/last-board.ts';
import { t } from '../lib/i18n.ts';

const starters = [
  { titleKey: 'dashboard.starter.free.title', detailKey: 'dashboard.starter.free.detail', icon: 'square', kind: 'free' },
  { titleKey: 'dashboard.starter.poster.title', detailKey: 'dashboard.starter.poster.detail', icon: 'file', kind: 'poster' },
  { titleKey: 'dashboard.starter.sign.title', detailKey: 'dashboard.starter.sign.detail', icon: 'layout', kind: 'sign' },
  { titleKey: 'dashboard.starter.boards.title', detailKey: 'dashboard.starter.boards.detail', icon: 'layers', kind: 'boards' },
] as const;

function RecentDesign({ design, project, featured }: { design: Design; project: string; featured: boolean }) {
  const index = lastBoardIndex(design);
  const page = design.document.pages[index];
  if (!page) return null;
  return <Link to={'/editor/' + design.id} className={'recent-design' + (featured ? ' featured-design' : '')}>
    <div className="recent-cover"><PageThumb doc={design.document} pageIndex={index}/></div>
    <div className="recent-details"><small>{project}</small><h3>{design.name}</h3>
      <div>{page.width} × {page.height} {design.unit} · {design.document.pages.length} {t('dashboard.boardsUnit')}</div>
      <small>{formatDate(design.updatedAt)}</small>
      {featured && <span className="resume-button">{t('dashboard.continueEditing')}</span>}
    </div>
  </Link>;
}

export function Dashboard() {
  const navigate = useNavigate();
  const toast = useToast();
  const { data, loading, error, reload } = useAsync(async () => {
    const [workbench, projects] = await Promise.all([getWorkbench(), listProjects()]);
    return { ...workbench, projects };
  }, []);
  const [busy, setBusy] = useState(false);
  const [template, setTemplate] = useState<TemplateDetail | null>(null);
  const [projectOpen, setProjectOpen] = useState(false);
  async function start(item: typeof starters[number]) {
    if (busy) return;
    setBusy(true);
    try {
      const d = item.kind === 'sign' ? await useTemplate('tpl_outdoor_sign_elevation', { name: t(item.titleKey) })
        : await createDesign({ name: t(item.titleKey), kind: item.kind, unit: item.kind === 'free' ? 'px' : 'mm',
          width: item.kind === 'free' ? 1440 : item.kind === 'poster' ? 600 : 3460,
          height: item.kind === 'free' ? 900 : item.kind === 'poster' ? 900 : 2560 });
      navigate('/editor/' + d.id);
    } catch (e) { toast(e instanceof Error ? e.message : t('common.createFailed'), 'error'); }
    finally { setBusy(false); }
  }
  if (loading) return <Loading/>;
  if (!data || error) return <EmptyState icon="x" title={t('dashboard.loadFailed')} desc={error ?? ''} action={<button className="btn" onClick={reload}>{t('dashboard.retry')}</button>}/>;
  const names = new Map(data.projects.map(p => [p.id, p.name]));
  const [first, ...rest] = data.recentDesigns;
  function card(d: Design, featured = false) {
    return <RecentDesign key={d.id} design={d} featured={featured} project={d.projectId ? names.get(d.projectId) ?? t('dashboard.projectLabel') : t('dashboard.standalone')}/>;
  }
  return <div className="page studio-home">
    <header className="studio-heading"><div><h1>{t('dashboard.title')}</h1><p>{data.stats.projects} {t('dashboard.stats.projects')} · {data.stats.designs} {t('dashboard.stats.designs')}</p></div>
      <button className="btn" onClick={()=>setProjectOpen(true)}><Icon name="plus" size={14}/> {t('projects.new')}</button></header>
    <div className="studio-lead"><section><h2>{t('dashboard.continueWork')}</h2>{first ? card(first, true) :
      <div className="studio-empty">{t('dashboard.empty')}</div>}</section>
      <section><h2>{t('dashboard.newDesign')}</h2><div className="starter-grid">{starters.map(item=>
        <button key={item.kind} disabled={busy} onClick={()=>start(item)}><Icon name={item.icon} size={22}/><strong>{t(item.titleKey)}</strong><small>{t(item.detailKey)}</small></button>
      )}</div></section></div>
    {!!rest.length && <section><header><h2>{t('dashboard.recent')}</h2><Link to="/projects">{t('nav.projects')} →</Link></header>
      <div className="recent-grid">{rest.map(d=>card(d))}</div></section>}
    <section><header><h2>{t('dashboard.fromTemplates')}</h2><Link to="/templates">{t('dashboard.allTemplates')}</Link></header>
      <div className="recent-grid">{data.featuredTemplates.slice(0,4).map(tpl=><button key={tpl.id} className="recent-design template-choice" onClick={()=>setTemplate(tpl)}>
        <div className="recent-cover"><PageThumb doc={tpl.document} pageIndex={0}/></div><div className="recent-details"><small>{tpl.category}</small><h3>{tpl.name}</h3></div>
      </button>)}</div></section>
    {template && <Modal title={template.name} wide onClose={()=>setTemplate(null)} footer={<>
      <span className="hint" style={{marginRight:'auto'}}>{template.width} × {template.height} {template.unit}</span>
      <button className="btn btn-primary" disabled={busy} onClick={async ()=>{
        setBusy(true);
        try {const d=await useTemplate(template.id,{name:template.name});navigate('/editor/'+d.id);}
        catch(e){toast(e instanceof Error ? e.message : t('common.createFailed'),'error');} finally{setBusy(false);}
      }}>{t('templates.use')}</button></>}>
      <div style={{height:'52vh'}}><PageThumb doc={template.document} pageIndex={0}/></div></Modal>}
    {projectOpen && <ProjectDialog onClose={()=>setProjectOpen(false)} onSaved={p=>navigate('/projects/'+p.id)}/>}
  </div>;
}
