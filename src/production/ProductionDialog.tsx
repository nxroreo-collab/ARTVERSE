import { useMemo, useState } from 'react';
import Papa from 'papaparse';
import { Modal } from '../components/ui.tsx';
import type { Asset } from '../shared/api-types.ts';
import type { DesignDocument, SceneNode } from '../shared/design-schema.ts';
import { pageToSvgString } from '../render/svg.ts';
import { downloadBlob } from '../export/exporter.ts';
import { columns, orderState, parseTable, previewOrder, readRows, sample } from './order.ts';
import { cutPath, expandStroke, repeatGrid, checkCuts } from './geometry.ts';
import type { Delivered } from './delivery.ts';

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
export function ProductionDialog({ doc, pageIndex, selected, assets, cache, onClose, apply }: Props) {
  const state = orderState(doc);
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
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [op, setOp] = useState<'union' | 'subtract' | 'intersect' | 'exclude'>('subtract');
  const [offset, setOffset] = useState(0),
    [cols, setCols] = useState(2),
    [rows, setRows] = useState(2),
    [gap, setGap] = useState(5);
  const page = doc.pages[pageIndex] ?? doc.pages[0];
  const nodes = page.nodes.filter((n) => selected.includes(n.id));
  const parsed = useMemo(() => {
    if (!csv.trim() || !state) return {};
    let header: string[] = [];
    try {
      const table = parseTable(csv);
      header = table[0] ?? [];
      const mapping = columns.map((c) => map[c] ?? header.indexOf(c));
      const records = readRows(table, mapping);
      const preview = previewOrder(doc, records, logo || undefined);
      const longest = records.reduce((a, b) => (a.cn.length + a.en.length > b.cn.length + b.en.length ? a : b));
      const i = preview.doc.pages.findIndex((p) => p.id === 'plate-' + encodeURIComponent(longest.key));
      return { header, mapping, preview, longest, svg: pageToSvgString(preview.doc, { pageIndex: i }) };
    } catch (e) {
      return { header, error: String(e) };
    }
  }, [csv, doc, map, logo, state]);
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
  async function deliver() {
    setBusy(true);
    setError('');
    setStatus('');
    try {
      if (state && (parsed.error || parsed.preview?.changes.length)) {
        throw Error('清单或母版有未应用的更改，请返回清单核对并应用');
      }
      const { deliveryItems, produce, deliveryZip } = await import('./delivery.ts');
      const items = deliveryItems(doc),
        results: Delivered[] = [],
        errors: string[] = [];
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
      const bytes = deliveryZip(results, state?.revision ?? 0);
      downloadBlob(
        new Blob([new Uint8Array(bytes)], { type: 'application/zip' }),
        '门牌交付-r' + (state?.revision ?? 0) + '.zip',
      );
      setStatus('交付完成 ' + results.length + ' 项，复用 ' + reused + ' 项');
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="制作与交付"
      wide
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="seg">
        {(state ? ['清单', '几何', '交付'] : ['几何', '交付']).map((t) => (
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
                  <select
                    value={map[c] ?? parsed.header!.indexOf(c)}
                    onChange={(e) => setMap({ ...map, [c]: Number(e.target.value) })}
                  >
                    <option value={-1}>未映射</option>
                    {parsed.header!.map((h, i) => (
                      <option key={i} value={i}>
                        {h}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          )}
          <label>
            统一标志　
            <select value={logo} onChange={(e) => setLogo(e.target.value)}>
              <option value="">无</option>
              {assets.map((a) => (
                <option key={a.id} value={a.url}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <small>
            S、M、L 对应三张母版。可在编辑器中更改母版设计，绑定文字使用双花括号字段。未列出的编号保留。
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
      {tab === '几何' && (
        <div className="production-form">
          <p>
            当前画板 {page.name}，已选 {nodes.length} 个对象。差集按图层顺序从底层对象扣除其余形状。
          </p>
          <label>
            布尔运算　
            <select value={op} onChange={(e) => setOp(e.target.value as typeof op)}>
              {Object.entries({ union: '并集', subtract: '差集', intersect: '交集', exclude: '异或' }).map(
                ([v, t]) => (
                  <option key={v} value={v}>
                    {t}
                  </option>
                ),
              )}
            </select>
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
            每块门牌输出转曲矢量 PDF、校稿 SVG 和独立刀线
            SVG，附尺寸、出血、数量及内容校验值清单。失败项修正后可重试。
          </p>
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
