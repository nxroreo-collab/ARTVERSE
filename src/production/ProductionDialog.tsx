import { useEffect, useMemo, useState } from 'react';
import Papa from 'papaparse';
import { CustomSelect, Modal } from '../components/ui.tsx';
import type { Asset } from '../shared/api-types.ts';
import { translateNode, type DesignDocument, type SceneNode } from '../shared/design-schema.ts';
import { pageToSvgString } from '../render/svg.ts';
import { downloadBlob } from '../export/exporter.ts';
import { buildDxfFromDocument } from '../export/dxf.ts';
import { columns, deliveryItems, extractOrderMasters, orderState, parseTable, previewOrder, readRows, sample } from './order.ts';
import { cutPath, expandStroke, repeatGrid, checkCuts } from './geometry.ts';
import type { Delivered } from './delivery.ts';
import {
  SHEET_PRESETS,
  buildNestedDocument,
  partsFromDeliveryItems,
  renderNestingSheetSvg,
  type NestingResult,
} from './nesting.ts';
import { runNestingAsync } from '../workers/client.ts';
import { MATERIAL_PRESETS, bomToCsv, bomToPrintableHtml, buildProductionBom, type MaterialPricing } from './bom.ts';

export type DeliveryCache = Map<string, { signature: string; result: Delivered }>;
type Props = {
  doc: DesignDocument;
  pageIndex: number;
  selected: string[];
  assets: Asset[];
  cache: DeliveryCache;
  onClose: () => void;
  apply: (d: DesignDocument) => void;
};

const EMPTY_NESTING: NestingResult = {
  sheets: [],
  unplaced: [],
  totalParts: 0,
  placedParts: 0,
  sheetCount: 0,
  utilization: 0,
  usedAreaSqm: 0,
  sheetAreaSqm: 0,
  totalCutMeters: 0,
};

export function ProductionDialog({ doc, pageIndex, selected, assets, cache, onClose, apply }: Props) {
  const state = orderState(doc);
  const masters = useMemo(() => extractOrderMasters(doc), [doc]);
  const [tab, setTab] = useState(state ? '清单' : '几何');
  const [csv, setCsv] = useState(() =>
    state?.items.length
      ? Papa.unparse([
          Array.from(columns),
          ...state.items.map(({ row: r }) => [r.key, r.cn, r.en, r.size, r.arrow, r.quantity]),
        ])
      : '',
  );
  const [map, setMap] = useState<Record<string, number>>({});
  const [logo, setLogo] = useState(state?.logo ?? '');
  const [autoFitText, setAutoFitText] = useState(true);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  // 几何参数
  const [op, setOp] = useState<'union' | 'subtract' | 'intersect' | 'exclude'>('subtract');
  const [offset, setOffset] = useState(0);
  const [cols, setCols] = useState(2);
  const [rows, setRows] = useState(2);
  const [gap, setGap] = useState(5);

  // 拼版参数
  const [sheetPresetId, setSheetPresetId] = useState(SHEET_PRESETS[0].id);
  const [sheetW, setSheetW] = useState(SHEET_PRESETS[0].widthMm);
  const [sheetH, setSheetH] = useState(SHEET_PRESETS[0].heightMm);
  const [sheetMargin, setSheetMargin] = useState(SHEET_PRESETS[0].marginMm);
  const [sheetGap, setSheetGap] = useState(SHEET_PRESETS[0].gapMm);
  const [allowRotate, setAllowRotate] = useState(true);
  const [previewSheetIdx, setPreviewSheetIdx] = useState(0);

  // BOM 报价参数
  const [pricing, setPricing] = useState<MaterialPricing>(MATERIAL_PRESETS[0]);
  const [bundleExtras, setBundleExtras] = useState(true);

  const page = doc.pages[pageIndex] ?? doc.pages[0];
  const nodes = page.nodes.filter((n) => selected.includes(n.id));

  const parsed = useMemo(() => {
    if (!csv.trim() || !state) return {};
    let header: string[] = [];
    try {
      const table = parseTable(csv);
      header = table[0] ?? [];
      const mapping = columns.map((c) => map[c] ?? header.indexOf(c));
      const allowedSizes = masters.length ? masters.map((m) => m.sizeKey) : undefined;
      const records = readRows(table, mapping, allowedSizes);
      const preview = previewOrder(doc, records, logo || undefined, { autoFitText });
      const longest = records.reduce((a, b) => (a.cn.length + a.en.length > b.cn.length + b.en.length ? a : b));
      const i = preview.doc.pages.findIndex((p) => p.id === 'plate-' + encodeURIComponent(longest.key));
      return { header, mapping, preview, longest, svg: pageToSvgString(preview.doc, { pageIndex: i }) };
    } catch (e) {
      return { header, error: String(e) };
    }
  }, [csv, doc, map, logo, state, autoFitText, masters]);

  const currentItems = useMemo(() => {
    try {
      return deliveryItems(doc);
    } catch {
      return [];
    }
  }, [doc]);

  const [nesting, setNesting] = useState<NestingResult>(EMPTY_NESTING);
  const [nestingBusy, setNestingBusy] = useState(false);

  useEffect(() => {
    const parts = partsFromDeliveryItems(currentItems);
    if (parts.length === 0) {
      setNesting(EMPTY_NESTING);
      setNestingBusy(false);
      return;
    }
    let cancelled = false;
    setNestingBusy(true);
    void runNestingAsync(parts, {
      sheetWidthMm: sheetW,
      sheetHeightMm: sheetH,
      marginMm: sheetMargin,
      gapMm: sheetGap,
      allowRotate90: allowRotate,
      registrationMarks: true,
    })
      .then((res) => {
        if (!cancelled) setNesting(res);
      })
      .catch(() => {
        if (!cancelled) setNesting(EMPTY_NESTING);
      })
      .finally(() => {
        if (!cancelled) setNestingBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [currentItems, sheetW, sheetH, sheetMargin, sheetGap, allowRotate]);

  const bom = useMemo(
    () =>
      buildProductionBom(
        nesting,
        currentItems.map((it) => ({
          key: it.key,
          widthMm: it.page.width,
          heightMm: it.page.height,
          quantity: it.quantity,
        })),
        pricing,
      ),
    [nesting, currentItems, pricing],
  );

  function importCsv(text: string) {
    setCsv(text);
    setMap({});
    setError('');
    setStatus('');
  }

  function append(newNodes: SceneNode[]) {
    apply({ ...doc, pages: doc.pages.map((p) => (p === page ? { ...p, nodes: [...p.nodes, ...newNodes] } : p)) });
    setStatus('已添加 ' + newNodes.length + ' 个对象，可在编辑器撤销');
    setError('');
  }

  function run(action: () => void) {
    try {
      action();
    } catch (e) {
      setError(String(e));
    }
  }

  function selectSheetPreset(id: string) {
    setSheetPresetId(id);
    const p = SHEET_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setSheetW(p.widthMm);
    setSheetH(p.heightMm);
    setSheetMargin(p.marginMm);
    setSheetGap(p.gapMm);
    setPreviewSheetIdx(0);
  }

  function appendNestedPagesToDoc() {
    if (nesting.sheets.length === 0) {
      setError('当前没有可拼版的画板');
      return;
    }
    const nestedDoc = buildNestedDocument(doc, nesting, { registrationMarks: true, includeArtwork: false });
    const maxY = doc.pages.reduce((m, p) => Math.max(m, p.y + p.height), 0);
    const nextY = maxY + 260;
    const shiftedPages = nestedDoc.pages.map((p, idx) => {
      const dy = nextY - (p.y ?? 0);
      return {
        ...p,
        id: `nested-sheet-${Date.now().toString(36)}-${idx + 1}`,
        y: nextY,
        nodes: p.nodes.map((n) => translateNode(n, 0, dy)),
      };
    });
    apply({ ...doc, pages: [...doc.pages, ...shiftedPages] });
    setStatus(`已向文档追加 ${shiftedPages.length} 张标准板材拼版画板，可在编辑器继续精修或撤销`);
    setError('');
  }

  function downloadSheetDxf(sheetIndex: number) {
    const nestedDoc = buildNestedDocument(doc, nesting, { registrationMarks: true, includeArtwork: false });
    const dxf = buildDxfFromDocument(nestedDoc, { pageIndex: sheetIndex, cutOnly: false });
    downloadBlob(new Blob([dxf.dxf], { type: 'application/dxf' }), `整板切割-板${String(sheetIndex + 1).padStart(2, '0')}.dxf`);
    setStatus(`已导出第 ${sheetIndex + 1} 板切割 DXF（${dxf.entityCount} 条轮廓，图层：${dxf.layers.join('/')}）`);
  }

  async function deliver() {
    setBusy(true);
    setError('');
    setStatus('');
    try {
      if (state && (parsed.error || parsed.preview?.changes.length)) {
        throw Error('清单或母版有未应用的更改，请返回清单核对并应用');
      }
      const { deliveryItems: getItems, produce, deliveryZip } = await import('./delivery.ts');
      const items = getItems(doc);
      const results: Delivered[] = [];
      const errors: string[] = [];
      if (!items.length) throw Error('请先应用清单生成画板');
      let reused = 0;
      for (const [i, item] of items.entries()) {
        setStatus('正在检查并输出 ' + (i + 1) + ' / ' + items.length + ' · ' + item.key);
        const signature = JSON.stringify([item, doc.canvas, doc.styles, doc.textStyles, i]);
        try {
          const hit = cache.get(item.key);
          const result = hit?.signature === signature ? hit.result : await produce(doc, item, i);
          if (hit?.signature === signature) reused++;
          cache.set(item.key, { signature, result });
          results.push(result);
        } catch (e) {
          errors.push(item.key + ' · ' + String(e));
        }
      }
      if (errors.length) {
        setStatus('已缓存成功项 ' + results.length + ' / ' + items.length + '；修正后重试');
        throw Error(errors.join('\n'));
      }

      const encoder = new TextEncoder();
      const extraEntries: { name: string; data: Uint8Array }[] = [];
      if (bundleExtras && nesting.sheets.length > 0) {
        const nestedDoc = buildNestedDocument(doc, nesting, { registrationMarks: true, includeArtwork: false });
        nesting.sheets.forEach((sh, idx) => {
          const dxf = buildDxfFromDocument(nestedDoc, { pageIndex: idx, cutOnly: false });
          extraEntries.push({
            name: `整板拼版/板${String(sh.sheetIndex).padStart(2, '0')}-切割.dxf`,
            data: encoder.encode(dxf.dxf),
          });
        });
        extraEntries.push({ name: '成本BOM清单.csv', data: encoder.encode(bomToCsv(bom)) });
        extraEntries.push({
          name: '生产施工单.html',
          data: encoder.encode(bomToPrintableHtml(bom, nesting, String(doc.metadata.title || '标牌生产订单'))),
        });
      }

      const bytes = deliveryZip(results, state?.revision ?? 0, extraEntries);
      downloadBlob(
        new Blob([new Uint8Array(bytes)], { type: 'application/zip' }),
        '门牌交付-r' + (state?.revision ?? 0) + '.zip',
      );
      setStatus(
        '交付完成 ' +
          results.length +
          ' 项，复用 ' +
          reused +
          ' 项' +
          (extraEntries.length ? `（已附带 ${nesting.sheetCount} 张整板 DXF 与 BOM 施工单）` : ''),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const tabs = state ? ['清单', '拼版排料', '工单报价', '几何', '交付'] : ['几何', '拼版排料', '工单报价', '交付'];
  const activeSheet = nesting.sheets[Math.min(previewSheetIdx, Math.max(0, nesting.sheets.length - 1))];

  return (
    <Modal
      title="制作与交付"
      wide
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="seg">
        {tabs.map((t) => (
          <button
            className={'btn ' + (tab === t ? 'btn-primary' : '')}
            key={t}
            disabled={busy}
            onClick={() => {
              setTab(t);
              setError('');
              setStatus('');
            }}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === '清单' && (
        <div className="production-form">
          <label>
            导入 CSV{' '}
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f)
                  try {
                    importCsv(await f.text());
                  } catch (err) {
                    setError(String(err));
                  }
              }}
            />
          </label>
          <button className="btn" onClick={() => importCsv(sample)}>
            载入 80 块示例
          </button>
          <textarea
            aria-label="门牌清单"
            rows={6}
            value={csv}
            onChange={(e) => importCsv(e.target.value)}
            placeholder="编号,中文,英文,规格,方向,数量"
          />
          {!!parsed.header?.length && (
            <div className="production-fields">
              {columns.map((c) => (
                <label key={c}>
                  {c}
                  <CustomSelect
                    size="sm"
                    ariaLabel={c}
                    value={String(map[c] ?? parsed.header!.indexOf(c))}
                    options={[
                      { value: '-1', label: '未映射' },
                      ...parsed.header!.map((h, i) => ({ value: String(i), label: h })),
                    ]}
                    onChange={(v) => setMap({ ...map, [c]: Number(v) })}
                  />
                </label>
              ))}
            </div>
          )}
          <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <span>统一标志</span>
              <CustomSelect
                size="sm"
                ariaLabel="统一标志"
                style={{ width: 160 }}
                value={logo}
                options={[
                  { value: '', label: '无' },
                  ...assets.map((a) => ({ value: a.url, label: a.name })),
                ]}
                onChange={(v) => setLogo(v)}
              />
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input type="checkbox" checked={autoFitText} onChange={(e) => setAutoFitText(e.target.checked)} />
              超长文字自动缩字拟合
            </label>
          </div>
          <small>
            已识别母版规格：{masters.map((m) => `${m.sizeKey}(${m.width}×${m.height})`).join('、') || 'S、M、L'}。支持在编辑器中新增「母版 规格名」画板并使用 {'{{任意字段}}'} 绑定。
          </small>
          {parsed.error && <p role="alert">{parsed.error}</p>}
          {parsed.preview && (
            <>
              <div>
                待更新 {parsed.preview.changes.length} 块：{parsed.preview.changes.join('、') || '无'}
              </div>
              <div>最长文案预览 · {parsed.longest?.key}</div>
              <img
                alt="最长文案预览"
                width="300"
                src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(parsed.svg!)}
              />
              {parsed.preview.warnings.length > 0 && <p role="alert">{parsed.preview.warnings.join('；')}</p>}
              <button
                className="btn btn-primary"
                disabled={!parsed.preview.changes.length}
                onClick={() => {
                  apply(parsed.preview!.doc);
                  setStatus('已应用整批修改，可一次撤销');
                }}
              >
                应用清单
              </button>
            </>
          )}
        </div>
      )}

      {tab === '拼版排料' && (
        <div className="production-form">
          <div className="production-fields">
            <label>
              标准板材/卷材
              <CustomSelect
                size="sm"
                ariaLabel="标准板材/卷材"
                value={sheetPresetId}
                options={SHEET_PRESETS.map((p) => ({ value: p.id, label: p.name }))}
                onChange={(v) => selectSheetPreset(v)}
              />
            </label>
            <label>
              板宽 (mm)
              <input type="number" min={100} value={sheetW} onChange={(e) => setSheetW(Number(e.target.value) || 1220)} />
            </label>
            <label>
              板高 (mm)
              <input type="number" min={100} value={sheetH} onChange={(e) => setSheetH(Number(e.target.value) || 2440)} />
            </label>
            <label>
              留边 (mm)
              <input type="number" min={0} value={sheetMargin} onChange={(e) => setSheetMargin(Math.max(0, Number(e.target.value) || 0))} />
            </label>
            <label>
              刀缝间距 (mm)
              <input type="number" min={0} value={sheetGap} onChange={(e) => setSheetGap(Math.max(0, Number(e.target.value) || 0))} />
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <input type="checkbox" checked={allowRotate} onChange={(e) => setAllowRotate(e.target.checked)} />
              允许 90° 省料旋转
            </label>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 13 }}>
            {nestingBusy && <span className="chip">后台排料计算中…</span>}
            <span className="chip active">共 {nesting.placedParts} / {nesting.totalParts} 块</span>
            <span className="chip">耗板 <b>{nesting.sheetCount}</b> 张</span>
            <span className="chip">总利用率 <b>{(nesting.utilization * 100).toFixed(1)}%</b></span>
            <span className="chip">总切割 <b>{nesting.totalCutMeters} m</b></span>
            <span className="chip">净面积 <b>{nesting.usedAreaSqm.toFixed(2)} ㎡</b></span>
          </div>

          {nesting.unplaced.length > 0 && (
            <p role="alert">
              有 {nesting.unplaced.length} 项尺寸超过单张板材有效范围未能排入：{nesting.unplaced.map((u) => u.key).join('、')}
            </p>
          )}

          {activeSheet ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                {nesting.sheets.map((sh, idx) => (
                  <button
                    key={sh.sheetIndex}
                    type="button"
                    className={`btn btn-sm ${idx === previewSheetIdx ? 'btn-primary' : ''}`}
                    onClick={() => setPreviewSheetIdx(idx)}
                  >
                    第 {sh.sheetIndex} 板 ({sh.placements.length}块 · {(sh.utilization * 100).toFixed(0)}%)
                  </button>
                ))}
              </div>
              <div style={{ height: 260, background: 'var(--c-surface-2)', borderRadius: 8, padding: 8, display: 'flex', justifyContent: 'center' }}>
                <img
                  alt={`第 ${activeSheet.sheetIndex} 板排料图`}
                  style={{ maxHeight: '100%', maxWidth: '100%', objectFit: 'contain' }}
                  src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(renderNestingSheetSvg(activeSheet))}
                />
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="btn btn-primary" type="button" onClick={() => downloadSheetDxf(previewSheetIdx)}>
                  下载当前板切割 DXF
                </button>
                <button className="btn" type="button" onClick={appendNestedPagesToDoc}>
                  追加拼版画板进编辑器
                </button>
              </div>
            </div>
          ) : (
            <div className="hint">请先应用订单清单或确保文档包含毫米画板。</div>
          )}
        </div>
      )}

      {tab === '工单报价' && (
        <div className="production-form">
          <div className="production-fields">
            <label>
              工艺材质预设
              <CustomSelect
                size="sm"
                ariaLabel="工艺材质预设"
                value={pricing.id}
                options={MATERIAL_PRESETS.map((m) => ({ value: m.id, label: m.name }))}
                onChange={(v) => {
                  const found = MATERIAL_PRESETS.find((m) => m.id === v);
                  if (found) setPricing(found);
                }}
              />
            </label>
            <label>
              板材单价 (元/张)
              <input
                type="number"
                min={0}
                value={pricing.sheetPrice}
                onChange={(e) => setPricing({ ...pricing, sheetPrice: Math.max(0, Number(e.target.value) || 0) })}
              />
            </label>
            <label>
              画面打印 (元/㎡)
              <input
                type="number"
                min={0}
                value={pricing.printPricePerSqm}
                onChange={(e) => setPricing({ ...pricing, printPricePerSqm: Math.max(0, Number(e.target.value) || 0) })}
              />
            </label>
            <label>
              切割加工 (元/米)
              <input
                type="number"
                min={0}
                step="0.5"
                value={pricing.cutPricePerMeter}
                onChange={(e) => setPricing({ ...pricing, cutPricePerMeter: Math.max(0, Number(e.target.value) || 0) })}
              />
            </label>
            <label>
              辅材安装 (元/块)
              <input
                type="number"
                min={0}
                value={pricing.accessoryPerPiece}
                onChange={(e) => setPricing({ ...pricing, accessoryPerPiece: Math.max(0, Number(e.target.value) || 0) })}
              />
            </label>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, 1fr)',
              gap: 8,
              padding: 10,
              borderRadius: 8,
              border: '1px solid var(--c-line)',
              background: 'var(--c-surface-2)',
              fontSize: 12.5,
            }}
          >
            <div>板材费：<b>¥{bom.costs.sheetCost.toFixed(2)}</b></div>
            <div>画面费：<b>¥{bom.costs.printCost.toFixed(2)}</b></div>
            <div>切割费：<b>¥{bom.costs.cutCost.toFixed(2)}</b></div>
            <div>辅材费：<b>¥{bom.costs.accessoryCost.toFixed(2)}</b></div>
            <div style={{ gridColumn: '1 / -1', fontSize: 15, marginTop: 4 }}>
              预估总制作成本：<b style={{ color: 'var(--c-brand)' }}>¥ {bom.costs.totalCost.toFixed(2)}</b>（共 {bom.totalPieces} 块 / {bom.sheetCount} 张板 / 切割 {bom.totalCutMeters} m）
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              className="btn btn-primary"
              type="button"
              disabled={bom.totalPieces === 0}
              onClick={() => {
                const html = bomToPrintableHtml(bom, nesting, String(doc.metadata.title || '标牌生产订单'));
                downloadBlob(new Blob([html], { type: 'text/html;charset=utf-8' }), '生产施工单.html');
                setStatus('已导出 A4 车间生产施工单（HTML），浏览器打开即可直接打印');
              }}
            >
              导出车间施工单 (HTML)
            </button>
            <button
              className="btn"
              type="button"
              disabled={bom.totalPieces === 0}
              onClick={() => {
                downloadBlob(new Blob([bomToCsv(bom)], { type: 'text/csv;charset=utf-8' }), '成本BOM清单.csv');
                setStatus('已导出 UTF-8 BOM 成本清单（CSV）');
              }}
            >
              导出 BOM 报价表 (CSV)
            </button>
          </div>
        </div>
      )}

      {tab === '几何' && (
        <div className="production-form">
          <p>
            当前画板 {page.name}，已选 {nodes.length} 个对象。差集按图层顺序从底层对象扣除其余形状。
          </p>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span>布尔运算</span>
            <CustomSelect
              size="sm"
              ariaLabel="布尔运算"
              style={{ width: 120 }}
              value={op}
              options={[
                { value: 'union', label: '并集' },
                { value: 'subtract', label: '差集' },
                { value: 'intersect', label: '交集' },
                { value: 'exclude', label: '异或' },
              ]}
              onChange={(v) => setOp(v as typeof op)}
            />
          </label>
          <label>
            轮廓偏移（{doc.canvas.unit}）　
            <input type="number" step=".1" value={offset} onChange={(e) => setOffset(e.target.valueAsNumber)} />
          </label>
          <button
            className="btn"
            disabled={!nodes.length}
            onClick={() => run(() => append([cutPath(nodes, op, offset)]))}
          >
            生成独立刀线
          </button>
          <button
            className="btn"
            disabled={nodes.length !== 1}
            onClick={() => run(() => append([expandStroke(nodes[0])]))}
          >
            描边转轮廓副本
          </button>
          <button
            className="btn"
            disabled={nodes.length !== 1 || nodes[0].type !== 'bool'}
            onClick={() =>
              run(() => {
                const n = nodes[0];
                if (n.type !== 'bool') return;
                const path = { ...cutPath([n]), id: n.id, name: n.name, fill: n.fill, stroke: n.stroke };
                apply({
                  ...doc,
                  pages: doc.pages.map((p) =>
                    p === page ? { ...p, nodes: p.nodes.map((k) => (k === n ? path : k)) } : p,
                  ),
                });
                setStatus('已展开为实体路径');
              })
            }
          >
            展开布尔对象
          </button>
          <div className="production-fields">
            {[
              ['列', cols, setCols],
              ['行', rows, setRows],
              ['间距', gap, setGap],
            ].map(([key, val, set]) => (
              <label key={String(key)}>
                {String(key)}
                <input
                  type="number"
                  value={Number(val)}
                  onChange={(e) => (set as typeof setCols)(e.target.valueAsNumber)}
                />
              </label>
            ))}
          </div>
          <button
            className="btn"
            disabled={!nodes.length}
            onClick={() => run(() => append(repeatGrid(nodes, cols, rows, gap)))}
          >
            生成阵列
          </button>
          <button
            className="btn"
            onClick={() =>
              run(() => {
                checkCuts(page.nodes.filter((n) => n.name === '刀线'));
                setError('');
                setStatus('刀线闭合和重复边检查通过');
              })
            }
          >
            检查画板刀线
          </button>
        </div>
      )}

      {tab === '交付' && (
        <div className="production-form">
          <p>
            每块门牌输出转曲矢量 PDF、校稿 SVG 和独立刀线 SVG，附尺寸、出血、数量及内容校验值清单。失败项修正后可重试。
          </p>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input type="checkbox" checked={bundleExtras} onChange={(e) => setBundleExtras(e.target.checked)} />
            打包附带标准板整板切割 DXF（{nesting.sheetCount} 张）、BOM 报价表与车间施工工单
          </label>
          <button className="btn btn-primary" disabled={busy} onClick={() => void deliver()}>
            生成交付包
          </button>
        </div>
      )}

      {status && <p role="status">{status}</p>}
      {error && (
        <pre role="alert" style={{ whiteSpace: 'pre-wrap' }}>
          {error}
        </pre>
      )}
    </Modal>
  );
}
