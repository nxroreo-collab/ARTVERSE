import { useEffect, useRef, useState } from 'react';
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
  onUploaded: (asset: Asset, aspect?: number) => void;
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

  const imageRef = useRef<HTMLImageElement>(null);
  const [cropping, setCropping] = useState(false);
  const [region, setRegion] = useState<{x:number;y:number;w:number;h:number} | null>(null);
  const startPoint = useRef<{x:number;y:number}|null>(null);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  function point(e: React.PointerEvent<HTMLImageElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const clamp = (n:number) => Math.max(0,Math.min(1,n));
    return {x:clamp((e.clientX-r.left)/r.width),y:clamp((e.clientY-r.top)/r.height)};
  }

  async function extract(source: File) {
    if (!cropping || !region || !imageRef.current) return source;
    const img = imageRef.current;
    const x = Math.round(region.x*img.naturalWidth), y = Math.round(region.y*img.naturalHeight);
    const w = Math.round(region.w*img.naturalWidth), h = Math.round(region.h*img.naturalHeight);
    if (!w || !h) throw new Error('请重新框选素材范围');
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器无法读取框选区域');
    ctx.drawImage(img,x,y,w,h,0,0,w,h);
    const blob = await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/png'));
    if (!blob) throw new Error('无法生成选区图片');
    return new File([blob],name+'.png',{type:'image/png'});
  }

  function pick(f: File | undefined) {
    if (!f) return;
    setFile(f);
    setName(f.name.replace(/\.[^.]+$/, ''));
    setError(null);
    setCropping(false); setRegion(null); startPoint.current=null;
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
      const selectedFile = await extract(file);
      const signature = await computeAssetSignature(selectedFile);
      const asset = await uploadAsset(selectedFile, {
        name: name.trim() || file.name,
        category,
        tags: tags.split(/[,，\s]+/).map((t) => t.trim()).filter(Boolean),
        license,
        signature,
      });
      const image = imageRef.current;
      const aspect = image?.naturalHeight
        ? image.naturalWidth * (cropping && region ? region.w : 1) / (image.naturalHeight * (cropping && region ? region.h : 1))
        : undefined;
      onUploaded(asset, aspect);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '上传失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      wide={cropping}
      title="上传素材"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy || !file || (cropping && (!region?.w || !region?.h))}>
            {busy ? '上传中…' : '上传'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        {preview && <button type="button" className="btn btn-sm" aria-pressed={cropping} onClick={()=>setCropping(!cropping)}>{cropping?'取消框选':'框选图片区域'}</button>}
        {cropping && <span className="hint">在预览上拖出矩形，只上传框内图像。</span>}
        <div
          onClick={() => { if (!cropping) fileRef.current?.click(); }}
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
            <div style={{position:'relative',maxWidth:'100%',lineHeight:0}}>
              <img ref={imageRef} src={preview} alt="预览" draggable={false}
                style={{display:'block',maxWidth:'100%',maxHeight:cropping?'45vh':200,touchAction:'none',cursor:cropping?'crosshair':'pointer'}}
                onPointerDown={e=>{if(!cropping)return; const start=point(e);startPoint.current=start;setRegion({...start,w:0,h:0});e.currentTarget.setPointerCapture(e.pointerId);}}
                onPointerMove={e=>{const start=startPoint.current;if(!start)return;const end=point(e);setRegion({x:Math.min(start.x,end.x),y:Math.min(start.y,end.y),w:Math.abs(end.x-start.x),h:Math.abs(end.y-start.y)});}}
                onPointerUp={()=>{startPoint.current=null;}} onPointerCancel={()=>{startPoint.current=null;}}/>
              {cropping && region && <span style={{position:'absolute',pointerEvents:'none',border:'2px solid #126beb',background:'#126beb22',left:region.x*100+'%',top:region.y*100+'%',width:region.w*100+'%',height:region.h*100+'%'}}/>}
            </div>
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
