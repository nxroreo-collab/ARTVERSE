/**
 * CAD（DXF / DWG）可视化导入配置弹窗：
 * - 支持选择或拖拽 .dxf（纯前端零依赖原生解析，支持 UTF-8 & GB18030 中文）及 .dwg（经本机 ODA 转换器桥接）
 * - 提供图层勾选、单位覆盖、适应画板 / 1:1 真实物理尺寸 / 1:N 工程比例尺、按图纸扩展画板尺寸、实时线框 SVG 预览
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { convertDwgToDxf, getCadCapabilities, type CadCapabilitiesDto } from '../api.ts';
import { CustomSelect, Icon, Modal } from '../components/ui.tsx';
import type { Page, SceneNode, Unit } from '../shared/design-schema.ts';
import { decodeDxfBytes } from './dxf-aci.ts';
import { importDxfToNodes, inspectDxf, renderDxfPreviewSvg, type DxfSummary } from './dxf-importer.ts';

export interface CadImportCommitPayload {
  fileName: string;
  nodes: SceneNode[];
  resizePageTo?: { width: number; height: number } | null;
}

export function CadImportDialog({
  page,
  docUnit,
  initialFile,
  onCommit,
  onClose,
}: {
  page: Page;
  docUnit: Unit;
  initialFile?: File | null;
  onCommit: (payload: CadImportCommitPayload) => void;
  onClose: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const initialLoadedRef = useRef<File | null>(null);
  const [caps, setCaps] = useState<CadCapabilitiesDto | null>(null);
  const [fileName, setFileName] = useState('');
  const [dxfText, setDxfText] = useState('');
  const [encoding, setEncoding] = useState<'utf-8' | 'gb18030'>('utf-8');
  const [summary, setSummary] = useState<DxfSummary | null>(null);
  const [checkedLayers, setCheckedLayers] = useState<Set<string>>(new Set());
  const [sourceUnit, setSourceUnit] = useState<'auto' | 'mm' | 'cm' | 'm' | 'inch'>('auto');
  const [fitMode, setFitMode] = useState<'fit' | 'real-1to1' | 'scale'>('fit');
  const [scaleDenom, setScaleDenom] = useState(10);
  const [resizePage, setResizePage] = useState(false);
  const [groupByLayer, setGroupByLayer] = useState(true);
  const [includeText, setIncludeText] = useState(true);
  const [strokeWidth, setStrokeWidth] = useState(docUnit === 'px' ? 1 : 0.4);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    getCadCapabilities().then(setCaps).catch(() => {});
  }, []);

  useEffect(() => {
    if (initialFile && initialLoadedRef.current !== initialFile) {
      initialLoadedRef.current = initialFile;
      void loadFile(initialFile);
    }
  }, [initialFile]);

  async function loadFile(file: File) {
    setError('');
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const decoded = decodeDxfBytes(bytes);

      let text = decoded.text;
      let enc = decoded.encoding;

      if (decoded.isDwg || file.name.toLowerCase().endsWith('.dwg')) {
        const converted = await convertDwgToDxf(file);
        text = converted.dxf;
        enc = 'utf-8';
      } else if (decoded.isBinaryDxf) {
        throw new Error('检测到二进制 DXF（AutoCAD Binary DXF）。请在 CAD 软件中「另存为 ASCII DXF（R12~2018）」后再导入。');
      }

      const info = inspectDxf(text);
      if (info.layers.length === 0) {
        throw new Error('未在该 CAD 文件中解析到可导入的几何实体，请确认文件为标准 ASCII DXF。');
      }

      setFileName(file.name);
      setDxfText(text);
      setEncoding(enc);
      setSummary(info);
      setCheckedLayers(new Set(info.layers.filter((l) => l.visible).map((l) => l.name)));
      if (info.layers.every((l) => !l.visible)) {
        setCheckedLayers(new Set(info.layers.map((l) => l.name)));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSummary(null);
      setDxfText('');
    } finally {
      setBusy(false);
    }
  }

  const selectedLayerList = useMemo(() => Array.from(checkedLayers), [checkedLayers]);

  const previewSvg = useMemo(() => {
    if (!dxfText || selectedLayerList.length === 0) return '';
    return renderDxfPreviewSvg(dxfText, selectedLayerList);
  }, [dxfText, selectedLayerList]);

  function toggleLayer(name: string) {
    setCheckedLayers((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  function handleImport() {
    if (!dxfText || selectedLayerList.length === 0) return;
    const imported = importDxfToNodes(dxfText, {
      targetRect: { x: page.x, y: page.y, width: page.width, height: page.height },
      docUnit,
      sourceUnit,
      fitMode,
      scaleDenominator: scaleDenom,
      selectedLayers: selectedLayerList,
      groupByLayer,
      defaultStrokeWidth: strokeWidth,
      includeText,
    });
    if (imported.nodes.length === 0) {
      setError('当前勾选图层下没有可导入图元');
      return;
    }
    onCommit({
      fileName: fileName || 'CAD图纸.dxf',
      nodes: imported.nodes,
      resizePageTo: resizePage && fitMode !== 'fit' ? imported.suggestedPageSize : null,
    });
    onClose();
  }

  return (
    <Modal
      title="导入 CAD 图纸（DXF / DWG）"
      wide
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            className="btn btn-primary"
            type="button"
            disabled={busy || !dxfText || selectedLayerList.length === 0}
            onClick={handleImport}
          >
            <Icon name="upload" size={14} /> 导入 {selectedLayerList.length} 个图层到画布
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <input
          ref={fileRef}
          type="file"
          accept=".dxf,.dwg,application/dxf,image/vnd.dxf"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void loadFile(f);
          }}
        />

        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files?.[0];
            if (f) void loadFile(f);
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            padding: '12px 14px',
            borderRadius: 'var(--r-md)',
            border: '1.5px dashed var(--c-line-strong)',
            background: 'var(--c-surface-2)',
          }}
        >
          <button className="btn btn-primary btn-sm" type="button" disabled={busy} onClick={() => fileRef.current?.click()}>
            <Icon name="upload" size={14} /> {busy ? '解析中…' : '选择 DXF / DWG 文件'}
          </button>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 600, fontSize: 13 }}>
              {fileName || '支持直接拖入 ASCII DXF（R12~R2018+，自动识别 GBK/UTF-8 中文）与 DWG'}
            </div>
            <div className="hint" style={{ fontSize: 11.5 }}>
              原生支持 DXF 全实体（折线/圆弧凸度/样条/块/文字）；本机 DWG 直转：{caps?.dwgConverterAvailable ? '已就绪 (ODA)' : '未检测到 ODA 转换器（建议 CAD 另存 DXF）'}
            </div>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            style={{
              padding: '10px 12px',
              borderRadius: 'var(--r-sm)',
              border: '1px solid var(--c-danger)',
              background: 'rgba(239,68,68,0.08)',
              color: 'var(--c-danger)',
              fontSize: 12.5,
              whiteSpace: 'pre-wrap',
            }}
          >
            {error}
          </div>
        )}

        {summary && (
          <div style={{ display: 'grid', gridTemplateColumns: '1.15fr 1fr', gap: 14, alignItems: 'start' }}>
            {/* 左：实时线框预览 + 图纸摘要 */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 12 }}>
                <span className="chip active">{summary.version}</span>
                <span className="chip">单位：{summary.detectedUnit === 'unknown' ? '未声明(默认mm)' : summary.detectedUnit}</span>
                <span className="chip">编码：{encoding}</span>
                {summary.boundsMm && (
                  <span className="chip">
                    原始尺寸：{summary.boundsMm.width} × {summary.boundsMm.height} mm
                  </span>
                )}
              </div>

              <div
                style={{
                  height: 260,
                  borderRadius: 'var(--r-md)',
                  border: '1px solid var(--c-line)',
                  background: previewSvg ? '#ffffff' : 'var(--c-surface-2)',
                  overflow: 'hidden',
                  display: 'grid',
                  placeItems: 'center',
                }}
              >
                {previewSvg ? (
                  <img
                    alt="CAD 线框预览"
                    style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                    src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(previewSvg)}
                  />
                ) : (
                  <span className="hint">请至少勾选一个 CAD 图层</span>
                )}
              </div>

              <div className="hint" style={{ fontSize: 11.5 }}>
                图元统计：
                {Object.entries(summary.entityCounts)
                  .map(([k, v]) => `${k}×${v}`)
                  .join(' · ')}
              </div>
            </div>

            {/* 右：图层选择 + 尺寸与比例参数 */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <strong style={{ fontSize: 13 }}>CAD 图层筛选（{selectedLayerList.length}/{summary.layers.length}）</strong>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setCheckedLayers(new Set(summary.layers.map((l) => l.name)))}
                  >
                    全选
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setCheckedLayers(new Set())}>
                    清空
                  </button>
                </div>
              </div>

              <div
                style={{
                  maxHeight: 148,
                  overflowY: 'auto',
                  border: '1px solid var(--c-line)',
                  borderRadius: 'var(--r-sm)',
                  padding: 6,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                {summary.layers.map((l) => (
                  <label
                    key={l.name}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, padding: '2px 4px', cursor: 'pointer' }}
                  >
                    <input type="checkbox" checked={checkedLayers.has(l.name)} onChange={() => toggleLayer(l.name)} />
                    <span
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: 99,
                        background: l.color,
                        border: '1px solid rgba(0,0,0,0.18)',
                        flex: 'none',
                      }}
                    />
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.name}</span>
                    <span className="hint">{l.entityCount}</span>
                  </label>
                ))}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <label style={{ fontSize: 12 }}>
                  源图纸单位
                  <CustomSelect
                    ariaLabel="源图纸单位"
                    value={sourceUnit}
                    options={[
                      { value: 'auto', label: `自动（${summary.detectedUnit === 'unknown' ? '默认 mm' : summary.detectedUnit}）` },
                      { value: 'mm', label: '毫米 (mm)' },
                      { value: 'cm', label: '厘米 (cm)' },
                      { value: 'm', label: '米 (m)' },
                      { value: 'inch', label: '英寸 (inch)' },
                    ]}
                    onChange={(v) => setSourceUnit(v as typeof sourceUnit)}
                  />
                </label>

                <label style={{ fontSize: 12 }}>
                  落位与比例
                  <CustomSelect
                    ariaLabel="落位与比例"
                    value={fitMode}
                    options={[
                      { value: 'fit', label: '自适应居中画板' },
                      { value: 'real-1to1', label: '1:1 真实物理尺寸' },
                      { value: 'scale', label: '工程比例尺 (1:N)' },
                    ]}
                    onChange={(v) => setFitMode(v as typeof fitMode)}
                  />
                </label>

                {fitMode === 'scale' && (
                  <label style={{ fontSize: 12 }}>
                    比例分母 (1:N)
                    <input
                      className="input"
                      type="number"
                      min={1}
                      value={scaleDenom}
                      onChange={(e) => setScaleDenom(Math.max(1, Number(e.target.value) || 10))}
                    />
                  </label>
                )}

                <label style={{ fontSize: 12 }}>
                  默认线宽 ({docUnit})
                  <input
                    className="input"
                    type="number"
                    min={0.1}
                    step={0.1}
                    value={strokeWidth}
                    onChange={(e) => setStrokeWidth(Math.max(0.1, Number(e.target.value) || 0.4))}
                  />
                </label>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input type="checkbox" checked={groupByLayer} onChange={(e) => setGroupByLayer(e.target.checked)} />
                  按 CAD 图层自动编组（保留图层名）
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input type="checkbox" checked={includeText} onChange={(e) => setIncludeText(e.target.checked)} />
                  导入 CAD 文字与多行标注（自动清洗控制码）
                </label>
                {fitMode !== 'fit' && (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input type="checkbox" checked={resizePage} onChange={(e) => setResizePage(e.target.checked)} />
                    同步按图纸尺寸自动调整当前画板大小
                  </label>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
