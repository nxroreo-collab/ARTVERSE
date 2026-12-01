/**
 * 模板元信息对话框：模板库与编辑器共用。
 *
 * - SaveAsTemplateDialog：把当前设计稿（或直接提交的文档）存成自定义模板；
 * - EditTemplateDialog：修改自定义模板的名称 / 分类 / 标签。
 *
 * 两个对话框只负责收集字段并调用 API，成功后把结果交给调用方决定刷新与提示。
 */
import { useMemo, useState } from 'react';
import { TEMPLATE_CATEGORIES } from '../shared/api-types.ts';
import type { SaveTemplateInput, TemplateDetail } from '../shared/api-types.ts';
import type { DesignDocument } from '../shared/design-schema.ts';
import { createTemplate, updateTemplate } from '../api.ts';
import { Field, Icon, Modal } from './ui.tsx';

const PRESET_CATEGORIES: readonly string[] = TEMPLATE_CATEGORIES;
const CUSTOM_CATEGORY = '__custom__';

function splitTags(input: string): string[] {
  return [...new Set(input.split(/[,，\s]+/).map((t) => t.trim()).filter(Boolean))];
}

/**
 * 分类选择：预设分类下拉，最后一项「自定义分类…」切换成手输，
 * 已存在的自定义分类也会作为选项出现，不会在编辑时被覆盖。
 */
function CategoryField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [customMode, setCustomMode] = useState(!PRESET_CATEGORIES.includes(value));
  const options = useMemo(() => {
    const list = [...PRESET_CATEGORIES];
    if (value !== '' && !list.includes(value)) list.push(value);
    return list;
  }, [value]);

  return (
    <>
      <select
        className="select"
        value={customMode ? CUSTOM_CATEGORY : value}
        onChange={(e) => {
          const next = e.target.value;
          if (next === CUSTOM_CATEGORY) {
            setCustomMode(true);
            if (PRESET_CATEGORIES.includes(value)) onChange('');
          } else {
            setCustomMode(false);
            onChange(next);
          }
        }}
      >
        {options.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
        <option value={CUSTOM_CATEGORY}>自定义分类…</option>
      </select>
      {customMode && (
        <input
          className="input"
          style={{ marginTop: 6 }}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="输入新分类，例如：餐饮、活动"
          maxLength={20}
          autoFocus
        />
      )}
    </>
  );
}

function DialogError({ error }: { error: string | null }) {
  if (!error) return null;
  return <div style={{ color: 'var(--danger)', fontSize: 12.5 }}>{error}</div>;
}

/* ------------------------------------------------------------------ 存为模板 */

/** 创建模板：从当前设计稿存为模板 */
export function SaveAsTemplateDialog({
  defaultName,
  document,
  designId,
  onClose,
  onSaved,
}: {
  defaultName: string;
  /** 直接提交文档（编辑器里还没保存到服务端的最新内容） */
  document: DesignDocument;
  /** 有设计稿 id 时后端优先复制该设计稿的存档文档 */
  designId?: string;
  onClose: () => void;
  onSaved: (tpl: TemplateDetail) => void;
}) {
  const [name, setName] = useState(defaultName);
  const [category, setCategory] = useState<string>(TEMPLATE_CATEGORIES[0]);
  const [tags, setTags] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const trimmed = name.trim();
    if (!trimmed) {
      setError('模板名称不能为空');
      return;
    }
    const cat = category.trim();
    if (!cat) {
      setError('请选择或填写模板分类');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // 始终提交当前画布文档（含未保存改动）；有设计稿 id 时再带上来源，
      // 后端会记录 sourceDesignId，并以提交的文档为准。
      const payload: SaveTemplateInput = { name: trimmed, category: cat, tags: splitTags(tags), document };
      if (designId) payload.designId = designId;
      const tpl = await createTemplate(payload);
      onSaved(tpl);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建模板失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="存为模板"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            <Icon name="save" size={14} />
            {busy ? '保存中…' : '保存为模板'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="模板名称" hint="会显示在模板卡片上，建议写清版式用途">
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：开业促销 · 竖版海报"
            maxLength={80}
            autoFocus
          />
        </Field>
        <Field label="分类" hint="预设分类里没有的，选「自定义分类…」直接输入">
          <CategoryField value={category} onChange={setCategory} />
        </Field>
        <Field label="标签" hint="逗号或空格分隔，便于在模板库里搜索">
          <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="例如：开业 促销 餐饮" />
        </Field>
        <div className="hint">
          文档尺寸 {document.canvas.width}×{document.canvas.height} {document.canvas.unit}
          {designId ? ' · 取自当前设计稿' : ' · 取自当前画布'}，模板会保存一份独立的版式副本。
        </div>
        <DialogError error={error} />
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ 编辑信息 */

/** 编辑模板元信息（内置模板只读，不会走到这里） */
export function EditTemplateDialog({
  template,
  onClose,
  onSaved,
}: {
  template: TemplateDetail;
  onClose: () => void;
  onSaved: (tpl: TemplateDetail) => void;
}) {
  const [name, setName] = useState(template.name);
  const [category, setCategory] = useState(template.category);
  const [tags, setTags] = useState(template.tags.join(', '));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const trimmed = name.trim();
    if (!trimmed) {
      setError('模板名称不能为空');
      return;
    }
    const cat = category.trim();
    if (!cat) {
      setError('请选择或填写模板分类');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const tpl = await updateTemplate(template.id, { name: trimmed, category: cat, tags: splitTags(tags) });
      onSaved(tpl);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="编辑模板信息"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            <Icon name="check" size={14} />
            {busy ? '保存中…' : '保存'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="模板名称">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />
        </Field>
        <Field label="分类" hint="预设分类里没有的，选「自定义分类…」直接输入">
          <CategoryField value={category} onChange={setCategory} />
        </Field>
        <Field label="标签" hint="逗号或空格分隔，便于在模板库里搜索">
          <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} />
        </Field>
        <div className="hint">
          {template.width}×{template.height} {template.unit} · 版式内容不可在这里修改，只改名称、分类与标签。
        </div>
        <DialogError error={error} />
      </div>
    </Modal>
  );
}
