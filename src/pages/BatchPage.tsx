import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { createDesign, getDesign, getTemplate, listDesigns, listDoorOrders, listTemplates, saveDesign } from '../api.ts';
import { extractTemplateVariables, mergeTemplateWithRows, parseMergeCsv } from '../batch/data-merge.ts';
import { EmptyState, Icon, useToast } from '../components/ui.tsx';
import type { Design, Template } from '../shared/api-types.ts';
import type { DesignDocument } from '../shared/design-schema.ts';

const SAMPLE_CSV = `门店名称,活动标题,优惠价
城东旗舰店,春季焕新大促,¥99
科技园店,会员专享礼遇,¥129
万象城店,周年庆限时特惠,¥88`;

export function BatchPage() {
  const toast = useToast();
  const [name, setName] = useState('门牌订单');
  const [orders, setOrders] = useState<Pick<Design, 'id' | 'name'>[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [designs, setDesigns] = useState<Design[]>([]);
  const [mergeSourceId, setMergeSourceId] = useState('');
  const [mergeName, setMergeName] = useState('万能批量合并稿');
  const [csvText, setCsvText] = useState(SAMPLE_CSV);
  const [merging, setMerging] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    listDoorOrders()
      .then(setOrders)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
    listTemplates().then((list) => {
      setTemplates(list);
      if (list[0]) setMergeSourceId((prev) => prev || `tpl:${list[0].id}`);
    }).catch(() => {});
    listDesigns({ limit: 30 }).then(setDesigns).catch(() => {});
  }, []);

  const [mergeSourceDoc, setMergeSourceDoc] = useState<DesignDocument | null>(null);

  useEffect(() => {
    if (!mergeSourceId) {
      setMergeSourceDoc(null);
      return;
    }
    let alive = true;
    const req = mergeSourceId.startsWith('tpl:')
      ? getTemplate(mergeSourceId.slice(4)).then((t) => t.document)
      : mergeSourceId.startsWith('des:')
        ? getDesign(mergeSourceId.slice(4)).then((d) => d.document)
        : Promise.resolve(null);
    req.then((doc) => alive && setMergeSourceDoc(doc)).catch(() => alive && setMergeSourceDoc(null));
    return () => {
      alive = false;
    };
  }, [mergeSourceId]);

  const detectedVars = useMemo(() => (mergeSourceDoc ? extractTemplateVariables(mergeSourceDoc) : []), [mergeSourceDoc]);
  const parsedCsv = useMemo(() => parseMergeCsv(csvText), [csvText]);

  async function handleDataMerge() {
    if (!mergeSourceDoc || parsedCsv.rows.length === 0) return;
    setMerging(true);
    try {
      const mergedDoc = mergeTemplateWithRows(mergeSourceDoc, parsedCsv.rows);
      const created = await createDesign({
        name: mergeName.trim() || '批量合并稿',
        width: mergedDoc.canvas.width,
        height: mergedDoc.canvas.height,
        unit: mergedDoc.canvas.unit,
      });
      await saveDesign(created.id, {
        name: mergeName.trim() || '批量合并稿',
        document: mergedDoc,
        saveVersion: true,
        message: `万能数据合并 ×${parsedCsv.rows.length} 条`,
      });
      toast(`已批量生成 ${parsedCsv.rows.length} 个画板`, 'ok');
      navigate(`/editor/${created.id}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : '批量合并失败', 'error');
      setMerging(false);
    }
  }

  async function create() {
    setBusy(true);
    setError('');
    try {
      const design = await createDesign({ name: name.trim(), kind: 'door-order' });
      navigate('/editor/' + design.id + '?production=1');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">批量设计</h1>
          <p className="page-desc">支持「毫米门牌生产订单」与「万能模板变量数据合并（CSV → 多画板一键生成导出）」。</p>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-head">
          <div className="card-title">万能模板数据合并（Data Merge · CSV → 多画板）</div>
          <span className="hint" style={{ marginLeft: 'auto' }}>
            解析到 {parsedCsv.rows.length} 行数据 · {parsedCsv.headers.length} 个字段
          </span>
        </div>
        <div className="card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <select className="select" value={mergeSourceId} onChange={(e) => setMergeSourceId(e.target.value)} style={{ flex: '1 1 240px' }}>
              <optgroup label="模板库">
                {templates.map((t) => (
                  <option key={t.id} value={`tpl:${t.id}`}>
                    [模板] {t.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="已有设计稿">
                {designs.map((d) => (
                  <option key={d.id} value={`des:${d.id}`}>
                    [设计] {d.name}
                  </option>
                ))}
              </optgroup>
            </select>
            <input
              className="input"
              value={mergeName}
              onChange={(e) => setMergeName(e.target.value)}
              placeholder="批量产物名称"
              style={{ flex: '1 1 200px' }}
            />
            <button
              className="btn btn-primary"
              disabled={!mergeSourceDoc || parsedCsv.rows.length === 0 || merging}
              onClick={() => void handleDataMerge()}
            >
              <Icon name="grid" size={14} /> {merging ? '合并中…' : `一键生成 ${parsedCsv.rows.length} 个画板`}
            </button>
          </div>
          <div className="hint">
            模板中检测到变量：
            {detectedVars.length ? detectedVars.map((v) => ` {{${v}}}`).join('、') : ' 暂无显式 {{变量}} 占位符（可在文字中写 {{字段名}} 或节点绑定键）'}
          </div>
          <textarea
            className="input"
            rows={4}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            placeholder="粘贴 CSV 数据（首行为字段名，后续每行生成一个独立画板）…"
            style={{ height: 'auto', padding: 10, fontFamily: 'monospace', fontSize: 12.5 }}
          />
        </div>
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-head">
          <div className="card-title">新建门牌订单</div>
        </div>
        <div className="card-pad">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
            style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', maxWidth: 560 }}
          >
            <input
              className="input"
              aria-label="订单名称"
              placeholder="输入门牌订单名称…"
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
              style={{ flex: 1, minWidth: 220 }}
            />
            <button className="btn btn-primary" disabled={!name.trim() || busy}>
              <Icon name="plus" size={14} />
              {busy ? '创建中…' : '新建门牌订单'}
            </button>
          </form>
          {error && (
            <p role="alert" style={{ marginTop: 10, color: 'var(--c-danger)', fontSize: 12.5 }}>
              {error}
            </p>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <div className="card-title">最近门牌订单</div>
          <span className="hint" style={{ marginLeft: 'auto' }}>{orders.length} 个订单</span>
        </div>
        <div className="card-pad">
          {orders.length === 0 ? (
            <EmptyState icon="grid" title="暂无门牌订单" desc="在上方输入名称创建一个批量门牌订单，支持导入与逐项微调。" />
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 12 }}>
              {orders.map((o) => (
                <Link
                  key={o.id}
                  to={'/editor/' + o.id + '?production=1'}
                  className="tile"
                  style={{ padding: 14, flexDirection: 'row', alignItems: 'center', gap: 10 }}
                >
                  <div
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 'var(--r-sm)',
                      background: 'var(--c-brand-weak)',
                      color: 'var(--c-brand)',
                      display: 'grid',
                      placeItems: 'center',
                      flex: 'none',
                    }}
                  >
                    <Icon name="grid" size={16} />
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="tile-title" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {o.name}
                    </div>
                    <div className="tile-meta">进入制作与交付 →</div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
