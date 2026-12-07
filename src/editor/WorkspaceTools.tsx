import { useEffect, useState } from 'react';
import { findNode, nodeBounds } from '../shared/design-schema.ts';
import type { SceneNode, Unit } from '../shared/design-schema.ts';
import { CustomSelect, Icon } from '../components/ui.tsx';
import type { EditorStore } from './store.ts';
import type { EditorPrefs, ShapeTool, Tool } from './types.ts';
import type { RefAnchor } from './geometry-aids.ts';
import { anchorFactors, rectAnchorPoint, resizeRectByAnchor } from './geometry-aids.ts';
import {
  alignCommand,
  distributeCommand,
  flipCommand,
  groupCommand,
  moveToCommand,
  patchNodeCommand,
  resizeCommand,
  rotateByCommand,
} from './commands.ts';
import { NumField } from './inspector/controls.tsx';

const ANCHORS: { id: RefAnchor; title: string }[] = [
  { id: 'tl', title: '左上角' },
  { id: 'tc', title: '上中' },
  { id: 'tr', title: '右上角' },
  { id: 'ml', title: '左中' },
  { id: 'mc', title: '中心' },
  { id: 'mr', title: '右中' },
  { id: 'bl', title: '左下角' },
  { id: 'bc', title: '下中' },
  { id: 'br', title: '右下角' },
];

const SHAPE_TOOL_LABEL: Record<ShapeTool, string> = {
  rect: '绘制矩形',
  ellipse: '绘制椭圆',
  polygon: '绘制多边形',
  line: '绘制直线',
  text: '绘制文本',
  image: '绘制图片框',
};

const UNIT_OPTIONS: Unit[] = ['px', 'mm', 'cm', 'm'];

function isShapeTool(t?: Tool): t is ShapeTool {
  return t === 'rect' || t === 'ellipse' || t === 'polygon' || t === 'line' || t === 'text' || t === 'image';
}

/** 9 点变换基准锚点选择器（对齐 AI / CDR / CAD 变换面板） */
export function AnchorMatrix({ value, onChange }: { value: RefAnchor; onChange: (a: RefAnchor) => void }) {
  const currentTitle = ANCHORS.find((a) => a.id === value)?.title ?? '左上角';
  return (
    <div
      className="anchor-matrix"
      role="radiogroup"
      aria-label="变换基准锚点"
      title={`变换基准点：${currentTitle}（决定 X/Y 坐标原点与修改尺寸时的固定点）`}
    >
      <span className="anchor-matrix-frame" aria-hidden="true" />
      {ANCHORS.map((a) => (
        <button
          key={a.id}
          type="button"
          role="radio"
          aria-checked={value === a.id}
          title={`变换基准点：${a.title}`}
          className={`anchor-dot${value === a.id ? ' active' : ''}`}
          onClick={() => onChange(a.id)}
        />
      ))}
    </div>
  );
}

type Props = { store: EditorStore; index: number; ids: string[] };
export function GeometryBar({
  store,
  index,
  ids,
  onSelect,
  ratio,
  setRatio,
  prefs,
  setPrefs,
  tool,
}: Props & {
  onSelect: (ids: string[]) => void;
  ratio: boolean;
  setRatio: (v: boolean) => void;
  prefs?: EditorPrefs;
  setPrefs?: (p: EditorPrefs) => void;
  tool?: Tool;
}) {
  const page = store.doc.pages[index];
  const node = ids.length === 1 ? findNode(page.nodes, ids[0]) : null;
  const bounds = node ? nodeBounds(node) : page;
  const anchor: RefAnchor = prefs?.refAnchor ?? 'tl';
  const anchorPos = node ? rectAnchorPoint(bounds, anchor) : { x: page.x, y: page.y };
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState('');

  useEffect(() => {
    setRenaming(false);
  }, [node?.id]);

  function change(key: 'x' | 'y' | 'width' | 'height', value: number) {
    if (node) {
      if (key === 'x' || key === 'y') {
        const { fx, fy } = anchorFactors(anchor);
        const nextLeft = key === 'x' ? value - bounds.width * fx : bounds.x;
        const nextTop = key === 'y' ? value - bounds.height * fy : bounds.y;
        if (Math.abs(nextLeft - bounds.x) < 0.001 && Math.abs(nextTop - bounds.y) < 0.001) return;
        moveToCommand(store, ids, nextLeft, nextTop, index);
      } else {
        if (Math.abs(bounds[key] - value) < 0.001) return;
        let nextW = key === 'width' ? value : bounds.width;
        let nextH = key === 'height' ? value : bounds.height;
        if (ratio && bounds.width && bounds.height) {
          if (key === 'width') nextH = (value * bounds.height) / bounds.width;
          else nextW = (value * bounds.width) / bounds.height;
        }
        const rect = resizeRectByAnchor(bounds, nextW, nextH, anchor);
        resizeCommand(store, node.id, rect, index);
      }
    } else if (!ids.length && (key === 'width' || key === 'height')) {
      if (Math.abs(bounds[key] - value) < 0.001) return;
      store.commit((d) => ({ ...d, pages: d.pages.map((p, i) => (i === index ? { ...p, [key]: value } : p)) }));
    }
  }

  const commitRename = () => {
    setRenaming(false);
    if (!node) return;
    const trimmed = nameDraft.trim();
    if (trimmed && trimmed !== node.name) {
      patchNodeCommand(store, node.id, { name: trimmed }, index);
    }
  };

  const activeShapeTool = isShapeTool(tool) ? tool : null;

  return (
    <section className="geometry-bar" aria-label="几何属性">
      {/* 对象名 / 选区 / 画板标题（单选时支持双击直接改名） */}
      {node && renaming ? (
        <input
          className="geo-name-input"
          autoFocus
          value={nameDraft}
          onChange={(e) => setNameDraft(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitRename();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setRenaming(false);
            }
          }}
        />
      ) : (
        <strong
          title={node ? `${node.name || '对象'}（双击重命名）` : undefined}
          className={node ? 'geo-name-editable' : undefined}
          onDoubleClick={() => {
            if (!node || node.locked) return;
            setNameDraft(node.name || '');
            setRenaming(true);
          }}
        >
          {node?.name || (ids.length ? '选区' : '画板')}
        </strong>
      )}

      {/* 9 点变换基准锚点矩阵 */}
      {node && prefs && setPrefs && (
        <AnchorMatrix value={anchor} onChange={(refAnchor) => setPrefs({ ...prefs, refAnchor })} />
      )}

      {/* X / Y 紧凑数值框 */}
      {node && (
        <div className="geo-group">
          <NumField
            compact
            dataField="x"
            label="X"
            width={88}
            disabled={node.locked}
            value={Math.round((anchorPos.x - page.x) * 100) / 100}
            onCommit={(v) => change('x', v + page.x)}
          />
          <NumField
            compact
            dataField="y"
            label="Y"
            width={88}
            disabled={node.locked}
            value={Math.round((anchorPos.y - page.y) * 100) / 100}
            onCommit={(v) => change('y', v + page.y)}
          />
        </div>
      )}

      {/* 宽 [锁比例图标] 高 + 可切换单位 */}
      {ids.length <= 1 && (
        <div className="geo-group dim-pair">
          <NumField
            compact
            dataField="width"
            label="宽"
            width={88}
            disabled={node?.locked}
            min={node ? (node.type === 'line' ? 0 : 0.5) : 1}
            value={Math.round(bounds.width * 100) / 100}
            onCommit={(v) => change('width', v)}
          />
          {node && (
            <button
              type="button"
              className={`icon-mini-btn ratio-link-btn${ratio ? ' active' : ''}`}
              aria-pressed={ratio}
              title={ratio ? '已锁定宽高比（点击解除）' : '锁定宽高比'}
              aria-label="锁定比例"
              onClick={() => setRatio(!ratio)}
            >
              <Icon name={ratio ? 'link' : 'unlink'} size={13} />
            </button>
          )}
          <NumField
            compact
            dataField="height"
            label="高"
            width={88}
            disabled={node?.locked}
            min={node ? (node.type === 'line' ? 0 : 0.5) : 1}
            value={Math.round(bounds.height * 100) / 100}
            onCommit={(v) => change('height', v)}
          />
          <CustomSelect
            size="pill"
            menuMinWidth={88}
            ariaLabel="切换文档单位"
            title="点击快速切换文档单位"
            dataSelect="unit"
            value={store.doc.canvas.unit}
            options={UNIT_OPTIONS.map((u) => ({ value: u, label: u }))}
            onChange={(unit) => store.commit((d) => ({ ...d, canvas: { ...d.canvas, unit } }), `切换单位为 ${unit}`)}
          />
        </div>
      )}

      {/* 单选变换区：旋转 + 翻转/90° 图标组 + 形状专属快捷项 */}
      {node && (
        <>
          <span className="geo-sep" aria-hidden="true" />
          <NumField
            compact
            dataField="rotation"
            label="∠"
            suffix="°"
            width={64}
            ariaLabel="旋转角度"
            title="旋转角度（输入算式或按住标签左右拖动微调）"
            value={node.rotation ?? 0}
            disabled={node.locked}
            onCommit={(rotation) => patchNodeCommand(store, node.id, { rotation }, index)}
          />
          <div className="icon-btn-group" role="group" aria-label="翻转与旋转">
            <button
              type="button"
              className="icon-mini-btn"
              disabled={node.locked}
              title="水平翻转 (Shift+H)"
              aria-label="水平翻转"
              onClick={() => flipCommand(store, [node.id], 'h', index)}
            >
              <Icon name="flip-h" size={14} />
            </button>
            <button
              type="button"
              className="icon-mini-btn"
              disabled={node.locked}
              title="垂直翻转 (Shift+V)"
              aria-label="垂直翻转"
              onClick={() => flipCommand(store, [node.id], 'v', index)}
            >
              <Icon name="flip-v" size={14} />
            </button>
            <button
              type="button"
              className="icon-mini-btn"
              disabled={node.locked}
              title="顺时针旋转 90°"
              aria-label="顺时针旋转 90°"
              onClick={() => rotateByCommand(store, [node.id], 90, index)}
            >
              <Icon name="rotate-cw" size={14} />
            </button>
          </div>

          {node.type === 'rect' && (
            <>
              <span className="geo-sep" aria-hidden="true" />
              <NumField
                compact
                dataField="cornerRadius"
                label="R"
                width={66}
                min={0}
                disabled={node.locked}
                ariaLabel="矩形圆角"
                title="统一圆角半径（输入算式或左右拖动 R 标签微调）"
                value={node.cornerRadius ?? 0}
                onCommit={(v) => patchNodeCommand(store, node.id, { cornerRadius: v, cornerRadii: undefined }, index)}
              />
            </>
          )}

          {node.type === 'polygon' && (
            <>
              <span className="geo-sep" aria-hidden="true" />
              <NumField
                compact
                dataField="sides"
                label="边"
                width={66}
                min={3}
                max={24}
                step={1}
                disabled={node.locked}
                ariaLabel="多边形边数"
                title="多边形边数 (3~24)"
                value={node.sides}
                onCommit={(v) => patchNodeCommand(store, node.id, { sides: Math.max(3, Math.min(24, Math.round(v))) }, index)}
              />
            </>
          )}
        </>
      )}

      {/* 文本专属快捷栏 */}
      {node?.type === 'text' && (
        <fieldset disabled={node.locked} className="text-context">
          <span className="geo-sep" aria-hidden="true" />
          <CustomSelect
            size="sm"
            ariaLabel="字体"
            disabled={node.locked}
            style={{ width: 124 }}
            menuMinWidth={150}
            value={node.fontFamily}
            options={Array.from(new Set([node.fontFamily, 'Microsoft YaHei', 'SimSun', 'SimHei', 'Georgia', 'Arial'])).map((f) => ({ value: f, label: f }))}
            onChange={(fontFamily) => patchNodeCommand(store, node.id, { fontFamily }, index)}
          />
          <NumField compact label="字" width={68} ariaLabel="字号" value={node.fontSize} min={1} onCommit={(fontSize) => patchNodeCommand(store, node.id, { fontSize }, index)} />
          <NumField compact label="距" width={64} ariaLabel="字距" value={node.letterSpacing ?? 0} onCommit={(letterSpacing) => patchNodeCommand(store, node.id, { letterSpacing }, index)} />
          <CustomSelect
            size="sm"
            ariaLabel="文字对齐"
            disabled={node.locked}
            style={{ width: 78 }}
            menuMinWidth={96}
            value={node.align}
            options={[
              { value: 'left', label: '左对齐' },
              { value: 'center', label: '居中' },
              { value: 'right', label: '右对齐' },
            ]}
            onChange={(align) => patchNodeCommand(store, node.id, { align }, index)}
          />
        </fieldset>
      )}

      {/* 无选中时的快捷视图开关 */}
      {!ids.length && prefs && setPrefs && (
        <div className="ctx-quick-toggles">
          <button type="button" title="显示/隐藏标尺 (Ctrl+R)" aria-pressed={prefs.showRulers} onClick={() => setPrefs({ ...prefs, showRulers: !prefs.showRulers })}>
            标尺
          </button>
          <button type="button" title="显示/隐藏网格 (Ctrl+')" aria-pressed={prefs.showGrid} onClick={() => setPrefs({ ...prefs, showGrid: !prefs.showGrid })}>
            网格
          </button>
          <button type="button" title="显示/隐藏参考线 (Ctrl+;)" aria-pressed={prefs.showGuides} onClick={() => setPrefs({ ...prefs, showGuides: !prefs.showGuides })}>
            参考线
          </button>
          <button
            type="button"
            title="轮廓线框视图 (Ctrl+Shift+O)"
            aria-pressed={prefs.outlineMode}
            onClick={() => setPrefs({ ...prefs, outlineMode: !prefs.outlineMode })}
          >
            线框
          </button>
        </div>
      )}

      {/* CAD 图形工具激活时的连续绘制锁定开关 */}
      {activeShapeTool && prefs && setPrefs && (
        <div className="cad-bar-controls">
          <span className="cad-tool-pill">{SHAPE_TOOL_LABEL[activeShapeTool]}</span>
          <button
            type="button"
            data-continuous-draw="1"
            aria-pressed={prefs.continuousDraw}
            title={prefs.continuousDraw ? '连续绘制已锁定：画完后保持当前工具（点击关闭）' : '点击锁定连续绘制：画完一个图形不自动切回选择'}
            onClick={() => setPrefs({ ...prefs, continuousDraw: !prefs.continuousDraw })}
          >
            <Icon name="repeat" size={13} /> 连续绘制
          </button>
        </div>
      )}

      {/* 多选：一键 6 向对齐图标 + 分布 + 翻转 + 编组 */}
      {ids.length > 1 && (
        <>
          <span className="geo-count-pill">{ids.length} 个对象</span>
          <div className="icon-btn-group" role="group" aria-label="选区对齐">
            {(
              [
                ['left', 'align-left', '左对齐'],
                ['hcenter', 'align-hcenter', '水平居中'],
                ['right', 'align-right', '右对齐'],
                ['top', 'align-top', '顶对齐'],
                ['vcenter', 'align-vcenter', '垂直居中'],
                ['bottom', 'align-bottom', '底对齐'],
              ] as const
            ).map(([k, icon, label]) => (
              <button
                key={k}
                type="button"
                className="icon-mini-btn"
                title={label}
                aria-label={label}
                onClick={() => alignCommand(store, ids, k, index, 'selection')}
              >
                <Icon name={icon} size={14} />
              </button>
            ))}
          </div>
          <div className="icon-btn-group" role="group" aria-label="分布与翻转">
            <button
              type="button"
              className="icon-mini-btn"
              disabled={ids.length < 3}
              title="水平等距分布（至少选 3 个）"
              aria-label="水平分布"
              onClick={() => distributeCommand(store, ids, 'h', index)}
            >
              <Icon name="dist-h" size={14} />
            </button>
            <button
              type="button"
              className="icon-mini-btn"
              disabled={ids.length < 3}
              title="垂直等距分布（至少选 3 个）"
              aria-label="垂直分布"
              onClick={() => distributeCommand(store, ids, 'v', index)}
            >
              <Icon name="dist-v" size={14} />
            </button>
            <button
              type="button"
              className="icon-mini-btn"
              title="水平翻转 (Shift+H)"
              aria-label="水平翻转"
              onClick={() => flipCommand(store, ids, 'h', index)}
            >
              <Icon name="flip-h" size={14} />
            </button>
            <button
              type="button"
              className="icon-mini-btn"
              title="垂直翻转 (Shift+V)"
              aria-label="垂直翻转"
              onClick={() => flipCommand(store, ids, 'v', index)}
            >
              <Icon name="flip-v" size={14} />
            </button>
          </div>
          <button type="button" onClick={() => onSelect(groupCommand(store, ids, index))}>
            编组
          </button>
        </>
      )}
    </section>
  );
}

const colors = ['#101820', '#505b66', '#a6b2bd', '#ffffff', '#e43540', '#fd8132', '#ffce37', '#87c543', '#198354', '#19a6aa', '#42bcec', '#1371e9', '#3345ab', '#8058c9', '#c446ad', '#f276ac'];
export function ColorRail({ store, index, ids, onCollapse }: Props & { onCollapse?: () => void }) {
  const [stroke, setStroke] = useState(false);
  const selected = new Set(ids);
  function paint(color: string, outline: boolean) {
    function visit(n: SceneNode, inherited = false): SceneNode {
      if (n.locked || n.visible === false) return n;
      const active = inherited || selected.has(n.id);
      if (n.type === 'group' || n.type === 'bool') {
        const children = n.children.map((child) => visit(child, active));
        return children.some((child, i) => child !== n.children[i]) ? { ...n, children } : n;
      }
      if (!active) return n;
      if (outline && (n.type === 'line' || n.type === 'text' || 'fill' in n)) {
        if (n.stroke?.color === color && n.stroke.width > 0) return n;
        return { ...n, stroke: { ...n.stroke, width: n.stroke?.width || 1, color } };
      }
      if (!outline && n.type === 'text' && n.color !== color) return { ...n, color };
      if (!outline && 'fill' in n && !(n.fill?.kind === 'solid' && n.fill.color === color)) {
        return { ...n, fill: { kind: 'solid', color } };
      }
      return n;
    }
    store.commit((doc) => {
      const page = doc.pages[index];
      const nodes = page.nodes.map((node) => visit(node));
      if (nodes.every((node, i) => node === page.nodes[i])) return doc;
      return { ...doc, pages: doc.pages.map((p, i) => (i === index ? { ...p, nodes } : p)) };
    });
  }
  return (
    <aside className="color-rail" aria-label="快捷色板">
      {onCollapse && (
        <button type="button" className="color-rail-close" title="收起快捷色板" aria-label="收起快捷色板" aria-expanded={true} onClick={onCollapse}>
          <Icon name="chevron-right" size={15} />
        </button>
      )}
      <button type="button" className="paint-mode" aria-pressed={stroke} title="切换填充或描边" onClick={() => setStroke(!stroke)}>
        {stroke ? '描边' : '填充'}
      </button>
      {colors.map((color) => (
        <button
          key={color}
          style={{ backgroundColor: color }}
          className="paint-chip"
          disabled={!ids.length}
          title={color + ' · 单击' + (stroke ? '描边' : '填充') + '，右键描边'}
          aria-label={(stroke ? '描边 ' : '填充 ') + color}
          onClick={() => paint(color, stroke)}
          onContextMenu={(e) => {
            e.preventDefault();
            paint(color, true);
          }}
        />
      ))}
    </aside>
  );
}
