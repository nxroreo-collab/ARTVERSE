import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Design, ProjectStatus } from '../shared/api-types.ts';
import { PROJECT_STATUSES, PROJECT_STATUS_LABELS } from '../shared/api-types.ts';
import { CANVAS_PRESETS } from '../shared/design-schema.ts';
import { loadPrefs } from '../lib/prefs.ts';
import { createDesign, deleteDesign, deleteProject, getProject, listProjectDesigns, updateProject } from '../api.ts';
import { DesignTile } from '../components/cards.tsx';
import { ProjectDialog } from '../components/ProjectDialog.tsx';
import { Badge, CustomSelect, EmptyState, Field, Icon, Loading, Modal, useAsync, useDialog, useToast } from '../components/ui.tsx';

export function ProjectDetail() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const dialog = useDialog();
  const [editOpen, setEditOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [tick, setTick] = useState(0);

  const { data, loading, error } = useAsync(async () => {
    if (!projectId) throw new Error('缺少项目 ID');
    const [project, designs] = await Promise.all([getProject(projectId), listProjectDesigns(projectId)]);
    return { project, designs };
  }, [projectId, tick]);

  const refresh = () => setTick((t) => t + 1);

  async function changeStatus(status: ProjectStatus) {
    if (!projectId) return;
    try {
      await updateProject(projectId, { status });
      toast(`状态已改为「${PROJECT_STATUS_LABELS[status]}」`, 'ok');
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : '更新失败', 'error');
    }
  }

  async function handleDeleteProject() {
    if (!projectId || !data) return;
    if (!(await dialog.confirm({ title: '删除项目', message: `删除项目「${data.project.name}」？项目下的设计稿会保留，但会离开这个项目。`, confirmText: '确认删除', danger: true }))) return;
    try {
      await deleteProject(projectId);
      toast('项目已删除', 'ok');
      navigate('/projects');
    } catch (e) {
      toast(e instanceof Error ? e.message : '删除失败', 'error');
    }
  }

  async function handleDeleteDesign(design: Design) {
    if (!(await dialog.confirm({ title: '删除设计', message: `删除设计「${design.name}」？此操作不可撤销。`, confirmText: '确认删除', danger: true }))) return;
    try {
      await deleteDesign(design.id);
      toast('设计已删除', 'ok');
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : '删除失败', 'error');
    }
  }

  if (loading) return <div className="page"><Loading /></div>;
  if (error || !data) {
    return (
      <div className="page">
        <EmptyState icon="x" title="项目不存在或已删除" desc={error ?? undefined} action={<Link className="btn btn-primary btn-sm" to="/projects">返回项目列表</Link>} />
      </div>
    );
  }

  const { project, designs } = data;

  return (
    <div className="page">
      <div className="page-head">
        <button className="btn btn-ghost btn-icon" title="返回" onClick={() => navigate('/projects')}>
          <Icon name="arrow-left" />
        </button>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1 className="page-title" style={{ fontSize: 19 }}>{project.name}</h1>
            <Badge status={project.status} label={PROJECT_STATUS_LABELS[project.status]} />
          </div>
          <p className="page-desc">
            {project.customer || '内部项目'} · {designs.length} 个设计稿 · 更新于 {new Date(project.updatedAt).toLocaleString('zh-CN')}
          </p>
        </div>
        <div className="page-head-actions">
          <CustomSelect
            ariaLabel="项目状态"
            style={{ width: 122 }}
            value={project.status}
            options={PROJECT_STATUSES.map((s) => ({ value: s, label: PROJECT_STATUS_LABELS[s] }))}
            onChange={(v) => changeStatus(v)}
          />
          <button className="btn" onClick={() => setEditOpen(true)}>
            <Icon name="pencil" size={14} /> 编辑
          </button>
          <button className="btn btn-danger" onClick={handleDeleteProject}>
            <Icon name="trash" size={14} />
          </button>
        </div>
      </div>

      {project.description && (
        <div className="card card-pad" style={{ marginBottom: 18, display: 'flex', gap: 12 }}>
          <span style={{ width: 4, borderRadius: 2, background: project.color, flex: 'none' }} />
          <div style={{ fontSize: 13, lineHeight: 1.75, color: 'var(--ink-2)', whiteSpace: 'pre-wrap' }}>{project.description}</div>
        </div>
      )}

      <div className="toolbar">
        <span className="card-title">设计稿</span>
        <div className="spacer" />
        <button className="btn" onClick={() => navigate(`/templates?projectId=${project.id}`)}>
          <Icon name="layout" size={14} /> 从模板创建
        </button>
        <button className="btn btn-primary" onClick={() => setNewOpen(true)}>
          <Icon name="plus" size={14} /> 新建设计
        </button>
      </div>

      {designs.length === 0 ? (
        <EmptyState
          icon="file"
          title="这个项目还没有设计稿"
          desc="从模板挑一个版式，或者建一张空白画布从零开始。"
          action={
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-sm" onClick={() => navigate(`/templates?projectId=${project.id}`)}>
                从模板创建
              </button>
              <button className="btn btn-sm btn-primary" onClick={() => setNewOpen(true)}>
                新建设计
              </button>
            </div>
          }
        />
      ) : (
        <div className="grid grid-4">
          {designs.map((d) => (
            <DesignTile key={d.id} design={d} onOpen={(x) => navigate(`/editor/${x.id}`)} onDelete={handleDeleteDesign} />
          ))}
        </div>
      )}

      {editOpen && (
        <ProjectDialog
          project={project}
          onClose={() => setEditOpen(false)}
          onSaved={() => {
            toast('项目已更新', 'ok');
            refresh();
          }}
        />
      )}

      {newOpen && projectId && (
        <NewDesignDialog
          projectId={projectId}
          onClose={() => setNewOpen(false)}
          onCreated={(d) => navigate(`/editor/${d.id}`)}
        />
      )}
    </div>
  );
}

function NewDesignDialog({ projectId, onClose, onCreated }: { projectId: string; onClose: () => void; onCreated: (d: Design) => void }) {
  const [name, setName] = useState('');
  const [presetKey, setPresetKey] = useState(() => {
    // 默认规格从「设置」里读，拿不到就退回自由画布
    try {
      const key = loadPrefs().defaultCanvasKey;
      return CANVAS_PRESETS.some((p) => p.key === key) ? key : CANVAS_PRESETS[0].key;
    } catch {
      return CANVAS_PRESETS[0].key;
    }
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preset = CANVAS_PRESETS.find((p) => p.key === presetKey) ?? CANVAS_PRESETS[0];

  async function submit() {
    const finalName = name.trim() || preset.label;
    setBusy(true);
    setError(null);
    try {
      const design = await createDesign({
        name: finalName,
        projectId,
        width: preset.width,
        height: preset.height,
        unit: preset.freeform ? loadPrefs().defaultUnit : preset.unit,
      });
      onCreated(design);
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="新建设计"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? '创建中…' : '创建并打开'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="设计名称">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={preset.label} autoFocus />
        </Field>
        <Field
          label="画布尺寸"
          hint={
            preset.freeform
              ? '无限画布 · 元素可放在画板外任意位置，随时平移缩放排版'
              : `${preset.width}×${preset.height} ${preset.unit}${preset.note ? ` · ${preset.note}` : ''}`
          }
        >
          <CustomSelect
            ariaLabel="画布尺寸"
            value={presetKey}
            options={CANVAS_PRESETS.map((p) => ({ value: p.key, label: p.label }))}
            onChange={(v) => setPresetKey(v)}
          />
        </Field>
        <div className="hint">建好后可以直接用左侧工具添加元素，或从右侧「素材」插入图片。</div>
        {error && <div style={{ color: 'var(--danger)', fontSize: 12.5 }}>{error}</div>}
      </div>
    </Modal>
  );
}
