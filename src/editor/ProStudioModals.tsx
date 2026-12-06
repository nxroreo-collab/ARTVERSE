/**
 * 编辑器专业扩展弹窗与绘图浮条集合：
 * - DrawToolbarStrip：自由绘图模式/画笔工具顶栏（笔刷预设、粗细、防抖、对称尺、透视网、新建像素层）
 * - ArrayDialog：线性 / 网格 / 环形阵列复制
 * - OffsetPathDialog：矢量路径外扩/内缩偏移（贴纸白边/发光字围边/刀版）
 * - MagicResizeDialog：一键多尺寸智能延展
 * - AiCopilotModal：AI 局部指令改稿 + 离线版式体检（Design Lint）一键修复
 * - BrandApplyModal：一键应用品牌中心规范换肤
 */
import { useMemo, useState } from 'react';
import type { DesignDocument, SceneNode } from '../shared/design-schema.ts';
import { editAiDesign, type BrandKitDto } from '../api.ts';
import { applyAiInstructionToDoc, autoFixDesignLint, runDesignLint } from '../ai/compiler.ts';
import { applyMagicResize, MAGIC_RESIZE_PRESETS } from '../ai/magic-resize.ts';
import { createGridArray, createLinearArray, createRadialArray } from './array-ops.ts';
import { offsetNodeToPath } from './vector-engine.ts';
import { Icon, Modal, Seg } from '../components/ui.tsx';
import type { EditorStore } from './store.ts';
import type { DrawRulerMode, DrawSettings, EditorPrefs, Tool } from './types.ts';
import { withPageNodes } from './ops.ts';

/* ------------------------------------------------------------------ 1. 绘图笔刷与辅助尺浮条 */

const RULER_LABELS: { value: DrawRulerMode; label: string }[] = [
  { value: 'none', label: '关闭尺' },
  { value: 'mirror-v', label: '左右镜像' },
  { value: 'mirror-h', label: '上下镜像' },
  { value: 'quad', label: '四象限' },
  { value: 'radial', label: '万花筒' },
  { value: 'perspective-1', label: '1点透视' },
  { value: 'perspective-2', label: '2点透视' },
  { value: 'isometric', label: '2.5D等距' },
];

export function DrawToolbarStrip({
  tool,
  onSelectTool,
  prefs,
  setPrefs,
  onNewRasterLayer,
}: {
  tool: Tool;
  onSelectTool: (t: Tool) => void;
  prefs: EditorPrefs;
  setPrefs: (p: EditorPrefs) => void;
  onNewRasterLayer: () => void;
}) {
  const draw = prefs.draw;
  const patchDraw = (p: Partial<DrawSettings>) => setPrefs({ ...prefs, draw: { ...draw, ...p } });

  return (
    <div className="draw-strip" data-draw-strip="1" role="toolbar" aria-label="绘图笔刷与辅助尺">
      <div className="draw-strip-group">
        <button type="button" className={`chip ${tool === 'pencil' ? 'active' : ''}`} onClick={() => onSelectTool('pencil')}>
          铅笔 (N)
        </button>
        <button type="button" className={`chip ${tool === 'brush' ? 'active' : ''}`} onClick={() => onSelectTool('brush')}>
          压感矢量笔 (B)
        </button>
        <button type="button" className={`chip ${tool === 'pixelBrush' ? 'active' : ''}`} onClick={() => onSelectTool('pixelBrush')}>
          像素笔 (M)
        </button>
        <button type="button" className={`chip ${tool === 'pixelEraser' ? 'active' : ''}`} onClick={() => onSelectTool('pixelEraser')}>
          橡皮 (E)
        </button>
        <button type="button" className="btn btn-sm" onClick={onNewRasterLayer} title="新建透明像素绘画层">
          + 像素层
        </button>
      </div>

      <span className="fctx-sep" />

      <label className="draw-strip-field" title="笔触颜色">
        <input
          type="color"
          value={draw.strokeColor}
          onChange={(e) => patchDraw({ strokeColor: e.target.value })}
          style={{ width: 24, height: 24, border: 0, background: 'none', cursor: 'pointer' }}
        />
      </label>

      <label className="draw-strip-field">
        <span>粗细 {draw.strokeWidth}</span>
        <input
          type="range"
          min={1}
          max={64}
          value={draw.strokeWidth}
          onChange={(e) => patchDraw({ strokeWidth: Number(e.target.value) })}
          style={{ width: 72 }}
        />
      </label>

      <label className="draw-strip-field" title="绳索防抖强度（鼠标也能画出丝滑长弧）">
        <span>防抖 {draw.stabilizer}%</span>
        <input
          type="range"
          min={0}
          max={100}
          value={draw.stabilizer}
          onChange={(e) => patchDraw({ stabilizer: Number(e.target.value) })}
          style={{ width: 66 }}
        />
      </label>

      {(tool === 'brush' || prefs.workspaceMode === 'draw') && (
        <select
          className="select"
          aria-label="笔刷预设"
          value={draw.brushPreset}
          onChange={(e) => patchDraw({ brushPreset: e.target.value as DrawSettings['brushPreset'] })}
          style={{ width: 96, height: 28, fontSize: 12 }}
        >
          <option value="round">圆头压感</option>
          <option value="calligraphy">45° 书法</option>
          <option value="marker">宽头马克</option>
          <option value="dry">干笔飞白</option>
        </select>
      )}

      <span className="fctx-sep" />

      <label className="draw-strip-field">
        <span>辅助尺</span>
        <select
          className="select"
          aria-label="辅助绘图尺"
          value={draw.rulerMode}
          onChange={(e) => patchDraw({ rulerMode: e.target.value as DrawRulerMode })}
          style={{ width: 96, height: 28, fontSize: 12 }}
        >
          {RULER_LABELS.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
      </label>

      {draw.rulerMode === 'radial' && (
        <label className="draw-strip-field">
          <span>{draw.radialSegments} 瓣</span>
          <input
            type="range"
            min={3}
            max={24}
            value={draw.radialSegments}
            onChange={(e) => patchDraw({ radialSegments: Number(e.target.value) })}
            style={{ width: 58 }}
          />
        </label>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ 2. 阵列复制弹窗 */

export function ArrayDialog({
  store,
  pageIndex,
  selectedIds,
  onSelect,
  onClose,
}: {
  store: EditorStore;
  pageIndex: number;
  selectedIds: string[];
  onSelect: (ids: string[]) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<'linear' | 'grid' | 'radial'>('grid');
  const [count, setCount] = useState(5);
  const [dx, setDx] = useState(80);
  const [dy, setDy] = useState(0);
  const [rotateStep, setRotateStep] = useState(0);
  const [cols, setCols] = useState(3);
  const [rows, setRows] = useState(3);
  const [gapX, setGapX] = useState(20);
  const [gapY, setGapY] = useState(20);
  const [radialCount, setRadialCount] = useState(8);
  const [radius, setRadius] = useState(120);
  const [rotateItems, setRotateItems] = useState(true);

  function apply() {
    const nodes = store.doc.pages[pageIndex]?.nodes ?? [];
    const res =
      mode === 'linear'
        ? createLinearArray(nodes, selectedIds, { count, dx, dy, rotateStep })
        : mode === 'grid'
          ? createGridArray(nodes, selectedIds, { cols, rows, gapX, gapY })
          : createRadialArray(nodes, selectedIds, { count: radialCount, radius, rotateItems });
    if (res.newIds.length > 0) {
      store.commit((d) => withPageNodes(d, res.nodes, pageIndex), `阵列复制 (${mode})`);
      onSelect([...selectedIds, ...res.newIds]);
    }
    onClose();
  }

  return (
    <Modal
      title="阵列复制与重复网格"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" onClick={apply}>
            生成阵列
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <Seg
          value={mode}
          options={[
            { value: 'grid' as const, label: '二维网格' },
            { value: 'linear' as const, label: '线性递增' },
            { value: 'radial' as const, label: '环形放射' },
          ]}
          onChange={setMode}
        />

        {mode === 'grid' && (
          <div className="form-grid cols-2">
            <label>
              <span className="hint">列数</span>
              <input className="input" type="number" min={1} max={30} value={cols} onChange={(e) => setCols(Number(e.target.value) || 1)} />
            </label>
            <label>
              <span className="hint">行数</span>
              <input className="input" type="number" min={1} max={30} value={rows} onChange={(e) => setRows(Number(e.target.value) || 1)} />
            </label>
            <label>
              <span className="hint">水平间距</span>
              <input className="input" type="number" value={gapX} onChange={(e) => setGapX(Number(e.target.value) || 0)} />
            </label>
            <label>
              <span className="hint">垂直间距</span>
              <input className="input" type="number" value={gapY} onChange={(e) => setGapY(Number(e.target.value) || 0)} />
            </label>
          </div>
        )}

        {mode === 'linear' && (
          <div className="form-grid cols-2">
            <label>
              <span className="hint">新增副本数</span>
              <input className="input" type="number" min={1} max={100} value={count} onChange={(e) => setCount(Number(e.target.value) || 1)} />
            </label>
            <label>
              <span className="hint">步进旋转 (°)</span>
              <input className="input" type="number" value={rotateStep} onChange={(e) => setRotateStep(Number(e.target.value) || 0)} />
            </label>
            <label>
              <span className="hint">X 步进位移</span>
              <input className="input" type="number" value={dx} onChange={(e) => setDx(Number(e.target.value) || 0)} />
            </label>
            <label>
              <span className="hint">Y 步进位移</span>
              <input className="input" type="number" value={dy} onChange={(e) => setDy(Number(e.target.value) || 0)} />
            </label>
          </div>
        )}

        {mode === 'radial' && (
          <div className="form-grid cols-2">
            <label>
              <span className="hint">总个数（含原件）</span>
              <input className="input" type="number" min={2} max={120} value={radialCount} onChange={(e) => setRadialCount(Number(e.target.value) || 2)} />
            </label>
            <label>
              <span className="hint">分布半径</span>
              <input className="input" type="number" min={1} value={radius} onChange={(e) => setRadius(Number(e.target.value) || 10)} />
            </label>
            <label style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', gap: 8 }}>
              <input type="checkbox" checked={rotateItems} onChange={(e) => setRotateItems(e.target.checked)} />
              <span>副本随圆周角度自动旋转（适合花瓣/徽章/刻度）</span>
            </label>
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ 3. 路径偏移（外扩/内缩）弹窗 */

export function OffsetPathDialog({
  store,
  pageIndex,
  node,
  onCreated,
  onClose,
}: {
  store: EditorStore;
  pageIndex: number;
  node: SceneNode;
  onCreated: (id: string) => void;
  onClose: () => void;
}) {
  const unit = store.doc.canvas.unit;
  const [delta, setDelta] = useState(unit === 'mm' ? 3 : 12);
  const [join, setJoin] = useState<'round' | 'miter' | 'square'>('round');
  const [asCutLine, setAsCutLine] = useState(false);

  function apply() {
    const created = offsetNodeToPath(node, delta, join);
    if (!created) return onClose();
    const finalNode = asCutLine
      ? {
          ...created,
          name: '刀线',
          spotColor: 'CutContour',
          fill: { kind: 'none' as const },
          stroke: { color: '#ef4444', width: unit === 'mm' ? 0.5 : 1.5 },
        }
      : created;
    store.commit((d) => {
      const list = d.pages[pageIndex].nodes;
      const idx = list.findIndex((n) => n.id === node.id);
      const next = [...list];
      // 外扩路径默认放在原件正下方，方便直接呈现贴纸白边/发光字围边
      if (delta > 0 && idx >= 0) next.splice(idx, 0, finalNode);
      else next.push(finalNode);
      return withPageNodes(d, next, pageIndex);
    }, '路径偏移');
    onCreated(finalNode.id);
    onClose();
  }

  return (
    <Modal
      title="路径偏移（外扩白边 / 内缩 / 刀版轮廓）"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" onClick={apply}>
            生成偏移路径
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <label>
          <span className="hint">偏移距离（{unit}，正值外扩，负值内缩）</span>
          <input className="input" type="number" step={0.5} value={delta} onChange={(e) => setDelta(Number(e.target.value))} />
        </label>
        <div>
          <div className="hint" style={{ marginBottom: 6 }}>转角连接样式</div>
          <Seg
            value={join}
            options={[
              { value: 'round' as const, label: '圆角连接' },
              { value: 'miter' as const, label: '尖角连接' },
              { value: 'square' as const, label: '斜切连接' },
            ]}
            onChange={setJoin}
          />
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={asCutLine} onChange={(e) => setAsCutLine(e.target.checked)} />
          <span>标记为「CutContour 切割刀版层」（红色无填充，导出 DXF 自动分至刀版层）</span>
        </label>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ 4. 智能多尺寸延展弹窗 */

export function MagicResizeDialog({
  store,
  pageIndex,
  onDone,
  onClose,
}: {
  store: EditorStore;
  pageIndex: number;
  onDone: (firstAddedIndex: number, count: number) => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(['square', 'wx-cover']));

  function toggle(key: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function run() {
    const targets = MAGIC_RESIZE_PRESETS.filter((p) => picked.has(p.key));
    if (targets.length === 0) return;
    const res = applyMagicResize(store.doc, pageIndex, targets);
    store.commit(() => res.doc, `智能延展 ×${targets.length} 尺寸`);
    if (res.addedIndices.length > 0) onDone(res.addedIndices[0], res.addedIndices.length);
    onClose();
  }

  return (
    <Modal
      title="Magic Resize · 智能多尺寸一键延展"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={picked.size === 0} onClick={run}>
            <Icon name="sparkles" size={14} /> 派生 {picked.size} 个适配画板
          </button>
        </>
      }
    >
      <div className="hint" style={{ marginBottom: 10 }}>
        系统将按元素角色（背景、标题、视觉主体、落款）重新排布，保留安全边距并防止文字与图片变形。
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        {MAGIC_RESIZE_PRESETS.map((p) => {
          const active = picked.has(p.key);
          return (
            <button
              key={p.key}
              type="button"
              onClick={() => toggle(p.key)}
              style={{
                textAlign: 'left',
                padding: '10px 12px',
                borderRadius: 'var(--r-sm)',
                border: `1.5px solid ${active ? 'var(--c-brand)' : 'var(--c-line)'}`,
                background: active ? 'var(--c-brand-weak)' : 'var(--c-surface-2)',
                cursor: 'pointer',
              }}
            >
              <div style={{ fontWeight: 600, fontSize: 13 }}>{p.name}</div>
              <div className="hint" style={{ fontSize: 11.5 }}>
                {p.width} × {p.height} · {p.note}
              </div>
            </button>
          );
        })}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ 5. AI 副驾与版式体检弹窗 */

export function AiCopilotModal({
  store,
  pageIndex,
  selectedIds,
  onToast,
  onClose,
}: {
  store: EditorStore;
  pageIndex: number;
  selectedIds: string[];
  onToast: (msg: string, kind?: 'ok' | 'error' | 'info') => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<'edit' | 'lint'>('edit');
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<{ prompt: string; summary: string; source: string }[]>([]);
  const lintIssues = useMemo(() => runDesignLint(store.doc, pageIndex), [store.doc, pageIndex]);

  async function runEdit(cmdText?: string) {
    const text = (cmdText ?? instruction).trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      let nextDoc: DesignDocument;
      let summary: string;
      let source = 'offline-compiler';
      try {
        const res = await editAiDesign({
          document: store.doc,
          pageIndex,
          selectedIds,
          instruction: text,
        });
        nextDoc = res.document;
        summary = res.fallbackReason ? `${res.summary}（${res.fallbackReason}）` : res.summary;
        source = res.source;
      } catch {
        const local = applyAiInstructionToDoc(store.doc, pageIndex, selectedIds, text);
        nextDoc = local.doc;
        summary = local.summary;
      }
      store.commit(() => nextDoc, `AI 改稿：${text.slice(0, 12)}`);
      setHistory((prev) => [{ prompt: text, summary, source }, ...prev].slice(0, 6));
      onToast(summary, 'ok');
      setInstruction('');
    } finally {
      setBusy(false);
    }
  }

  function runFixLint() {
    const res = autoFixDesignLint(store.doc, pageIndex);
    if (res.fixedCount > 0) {
      store.commit(() => res.doc, `版式体检自动修复 (${res.fixedCount})`);
      onToast(`已自动修复 ${res.fixedCount} 处版式问题`, 'ok');
    } else {
      onToast('当前画板版式非常整洁，无需修复', 'info');
    }
  }

  return (
    <Modal title="AI 设计副驾 & 智能版式体检" wide onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <Seg
          value={tab}
          options={[
            { value: 'edit' as const, label: `AI 局部精修 (${selectedIds.length ? `已选 ${selectedIds.length} 项` : '整页'})` },
            { value: 'lint' as const, label: `版式体检 (${lintIssues.length})` },
          ]}
          onChange={setTab}
        />

        {tab === 'edit' ? (
          <>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className="input"
                autoFocus
                disabled={busy}
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void runEdit()}
                placeholder="输入指令，例如：改成大促红橙配色并放大张力加白色描边、增加阴影和圆角…"
              />
              <button className="btn btn-primary" disabled={busy || !instruction.trim()} onClick={() => void runEdit()}>
                <Icon name="sparkles" size={14} /> {busy ? '改稿中…' : '应用'}
              </button>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {['大促红橙 + 白描边', '科技蓝紫渐变 + 阴影', '黑金高端质感', '放大张力 + 水平居中', '柔和圆角 + 立体投影'].map((preset) => (
                <button key={preset} type="button" className="chip" disabled={busy} style={{ cursor: 'pointer' }} onClick={() => void runEdit(preset)}>
                  {preset}
                </button>
              ))}
            </div>
            {history.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 160, overflowY: 'auto' }}>
                {history.map((item, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 'var(--r-sm)',
                      border: '1px solid var(--c-line)',
                      background: 'var(--c-surface-2)',
                      fontSize: 12,
                    }}
                  >
                    <div style={{ fontWeight: 600 }}>指令：{item.prompt}</div>
                    <div className="hint">
                      {item.summary} · {item.source}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="hint">所有 AI 局部修改均直接写入文档并进入撤销栈，随时可按 Ctrl+Z 一键回退。</div>
          </>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span className="hint">纯本地毫秒扫描对比度、文字溢出、字体统一性与安全呼吸边距</span>
              <button className="btn btn-primary btn-sm" disabled={lintIssues.length === 0} onClick={runFixLint}>
                一键全部修复
              </button>
            </div>
            {lintIssues.length === 0 ? (
              <div className="card card-pad" style={{ textAlign: 'center', color: 'var(--c-ok)', fontWeight: 600 }}>
                ✓ 体检满分：当前画板无溢出、无低对比度、无贴边风险
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 280, overflowY: 'auto' }}>
                {lintIssues.map((it) => (
                  <div
                    key={it.id}
                    style={{
                      padding: '8px 12px',
                      borderRadius: 'var(--r-sm)',
                      border: '1px solid var(--c-line)',
                      background: 'var(--c-surface-2)',
                      fontSize: 12.5,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <span style={{ color: it.level === 'warn' ? 'var(--c-warn)' : 'var(--c-brand)', fontWeight: 700 }}>
                      {it.level === 'warn' ? '⚠' : 'ℹ'}
                    </span>
                    <span>{it.message}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ 6. 品牌一键换肤工具函数 */

export function applyBrandKitToDocument(doc: DesignDocument, brand: BrandKitDto): DesignDocument {
  const primary = brand.colors.find((c) => c.role === 'primary')?.hex ?? '#7c3aed';
  const secondary = brand.colors.find((c) => c.role === 'secondary')?.hex ?? '#06b6d4';
  const accent = brand.colors.find((c) => c.role === 'accent')?.hex ?? '#f59e0b';
  const bg = brand.colors.find((c) => c.role === 'bg')?.hex ?? '#ffffff';
  const ink = brand.colors.find((c) => c.role === 'ink')?.hex ?? '#0f172a';
  const fontFamily = brand.fonts[0] || '"Microsoft YaHei", sans-serif';

  const recolorTree = (nodes: SceneNode[]): SceneNode[] =>
    nodes.map((n): SceneNode => {
      if (n.type === 'group' || n.type === 'bool') {
        return { ...n, children: recolorTree(n.children) };
      }
      if (n.type === 'text') {
        const isDarkText = n.color.toLowerCase() !== '#ffffff' && n.color.toLowerCase() !== '#fff';
        return { ...n, fontFamily, ...(isDarkText ? { color: ink } : {}) };
      }
      if ('fill' in n) {
        const f = n.fill;
        if (f.kind === 'linear' && f.stops.length >= 2) {
          return {
            ...n,
            fill: {
              ...f,
              stops: [
                { ...f.stops[0], color: primary },
                { ...f.stops[f.stops.length - 1], color: secondary },
              ],
            },
          } as SceneNode;
        }
        if (f.kind === 'solid' && n.semanticRole === 'cta') {
          return { ...n, fill: { kind: 'solid', color: primary } } as SceneNode;
        }
        if (f.kind === 'solid' && n.semanticRole === 'badge') {
          return { ...n, fill: { kind: 'solid', color: accent } } as SceneNode;
        }
      }
      return n;
    });

  return {
    ...doc,
    styles: {
      colors: {
        ...doc.styles.colors,
        'brand-primary': primary,
        'brand-secondary': secondary,
        'brand-accent': accent,
        'brand-bg': bg,
        'brand-ink': ink,
      },
    },
    pages: doc.pages.map((p) => ({
      ...p,
      background: p.background.kind === 'solid' ? { kind: 'solid', color: bg } : p.background,
      nodes: recolorTree(p.nodes),
    })),
    metadata: { ...doc.metadata, brandId: brand.id },
  };
}
