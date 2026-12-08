/**
 * 矢量二维码生成弹窗（复用纯本地零依赖 qrcode.ts）：
 * 生成可无损缩放、可换色、可直接导出真矢量 PDF/SVG/DXF 的 GroupNode（可选白底圆角框 + QR PathNode）。
 */
import { useMemo, useState } from 'react';
import svgpath from 'svgpath';
import { buildQrSvg } from '../lib/qrcode.ts';
import { Icon, Modal } from '../components/ui.tsx';
import { createGroup, newId, type Page, type PathNode, type RectNode, type SceneNode, type Unit } from '../shared/design-schema.ts';

export interface QrCodeDialogProps {
  page: Page;
  unit: Unit;
  onInsert: (node: SceneNode) => void;
  onClose: () => void;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

export function QrCodeDialog({ page, unit, onInsert, onClose }: QrCodeDialogProps) {
  const defaultSize = unit === 'px' ? 180 : unit === 'mm' ? 35 : unit === 'cm' ? 3.5 : 0.04;
  const [content, setContent] = useState('https://artverse.local');
  const [fgColor, setFgColor] = useState('#0f172a');
  const [withCard, setWithCard] = useState(true);
  const [bgColor, setBgColor] = useState('#ffffff');
  const [size, setSize] = useState(defaultSize);

  const byteLen = useMemo(() => new TextEncoder().encode(content.trim()).length, [content]);
  const qr = useMemo(() => {
    const t = content.trim();
    if (!t) return null;
    return buildQrSvg(t);
  }, [content]);

  const tooLong = byteLen > 134;

  function handleInsert() {
    if (!qr) return;
    const targetSize = Math.max(unit === 'm' ? 0.01 : 4, Number(size) || defaultSize);
    const cx = r2(page.x + page.width / 2 - targetSize / 2);
    const cy = r2(page.y + page.height / 2 - targetSize / 2);
    const scale = targetSize / qr.size;
    const scaledD = svgpath(qr.path).scale(scale, scale).round(3).toString();

    const qrPathNode: PathNode = {
      id: newId('qr'),
      type: 'path',
      name: '二维码码阵',
      x: cx,
      y: cy,
      width: r2(targetSize),
      height: r2(targetSize),
      d: scaledD,
      fill: { kind: 'solid', color: fgColor },
      closed: true,
    };

    if (!withCard) {
      onInsert({ ...qrPathNode, name: `二维码 · ${content.trim().slice(0, 12)}` });
      onClose();
      return;
    }

    const bgRect: RectNode = {
      id: newId('qrbg'),
      type: 'rect',
      name: '二维码底板',
      x: cx,
      y: cy,
      width: r2(targetSize),
      height: r2(targetSize),
      fill: { kind: 'solid', color: bgColor },
      cornerRadius: r2(targetSize * 0.06),
    };
    const grp = createGroup([bgRect, qrPathNode], `二维码 · ${content.trim().slice(0, 12)}`);
    onInsert(grp);
    onClose();
  }

  return (
    <Modal
      title="插入矢量二维码"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn-primary" disabled={!qr} onClick={handleInsert}>
            <Icon name="plus" size={14} /> 插入到画布
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }} data-qrcode-dialog="1">
        <label className="field" style={{ gap: 4 }}>
          <span className="hint" style={{ fontSize: 12 }}>
            扫码内容（网址 / 微信链接 / 手机号 / 文本，已用 {byteLen}/134 字节）
          </span>
          <input
            className="input"
            autoFocus
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="https://example.com 或门店联系方式"
          />
        </label>

        {tooLong && (
          <div style={{ color: 'var(--c-danger)', fontSize: 12 }}>
            内容超过本地二维码最大容量（134 UTF-8 字节），请精简网址或使用短链接。
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: '150px 1fr', gap: 14, alignItems: 'center' }}>
          <div
            className={!qr || !withCard ? 'asset-thumb-surface' : undefined}
            style={{
              width: 150,
              height: 150,
              borderRadius: 'var(--r-md)',
              border: '1px solid var(--c-line)',
              ...(qr && withCard ? { background: bgColor } : {}),
              display: 'grid',
              placeItems: 'center',
              padding: 8,
            }}
          >
            {qr ? (
              <svg viewBox={`0 0 ${qr.size} ${qr.size}`} width="100%" height="100%" aria-label="二维码预览">
                <path d={qr.path} fill={fgColor} />
              </svg>
            ) : (
              <span className="hint" style={{ fontSize: 11.5, textAlign: 'center' }}>
                请输入有效内容
              </span>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <label className="field" style={{ gap: 3 }}>
              <span className="hint" style={{ fontSize: 11.5 }}>尺寸（{unit}）</span>
              <input
                className="input"
                type="number"
                min={unit === 'm' ? 0.01 : 4}
                step={unit === 'm' ? 0.01 : 1}
                value={size}
                onChange={(e) => setSize(Number(e.target.value) || defaultSize)}
              />
            </label>

            <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
                <span>码色</span>
                <input
                  type="color"
                  value={fgColor}
                  onChange={(e) => setFgColor(e.target.value)}
                  style={{ width: 28, height: 24, border: 0, background: 'none', cursor: 'pointer' }}
                />
              </label>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                <input type="checkbox" checked={withCard} onChange={(e) => setWithCard(e.target.checked)} />
                <span>带底板</span>
              </label>

              {withCard && (
                <input
                  type="color"
                  value={bgColor}
                  onChange={(e) => setBgColor(e.target.value)}
                  title="底板颜色"
                  style={{ width: 28, height: 24, border: 0, background: 'none', cursor: 'pointer' }}
                />
              )}
            </div>

            <div className="hint" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
              生成纯矢量路径，支持无损放大、随时换色与真矢量 PDF / SVG / DXF 印刷输出。
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
