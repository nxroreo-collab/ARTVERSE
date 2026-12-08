/** 填充 / 描边 / 效果 编辑器 */
import { useState } from 'react';
import type { Asset } from '../../shared/api-types.ts';
import type { DesignDocument, Effect, Paint, Stroke } from '../../shared/design-schema.ts';
import { BLEND_MODES } from '../../shared/design-schema.ts';
import type { BlendMode } from '../../shared/design-schema.ts';
import { CustomSelect, Icon } from '../../components/ui.tsx';
import { ColorField, Group, NumField, Row, SelectField, Toggle } from './controls.tsx';

type PaintKind = Paint['kind'];

const PAINT_KINDS: { value: PaintKind; label: string }[] = [
  { value: 'none', label: '无' },
  { value: 'solid', label: '纯色' },
  { value: 'linear', label: '线性渐变' },
  { value: 'radial', label: '径向渐变' },
  { value: 'image', label: '图片' },
  { value: 'pattern', label: '图案' },
  { value: 'token', label: '颜色样式' },
];

export function PaintEditor({
  title,
  paint,
  doc,
  assets,
  onChange,
  onLive,
}: {
  title: string;
  paint: Paint;
  doc: DesignDocument;
  assets: Asset[];
  onChange: (p: Paint) => void;
  onLive?: (p: Paint) => void;
}) {
  const kind = paint.kind;
  const live = onLive ?? onChange;

  const switchKind = (k: PaintKind) => {
    if (k === 'none') return onChange({ kind: 'none' });
    if (k === 'solid') return onChange({ kind: 'solid', color: kind === 'solid' ? (paint as { color: string }).color : '#3b82f6' });
    if (k === 'linear')
      return onChange({
        kind: 'linear',
        angle: 90,
        stops: [
          { offset: 0, color: '#3b82f6' },
          { offset: 1, color: '#a855f7' },
        ],
      });
    if (k === 'radial')
      return onChange({
        kind: 'radial',
        stops: [
          { offset: 0, color: '#fef3c7' },
          { offset: 1, color: '#f59e0b' },
        ],
      });
    if (k === 'image') {
      const a = assets[0];
      return onChange({ kind: 'image', assetId: a?.id ?? '', src: a?.url ?? '', fit: 'cover' });
    }
    if (k === 'pattern') {
      const a = assets[0];
      return onChange({ kind: 'pattern', assetId: a?.id ?? '', src: a?.url ?? '', scale: 1 });
    }
    const first = Object.keys(doc.styles.colors)[0];
    return onChange({ kind: 'token', token: first ?? 'brand.primary' });
  };

  return (
    <Group title={title}>
      <SelectField label="类型" value={kind} options={PAINT_KINDS} onCommit={switchKind} />

      {kind === 'solid' && (
        <div style={{ marginTop: 6 }}>
          <ColorField
            label="颜色"
            value={(paint as { color: string }).color}
            onLive={(v) => live({ kind: 'solid', color: v })}
            onCommit={(v) => onChange({ kind: 'solid', color: v })}
          />
        </div>
      )}

      {(kind === 'linear' || kind === 'radial') && (
        <>
          {kind === 'linear' && (
            <div style={{ marginTop: 6 }}>
              <NumField label="角度" value={(paint as { angle: number }).angle} step={15} onCommit={(v) => onChange({ ...(paint as Extract<Paint, { kind: 'linear' }>), angle: v })} />
            </div>
          )}
          <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {(paint as Extract<Paint, { kind: 'linear' }>).stops.map((s, i) => (
              <div key={i} style={{ display: 'flex', gap: 5, alignItems: 'flex-end' }}>
                <div style={{ flex: 1.35, minWidth: 0 }}>
                  <ColorField
                    label={`色标 ${i + 1}`}
                    value={s.color}
                    onLive={(color) => {
                      const stops = [...(paint as Extract<Paint, { kind: 'linear' }>).stops];
                      stops[i] = { ...s, color };
                      live({ ...(paint as Extract<Paint, { kind: 'linear' }>), stops });
                    }}
                    onCommit={(color) => {
                      const stops = [...(paint as Extract<Paint, { kind: 'linear' }>).stops];
                      stops[i] = { ...s, color };
                      onChange({ ...(paint as Extract<Paint, { kind: 'linear' }>), stops });
                    }}
                  />
                </div>
                <div style={{ width: 62, flex: 'none' }}>
                  <NumField
                    label="位置%"
                    value={Math.round(s.offset * 100)}
                    min={0}
                    max={100}
                    step={5}
                    onCommit={(v) => {
                      const stops = [...(paint as Extract<Paint, { kind: 'linear' }>).stops];
                      stops[i] = { ...s, offset: v / 100 };
                      onChange({ ...(paint as Extract<Paint, { kind: 'linear' }>), stops });
                    }}
                  />
                </div>
                <button
                  className="btn btn-ghost btn-icon"
                  style={{ width: 28, height: 32, flex: 'none' }}
                  title="删除色标"
                  disabled={(paint as Extract<Paint, { kind: 'linear' }>).stops.length <= 2}
                  onClick={() => {
                    const stops = (paint as Extract<Paint, { kind: 'linear' }>).stops.filter((_, j) => j !== i);
                    onChange({ ...(paint as Extract<Paint, { kind: 'linear' }>), stops });
                  }}
                >
                  <Icon name="x" size={13} />
                </button>
              </div>
            ))}
            <button
              className="btn btn-sm"
              onClick={() => {
                const stops = [...(paint as Extract<Paint, { kind: 'linear' }>).stops, { offset: 0.5, color: '#ffffff' }];
                onChange({ ...(paint as Extract<Paint, { kind: 'linear' }>), stops });
              }}
            >
              <Icon name="plus" size={14} /> 添加色标
            </button>
          </div>
        </>
      )}

      {(kind === 'image' || kind === 'pattern') && (
        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <SelectField
            label="选择素材"
            value={(paint as { assetId: string }).assetId}
            options={[{ value: '', label: assets.length ? '请选择' : '素材库为空' }, ...assets.map((a) => ({ value: a.id, label: a.name }))]}
            onCommit={(id) => {
              const a = assets.find((x) => x.id === id);
              if (!a) return;
              if (kind === 'image') onChange({ kind: 'image', assetId: a.id, src: a.url, fit: (paint as { fit: 'cover' | 'repeat' }).fit });
              else onChange({ kind: 'pattern', assetId: a.id, src: a.url, scale: (paint as { scale: number }).scale });
            }}
          />
          {kind === 'image' ? (
            <SelectField
              label="填充方式"
              value={(paint as { fit: 'cover' | 'repeat' }).fit}
              options={[
                { value: 'cover', label: '铺满' },
                { value: 'repeat', label: '平铺' },
              ]}
              onCommit={(v) => onChange({ ...(paint as Extract<Paint, { kind: 'image' }>), fit: v })}
            />
          ) : (
            <NumField label="图案缩放" value={(paint as { scale: number }).scale} step={0.25} min={0.1} onCommit={(v) => onChange({ ...(paint as Extract<Paint, { kind: 'pattern' }>), scale: v })} />
          )}
        </div>
      )}

      {kind === 'token' && <TokenPicker paint={paint as Extract<Paint, { kind: 'token' }>} doc={doc} onChange={onChange} />}
    </Group>
  );
}

function TokenPicker({ paint, doc, onChange }: { paint: Extract<Paint, { kind: 'token' }>; doc: DesignDocument; onChange: (p: Paint) => void }) {
  const tokens = Object.keys(doc.styles.colors);
  return (
    <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
      <SelectField
        label="颜色样式"
        value={paint.token}
        options={tokens.length ? tokens.map((t) => ({ value: t, label: `${t} · ${doc.styles.colors[t]}` })) : [{ value: paint.token, label: '（暂无样式，去画板设置里新建）' }]}
        onCommit={(t) => onChange({ kind: 'token', token: t })}
      />
      <div className="hint" style={{ fontSize: 11 }}>
        颜色样式是全局 token：改 token 值，所有引用它的元素一起变。
      </div>
    </div>
  );
}

export function StrokeEditor({
  stroke,
  onChange,
  onLive,
}: {
  stroke: Stroke | undefined;
  onChange: (s: Stroke | undefined) => void;
  onLive?: (s: Stroke | undefined) => void;
}) {
  const s = stroke ?? { color: '#0f172a', width: 1 };
  const live = onLive ?? onChange;
  return (
    <Group title="描边">
      <ColorField label="颜色" value={s.color} onLive={(v) => live({ ...s, color: v })} onCommit={(v) => onChange({ ...s, color: v })} />
      <div style={{ marginTop: 6 }}>
        <Row>
          <NumField label="粗细" value={s.width} step={0.5} min={0} onCommit={(v) => onChange(v <= 0 ? undefined : { ...s, width: v })} />
          <SelectField
            label="线型"
            value={s.dash && s.dash.length ? (s.dash[0] <= 3 ? 'dotted' : 'dashed') : 'solid'}
            options={[
              { value: 'solid', label: '实线' },
              { value: 'dashed', label: '虚线' },
              { value: 'dotted', label: '点线' },
            ]}
            onCommit={(v) => onChange({ ...s, dash: v === 'solid' ? undefined : v === 'dashed' ? [6, 4] : [2, 3] })}
          />
        </Row>
      </div>
      <div style={{ marginTop: 6 }}>
        <Row>
          <SelectField
            label="端点"
            value={s.cap ?? 'butt'}
            options={[
              { value: 'butt', label: '平头' },
              { value: 'round', label: '圆头' },
              { value: 'square', label: '方头' },
            ]}
            onCommit={(v) => onChange({ ...s, cap: v })}
          />
          <SelectField
            label="转角"
            value={s.join ?? 'miter'}
            options={[
              { value: 'miter', label: '尖角' },
              { value: 'round', label: '圆角' },
              { value: 'bevel', label: '斜角' },
            ]}
            onCommit={(v) => onChange({ ...s, join: v })}
          />
        </Row>
      </div>
    </Group>
  );
}

const EFFECT_LABEL: Record<Effect['kind'], string> = {
  shadow: '投影',
  innerShadow: '内阴影',
  glow: '外发光',
  blur: '模糊',
};

export function EffectsEditor({ effects, onChange }: { effects: Effect[] | undefined; onChange: (e: Effect[]) => void }) {
  const list = effects ?? [];
  const update = (i: number, patch: Partial<Effect>) => onChange(list.map((e, j) => (j === i ? { ...e, ...patch } : e)));
  return (
    <Group
      title="效果"
      right={
        <CustomSelect
          size="sm"
          style={{ width: 84 }}
          menuMinWidth={112}
          ariaLabel="添加效果"
          placeholder="+ 添加"
          value=""
          options={[
            { value: 'shadow', label: '投影' },
            { value: 'innerShadow', label: '内阴影' },
            { value: 'glow', label: '外发光' },
            { value: 'blur', label: '模糊' },
          ]}
          onChange={(val) => {
            const kind = val as Effect['kind'];
            if (!kind) return;
            onChange([...list, { kind, blur: kind === 'blur' ? 6 : 10, x: 0, y: kind === 'shadow' || kind === 'innerShadow' ? 3 : 0, color: kind === 'glow' ? '#38bdf8' : 'rgba(15,23,42,0.35)' }]);
          }}
        />
      }
    >
      {list.length === 0 && <div className="hint" style={{ fontSize: 11.5 }}>没有效果。可从右上角添加投影 / 发光。</div>}
      {list.map((e, i) => (
        <div key={i} className="fx-item">
          <div className="fx-head">
            <span>{EFFECT_LABEL[e.kind]}</span>
            <button className="btn btn-ghost btn-icon" style={{ marginLeft: 'auto', width: 24, height: 24 }} title="删除" onClick={() => onChange(list.filter((_, j) => j !== i))}>
              <Icon name="x" size={13} />
            </button>
          </div>
          <Row>
            <NumField label="模糊" value={e.blur} step={1} min={0} onCommit={(v) => update(i, { blur: v })} />
            {e.kind !== 'blur' && <NumField label="X" value={e.x ?? 0} step={1} onCommit={(v) => update(i, { x: v })} />}
            {e.kind !== 'blur' && <NumField label="Y" value={e.y ?? 0} step={1} onCommit={(v) => update(i, { y: v })} />}
          </Row>
          {e.kind !== 'blur' && (
            <div style={{ marginTop: 5 }}>
              <ColorField label="颜色" value={e.color ?? '#0f172a'} onLive={(v) => update(i, { color: v })} onCommit={(v) => update(i, { color: v })} />
            </div>
          )}
          <div style={{ marginTop: 5 }}>
            <Toggle label="启用" checked={e.enabled !== false} onChange={(v) => update(i, { enabled: v })} />
          </div>
        </div>
      ))}
    </Group>
  );
}

export function BlendEditor({ value, onChange }: { value: BlendMode | undefined; onChange: (v: BlendMode) => void }) {
  return (
    <Group title="混合">
      <SelectField label="混合模式" value={value ?? 'normal'} options={BLEND_MODES} onCommit={onChange} />
    </Group>
  );
}

/** 颜色样式（token）管理 */
export function TokenManager({
  doc,
  onAdd,
  onUpdate,
  onRemove,
  collapsible = false,
  defaultOpen = true,
}: {
  doc: DesignDocument;
  onAdd: (name: string, color: string) => void;
  onUpdate: (name: string, color: string) => void;
  onRemove: (name: string) => void;
  collapsible?: boolean;
  defaultOpen?: boolean;
}) {
  const [name, setName] = useState('');
  const entries = Object.entries(doc.styles.colors);
  return (
    <Group title={`颜色样式（Token）${entries.length ? ` · ${entries.length}` : ''}`} collapsible={collapsible} defaultOpen={defaultOpen}>
      {entries.length === 0 && <div className="hint" style={{ fontSize: 12, marginBottom: 8 }}>还没有颜色样式。新建后可在填充里引用，改一次全稿同步。</div>}
      {entries.map(([k, v]) => (
        <div key={k} className="token-row">
          <span className="swatch swatch-sm" style={{ background: v }}>
            <input type="color" value={/^#[0-9a-f]{6}$/i.test(v) ? v : '#000000'} onChange={(e) => onUpdate(k, e.target.value)} />
          </span>
          <span className="name">{k}</span>
          <button className="btn btn-ghost btn-icon" style={{ width: 24, height: 24 }} title="删除" onClick={() => onRemove(k)}>
            <Icon name="x" size={13} />
          </button>
        </div>
      ))}
      <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
        <input className="input" placeholder="样式名，如 brand.primary" value={name} onChange={(e) => setName(e.target.value)} />
        <button
          className="btn btn-sm"
          disabled={!name.trim()}
          onClick={() => {
            onAdd(name.trim(), '#3b82f6');
            setName('');
          }}
        >
          新建
        </button>
      </div>
    </Group>
  );
}
