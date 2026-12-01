import { useState } from 'react';
import type { Project, ProjectStatus } from '../shared/api-types.ts';
import { PROJECT_STATUSES, PROJECT_STATUS_LABELS } from '../shared/api-types.ts';
import { createProject, updateProject } from '../api.ts';
import { Field, Modal } from './ui.tsx';

const COLORS = ['#3b82f6', '#7c3aed', '#db2777', '#ea580c', '#0d9488', '#475467'];

export function ProjectDialog({
  project,
  onClose,
  onSaved,
}: {
  project?: Project;
  onClose: () => void;
  onSaved: (p: Project) => void;
}) {
  const editing = Boolean(project);
  const [name, setName] = useState(project?.name ?? '');
  const [customer, setCustomer] = useState(project?.customer ?? '');
  const [status, setStatus] = useState<ProjectStatus>(project?.status ?? 'planning');
  const [description, setDescription] = useState(project?.description ?? '');
  const [color, setColor] = useState(project?.color ?? COLORS[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!name.trim()) {
      setError('项目名称不能为空');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const payload = { name: name.trim(), customer: customer.trim(), status, description: description.trim(), color };
      const saved = editing && project ? await updateProject(project.id, payload) : await createProject(payload);
      onSaved(saved);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={editing ? '编辑项目' : '新建项目'}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? '保存中…' : editing ? '保存修改' : '创建项目'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="项目名称" hint="例如：城南万达店开业物料">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="给这个项目起个名字" autoFocus />
        </Field>
        <div className="form-grid cols-2">
          <Field label="客户 / 品牌">
            <input className="input" value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="例如：茶小满" />
          </Field>
          <Field label="状态">
            <select className="select" value={status} onChange={(e) => setStatus(e.target.value as ProjectStatus)}>
              {PROJECT_STATUSES.filter((s) => s !== 'archived').map((s) => (
                <option key={s} value={s}>
                  {PROJECT_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="项目说明">
          <textarea className="textarea" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="交付内容、截止时间、注意事项…" />
        </Field>
        <Field label="标识色" hint="用于在列表中快速识别项目">
          <div className="chip-row">
            {COLORS.map((c) => (
              <button
                key={c}
                onClick={() => setColor(c)}
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 7,
                  background: c,
                  border: color === c ? '2px solid var(--ink)' : '1px solid var(--line)',
                  cursor: 'pointer',
                  padding: 0,
                }}
                aria-label={c}
              />
            ))}
          </div>
        </Field>
        {error && <div style={{ color: 'var(--danger)', fontSize: 12.5 }}>{error}</div>}
      </div>
    </Modal>
  );
}
