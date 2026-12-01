import { useRef, useState } from 'react';
import { ASSET_CATEGORIES, ASSET_LICENSES } from '../shared/api-types.ts';
import type { Asset } from '../shared/api-types.ts';
import { computeAssetSignature, uploadAsset } from '../api.ts';
import { Field, Icon, Modal } from './ui.tsx';

export function UploadDialog({
  defaultCategory,
  onClose,
  onUploaded,
}: {
  defaultCategory?: string;
  onClose: () => void;
  onUploaded: (asset: Asset) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [category, setCategory] = useState(defaultCategory ?? '图片');
  const [tags, setTags] = useState('');
  const [license, setLicense] = useState<string>('自有');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function pick(f: File | undefined) {
    if (!f) return;
    setFile(f);
    setName(f.name.replace(/\.[^.]+$/, ''));
    setError(null);
    if (preview) URL.revokeObjectURL(preview);
    setPreview(f.type.startsWith('image/') ? URL.createObjectURL(f) : null);
  }

  async function submit() {
    if (!file) {
      setError('请先选择文件');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // 上传前先在浏览器里算颜色签名（3 段主色 + 宽高比），供「以图搜图」用；SVG 等可能算失败，允许 null
      const signature = await computeAssetSignature(file);
      const asset = await uploadAsset(file, {
        name: name.trim() || file.name,
        category,
        tags: tags.split(/[,，\s]+/).map((t) => t.trim()).filter(Boolean),
        license,
        signature,
      });
      onUploaded(asset);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '上传失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="上传素材"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy || !file}>
            {busy ? '上传中…' : '上传'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div
          onClick={() => fileRef.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            pick(e.dataTransfer.files[0]);
          }}
          style={{
            border: '1.5px dashed var(--line-strong)',
            borderRadius: 10,
            padding: preview ? 12 : 28,
            display: 'grid',
            placeItems: 'center',
            gap: 8,
            cursor: 'pointer',
            background: '#fcfcfd',
            minHeight: 150,
          }}
        >
          {preview ? (
            <img src={preview} alt="预览" style={{ maxWidth: '100%', maxHeight: 200, objectFit: 'contain' }} />
          ) : (
            <>
              <Icon name="upload" size={22} />
              <div style={{ fontSize: 13, fontWeight: 600 }}>{file ? file.name : '点击选择，或把文件拖到这里'}</div>
              <div className="hint">支持 PNG / JPG / WEBP / GIF / SVG，单文件不超过 25MB</div>
            </>
          )}
          {preview && <div className="hint">{file?.name}</div>}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
          style={{ display: 'none' }}
          onChange={(e) => pick(e.target.files?.[0])}
        />

        <div className="form-grid cols-2">
          <Field label="素材名称">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：门店实拍背景" />
          </Field>
          <Field label="分类">
            <select className="select" value={category} onChange={(e) => setCategory(e.target.value)}>
              {ASSET_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <div className="form-grid cols-2">
          <Field label="授权" hint="按素材来源选择，方便后续核对使用范围">
            <select className="select" value={license} onChange={(e) => setLicense(e.target.value)}>
              {ASSET_LICENSES.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
          <Field label="标签" hint="多个标签用逗号或空格分隔，便于检索">
            <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="例如：红色 节日 背景" />
          </Field>
        </div>

        {error && <div style={{ color: 'var(--danger)', fontSize: 12.5 }}>{error}</div>}
      </div>
    </Modal>
  );
}
