import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Project, TemplateDetail } from '../shared/api-types.ts';
import { getWorkbench, useTemplate } from '../api.ts';
import { DesignTile, ProjectCard, TemplateTile } from '../components/cards.tsx';import { ProjectDialog } from '../components/ProjectDialog.tsx';
import { DocumentPreview } from '../components/SvgRenderer.tsx';
import { EmptyState, Icon, Loading, Modal, useAsync, useToast } from '../components/ui.tsx';

const ENTRIES: { icon: string; label: string; desc: string; to?: string; soon?: boolean }[] = [
  { icon: 'layout', label: '模板库', desc: '按行业与场景挑现成版式', to: '/templates' },
  { icon: 'image', label: '素材库', desc: '背景、装饰、图片集中管理', to: '/assets' },
  { icon: 'folder', label: '项目管理', desc: '按客户归拢设计与交付', to: '/projects' },
  { icon: 'sparkles', label: 'AI 设计', desc: '一句话生成可编辑稿件', soon: true },
  { icon: 'palette', label: '品牌中心', desc: '统一标准色与字体规范', soon: true },
  { icon: 'grid', label: '批量设计', desc: 'Excel 数据批量出图', soon: true },
];

export function Dashboard() {
  const navigate = useNavigate();
  const toast = useToast();
  const { data, loading, error, reload } = useAsync(() => getWorkbench(), []);
  const [createOpen, setCreateOpen] = useState(false);
  const [preview, setPreview] = useState<TemplateDetail | null>(null);
  const [usingId, setUsingId] = useState<string | null>(null);

  async function handleUse(tpl: TemplateDetail) {
    setUsingId(tpl.id);
    try {
      const design = await useTemplate(tpl.id, { name: tpl.name });
      navigate(`/editor/${design.id}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : '创建失败', 'error');
    } finally {
      setUsingId(null);
    }
  }

  if (loading) return <div className="page"><Loading /></div>;
  if (error) return <div className="page"><EmptyState icon="x" title="工作台加载失败" desc={error} /></div>;
  if (!data) return null;

  const { stats, recentProjects, recentDesigns, featuredTemplates, recentAssets } = data;

  return (
    <div className="page">
      <div className="hero">
        <div>
          <h2>把「改一个字」从 40 分钟压到 4 分钟</h2>
          <p>
            本地单人版首版：五个模块已经能连贯走通——建项目、挑模板、放素材、改设计、存版本。
            AI 设计、品牌中心、批量设计与开放平台保留入口与数据结构，后续版本接入。
          </p>
        </div>
        <div className="hero-actions">
          <button className="btn btn-primary" onClick={() => setCreateOpen(true)}>
            <Icon name="plus" size={15} /> 新建项目
          </button>
          <button className="btn" onClick={() => navigate('/templates')}>
            <Icon name="layout" size={15} /> 从模板开始
          </button>
        </div>
      </div>

      <div className="grid grid-4" style={{ marginBottom: 20 }}>
        {[
          { label: '项目', value: stats.projects, icon: 'folder' },
          { label: '设计稿', value: stats.designs, icon: 'file' },
          { label: '模板', value: stats.templates, icon: 'layout' },
          { label: '素材', value: stats.assets, icon: 'image' },
        ].map((s) => (
          <div key={s.label} className="card stat">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--muted)' }}>
              <Icon name={s.icon} size={14} />
              <span className="stat-label">{s.label}</span>
            </div>
            <div className="stat-value">{s.value}</div>
          </div>
        ))}
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)' }}>
        <section>
          <div className="card" style={{ marginBottom: 16 }}>
            <div className="card-head">
              <span className="card-title">最近设计</span>
              <span className="more" onClick={() => navigate('/projects')}>
                全部 →
              </span>
            </div>
            {recentDesigns.length === 0 ? (
              <EmptyState
                icon="file"
                title="还没有设计稿"
                desc="从模板库挑一个版式，或先在项目管理里建一个项目。"
                action={
                  <button className="btn btn-primary btn-sm" onClick={() => navigate('/templates')}>
                    去模板库
                  </button>
                }
              />
            ) : (
              <div className="card-pad">
                <div className="grid grid-auto">
                  {recentDesigns.map((d) => (
                    <DesignTile key={d.id} design={d} onOpen={(x) => navigate(`/editor/${x.id}`)} />
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-head">
              <span className="card-title">推荐模板</span>
              <span className="more" onClick={() => navigate('/templates')}>
                全部 →
              </span>
            </div>
            <div className="card-pad">
              <div className="grid grid-auto">
                {featuredTemplates.slice(0, 3).map((t) => (
                  <TemplateTile key={t.id} template={t} onUse={handleUse} onPreview={setPreview} />
                ))}
              </div>
            </div>
          </div>
        </section>

        <aside>
          <div className="card" style={{ marginBottom: 16 }}>
            <div className="card-head">
              <span className="card-title">最近项目</span>
              <span className="more" onClick={() => navigate('/projects')}>
                全部 →
              </span>
            </div>
            <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {recentProjects.length === 0 ? (
                <div className="hint" style={{ padding: '18px 6px' }}>
                  还没有项目。项目用来按客户归拢设计稿与交付物。
                  <button className="btn btn-sm btn-primary" style={{ marginTop: 10 }} onClick={() => setCreateOpen(true)}>
                    新建第一个项目
                  </button>
                </div>
              ) : (
                recentProjects.map((p) => <ProjectCard key={p.id} project={p} />)
              )}
            </div>
          </div>

          <div className="card" style={{ marginBottom: 16 }}>
            <div className="card-head">
              <span className="card-title">常用入口</span>
            </div>
            <div style={{ padding: 10, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              {ENTRIES.map((e) => (
                <button
                  key={e.label}
                  className="btn"
                  style={{ height: 'auto', padding: '10px 11px', flexDirection: 'column', alignItems: 'flex-start', gap: 4, textAlign: 'left' }}
                  onClick={() => (e.soon ? toast(`${e.label}：入口已保留，功能在后续版本接入`) : navigate(e.to ?? '/'))}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13, fontWeight: 600 }}>
                    <Icon name={e.icon} size={14} /> {e.label}
                    {e.soon && <span className="soon-tag" style={{ padding: '0 6px', fontSize: 10 }}>待接入</span>}
                  </span>
                  <span className="hint" style={{ fontSize: 11.5, lineHeight: 1.45 }}>{e.desc}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <span className="card-title">最近素材</span>
              <span className="more" onClick={() => navigate('/assets')}>
                全部 →
              </span>
            </div>
            <div style={{ padding: 12 }}>
              {recentAssets.length === 0 ? (
                <div className="hint">素材库是空的，去素材库上传第一张图片。</div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
                  {recentAssets.slice(0, 8).map((a) => (
                    <div key={a.id} title={a.name} style={{ aspectRatio: '1', borderRadius: 6, overflow: 'hidden', background: '#f9fafb', border: '1px solid var(--line)', cursor: 'pointer' }} onClick={() => navigate('/assets')}>
                      <img src={a.url} alt={a.name} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </aside>
      </div>

      {createOpen && (
        <ProjectDialog
          onClose={() => setCreateOpen(false)}
          onSaved={(p: Project) => {
            toast('项目已创建', 'ok');
            reload();
            navigate(`/projects/${p.id}`);
          }}
        />
      )}

      {preview && (
        <Modal
          title={preview.name}
          wide
          onClose={() => setPreview(null)}
          footer={
            <>
              <span className="hint" style={{ marginRight: 'auto' }}>
                {preview.category} · {preview.width}×{preview.height} {preview.unit} · {preview.document.pages[0]?.nodes.length ?? 0} 个元素
              </span>
              <button className="btn" onClick={() => setPreview(null)}>
                关闭
              </button>
              <button className="btn btn-primary" onClick={() => handleUse(preview)} disabled={usingId === preview.id}>
                {usingId === preview.id ? '创建中…' : '使用这个模板'}
              </button>
            </>
          }
        >
          <div className="thumb thumb-paper" style={{ aspectRatio: `${preview.width} / ${preview.height}`, maxHeight: '62vh', margin: '0 auto', width: 'auto' }}>
            <DocumentPreview doc={preview.document} />
          </div>
          {preview.tags.length > 0 && (
            <div className="chip-row" style={{ marginTop: 14, justifyContent: 'center' }}>
              {preview.tags.map((t) => (
                <span key={t} className="chip">
                  {t}
                </span>
              ))}
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
