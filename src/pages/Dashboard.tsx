import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { createDesign, getWorkbench, listProjects, useTemplate } from '../api.ts';
import { loadPrefs } from '../lib/prefs.ts';
import { PageThumb } from '../components/SvgRenderer.tsx';
import { EmptyState, Icon, Loading, Modal, formatDate, useAsync, useToast } from '../components/ui.tsx';
import { ProjectDialog } from '../components/ProjectDialog.tsx';
import type { Design, TemplateDetail } from '../shared/api-types.ts';
import { lastBoardIndex } from '../lib/last-board.ts';

const starters = [
  { title: '自由画板', detail: '1440 × 900 px', icon: 'square', kind: 'free' },
  { title: '印刷海报', detail: '600 × 900 mm', icon: 'file', kind: 'poster' },
  { title: '户外宣传牌', detail: '立面标注图模板', icon: 'layout', kind: 'sign' },
  { title: '多画板制作稿', detail: '结构总图 / 宣传画面 / 工艺详图', icon: 'layers', kind: 'boards' },
] as const;

function RecentDesign({ design, project, featured }: { design: Design; project: string; featured: boolean }) {
  const index = lastBoardIndex(design);
  const page = design.document.pages[index];
  if (!page) return null;
  return <Link to={'/editor/' + design.id} className={'recent-design' + (featured ? ' featured-design' : '')}>
    <div className="recent-cover"><PageThumb doc={design.document} pageIndex={index}/></div>
    <div className="recent-details"><small>{project}</small><h3>{design.name}</h3>
      <div>{page.width} × {page.height} {design.unit} · {design.document.pages.length} 张画板</div>
      <small>{formatDate(design.updatedAt)}</small>
      {featured && <span className="resume-button">继续编辑 →</span>}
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
      const defaultUnit = loadPrefs().defaultUnit;
      const d = item.kind === 'sign' ? await useTemplate('tpl_outdoor_sign_elevation', { name: item.title })
        : await createDesign({ name: item.title, kind: item.kind, unit: item.kind === 'free' ? defaultUnit : 'mm',
          width: item.kind === 'free' ? 1440 : item.kind === 'poster' ? 600 : 3460,
          height: item.kind === 'free' ? 900 : item.kind === 'poster' ? 900 : 2560 });
      navigate('/editor/' + d.id);
    } catch (e) { toast(e instanceof Error ? e.message : '创建失败', 'error'); }
    finally { setBusy(false); }
  }
  if (loading) return <Loading/>;
  if (!data || error) return <EmptyState icon="x" title="工作台加载失败" desc={error ?? ''} action={<button className="btn" onClick={reload}>重试</button>}/>;
  const names = new Map(data.projects.map(p => [p.id, p.name]));
  const [first, ...rest] = data.recentDesigns;
  function card(d: Design, featured = false) {
    return <RecentDesign key={d.id} design={d} featured={featured} project={d.projectId ? names.get(d.projectId) ?? '所属项目' : '独立设计稿'}/>;
  }
  return <div className="page studio-home">
    <header className="studio-heading"><div><h1>设计工作台</h1><p>{data.stats.projects} 个项目 · {data.stats.designs} 份设计稿</p></div>
      <button className="btn" onClick={()=>setProjectOpen(true)}><Icon name="plus" size={14}/> 新建项目</button></header>
    <div className="studio-lead"><section><h2>继续工作</h2>{first ? card(first, true) :
      <div className="studio-empty">还没有设计稿。选择右侧规格或从模板开始。</div>}</section>
      <section><h2>新建设计</h2><div className="starter-grid">{starters.map(item=>
        <button key={item.kind} disabled={busy} onClick={()=>start(item)}><Icon name={item.icon} size={22}/><strong>{item.title}</strong><small>{item.detail}</small></button>
      )}</div></section></div>
    {!!rest.length && <section><header><h2>最近设计</h2><Link to="/projects">项目管理 →</Link></header>
      <div className="recent-grid">{rest.map(d=>card(d))}</div></section>}
    <section><header><h2>从模板开始</h2><Link to="/templates">全部模板 →</Link></header>
      <div className="recent-grid">{data.featuredTemplates.slice(0,4).map(t=><button key={t.id} className="recent-design template-choice" onClick={()=>setTemplate(t)}>
        <div className="recent-cover"><PageThumb doc={t.document} pageIndex={0}/></div><div className="recent-details"><small>{t.category}</small><h3>{t.name}</h3></div>
      </button>)}</div></section>
    {template && <Modal title={template.name} wide onClose={()=>setTemplate(null)} footer={<>
      <span className="hint" style={{marginRight:'auto'}}>{template.width} × {template.height} {template.unit}</span>
      <button className="btn btn-primary" disabled={busy} onClick={async ()=>{
        setBusy(true);
        try {const d=await useTemplate(template.id,{name:template.name});navigate('/editor/'+d.id);}
        catch(e){toast(e instanceof Error ? e.message : '创建失败','error');} finally{setBusy(false);}
      }}>使用这个模板</button></>}>
      <div style={{height:'52vh'}}><PageThumb doc={template.document} pageIndex={0}/></div></Modal>}
    {projectOpen && <ProjectDialog onClose={()=>setProjectOpen(false)} onSaved={p=>navigate('/projects/'+p.id)}/>}
  </div>;
}
