import { useEffect, useMemo, useState } from 'react';
import type { Asset } from '../shared/api-types.ts';
import type { BoolOp, Effect, Paint, SceneNode, Stroke, TextNode, Unit } from '../shared/design-schema.ts';
import { CANVAS_PRESETS, findNode, nodeBounds, unionBounds } from '../shared/design-schema.ts';
import type { BlendMode } from '../shared/design-schema.ts';
import { Icon, Modal, useDialog, useToast } from '../components/ui.tsx';
import type { LeftTab } from './LeftPanel.tsx';
import {
  addGuidesBatchCommand,
  alignCommand,
  booleanCommand,
  clearGuidesCommand,
  clipMaskCommand,
  copyStyleCommand,
  createComponentCommand,
  deleteCommand,
  distributeCommand,
  duplicateCommand,
  flipCommand,
  groupCommand,
  hasStyleClipboard,
  moveToCommand,
  orderCommand,
  pasteStyleCommand,
  patchNodeCommand,
  replaceColorCommand,
  replaceTextCommand,
  resizeCommand,
  rotateByCommand,
  setLayoutCommand,
  setNoteCommand,
  stepRepeatCommand,
  toggleGuideLockCommand,
  ungroupCommand,
} from './commands.ts';
import { anchorFactors, generateGuidePresets, rectAnchorPoint, resizeRectByAnchor } from './geometry-aids.ts';
import { AnchorMatrix } from './WorkspaceTools.tsx';
import type { AlignKind } from './ops.ts';
import { patchTree, registerImageAsset, withPageNodes } from './ops.ts';
import {
  checkFontCoverageViaServer,
  documentWithOutlinedText,
  fontEntryToCssFamily,
  listFonts,
  suggestFontEntry,
  suggestReplacementFonts,
} from '../fonts/outline.ts';
import type { FontCoverageReport, ServerFontListEntry } from '../fonts/outline.ts';
import { buildTextStack } from './batch-text.ts';
import { measureTextBlock } from '../render/svg.ts';
import type { EditorStore } from './store.ts';
import type { EditorPrefs } from './types.ts';
import { ColorField, Group, NumField, Row, SelectField, TextArea, Toggle } from './inspector/controls.tsx';
import { BlendEditor, EffectsEditor, PaintEditor, StrokeEditor, TokenManager } from './inspector/style.tsx';

const TYPE_LABEL: Record<string, string> = {
  rect: '矩形',
  ellipse: '椭圆',
  line: '直线',
  text: '文字',
  image: '图片',
  polygon: '多边形',
  path: '路径',
  brushPath: '压感笔触',
  raster: '像素层',
  table: '数据表格',
  bool: '布尔',
  group: '编组',
};

const BOOL_LABEL: Record<BoolOp, string> = { union: '并集', subtract: '差集', intersect: '交集', exclude: '排除' };

function AlignIcon({ kind }: { kind: string }) {
  const bar = (x: number, y: number, w: number, h: number) => <rect key={`${x}-${y}`} x={x} y={y} width={w} height={h} rx={1} fill="currentColor" opacity={0.85} />;
  let body: React.ReactNode = null;
  switch (kind) {
    case 'left': body = [<rect key="l" x={2} y={2} width={1.6} height={12} fill="currentColor" />, bar(4, 4, 9, 3), bar(4, 9, 6, 3)]; break;
    case 'hcenter': body = [<rect key="l" x={7.2} y={2} width={1.6} height={12} fill="currentColor" />, bar(3, 4, 10, 3), bar(5, 9, 6, 3)]; break;
    case 'right': body = [<rect key="l" x={12.4} y={2} width={1.6} height={12} fill="currentColor" />, bar(3, 4, 9, 3), bar(6, 9, 6, 3)]; break;
    case 'top': body = [<rect key="l" x={2} y={2} width={12} height={1.6} fill="currentColor" />, bar(4, 4, 3, 9), bar(9, 4, 3, 6)]; break;
    case 'vcenter': body = [<rect key="l" x={2} y={7.2} width={12} height={1.6} fill="currentColor" />, bar(4, 3, 3, 10), bar(9, 5, 3, 6)]; break;
    case 'bottom': body = [<rect key="l" x={2} y={12.4} width={12} height={1.6} fill="currentColor" />, bar(4, 3, 3, 9), bar(9, 6, 3, 6)]; break;
    case 'dh': body = [bar(2, 4, 2.4, 8), bar(6.8, 4, 2.4, 8), bar(11.6, 4, 2.4, 8)]; break;
    case 'dv': body = [bar(4, 2, 8, 2.4), bar(4, 6.8, 8, 2.4), bar(4, 11.6, 8, 2.4)]; break;
  }
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      {body}
    </svg>
  );
}

const FONT_STACKS = [
  { value: '"Microsoft YaHei", "PingFang SC", sans-serif', label: '微软雅黑' },
  { value: '"SimSun", "Songti SC", serif', label: '宋体' },
  { value: '"SimHei", "Heiti SC", sans-serif', label: '黑体' },
  { value: '"KaiTi", "Kaiti SC", serif', label: '楷体' },
  { value: '"Source Han Sans SC", "Noto Sans CJK SC", sans-serif', label: '思源黑体' },
  { value: 'Georgia, "Times New Roman", serif', label: 'Georgia（西文）' },
  { value: 'Impact, "Arial Black", sans-serif', label: 'Impact（西文）' },
];

interface Props {
  store: EditorStore;
  pageIndex: number;
  selectedIds: string[];
  onSelect: (ids: string[]) => void;
  assets: Asset[];
  prefs: EditorPrefs;
  setPrefs: (p: EditorPrefs) => void;
  onSwitchLeftTab?: (tab: LeftTab) => void;
  onReplaceImageFile?: (nodeId: string) => void;
  externalAction?: { kind: 'batchText' | 'replaceText'; seq: number } | null;
}

export function Inspector({
  store,
  pageIndex,
  selectedIds,
  onSelect,
  assets,
  prefs,
  setPrefs,
  onSwitchLeftTab,
  onReplaceImageFile,
  externalAction,
}: Props) {
  const toast = useToast();
  const [replaceFrom, setReplaceFrom] = useState('');
  const [replaceTo, setReplaceTo] = useState('#3b82f6');
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);

  useEffect(() => {
    if (!externalAction) return;
    if (externalAction.kind === 'batchText') setBatchOpen(true);
    else if (externalAction.kind === 'replaceText') setReplaceOpen(true);
  }, [externalAction]);
  const [styleName, setStyleName] = useState('');
  const [repeatCount, setRepeatCount] = useState(3);
  const [repeatDx, setRepeatDx] = useState(20);
  const [repeatDy, setRepeatDy] = useState(0);

  const doc = store.doc;
  const nodes = doc.pages[pageIndex]?.nodes ?? [];
  const selected = useMemo(
    () => selectedIds.map((id) => findNode(nodes,id)).filter((n): n is SceneNode => Boolean(n)),
    [selectedIds, nodes],
  );
  const single: SceneNode | null = selected.length === 1 ? selected[0] : null;
  const bounds = useMemo(() => unionBounds(selected), [selected]);
  const page = doc.pages[pageIndex];
  const textStyles = doc.textStyles ?? {};

  const patch = (p: Partial<SceneNode>) => {
    if (!single) return;
    patchNodeCommand(store, single.id, p, pageIndex);
  };
  const livePatch = (p: Partial<SceneNode>) => {
    if (!single) return;
    store.live((d) => ({
      ...d,
      pages: d.pages.map((pg, i) => ({
        ...pg,
        nodes: i === pageIndex ? pg.nodes.map((n) => (n.id === single.id ? ({ ...n, ...p } as SceneNode) : deepPatch(n, single.id, p))) : pg.nodes,
      })),
    }));
  };
  const setFill = (p: Paint) => patch({ fill: p } as Partial<SceneNode>);
  const liveFill = (p: Paint) => livePatch({ fill: p } as Partial<SceneNode>);

  const booleanOp = (op: BoolOp) => {
    if (selectedIds.length >= 2) onSelect(booleanCommand(store, selectedIds, op, pageIndex));
  };

  const headerTitle = single
    ? `${TYPE_LABEL[single.type] ?? single.type} · ${single.name || '未命名'}`
    : selected.length > 1
      ? `多选（${selected.length} 个对象）`
      : `画板 · ${page?.name || '画板'}`;

  return (
    <div className="panel" aria-label="属性检查器">
      <div className="inspector-head">
        <span className="inspector-title">{headerTitle}</span>
      </div>

      <div className="panel-body">
        <div className="props-pane">
            {/* 无选中：画板 + 辅助 + 批量文案 + Token */}
            {selected.length === 0 && (
              <>
                <Group
                  title="画板"
                  right={
                    <button
                      type="button"
                      className="btn btn-xs"
                      title="对调当前画板的宽度与高度（横竖版互换）"
                      onClick={() =>
                        store.commit(
                          (d) => ({
                            ...d,
                            pages: d.pages.map((p, i) => (i === pageIndex ? { ...p, width: p.height, height: p.width } : p)),
                          }),
                          '画板横竖互换',
                        )
                      }
                    >
                      横竖互换
                    </button>
                  }
                >
                  <div style={{ marginBottom: 6 }}>
                    <SelectField
                      label="快速套用尺寸预设"
                      value=""
                      options={[
                        { value: '', label: '选择常用广告 / 印刷 / 社媒尺寸…' },
                        ...CANVAS_PRESETS.filter((p) => !p.freeform).map((p) => ({
                          value: p.key,
                          label: `${p.label}${p.note ? ` · ${p.note}` : ''}`,
                        })),
                      ]}
                      onCommit={(key) => {
                        const preset = CANVAS_PRESETS.find((p) => p.key === key);
                        if (!preset) return;
                        store.commit(
                          (d) => ({
                            ...d,
                            canvas: { ...d.canvas, unit: preset.unit, width: preset.width, height: preset.height },
                            pages: d.pages.map((p, i) =>
                              i === pageIndex ? { ...p, width: preset.width, height: preset.height } : p,
                            ),
                          }),
                          `套用尺寸预设：${preset.label}`,
                        );
                      }}
                    />
                  </div>
                  <Row>
                    <NumField label={`宽（${doc.canvas.unit}）`} value={page?.width ?? doc.canvas.width} min={1} onCommit={(v) => store.commit((d) => ({ ...d, pages: d.pages.map((p, i) => (i === pageIndex ? { ...p, width: v } : p)) }))} />
                    <NumField label="高" value={page?.height ?? doc.canvas.height} min={1} onCommit={(v) => store.commit((d) => ({ ...d, pages: d.pages.map((p, i) => (i === pageIndex ? { ...p, height: v } : p)) }))} />
                  </Row>
                  <div style={{ marginTop: 6 }}>
                    <Row>
                      <SelectField<Unit>
                        label="文档单位"
                        value={doc.canvas.unit}
                        options={[
                          { value: 'mm', label: '毫米 (mm)' },
                          { value: 'cm', label: '厘米 (cm)' },
                          { value: 'm', label: '米 (m)' },
                          { value: 'px', label: '像素 (px)' },
                        ]}
                        onCommit={(unit) => store.commit((d) => ({ ...d, canvas: { ...d.canvas, unit } }), `切换单位为 ${unit}`)}
                      />
                      <SelectField
                        label="工程比例尺"
                        value={String(doc.canvas.scaleRatio ?? 1)}
                        options={[
                          { value: '1', label: '1 : 1（实尺）' },
                          { value: '2', label: '1 : 2' },
                          { value: '5', label: '1 : 5' },
                          { value: '10', label: '1 : 10（大牌）' },
                          { value: '20', label: '1 : 20' },
                          { value: '50', label: '1 : 50' },
                          { value: '100', label: '1 : 100' },
                        ]}
                        onCommit={(v) => store.commit((d) => ({ ...d, canvas: { ...d.canvas, scaleRatio: Number(v) || 1 } }), `比例尺 1:${v}`)}
                      />
                    </Row>
                  </div>
                  <div style={{ marginTop: 6 }}>
                    <Toggle label="显示画板边框" checked={doc.canvas.showArtboard} onChange={(v) => store.commit((d) => ({ ...d, canvas: { ...d.canvas, showArtboard: v } }))} />
                  </div>
                </Group>

                <Group title="文案工具">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <button className="btn btn-sm" style={{ width: '100%' }} onClick={() => setBatchOpen(true)}>
                      <Icon name="plus" size={14} /> 批量导入文案（每行一个文本框）
                    </button>
                    <button className="btn btn-sm" style={{ width: '100%' }} onClick={() => setReplaceOpen(true)}>
                      <Icon name="search" size={14} /> 批量替换文本
                    </button>
                  </div>
                  <div className="hint" style={{ fontSize: 11.5, marginTop: 6 }}>
                    支持多行批量生成文本框，或一次替换当前画板 / 整份文档内的文字。
                  </div>
                </Group>

                <Group title="画布辅助">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <Toggle label="智能吸附对齐" checked={prefs.snap} onChange={(v) => setPrefs({ ...prefs, snap: v })} />
                    <Toggle label="吸附到参考线" checked={prefs.snapGuides} onChange={(v) => setPrefs({ ...prefs, snapGuides: v })} />
                    <Toggle label="吸附到网格" checked={prefs.snapGrid} onChange={(v) => setPrefs({ ...prefs, snapGrid: v })} />
                    <Toggle label="显示标尺 (Ctrl+R)" checked={prefs.showRulers} onChange={(v) => setPrefs({ ...prefs, showRulers: v })} />
                    <Toggle label="显示参考线 (Ctrl+;)" checked={prefs.showGuides} onChange={(v) => setPrefs({ ...prefs, showGuides: v })} />
                    <Toggle label="锁定全部参考线" checked={prefs.lockGuides} onChange={(v) => setPrefs({ ...prefs, lockGuides: v })} />
                    <Toggle label="显示网格 (Ctrl+')" checked={prefs.showGrid} onChange={(v) => setPrefs({ ...prefs, showGrid: v })} />
                    <Toggle label="显示出血线" checked={prefs.showBleed} onChange={(v) => setPrefs({ ...prefs, showBleed: v })} />
                    <Toggle label="轮廓线框视图 (Ctrl+Shift+O)" checked={prefs.outlineMode} onChange={(v) => setPrefs({ ...prefs, outlineMode: v })} />
                    <Toggle label="深色画布" checked={prefs.canvasDark} onChange={(v) => setPrefs({ ...prefs, canvasDark: v })} />
                    <Row>
                      <NumField label="网格间距" value={prefs.grid} min={1} onCommit={(v) => setPrefs({ ...prefs, grid: v })} />
                      <NumField label="细分数" value={prefs.gridSubdivisions} min={1} max={20} onCommit={(v) => setPrefs({ ...prefs, gridSubdivisions: Math.max(1, Math.round(v)) })} />
                    </Row>
                    <SelectField
                      label="网格样式"
                      value={prefs.gridStyle}
                      options={[
                        { value: 'line', label: '主次线条网格' },
                        { value: 'dot', label: '点阵网格' },
                      ]}
                      onCommit={(v) => setPrefs({ ...prefs, gridStyle: v })}
                    />
                  </div>
                </Group>

                <Group
                  title={`参考线 ${(doc.guides ?? []).filter((g) => !g.pageId || g.pageId === page?.id).length}`}
                  collapsible
                  defaultOpen={true}
                  right={
                    (doc.guides ?? []).filter((g) => !g.pageId || g.pageId === page?.id).length > 0 ? (
                      <button className="btn btn-xs" onClick={() => clearGuidesCommand(store, page?.id)}>
                        清空
                      </button>
                    ) : undefined
                  }
                >
                  <div className="hint" style={{ fontSize: 12, lineHeight: 1.55 }}>
                    从标尺拖出参考线；拖回标尺或按住 Alt 松手删除；按住 Shift 吸附刻度；右键参考线可快捷管理。
                  </div>
                  {page && (
                    <div className="guide-presets" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5, marginTop: 8 }}>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => addGuidesBatchCommand(store, generateGuidePresets(page, 'center'))}
                      >
                        ＋ 中心十字
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => addGuidesBatchCommand(store, generateGuidePresets(page, 'thirds'))}
                      >
                        ＋ 三分九宫格
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => addGuidesBatchCommand(store, generateGuidePresets(page, 'margins', { margin: doc.canvas.safeArea > 0 ? doc.canvas.safeArea : undefined }))}
                      >
                        ＋ 安全边距
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => addGuidesBatchCommand(store, generateGuidePresets(page, 'grid', { cols: 4, rows: 4 }))}
                      >
                        ＋ 4×4 网格
                      </button>
                    </div>
                  )}
                  {(doc.guides ?? []).filter((g) => !g.pageId || g.pageId === page?.id).length > 0 && (
                    <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {(doc.guides ?? [])
                        .filter((g) => !g.pageId || g.pageId === page?.id)
                        .map((g) => (
                          <div key={g.id} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                            <span style={{ color: 'var(--muted)', minWidth: 16 }}>{g.axis === 'x' ? '竖' : '横'}</span>
                            <NumField
                              label=""
                              disabled={Boolean(g.locked || prefs.lockGuides)}
                              value={Math.round((g.position - (g.axis === 'x' ? (page?.x ?? 0) : (page?.y ?? 0))) * 100) / 100}
                              onCommit={(v) => {
                                const offset = g.axis === 'x' ? (page?.x ?? 0) : (page?.y ?? 0);
                                store.commit((d) => ({ ...d, guides: (d.guides ?? []).map((x) => (x.id === g.id ? { ...x, position: v + offset } : x)) }));
                              }}
                            />
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon"
                              title={g.locked ? '解锁参考线' : '锁定参考线'}
                              aria-pressed={Boolean(g.locked)}
                              style={{ width: 26, height: 28, opacity: g.locked ? 1 : 0.6 }}
                              onClick={() => toggleGuideLockCommand(store, g.id)}
                            >
                              <Icon name={g.locked ? 'lock' : 'unlock'} size={12} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon"
                              title="删除参考线"
                              style={{ width: 26, height: 28 }}
                              onClick={() => store.commit((d) => ({ ...d, guides: (d.guides ?? []).filter((x) => x.id !== g.id) }))}
                            >
                              <Icon name="x" size={13} />
                            </button>
                          </div>
                        ))}
                    </div>
                  )}
                </Group>

                <TokenManager
                  doc={doc}
                  collapsible
                  defaultOpen={Object.keys(doc.styles.colors).length > 0}
                  onAdd={(name, color) => store.commit((d) => ({ ...d, styles: { ...d.styles, colors: { ...d.styles.colors, [name]: color } } }))}
                  onUpdate={(name, color) => store.commit((d) => ({ ...d, styles: { ...d.styles, colors: { ...d.styles.colors, [name]: color } } }))}
                  onRemove={(name) =>
                    store.commit((d) => {
                      const colors = { ...d.styles.colors };
                      delete colors[name];
                      return { ...d, styles: { ...d.styles, colors } };
                    })
                  }
                />

                <Group title="全局替换颜色" collapsible defaultOpen={false}>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
                    <ColorField label="原色" value={replaceFrom || '#000000'} onLive={setReplaceFrom} onCommit={setReplaceFrom} />
                    <ColorField label="新色" value={replaceTo} onLive={setReplaceTo} onCommit={setReplaceTo} />
                  </div>
                  <button
                    className="btn btn-sm"
                    style={{ marginTop: 8, width: '100%' }}
                    onClick={() => {
                      const n = replaceColorCommand(store, replaceFrom || '#000000', replaceTo);
                      toast(n > 0 ? `已替换 ${n} 处颜色` : '没有找到这个颜色', n > 0 ? 'ok' : 'info');
                    }}
                  >
                    执行替换
                  </button>
                </Group>
              </>
            )}

            {/* 多选 */}
            {selected.length > 1 && (
              <>
                <Group title={`已选 ${selected.length} 个对象`}>
                  <AlignBar store={store} pageIndex={pageIndex} ids={selectedIds} multi canGroup onSelect={onSelect} base={prefs.alignBase} />
                  {bounds && (
                    <div style={{ marginTop: 6 }}>
                      <Row>
                        <NumField label="选区 X" value={Math.round(bounds.x * 10) / 10} onCommit={(v) => moveToCommand(store, selectedIds, v, bounds.y, pageIndex)} />
                        <NumField label="选区 Y" value={Math.round(bounds.y * 10) / 10} onCommit={(v) => moveToCommand(store, selectedIds, bounds.x, v, pageIndex)} />
                        <NumField label="宽" value={Math.round(bounds.width)} disabled onCommit={() => {}} />
                        <NumField label="高" value={Math.round(bounds.height)} disabled onCommit={() => {}} />
                      </Row>
                    </div>
                  )}
                </Group>

                <Group title="布尔运算">
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                    {(Object.keys(BOOL_LABEL) as BoolOp[]).map((op) => (
                      <button key={op} className="btn btn-sm" onClick={() => booleanOp(op)}>
                        {BOOL_LABEL[op]}
                      </button>
                    ))}
                  </div>
                  <div className="hint" style={{ fontSize: 11, marginTop: 5 }}>非破坏布尔：保留原始形状，可在图层里展开修改。</div>
                </Group>

                <Group title="操作">
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                    <button className="btn btn-sm" onClick={() => onSelect(groupCommand(store, selectedIds, pageIndex))}>
                      <Icon name="layers" size={12} /> 编组
                    </button>
                    <button className="btn btn-sm" title="以底层对象形状裁剪其余对象 (Ctrl+7)" onClick={() => onSelect(clipMaskCommand(store, selectedIds, pageIndex))}>
                      <Icon name="crop" size={12} /> 剪贴蒙版
                    </button>
                    <button className="btn btn-sm" onClick={() => onSelect(duplicateCommand(store, selectedIds, pageIndex))}>
                      <Icon name="copy" size={12} /> 复制
                    </button>
                    <button className="btn btn-sm" onClick={() => orderCommand(store, selectedIds, 'front', pageIndex)}>置顶</button>
                    <button className="btn btn-sm" onClick={() => orderCommand(store, selectedIds, 'back', pageIndex)}>置底</button>
                    <button
                      className="btn btn-sm"
                      onClick={() => {
                        const allLocked = selected.every((n) => n.locked);
                        store.commit(
                          (d) =>
                            withPageNodes(
                              d,
                              patchTree(d.pages[pageIndex].nodes, new Set(selectedIds), (n) => ({ ...n, locked: !allLocked })),
                              pageIndex,
                            ),
                          allLocked ? '批量解锁' : '批量锁定',
                        );
                      }}
                    >
                      {selected.every((n) => n.locked) ? '全部解锁' : '批量锁定'}
                    </button>
                    <button
                      className="btn btn-sm"
                      onClick={() => {
                        store.commit(
                          (d) =>
                            withPageNodes(
                              d,
                              patchTree(d.pages[pageIndex].nodes, new Set(selectedIds), (n) => ({ ...n, visible: false })),
                              pageIndex,
                            ),
                          '批量隐藏',
                        );
                        onSelect([]);
                      }}
                    >
                      批量隐藏
                    </button>
                    <button
                      className="btn btn-sm"
                      disabled={!hasStyleClipboard()}
                      onClick={() => pasteStyleCommand(store, selectedIds, pageIndex)}
                    >
                      粘贴样式
                    </button>
                    <button
                      className="btn btn-sm"
                      onClick={() => {
                        const id = createComponentCommand(store, selectedIds, `组件 ${selectedIds.length} 件`, pageIndex);
                        // 组件 id 不是节点 id，创建后保持原选区不动
                        void id;
                      }}
                    >
                      存为组件
                    </button>
                  </div>
                  <div style={{ marginTop: 6 }}>
                    <NumField
                      label="统一不透明 %"
                      value={Math.round(((selected[0]?.opacity ?? 1) * 100))}
                      min={0}
                      max={100}
                      step={5}
                      onCommit={(v) =>
                        store.commit(
                          (d) =>
                            withPageNodes(
                              d,
                              patchTree(d.pages[pageIndex].nodes, new Set(selectedIds), (n) =>
                                n.locked ? n : { ...n, opacity: Math.max(0, Math.min(1, v / 100)) },
                              ),
                              pageIndex,
                            ),
                          '批量调整不透明度',
                        )
                      }
                    />
                  </div>
                  <button
                    className="btn btn-sm btn-danger"
                    style={{ marginTop: 5, width: '100%' }}
                    onClick={() => {
                      deleteCommand(store, selectedIds, pageIndex);
                      onSelect([]);
                    }}
                  >
                    <Icon name="trash" size={12} /> 删除所选
                  </button>
                </Group>
              </>
            )}

            {/* 单选 */}
            {single && (
              <>
                <Group
                  title={`${TYPE_LABEL[single.type] ?? single.type}${single.type === 'group' ? `（${(single as { children: SceneNode[] }).children.length} 个子对象）` : '对象'}`}
                  right={
                    <button className="btn btn-xs" onClick={() => onSwitchLeftTab?.('layers')}>
                      在图层中查看
                    </button>
                  }
                >
                  <AlignBar store={store} pageIndex={pageIndex} ids={selectedIds} multi={false} canGroup={false} onSelect={onSelect} base={prefs.alignBase} />
                  <div style={{ marginTop: 6 }}>
                    {(() => {
                      const sb = nodeBounds(single);
                      const ap = rectAnchorPoint(sb, prefs.refAnchor);
                      const px = page?.x ?? 0;
                      const py = page?.y ?? 0;
                      const { fx, fy } = anchorFactors(prefs.refAnchor);
                      return (
                        <Row>
                          <NumField
                            label="X"
                            disabled={single.locked}
                            value={Math.round((ap.x - px) * 100) / 100}
                            onCommit={(v) => moveToCommand(store, [single.id], v + px - sb.width * fx, sb.y, pageIndex)}
                          />
                          <NumField
                            label="Y"
                            disabled={single.locked}
                            value={Math.round((ap.y - py) * 100) / 100}
                            onCommit={(v) => moveToCommand(store, [single.id], sb.x, v + py - sb.height * fy, pageIndex)}
                          />
                          <NumField
                            label="宽"
                            disabled={single.locked}
                            value={Math.round(sb.width * 100) / 100}
                            min={single.type === 'line' ? 0 : 0.5}
                            onCommit={(v) => {
                              const nextH = prefs.aspectLock && sb.width > 0 ? (v * sb.height) / sb.width : sb.height;
                              resizeCommand(store, single.id, resizeRectByAnchor(sb, v, nextH, prefs.refAnchor), pageIndex);
                            }}
                          />
                          <NumField
                            label="高"
                            disabled={single.locked}
                            value={Math.round(sb.height * 100) / 100}
                            min={single.type === 'line' ? 0 : 0.5}
                            onCommit={(v) => {
                              const nextW = prefs.aspectLock && sb.height > 0 ? (v * sb.width) / sb.height : sb.width;
                              resizeCommand(store, single.id, resizeRectByAnchor(sb, nextW, v, prefs.refAnchor), pageIndex);
                            }}
                          />
                          <NumField label="旋转°" disabled={single.locked} value={single.rotation ?? 0} step={5} onCommit={(v) => patch({ rotation: v })} />
                          <NumField label="不透明%" disabled={single.locked} value={Math.round((single.opacity ?? 1) * 100)} min={0} max={100} step={5} onCommit={(v) => patch({ opacity: v / 100 })} />
                        </Row>
                      );
                    })()}
                  </div>
                </Group>

                <Group title="变换">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                    <AnchorMatrix value={prefs.refAnchor} onChange={(refAnchor) => setPrefs({ ...prefs, refAnchor })} />
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, flex: 1 }}>
                      <button type="button" className="btn btn-xs" disabled={single.locked} onClick={() => flipCommand(store, [single.id], 'h', pageIndex)}>
                        水平翻转
                      </button>
                      <button type="button" className="btn btn-xs" disabled={single.locked} onClick={() => flipCommand(store, [single.id], 'v', pageIndex)}>
                        垂直翻转
                      </button>
                      <button type="button" className="btn btn-xs" disabled={single.locked} onClick={() => rotateByCommand(store, [single.id], -90, pageIndex)}>
                        逆转 90°
                      </button>
                      <button type="button" className="btn btn-xs" disabled={single.locked} onClick={() => rotateByCommand(store, [single.id], 90, pageIndex)}>
                        顺转 90°
                      </button>
                    </div>
                  </div>
                  <SelectField
                    label="对齐基准"
                    value={prefs.alignBase}
                    options={[
                      { value: 'page', label: '画板' },
                      { value: 'selection', label: '选区' },
                    ]}
                    onCommit={(v) => setPrefs({ ...prefs, alignBase: v })}
                  />
                  <div style={{ marginTop: 5 }}>
                    <Toggle label="锁定宽高比（拖拽时生效）" checked={prefs.aspectLock} onChange={(v) => setPrefs({ ...prefs, aspectLock: v })} />
                  </div>
                  <div style={{ marginTop: 5 }}>
                    <NumField
                      label="所选比例 %"
                      value={100}
                      min={1}
                      max={1000}
                      step={10}
                      onCommit={(v) => {
                        if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;
                        const k = v / 100;
                        const cx = bounds.x + bounds.width / 2;
                        const cy = bounds.y + bounds.height / 2;
                        const w = bounds.width * k;
                        const h = bounds.height * k;
                        selectedIds.forEach((id) => {
                          const n = nodes.find((x) => x.id === id);
                          if (!n) return;
                          const b2 = nodeBounds(n);
                          resizeCommand(
                            store,
                            id,
                            {
                              x: cx + (b2.x - cx) * k,
                              y: cy + (b2.y - cy) * k,
                              width: Math.max(0.5, b2.width * k),
                              height: Math.max(0.5, b2.height * k),
                            },
                            pageIndex,
                          );
                        });
                        void w;
                        void h;
                      }}
                    />
                  </div>
                  <div className="hint" style={{ fontSize: 11, marginTop: 5 }}>
                    对齐与比例都以「{prefs.alignBase === 'page' ? '画板' : '选区'}

                    」为基准。
                  </div>
                </Group>

                {/* 形状与压感笔触外观 */}
                {(single.type === 'rect' ||
                  single.type === 'ellipse' ||
                  single.type === 'polygon' ||
                  single.type === 'path' ||
                  single.type === 'brushPath' ||
                  single.type === 'bool') && (
                  <PaintEditor
                    title="填充"
                    paint={(single as { fill: Paint }).fill ?? { kind: 'none' }}
                    doc={doc}
                    assets={assets}
                    onChange={setFill}
                    onLive={liveFill}
                  />
                )}

                {(single.type === 'rect' ||
                  single.type === 'ellipse' ||
                  single.type === 'polygon' ||
                  single.type === 'path' ||
                  single.type === 'brushPath' ||
                  single.type === 'line' ||
                  single.type === 'bool') && (
                  <StrokeEditor stroke={(single as { stroke?: Stroke }).stroke} onChange={(s) => patch({ stroke: s } as Partial<SceneNode>)} />
                )}

                {single.type === 'rect' && (() => {
                  const baseR = single.cornerRadius ?? 0;
                  const indep = Boolean(single.cornerRadii);
                  const radii: [number, number, number, number] = single.cornerRadii ?? [baseR, baseR, baseR, baseR];
                  const updateCorner = (idx: number, val: number) => {
                    const next: [number, number, number, number] = [...radii] as [number, number, number, number];
                    next[idx] = Math.max(0, val);
                    patch({ cornerRadii: next, cornerRadius: next[0] } as Partial<SceneNode>);
                  };
                  return (
                    <Group
                      title="圆角"
                      right={
                        <button
                          type="button"
                          className="btn btn-xs"
                          aria-pressed={indep}
                          onClick={() =>
                            patch(
                              indep
                                ? ({ cornerRadii: undefined, cornerRadius: radii[0] } as Partial<SceneNode>)
                                : ({ cornerRadii: [baseR, baseR, baseR, baseR] } as Partial<SceneNode>),
                            )
                          }
                        >
                          {indep ? '独立四角' : '统一圆角'}
                        </button>
                      }
                    >
                      {!indep ? (
                        <NumField label="半径" value={baseR} min={0} onCommit={(v) => patch({ cornerRadius: v, cornerRadii: undefined } as Partial<SceneNode>)} />
                      ) : (
                        <Row>
                          <NumField label="左上" value={radii[0]} min={0} onCommit={(v) => updateCorner(0, v)} />
                          <NumField label="右上" value={radii[1]} min={0} onCommit={(v) => updateCorner(1, v)} />
                          <NumField label="右下" value={radii[2]} min={0} onCommit={(v) => updateCorner(2, v)} />
                          <NumField label="左下" value={radii[3]} min={0} onCommit={(v) => updateCorner(3, v)} />
                        </Row>
                      )}
                      <div className="hint" style={{ fontSize: 10.5, marginTop: 4 }}>画布内拖拽角部圆点可调圆角，按住 Alt 拖单个角可独立调节。</div>
                    </Group>
                  );
                })()}

                <Group title="步进与重复（阵列）" collapsible defaultOpen={false}>
                  <Row cols={3}>
                    <NumField label="份数" value={repeatCount} min={1} max={100} onCommit={(v) => setRepeatCount(Math.max(1, Math.round(v)))} />
                    <NumField label="步距 ΔX" value={repeatDx} onCommit={setRepeatDx} />
                    <NumField label="步距 ΔY" value={repeatDy} onCommit={setRepeatDy} />
                  </Row>
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ width: '100%', marginTop: 6 }}
                    disabled={single.locked}
                    onClick={() => onSelect(stepRepeatCommand(store, [single.id], repeatCount, repeatDx, repeatDy, pageIndex))}
                  >
                    生成 {repeatCount} 个等距副本
                  </button>
                </Group>

                {single.type === 'polygon' && (
                  <Group title="多边形">
                    <Row>
                      <NumField label="边数" value={single.sides} min={3} max={64} onCommit={(v) => patch({ sides: Math.round(v) } as Partial<SceneNode>)} />
                      <NumField label="内径比例" value={single.innerRatio ?? 1} min={0.05} max={1} step={0.05} onCommit={(v) => patch({ innerRatio: v } as Partial<SceneNode>)} />
                    </Row>
                    <div className="hint" style={{ fontSize: 11, marginTop: 4 }}>内径 1 = 正多边形；小于 1 = 星形。</div>
                  </Group>
                )}

                {single.type === 'path' && (
                  <Group title="路径">
                    <TextArea label="路径数据 d（可手改）" value={single.d} onCommit={(v) => patch({ d: v } as Partial<SceneNode>)} rows={3} />
                    <div style={{ marginTop: 5 }}>
                      <Toggle label="闭合路径" checked={single.closed !== false} onChange={(v) => patch({ closed: v } as Partial<SceneNode>)} />
                    </div>
                    <div className="hint" style={{ fontSize: 11, marginTop: 4 }}>用选择工具拖动蓝色节点可编辑锚点。</div>
                  </Group>
                )}

                {single.type === 'bool' && (
                  <Group title="布尔">
                    <SelectField
                      label="运算"
                      value={single.op}
                      options={(Object.keys(BOOL_LABEL) as BoolOp[]).map((k) => ({ value: k, label: BOOL_LABEL[k] }))}
                      onCommit={(v) => patch({ op: v } as Partial<SceneNode>)}
                    />
                    <button className="btn btn-sm" style={{ marginTop: 5, width: '100%' }} onClick={() => onSelect(ungroupCommand(store, [single.id], pageIndex))}>
                      拆开为独立形状
                    </button>
                  </Group>
                )}

                {single.type === 'group' && (
                  <Group title="编组">
                    <Toggle label="裁剪内容到边界" checked={single.clip === true} onChange={(v) => patch({ clip: v } as Partial<SceneNode>)} />
                    <button className="btn btn-sm" style={{ marginTop: 5, width: '100%' }} onClick={() => onSelect(ungroupCommand(store, [single.id], pageIndex))}>
                      解组
                    </button>
                  </Group>
                )}

                {single.type === 'group' && (
                  <Group
                    title="智能布局"
                    right={
                      <button className="btn btn-xs" onClick={() => setLayoutCommand(store, single.id, single.layout ? undefined : { direction: 'row', gap: 12, padding: 8, align: 'center' }, pageIndex)}>
                        {single.layout ? '关闭' : '启用'}
                      </button>
                    }
                  >
                    {!single.layout ? (
                      <div className="hint" style={{ fontSize: 11.5, lineHeight: 1.6 }}>
                        开启后，子对象会按「横排 / 竖排 + 间距 + 内边距」自动排列，增删子对象时自动重排。
                      </div>
                    ) : (
                      <>
                        <SelectField
                          label="方向"
                          value={single.layout.direction}
                          options={[
                            { value: 'row', label: '横排' },
                            { value: 'column', label: '竖排' },
                          ]}
                          onCommit={(v) => setLayoutCommand(store, single.id, { ...single.layout!, direction: v }, pageIndex)}
                        />
                        <div style={{ marginTop: 5 }}>
                          <Row>
                            <NumField label="间距" value={single.layout.gap} min={0} onCommit={(v) => setLayoutCommand(store, single.id, { ...single.layout!, gap: v }, pageIndex)} />
                            <NumField label="内边距" value={single.layout.padding} min={0} onCommit={(v) => setLayoutCommand(store, single.id, { ...single.layout!, padding: v }, pageIndex)} />
                          </Row>
                        </div>
                        <div style={{ marginTop: 5 }}>
                          <SelectField
                            label="交叉轴对齐"
                            value={single.layout.align}
                            options={[
                              { value: 'start', label: '起始' },
                              { value: 'center', label: '居中' },
                              { value: 'end', label: '末尾' },
                              { value: 'stretch', label: '拉伸铺满' },
                            ]}
                            onCommit={(v) => setLayoutCommand(store, single.id, { ...single.layout!, align: v }, pageIndex)}
                          />
                        </div>
                        <div className="hint" style={{ fontSize: 11, marginTop: 5 }}>
                          布局开启时子对象位置由规则决定，手动拖动会被自动排布覆盖。
                        </div>
                      </>
                    )}
                  </Group>
                )}

                {single.type === 'text' && (
                  <TextEditor store={store} pageIndex={pageIndex} node={single} onPatch={patch} textStyles={textStyles} styleName={styleName} setStyleName={setStyleName} />
                )}

                {single.type === 'image' && (
                  <Group title="图片">
                    {onReplaceImageFile && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        style={{ width: '100%', marginBottom: 8 }}
                        onClick={() => onReplaceImageFile(single.id)}
                      >
                        <Icon name="upload" size={13} /> {single.src ? '上传本地图片替换' : '选择本地图片填充占位'}
                      </button>
                    )}
                    <SelectField
                      label="原位替换图片"
                      value=""
                      options={[{value: '', label: '选择素材库图片'}, ...assets.filter(a => a.mimeType.startsWith('image/')).map(a => ({value: a.id, label: a.name}))]}
                      onCommit={(id) => {
                        const asset = assets.find(a => a.id === id);
                        if (!asset) return;
                        store.commit(d => withPageNodes(registerImageAsset(d, asset),
                          patchTree(d.pages[pageIndex].nodes, new Set([single.id]), n =>
                            n.type === 'image' ? { ...n, assetId: asset.id, src: asset.url } : n), pageIndex));
                      }}
                    />
                    <SelectField
                      label="填充方式"
                      value={single.fit}
                      options={[
                        { value: 'cover', label: '裁剪填满' },
                        { value: 'contain', label: '完整显示' },
                        { value: 'fill', label: '拉伸铺满' },
                      ]}
                      onCommit={(v) => patch({ fit: v } as Partial<SceneNode>)}
                    />
                    <div style={{ marginTop: 5 }}>
                      <NumField label="圆角" value={single.cornerRadius ?? 0} min={0} onCommit={(v) => patch({ cornerRadius: v } as Partial<SceneNode>)} />
                    </div>
                    <div style={{ marginTop: 6 }}>
                      <div className="hint" style={{ fontSize: 11, marginBottom: 3 }}>裁剪（0~100%）</div>
                      <Row>
                        <NumField label="左" value={Math.round((single.crop?.x ?? 0) * 100)} min={0} max={90} onCommit={(v) => patch({ crop: { x: v / 100, y: single.crop?.y ?? 0, width: single.crop?.width ?? 1, height: single.crop?.height ?? 1 } } as Partial<SceneNode>)} />
                        <NumField label="上" value={Math.round((single.crop?.y ?? 0) * 100)} min={0} max={90} onCommit={(v) => patch({ crop: { x: single.crop?.x ?? 0, y: v / 100, width: single.crop?.width ?? 1, height: single.crop?.height ?? 1 } } as Partial<SceneNode>)} />
                        <NumField label="宽" value={Math.round((single.crop?.width ?? 1) * 100)} min={10} max={100} onCommit={(v) => patch({ crop: { x: single.crop?.x ?? 0, y: single.crop?.y ?? 0, width: v / 100, height: single.crop?.height ?? 1 } } as Partial<SceneNode>)} />
                        <NumField label="高" value={Math.round((single.crop?.height ?? 1) * 100)} min={10} max={100} onCommit={(v) => patch({ crop: { x: single.crop?.x ?? 0, y: single.crop?.y ?? 0, width: single.crop?.width ?? 1, height: v / 100 } } as Partial<SceneNode>)} />
                      </Row>
                    </div>
                    <div style={{ marginTop: 6 }}>
                      <div className="hint" style={{ fontSize: 11, marginBottom: 3 }}>调整</div>
                      <Row>
                        <NumField label="亮度" value={single.adjustments?.brightness ?? 1} min={0} max={3} step={0.1} onCommit={(v) => patch({ adjustments: { ...single.adjustments, brightness: v } } as Partial<SceneNode>)} />
                        <NumField label="对比" value={single.adjustments?.contrast ?? 1} min={0} max={3} step={0.1} onCommit={(v) => patch({ adjustments: { ...single.adjustments, contrast: v } } as Partial<SceneNode>)} />
                        <NumField label="饱和" value={single.adjustments?.saturation ?? 1} min={0} max={3} step={0.1} onCommit={(v) => patch({ adjustments: { ...single.adjustments, saturation: v } } as Partial<SceneNode>)} />
                        <NumField label="模糊" value={single.adjustments?.blur ?? 0} min={0} max={20} step={1} onCommit={(v) => patch({ adjustments: { ...single.adjustments, blur: v } } as Partial<SceneNode>)} />
                      </Row>
                    </div>
                    <button className="btn btn-sm" style={{ marginTop: 6 }} onClick={() => onSwitchLeftTab?.('assets')}>
                      <Icon name="image" size={12} /> 换一张素材
                    </button>
                  </Group>
                )}

                {single.type === 'raster' && (
                  <Group title="像素绘图层">
                    <div className="hint" style={{ fontSize: 11.5, marginBottom: 6 }}>
                      分辨率：{single.pixelWidth} × {single.pixelHeight} px · 可用像素画笔 (M) / 橡皮擦 (E) 持续涂绘。
                    </div>
                    <Row>
                      <NumField label="亮度" value={single.adjustments?.brightness ?? 1} min={0} max={3} step={0.1} onCommit={(v) => patch({ adjustments: { ...single.adjustments, brightness: v } } as Partial<SceneNode>)} />
                      <NumField label="对比" value={single.adjustments?.contrast ?? 1} min={0} max={3} step={0.1} onCommit={(v) => patch({ adjustments: { ...single.adjustments, contrast: v } } as Partial<SceneNode>)} />
                      <NumField label="饱和" value={single.adjustments?.saturation ?? 1} min={0} max={3} step={0.1} onCommit={(v) => patch({ adjustments: { ...single.adjustments, saturation: v } } as Partial<SceneNode>)} />
                      <NumField label="模糊" value={single.adjustments?.blur ?? 0} min={0} max={20} step={1} onCommit={(v) => patch({ adjustments: { ...single.adjustments, blur: v } } as Partial<SceneNode>)} />
                    </Row>
                  </Group>
                )}

                {single.type === 'table' && (
                  <Group title="数据表格">
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5, marginBottom: 6 }}>
                      <button
                        className="btn btn-sm"
                        onClick={() => {
                          const nextRows = [...single.rowHeights, single.rowHeights[single.rowHeights.length - 1] ?? 36];
                          const newRow = single.colWidths.map(() => ({ text: '' }));
                          patch({
                            rowHeights: nextRows,
                            cells: [...single.cells, newRow],
                            height: nextRows.reduce((a, b) => a + b, 0),
                          } as Partial<SceneNode>);
                        }}
                      >
                        + 添加行
                      </button>
                      <button
                        className="btn btn-sm"
                        onClick={() => {
                          const nextCols = [...single.colWidths, single.colWidths[single.colWidths.length - 1] ?? 100];
                          patch({
                            colWidths: nextCols,
                            cells: single.cells.map((r) => [...r, { text: '' }]),
                            width: nextCols.reduce((a, b) => a + b, 0),
                          } as Partial<SceneNode>);
                        }}
                      >
                        + 添加列
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 6 }}>
                      <Toggle label="首行作为表头" checked={single.headerRow !== false} onChange={(v) => patch({ headerRow: v } as Partial<SceneNode>)} />
                      <Toggle label="隔行斑马纹" checked={single.striped !== false} onChange={(v) => patch({ striped: v } as Partial<SceneNode>)} />
                    </div>
                    <NumField label="表内字号" value={single.fontSize ?? 14} min={4} max={200} onCommit={(v) => patch({ fontSize: v } as Partial<SceneNode>)} />
                    <div style={{ marginTop: 6 }}>
                      <TextArea
                        label="表格内容（每行一条，逗号或 Tab 分列）"
                        rows={4}
                        value={single.cells.map((r) => r.map((c) => c.text).join(', ')).join('\n')}
                        onCommit={(txt) => {
                          const lines = txt.split('\n').filter((l) => l.trim() !== '');
                          if (lines.length === 0) return;
                          const parsed = lines.map((l) => l.split(/[,\t]/).map((s) => ({ text: s.trim() })));
                          const maxC = Math.max(1, ...parsed.map((r) => r.length));
                          const normalized = parsed.map((r) =>
                            Array.from({ length: maxC }, (_, i) => r[i] ?? { text: '' }),
                          );
                          const colW = single.colWidths[0] ?? 110;
                          const rowH = single.rowHeights[0] ?? 36;
                          const colWidths = Array.from({ length: maxC }, (_, i) => single.colWidths[i] ?? colW);
                          const rowHeights = Array.from({ length: normalized.length }, (_, i) => single.rowHeights[i] ?? rowH);
                          patch({
                            cells: normalized,
                            colWidths,
                            rowHeights,
                            width: colWidths.reduce((a, b) => a + b, 0),
                            height: rowHeights.reduce((a, b) => a + b, 0),
                          } as Partial<SceneNode>);
                        }}
                      />
                    </div>
                  </Group>
                )}

                <Group title="倾斜 / 专色刀版 / 变量绑定" collapsible defaultOpen={false}>
                  <Row>
                    <NumField label="水平倾斜°" value={single.skewX ?? 0} min={-60} max={60} onCommit={(v) => patch({ skewX: v || undefined })} />
                    <NumField label="垂直倾斜°" value={single.skewY ?? 0} min={-60} max={60} onCommit={(v) => patch({ skewY: v || undefined })} />
                  </Row>
                  <div style={{ marginTop: 6 }}>
                    <SelectField
                      label="工艺专色层（DXF 分层）"
                      value={single.spotColor ?? ''}
                      options={[
                        { value: '', label: '常规印刷层 (ARTWORK)' },
                        { value: 'CutContour', label: '切割刀版层 (CutContour)' },
                        { value: 'GoldFoil', label: '烫金专色层 (GoldFoil)' },
                        { value: 'SpotUV', label: '局部 UV 层 (SpotUV)' },
                      ]}
                      onCommit={(v) => patch({ spotColor: v || undefined })}
                    />
                  </div>
                  <div style={{ marginTop: 6 }}>
                    <label className="field" style={{ gap: 3 }}>
                      <span className="hint" style={{ fontSize: 11 }}>数据合并变量键（可选）</span>
                      <input
                        className="input"
                        style={{ height: 28, fontSize: 12 }}
                        defaultValue={single.bindingKey ?? ''}
                        key={`bk-${single.id}-${single.bindingKey ?? ''}`}
                        placeholder="例如：门店名称 / 优惠价"
                        onBlur={(e) => patch({ bindingKey: e.target.value.trim() || undefined })}
                      />
                    </label>
                  </div>
                </Group>

                <EffectsEditor effects={single.effects} onChange={(e: Effect[]) => patch({ effects: e })} />
                <BlendEditor value={single.blendMode as BlendMode | undefined} onChange={(v) => patch({ blendMode: v })} />

                <Group title="对象">
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                    <button className="btn btn-sm" onClick={() => onSelect(duplicateCommand(store, [single.id], pageIndex))}>
                      <Icon name="copy" size={12} /> 复制
                    </button>
                    <button className="btn btn-sm" onClick={() => copyStyleCommand(store, single.id, pageIndex)}>
                      复制样式
                    </button>
                    <button className="btn btn-sm" onClick={() => orderCommand(store, [single.id], 'up', pageIndex)}>上移</button>
                    <button className="btn btn-sm" onClick={() => orderCommand(store, [single.id], 'down', pageIndex)}>下移</button>
                    <button className="btn btn-sm" onClick={() => patch({ locked: !single.locked })}>
                      {single.locked ? '解锁' : '锁定'}
                    </button>
                    <button className="btn btn-sm" onClick={() => patch({ visible: single.visible === false })}>
                      {single.visible === false ? '显示' : '隐藏'}
                    </button>
                  </div>
                  <div style={{ marginTop: 6 }}>
                    <Toggle label="锁定到网格（只按网格步长移动）" checked={single.gridLock === true} onChange={(v) => patch({ gridLock: v })} />
                  </div>
                  <div style={{ marginTop: 6 }}>
                    <TextArea label="对象备注" value={single.note ?? ''} onCommit={(v) => setNoteCommand(store, single.id, v, pageIndex)} rows={2} />
                  </div>
                  <button
                    className="btn btn-sm btn-danger"
                    style={{ marginTop: 6, width: '100%' }}
                    onClick={() => {
                      deleteCommand(store, [single.id], pageIndex);
                      onSelect([]);
                    }}
                  >
                    <Icon name="trash" size={12} /> 删除
                  </button>
                </Group>
              </>
            )}
        </div>
      </div>

      {batchOpen && <BatchTextDialog store={store} pageIndex={pageIndex} onClose={() => setBatchOpen(false)} onSelect={onSelect} />}
      {replaceOpen && <ReplaceTextDialog store={store} pageIndex={pageIndex} onClose={() => setReplaceOpen(false)} />}
    </div>
  );
}

/** 批量替换文本 */
function ReplaceTextDialog({ store, pageIndex, onClose }: { store: EditorStore; pageIndex: number; onClose: () => void }) {
  const [find, setFind] = useState('');
  const [replace, setReplace] = useState('');
  const [scope, setScope] = useState<'page' | 'all'>('page');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  return (
    <Modal
      title="批量替换文本"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            关闭
          </button>
          <button
            className="btn btn-primary"
            disabled={!find}
            onClick={() => {
              const n = replaceTextCommand(store, { find, replace, scope, caseSensitive, pageIndex });
              setResult(n > 0 ? `已替换 ${n} 处` : '没有找到匹配的文字');
            }}
          >
            执行替换
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label className="field" style={{ gap: 3 }}>
          <span className="hint" style={{ fontSize: 11 }}>查找</span>
          <input className="input" style={{ height: 28, fontSize: 12.5 }} value={find} onChange={(e) => setFind(e.target.value)} placeholder="要查找的文字" />
        </label>
        <label className="field" style={{ gap: 3 }}>
          <span className="hint" style={{ fontSize: 11 }}>替换为</span>
          <input className="input" style={{ height: 28, fontSize: 12.5 }} value={replace} onChange={(e) => setReplace(e.target.value)} placeholder="留空表示删除" />
        </label>
        <div className="form-grid cols-2">
          <SelectField
            label="范围"
            value={scope}
            options={[
              { value: 'page', label: '当前画板' },
              { value: 'all', label: '整份文档' },
            ]}
            onCommit={setScope}
          />
          <label className="field" style={{ gap: 4 }}>
            <span className="hint" style={{ fontSize: 11 }}>选项</span>
            <label className="inline" style={{ height: 30 }}>
              <input type="checkbox" checked={caseSensitive} onChange={(e) => setCaseSensitive(e.target.checked)} />
              <span style={{ fontSize: 12.5 }}>区分大小写</span>
            </label>
          </label>
        </div>
        {result && <div className="hint" style={{ color: 'var(--ok)' }}>{result}</div>}
        <div className="hint" style={{ fontSize: 11.5 }}>支持回车换行；替换后可 Ctrl+Z 撤销。</div>
      </div>
    </Modal>
  );
}


/** 批量导入文案：粘贴多行 → 一次生成多个纵向排列、按内容定高的文本框 */
function BatchTextDialog({
  store,
  pageIndex,
  onClose,
  onSelect,
}: {
  store: EditorStore;
  pageIndex: number;
  onClose: () => void;
  onSelect: (ids: string[]) => void;
}) {
  const page = store.doc.pages[pageIndex];
  const [raw, setRaw] = useState('');
  const [fontSize, setFontSize] = useState(24);
  const [lineHeight, setLineHeight] = useState(1.5);
  const [width, setWidth] = useState(480);
  const [gap, setGap] = useState(12);
  const [x, setX] = useState(Math.round((page?.x ?? 0) + 40));
  const [y, setY] = useState(Math.round((page?.y ?? 0) + 40));
  const [result, setResult] = useState<string | null>(null);

  const lines = raw.split('\n').filter((line) => line.trim().length > 0);

  const generate = () => {
    const created = buildTextStack(store.doc, { lines, x, y, width, fontSize, lineHeight, gap });
    if (created.length === 0) {
      setResult('没有可导入的文案');
      return;
    }
    store.commit((d) => withPageNodes(d, [...d.pages[pageIndex].nodes, ...created], pageIndex));
    onSelect(created.map((n) => n.id));
    setResult(`已生成 ${created.length} 个文本框`);
  };

  return (
    <Modal
      title="批量导入文案"
      wide
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            关闭
          </button>
          <button className="btn btn-primary" disabled={lines.length === 0} onClick={generate}>
            生成 {lines.length} 个文本框
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label className="field" style={{ gap: 3 }}>
          <span className="hint" style={{ fontSize: 11 }}>文案（每行一个文本框）</span>
          <textarea
            className="textarea"
            style={{ minHeight: 160, fontSize: 12.5 }}
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
            placeholder={'第一行文案\n第二行文案\n第三行文案'}
          />
        </label>
        <div className="form-grid cols-2">
          <NumField label="字号" value={fontSize} min={4} step={1} onCommit={setFontSize} />
          <NumField label="行高倍数" value={lineHeight} min={0.6} step={0.1} onCommit={setLineHeight} />
          <NumField label={`文本框宽（${store.doc.canvas.unit}）`} value={width} min={8} onCommit={setWidth} />
          <NumField label="垂直间距" value={gap} step={1} onCommit={setGap} />
          <NumField label="起点 X" value={x} onCommit={setX} />
          <NumField label="起点 Y" value={y} onCommit={setY} />
        </div>
        {result && <div className="hint" style={{ color: 'var(--ok)' }}>{result}</div>}
        <div className="hint" style={{ fontSize: 11.5 }}>
          每个文本框按内容自动定高，溢出风险比手建低；生成后可 Ctrl+Z 撤销，或在图层面板里批量调样式。
        </div>
      </div>
    </Modal>
  );
}

function deepPatch(node: SceneNode, id: string, p: Partial<SceneNode>): SceneNode {
  if (node.type !== 'group' && node.type !== 'bool') return node;
  return { ...node, children: node.children.map((c) => (c.id === id ? ({ ...c, ...p } as SceneNode) : deepPatch(c, id, p))) };
}

function AlignBar({ store, pageIndex, ids, multi, canGroup, onSelect, base }: { store: EditorStore; pageIndex: number; ids: string[]; multi: boolean; canGroup: boolean; onSelect: (ids: string[]) => void; base: 'page' | 'selection' }) {
  const items: { kind: AlignKind; title: string }[] = [
    { kind: 'left', title: '左对齐' },
    { kind: 'hcenter', title: '水平居中' },
    { kind: 'right', title: '右对齐' },
    { kind: 'top', title: '顶对齐' },
    { kind: 'vcenter', title: '垂直居中' },
    { kind: 'bottom', title: '底对齐' },
  ];
  return (
    <>
      <div className="align-bar">
        {items.map((it) => (
          <button key={it.kind} className="align-btn" title={it.title} onClick={() => alignCommand(store, ids, it.kind, pageIndex, base)}>
            <AlignIcon kind={it.kind} />
          </button>
        ))}
        <span className="align-sep" />
        <button className="align-btn" title="水平等距分布" disabled={!multi || ids.length < 3} onClick={() => distributeCommand(store, ids, 'h', pageIndex)}>
          <AlignIcon kind="dh" />
        </button>
        <button className="align-btn" title="垂直等距分布" disabled={!multi || ids.length < 3} onClick={() => distributeCommand(store, ids, 'v', pageIndex)}>
          <AlignIcon kind="dv" />
        </button>
      </div>
      {canGroup && (
        <button className="btn btn-sm" style={{ marginTop: 8, width: '100%' }} onClick={() => onSelect(groupCommand(store, ids, pageIndex))}>
          <Icon name="layers" size={14} /> 编组 (Ctrl+G)
        </button>
      )}
    </>
  );
}

function TextEditor({
  store,
  pageIndex,
  node,
  onPatch,
  textStyles,
  styleName,
  setStyleName,
}: {
  store: EditorStore;
  pageIndex: number;
  node: TextNode;
  onPatch: (p: Partial<SceneNode>) => void;
  textStyles: Record<string, Partial<TextNode>>;
  styleName: string;
  setStyleName: (v: string) => void;
}) {
  const dialog = useDialog();
  const [fontOpen, setFontOpen] = useState(false);
  const [fontQuery, setFontQuery] = useState('');
  const [systemFonts, setSystemFonts] = useState<ServerFontListEntry[]>([]);
  const [fontAudit, setFontAudit] = useState<{
    status: 'idle' | 'ok' | 'uninstalled' | 'missing';
    matched?: ServerFontListEntry;
    coverage?: FontCoverageReport;
    replacements: { name: string; fontFamily: string; format?: string }[];
  }>({ status: 'idle', replacements: [] });
  const [outlining, setOutlining] = useState(false);
  const pathNodes = (store.doc.pages[pageIndex]?.nodes ?? []).filter((n) => n.type === 'path');

  useEffect(() => {
    let alive = true;
    listFonts()
      .then((list) => {
        if (alive) setSystemFonts(list);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (systemFonts.length === 0) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        const suggested = suggestFontEntry(systemFonts, node);
        const excludeFile = suggested?.matchedFamily ? suggested.entry.file : undefined;
        const replacements = suggestReplacementFonts(systemFonts, node, excludeFile, 3).map((item) => ({
          name: item.name,
          fontFamily: item.fontFamily,
          format: item.format,
        }));
        const rawFirst = node.fontFamily.split(',')[0]?.trim().replace(/^["']|["']$/g, '').toLowerCase() ?? '';
        const isGeneric =
          !rawFirst ||
          ['sans-serif', 'serif', 'monospace', 'system-ui', 'cursive', 'fantasy', 'inherit'].includes(rawFirst);

        if (!isGeneric && (!suggested || !suggested.matchedFamily)) {
          if (!cancelled) {
            setFontAudit({ status: 'uninstalled', matched: suggested?.entry, replacements });
          }
          return;
        }
        if (!suggested) return;
        const report = node.text.trim()
          ? await checkFontCoverageViaServer({
              file: suggested.entry.file,
              faceIndex: suggested.entry.faceIndex ?? 0,
              text: node.text,
            })
          : null;
        if (cancelled) return;
        if (report && report.missing.length > 0) {
          setFontAudit({ status: 'missing', matched: suggested.entry, coverage: report, replacements });
        } else {
          setFontAudit({ status: 'ok', matched: suggested.entry, coverage: report ?? undefined, replacements: [] });
        }
      })();
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [systemFonts, node.fontFamily, node.fontWeight, node.italic, node.text]);

  const filteredSystemFonts = useMemo(() => {
    if (!fontOpen || systemFonts.length === 0) return [];
    const q = fontQuery.trim().toLowerCase();
    const seen = new Set<string>();
    const out: { entry: ServerFontListEntry; cssFamily: string; label: string }[] = [];
    for (const entry of systemFonts) {
      const cssFamily = fontEntryToCssFamily(entry);
      const label = cssFamily.split(',')[0].replace(/^"|"$/g, '');
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      if (q && !label.toLowerCase().includes(q) && !entry.name.toLowerCase().includes(q) && !entry.file.toLowerCase().includes(q)) {
        continue;
      }
      seen.add(key);
      out.push({ entry, cssFamily, label });
      if (out.length >= 40) break;
    }
    return out;
  }, [fontOpen, systemFonts, fontQuery]);

  /** 把这个文字节点转成矢量路径（走本地字体解析服务） */
  const outlineThis = async () => {
    setOutlining(true);
    try {
      const page = store.doc.pages[pageIndex];
      const temp = { ...store.doc, pages: [{ ...page, nodes: [node] }] };
      const res = await documentWithOutlinedText(temp, {});
      const outNode = res.doc.pages[0]?.nodes[0];
      if (res.outlined > 0 && outNode && outNode.type !== 'text') {
        store.commit((d) => withPageNodes(d, d.pages[pageIndex].nodes.map((n) => (n.id === node.id ? outNode : n)), pageIndex));
      } else {
        void dialog.alert({
          title: '文字转曲失败',
          message: '字体解析服务不可用，或该字体在本机找不到。文字已保持原样。',
        });
      }
    } finally {
      setOutlining(false);
    }
  };
  return (    <>
      <Group title="文字排版">
        <TextArea label="内容（回车换行）" value={node.text} onCommit={(v) => onPatch({ text: v } as Partial<SceneNode>)} />
        {(() => {
          const metrics = measureTextBlock(node);
          if (metrics.overflow <= 2) return null;
          return (
            <div className="text-overflow-warn" style={{ marginTop: 6 }}>
              <div>
                文字超出文本框约 <b>{Math.round(metrics.overflow)}</b> px（{metrics.lines} 行 / 需 {metrics.height} px，框高 {Math.round(node.height)} px），导出会压到下方元素。
              </div>
              <button className="btn btn-sm" style={{ marginTop: 4 }} onClick={() => onPatch({ height: metrics.height } as Partial<SceneNode>)}>
                按内容调整高度
              </button>
            </div>
          );
        })()}
        <div style={{ marginTop: 6 }}>
          <Row>
            <NumField label="字号" value={node.fontSize} step={0.5} min={1} onCommit={(v) => onPatch({ fontSize: v } as Partial<SceneNode>)} />
            <NumField label="行高倍数" value={node.lineHeight} step={0.1} min={0.6} onCommit={(v) => onPatch({ lineHeight: v } as Partial<SceneNode>)} />
            <NumField label="字距" value={node.letterSpacing ?? 0} step={0.2} onCommit={(v) => onPatch({ letterSpacing: v } as Partial<SceneNode>)} />
            <NumField label="段距" value={node.paragraphSpacing ?? 0} step={1} onCommit={(v) => onPatch({ paragraphSpacing: v } as Partial<SceneNode>)} />
          </Row>
        </div>
        <div style={{ marginTop: 6 }}>
          <ColorField label="颜色" value={node.color} onLive={(v) => onPatch({ color: v } as Partial<SceneNode>)} onCommit={(v) => onPatch({ color: v } as Partial<SceneNode>)} />
        </div>
        <div style={{ marginTop: 6 }}>
          <Row>
            <div className="field" style={{ gap: 3 }}>
              <span className="hint" style={{ fontSize: 11 }}>描边</span>
              <Toggle
                label="启用"
                checked={Boolean(node.stroke)}
                onChange={(v) =>
                  onPatch(
                    { stroke: v ? { color: '#ffffff', width: Math.max(2, Math.round(node.fontSize * 0.06)) } : undefined } as Partial<SceneNode>,
                  )
                }
              />
            </div>
            {node.stroke ? (
              <>
                <ColorField
                  label="描边色"
                  value={node.stroke.color}
                  onLive={(v) => onPatch({ stroke: { ...node.stroke!, color: v } } as Partial<SceneNode>)}
                  onCommit={(v) => onPatch({ stroke: { ...node.stroke!, color: v } } as Partial<SceneNode>)}
                />
                <NumField
                  label="粗细"
                  value={node.stroke.width}
                  step={0.5}
                  min={0.5}
                  onCommit={(v) => onPatch({ stroke: { ...node.stroke!, width: v } } as Partial<SceneNode>)}
                />
              </>
            ) : null}
          </Row>
          <div className="hint" style={{ fontSize: 10.5, marginTop: 3 }}>
            描边画在填充下层（paint-order），不会吃掉字形；用来做「红字白边」这类标题效果。
          </div>
        </div>
        <div style={{ marginTop: 6 }}>
          <button className="btn btn-sm" style={{ width: '100%' }} disabled={outlining} onClick={() => void outlineThis()}>
            {outlining ? '转曲中…' : '轮廓化为路径（转曲）'}
          </button>
          <div className="hint" style={{ fontSize: 10.5, marginTop: 3 }}>
            用本机字体解析成矢量路径；转曲后不可再改文字，但不会因缺字体跑版。
          </div>
        </div>
        <div style={{ marginTop: 6 }}>
          <Row>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <span className="hint" style={{ fontSize: 11 }}>字体（点击试排）</span>
              <button className="btn" style={{ justifyContent: 'space-between' }} onClick={() => setFontOpen(!fontOpen)}>
                <span style={{ fontFamily: node.fontFamily, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{node.fontFamily.split(',')[0].replace(/["']/g, '')}</span>
                <Icon name="chevron-left" size={11} className={fontOpen ? 'caret-collapsed' : 'caret-open'} />
              </button>
              {fontOpen && (
                <div className="font-list">
                  {[...FONT_STACKS, { value: node.fontFamily, label: '当前（自定义）' }].filter((v, i, a) => a.findIndex((x) => x.value === v.value) === i).map((f) => (
                    <button
                      key={f.value}
                      onClick={() => {
                        onPatch({ fontFamily: f.value } as Partial<SceneNode>);
                        setFontOpen(false);
                      }}
                      style={{
                        display: 'block',
                        width: '100%',
                        textAlign: 'left',
                        padding: '5px 8px',
                        border: 0,
                        borderBottom: '1px solid var(--line)',
                        background: node.fontFamily === f.value ? 'var(--brand-weak)' : 'transparent',
                        cursor: 'pointer',
                        fontFamily: f.value,
                        fontSize: 15,
                        color: 'var(--ink)',
                      }}
                    >
                      永和九年 Aa 123
                      <span style={{ fontFamily: 'var(--font)', fontSize: 10.5, color: 'var(--muted)', marginLeft: 8 }}>{f.label}</span>
                    </button>
                  ))}
                  {systemFonts.length > 0 && (
                    <div style={{ padding: '6px 8px', borderBottom: '1px solid var(--line)', background: 'var(--c-surface-2, #f8fafc)' }}>
                      <div className="hint" style={{ fontSize: 10.5, marginBottom: 4 }}>
                        本机已装字体（{systemFonts.length} 个字面 · 支持 TTF / OTF / TTC）
                      </div>
                      <input
                        className="input"
                        style={{ width: '100%', height: 24, fontSize: 11.5, padding: '2px 7px' }}
                        placeholder="搜索本机字体名或文件名…"
                        value={fontQuery}
                        onChange={(e) => setFontQuery(e.target.value)}
                        onClick={(e) => e.stopPropagation()}
                      />
                    </div>
                  )}
                  {filteredSystemFonts.map(({ entry, cssFamily, label }) => (
                    <button
                      key={`${entry.file}-${entry.faceIndex ?? 0}`}
                      onClick={() => {
                        onPatch({ fontFamily: cssFamily } as Partial<SceneNode>);
                        setFontOpen(false);
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        width: '100%',
                        textAlign: 'left',
                        padding: '5px 8px',
                        border: 0,
                        borderBottom: '1px solid var(--line)',
                        background: node.fontFamily === cssFamily ? 'var(--brand-weak)' : 'transparent',
                        cursor: 'pointer',
                        color: 'var(--ink)',
                      }}
                    >
                      <span style={{ fontFamily: cssFamily, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {label}
                      </span>
                      <span style={{ fontFamily: 'var(--font)', fontSize: 10, color: 'var(--muted)', flex: 'none' }}>
                        {(entry.format ?? 'ttf').toUpperCase()}
                        {entry.hasKerning ? ' · 字距' : ''}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <SelectField
              label="字重"
              value={String(node.fontWeight)}
              options={[
                { value: '300', label: '细 300' },
                { value: '400', label: '常规 400' },
                { value: '500', label: '中等 500' },
                { value: '700', label: '粗 700' },
                { value: '800', label: '特粗 800' },
                { value: '900', label: '黑 900' },
              ]}
              onCommit={(v) => onPatch({ fontWeight: Number(v) } as Partial<SceneNode>)}
            />
          </Row>
          {fontAudit.status === 'ok' && fontAudit.matched && (
            <div className="hint" style={{ fontSize: 10.5, marginTop: 4, color: 'var(--ok)' }}>
              ✓ 已匹配本机字体：{fontAudit.matched.name} · {(fontAudit.matched.format ?? 'ttf').toUpperCase()}
              {fontAudit.matched.hasKerning ? ' · 支持字距' : ''}
            </div>
          )}
          {fontAudit.status === 'uninstalled' && (
            <div className="text-overflow-warn" style={{ marginTop: 6 }}>
              <div>本机未安装当前字体，转曲或跨设备导出可能回退跑版。</div>
              {fontAudit.replacements.length > 0 && (
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                  {fontAudit.replacements.slice(0, 2).map((rep) => (
                    <button
                      key={rep.fontFamily}
                      className="btn btn-sm"
                      onClick={() => onPatch({ fontFamily: rep.fontFamily } as Partial<SceneNode>)}
                    >
                      换为 {rep.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {fontAudit.status === 'missing' && fontAudit.coverage && (
            <div className="text-overflow-warn" style={{ marginTop: 6 }}>
              <div>
                当前字体「{fontAudit.coverage.fontName}」缺少 <b>{fontAudit.coverage.missing.length}</b> 个字形（
                {fontAudit.coverage.missing.slice(0, 6).join('、')}
                {fontAudit.coverage.missing.length > 6 ? '…' : ''}），转曲或导出可能缺字。
              </div>
              {fontAudit.replacements.length > 0 && (
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                  {fontAudit.replacements.slice(0, 2).map((rep) => (
                    <button
                      key={rep.fontFamily}
                      className="btn btn-sm"
                      onClick={() => onPatch({ fontFamily: rep.fontFamily } as Partial<SceneNode>)}
                    >
                      换为 {rep.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        <div style={{ marginTop: 6 }}>
          <Row>
            <SelectField
              label="对齐"
              value={node.align}
              options={[
                { value: 'left', label: '左对齐' },
                { value: 'center', label: '居中' },
                { value: 'right', label: '右对齐' },
              ]}
              onCommit={(v) => onPatch({ align: v } as Partial<SceneNode>)}
            />
            <SelectField
              label="方向"
              value={node.direction ?? 'horizontal'}
              options={[
                { value: 'horizontal', label: '横排' },
                { value: 'vertical', label: '竖排（自上而下）' },
              ]}
              onCommit={(v) => onPatch({ direction: v as 'horizontal' | 'vertical' } as Partial<SceneNode>)}
            />
            <SelectField
              label="沿路径"
              value={node.pathId ?? ''}
              options={[{ value: '', label: '不绑定' }, ...pathNodes.map((p) => ({ value: p.id, label: p.name || '路径' }))]}
              onCommit={(v) => onPatch({ pathId: v || undefined } as Partial<SceneNode>)}
            />
          </Row>
        </div>
        {node.pathId && (
          <div style={{ marginTop: 6 }}>
            <NumField label="起点偏移 %" value={node.pathOffset ?? 0} min={0} max={100} step={5} onCommit={(v) => onPatch({ pathOffset: v } as Partial<SceneNode>)} />
          </div>
        )}
        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <Toggle label="自动换行" checked={node.wrap !== false} onChange={(v) => onPatch({ wrap: v } as Partial<SceneNode>)} />
          <Toggle label="斜体" checked={node.italic === true} onChange={(v) => onPatch({ italic: v } as Partial<SceneNode>)} />
          <Toggle label="下划线" checked={node.underline === true} onChange={(v) => onPatch({ underline: v } as Partial<SceneNode>)} />
          <Toggle label="仅描边（空心字）" checked={node.outlineOnly === true} onChange={(v) => onPatch({ outlineOnly: v } as Partial<SceneNode>)} />
        </div>
      </Group>

      <Group title="富文本分段">
        <div className="hint" style={{ fontSize: 11, lineHeight: 1.6, marginBottom: 5 }}>
          给指定字符区间单独设样式（草稿阶段：按字符位置精确控制）。
        </div>
        {(node.runs ?? []).map((r, i) => (
          <div key={i} style={{ display: 'flex', gap: 4, alignItems: 'flex-end', marginBottom: 4 }}>
            <NumField label="起" value={r.start} min={0} onCommit={(v) => {
              const runs = [...(node.runs ?? [])];
              runs[i] = { ...r, start: v };
              onPatch({ runs } as Partial<SceneNode>);
            }} />
            <NumField label="止" value={r.end} min={0} onCommit={(v) => {
              const runs = [...(node.runs ?? [])];
              runs[i] = { ...r, end: v };
              onPatch({ runs } as Partial<SceneNode>);
            }} />
            <NumField label="字号" value={r.style.fontSize ?? node.fontSize} min={1} onCommit={(v) => {
              const runs = [...(node.runs ?? [])];
              runs[i] = { ...r, style: { ...r.style, fontSize: v } };
              onPatch({ runs } as Partial<SceneNode>);
            }} />
            <button className="btn btn-ghost btn-icon" style={{ width: 26, height: 32 }} onClick={() => onPatch({ runs: (node.runs ?? []).filter((_, j) => j !== i) } as Partial<SceneNode>)}>
              <Icon name="x" size={13} />
            </button>
          </div>
        ))}
        <button
          className="btn btn-sm"
          style={{ width: '100%' }}
          onClick={() => onPatch({ runs: [...(node.runs ?? []), { start: 0, end: Math.min(2, node.text.length), style: { color: '#ef4444', fontWeight: 900 } }] } as Partial<SceneNode>)}
        >
          <Icon name="plus" size={14} /> 添加分段
        </button>
      </Group>

      <Group title="段落样式">
        {Object.keys(textStyles).length === 0 && <div className="hint" style={{ fontSize: 11.5, marginBottom: 5 }}>还没有段落样式。</div>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 5 }}>
          {Object.entries(textStyles).map(([name, s]) => (
            <div key={name} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <button className="btn btn-sm" style={{ flex: 1 }} onClick={() => onPatch(s as Partial<SceneNode>)}>
                {name}
              </button>
              <span className="hint" style={{ fontSize: 10.5 }}>{s.fontSize ?? node.fontSize}</span>
              <button
                className="btn btn-ghost btn-icon"
                style={{ width: 26, height: 26 }}
                onClick={() =>
                  store.commit((d) => {
                    const next = { ...(d.textStyles ?? {}) };
                    delete next[name];
                    return { ...d, textStyles: next };
                  })
                }
              >
                <Icon name="x" size={13} />
              </button>
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          <input className="input" placeholder="样式名" value={styleName} onChange={(e) => setStyleName(e.target.value)} />
          <button
            className="btn btn-sm"
            disabled={!styleName.trim()}
            onClick={() => {
              store.commit((d) => ({
                ...d,
                textStyles: {
                  ...(d.textStyles ?? {}),
                  [styleName.trim()]: { fontSize: node.fontSize, fontWeight: node.fontWeight, lineHeight: node.lineHeight, fontFamily: node.fontFamily, color: node.color, letterSpacing: node.letterSpacing },
                },
              }));
              setStyleName('');
            }}
          >
            保存
          </button>
        </div>
      </Group>
    </>
  );
}
