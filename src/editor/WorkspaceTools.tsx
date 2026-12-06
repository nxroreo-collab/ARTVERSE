import { useState } from 'react';
import { findNode, nodeBounds } from '../shared/design-schema.ts';
import type { SceneNode } from '../shared/design-schema.ts';
import { Icon } from '../components/ui.tsx';
import type { EditorStore } from './store.ts';
import type { EditorPrefs } from './types.ts';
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

/** 9 点变换基准锚点选择器（对齐 AI / CDR 变换面板） */
export function AnchorMatrix({ value, onChange }: { value: RefAnchor; onChange: (a: RefAnchor) => void }) {
  return (
    <div className="anchor-matrix" role="radiogroup" aria-label="变换基准锚点">
      {ANCHORS.map((a) => (
        <button
          key={a.id}
          type="button"
          role="radio"
          aria-checked={value === a.id}
          title={`基准点：${a.title}`}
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
}: Props & {
  onSelect: (ids: string[]) => void;
  ratio: boolean;
  setRatio: (v: boolean) => void;
  prefs?: EditorPrefs;
  setPrefs?: (p: EditorPrefs) => void;
}) {
  const page = store.doc.pages[index];
  const node = ids.length === 1 ? findNode(page.nodes, ids[0]) : null;
  const bounds = node ? nodeBounds(node) : page;
  const anchor: RefAnchor = prefs?.refAnchor ?? 'tl';
  const anchorPos = node ? rectAnchorPoint(bounds, anchor) : { x: page.x, y: page.y };

  function change(key: 'x' | 'y' | 'width' | 'height', value: number) {
    if (node) {
      if (key === 'x' || key === 'y') {
        const { fx, fy } = anchorFactors(anchor);
        const nextLeft = key === 'x' ? value - bounds.width * fx : bounds.x;
        const nextTop = key === 'y' ? value - bounds.height * fy : bounds.y;
        if (Math.abs(nextLeft - bounds.x) < 0.001 && Math.abs(nextTop - bounds.y) < 0.001) return;
        moveToCommand(store, ids, nextLeft, nextTop, index);
      } else {
        if (bounds[key] === value) return;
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
      if (bounds[key] === value) return;
      store.commit((d) => ({ ...d, pages: d.pages.map((p, i) => (i === index ? { ...p, [key]: value } : p)) }));
    }
  }

  return (
    <section className="geometry-bar" aria-label="几何属性">
      <strong>{node?.name || (ids.length ? '选区' : '画板')}</strong>
      {node && prefs && setPrefs && (
        <AnchorMatrix value={anchor} onChange={(refAnchor) => setPrefs({ ...prefs, refAnchor })} />
      )}
      {node && (
        <>
          <NumField label="X" disabled={node.locked} value={Math.round((anchorPos.x - page.x) * 100) / 100} onCommit={(v) => change('x', v + page.x)} />
          <NumField label="Y" disabled={node.locked} value={Math.round((anchorPos.y - page.y) * 100) / 100} onCommit={(v) => change('y', v + page.y)} />
        </>
      )}
      {ids.length <= 1 && (
        <>
          <NumField label="宽" disabled={node?.locked} min={node ? 0.5 : 1} value={Math.round(bounds.width * 100) / 100} onCommit={(v) => change('width', v)} />
          <NumField label="高" disabled={node?.locked} min={node ? 0.5 : 1} value={Math.round(bounds.height * 100) / 100} onCommit={(v) => change('height', v)} />
          <span>{store.doc.canvas.unit}</span>
        </>
      )}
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
      {ids.length > 1 && <span>{ids.length} 个对象</span>}
      {node && (
        <>
          <button type="button" aria-pressed={ratio} onClick={() => setRatio(!ratio)}>
            锁定比例
          </button>
          <NumField label="旋转°" value={node.rotation ?? 0} disabled={node.locked} onCommit={(rotation) => patchNodeCommand(store, node.id, { rotation }, index)} />
          <button type="button" disabled={node.locked} title="水平翻转 (Shift+H)" onClick={() => flipCommand(store, [node.id], 'h', index)}>
            水平翻转
          </button>
          <button type="button" disabled={node.locked} title="垂直翻转 (Shift+V)" onClick={() => flipCommand(store, [node.id], 'v', index)}>
            垂直翻转
          </button>
          <button type="button" disabled={node.locked} title="顺时针旋转 90°" onClick={() => rotateByCommand(store, [node.id], 90, index)}>
            90°
          </button>
        </>
      )}
      {node?.type === 'text' && (
        <fieldset disabled={node.locked} className="text-context">
          <select aria-label="字体" value={node.fontFamily} onChange={(e) => patchNodeCommand(store, node.id, { fontFamily: e.target.value }, index)}>
            {Array.from(new Set([node.fontFamily, 'Microsoft YaHei', 'SimSun', 'SimHei', 'Georgia', 'Arial'])).map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
          <NumField label="字号" value={node.fontSize} min={1} onCommit={(fontSize) => patchNodeCommand(store, node.id, { fontSize }, index)} />
          <NumField label="字距" value={node.letterSpacing ?? 0} onCommit={(letterSpacing) => patchNodeCommand(store, node.id, { letterSpacing }, index)} />
          <select aria-label="文字对齐" value={node.align} onChange={(e) => patchNodeCommand(store, node.id, { align: e.target.value as 'left' | 'center' | 'right' }, index)}>
            <option value="left">左对齐</option>
            <option value="center">居中</option>
            <option value="right">右对齐</option>
          </select>
        </fieldset>
      )}
      {ids.length > 1 && (
        <>
          <select aria-label="选区对齐" value="" onChange={(e) => alignCommand(store, ids, e.target.value as Parameters<typeof alignCommand>[2], index, 'selection')}>
            <option value="" disabled>
              对齐选区
            </option>
            {[
              ['left', '左对齐'],
              ['right', '右对齐'],
              ['top', '顶对齐'],
              ['bottom', '底对齐'],
              ['hcenter', '水平居中'],
              ['vcenter', '垂直居中'],
            ].map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <button type="button" disabled={ids.length < 3} onClick={() => distributeCommand(store, ids, 'h', index)}>
            水平分布
          </button>
          <button type="button" disabled={ids.length < 3} onClick={() => distributeCommand(store, ids, 'v', index)}>
            垂直分布
          </button>
          <button type="button" title="水平翻转 (Shift+H)" onClick={() => flipCommand(store, ids, 'h', index)}>
            水平翻转
          </button>
          <button type="button" title="垂直翻转 (Shift+V)" onClick={() => flipCommand(store, ids, 'v', index)}>
            垂直翻转
          </button>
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
