/**
 * 专业工程尺寸标注与工艺引出线（Callout / Leader）生成器
 * 对齐 CorelDRAW 标注工具：支持水平标注、垂直标注、工艺引出线，带双箭头、延伸线与工程比例尺换算。
 */
import type { EllipseNode, GroupNode, PathNode, Rect, RectNode, TextNode, Unit } from '../shared/design-schema.ts';
import { createGroup, createNode } from '../shared/design-schema.ts';

const r2 = (v: number) => Math.round(v * 100) / 100;

export function formatEngineeringMeasure(value: number, unit: Unit, scaleRatio = 1): string {
  const scaled = value * (scaleRatio > 0 ? scaleRatio : 1);
  const rounded = Math.round(scaled * 100) / 100;
  return `${rounded} ${unit}`;
}

export interface DimensionOptions {
  bounds: Rect;
  pageHeight: number;
  unit: Unit;
  scaleRatio?: number;
  color?: string;
  lineColor?: string;
  offset?: number;
}

/** 生成带双箭头、延伸界线与白底数值标签的水平工程尺寸标注编组 */
export function buildHorizontalDimension(opts: DimensionOptions): GroupNode {
  const { bounds, pageHeight, unit, scaleRatio = 1, color = '#dc2626', lineColor = '#334155' } = opts;
  const w = Math.max(1, bounds.width);
  const size = Math.max(8, Math.min(18, Math.max(w / 22, pageHeight / 45)));
  const extGap = opts.offset ?? size * 1.8;
  const dimY = bounds.y - extGap;
  const arrow = Math.max(3, size * 0.4);
  const strokeW = Math.max(0.8, size / 13);

  const path = createNode('path', { x: bounds.x, y: dimY, width: w, height: extGap, unit }) as PathNode;
  const d = [
    `M 0 ${r2(extGap)} L 0 0`,
    `M ${r2(w)} ${r2(extGap)} L ${r2(w)} 0`,
    `M 0 0 L ${r2(w)} 0`,
    `M 0 0 L ${r2(arrow)} ${r2(-arrow * 0.5)} M 0 0 L ${r2(arrow)} ${r2(arrow * 0.5)}`,
    `M ${r2(w)} 0 L ${r2(w - arrow)} ${r2(-arrow * 0.5)} M ${r2(w)} 0 L ${r2(w - arrow)} ${r2(arrow * 0.5)}`,
  ].join(' ');
  const valueText = formatEngineeringMeasure(w, unit, scaleRatio);
  const labelW = Math.max(size * 3.6, valueText.length * size * 0.72 + size);
  const labelH = size * 1.45;
  const bg = createNode('rect', {
    x: r2(bounds.x + w / 2 - labelW / 2),
    y: r2(dimY - labelH / 2),
    width: r2(labelW),
    height: r2(labelH),
    unit,
  }) as RectNode;
  const text = createNode('text', {
    x: bg.x,
    y: r2(dimY - size * 0.68),
    width: bg.width,
    height: bg.height,
    unit,
  }) as TextNode;

  return createGroup(
    [
      { ...path, name: '水平标注线', d, closed: false, fill: { kind: 'none' }, stroke: { color: lineColor, width: r2(strokeW) } },
      { ...bg, name: '标注白底', fill: { kind: 'solid', color: '#ffffff' }, stroke: undefined, cornerRadius: 0 },
      { ...text, name: '标注数值', text: valueText, fontSize: r2(size), fontWeight: 700, color, align: 'center', wrap: false },
    ],
    `水平标注 · ${valueText}`,
  );
}

/** 生成带双箭头、延伸界线与竖向旋转标签的垂直工程尺寸标注编组 */
export function buildVerticalDimension(opts: DimensionOptions): GroupNode {
  const { bounds, pageHeight, unit, scaleRatio = 1, color = '#dc2626', lineColor = '#334155' } = opts;
  const h = Math.max(1, bounds.height);
  const size = Math.max(8, Math.min(18, Math.max(h / 22, pageHeight / 45)));
  const extGap = opts.offset ?? size * 1.8;
  const dimX = bounds.x - extGap;
  const arrow = Math.max(3, size * 0.4);
  const strokeW = Math.max(0.8, size / 13);

  const path = createNode('path', { x: dimX, y: bounds.y, width: extGap, height: h, unit }) as PathNode;
  const d = [
    `M ${r2(extGap)} 0 L 0 0`,
    `M ${r2(extGap)} ${r2(h)} L 0 ${r2(h)}`,
    `M 0 0 L 0 ${r2(h)}`,
    `M 0 0 L ${r2(-arrow * 0.5)} ${r2(arrow)} M 0 0 L ${r2(arrow * 0.5)} ${r2(arrow)}`,
    `M 0 ${r2(h)} L ${r2(-arrow * 0.5)} ${r2(h - arrow)} M 0 ${r2(h)} L ${r2(arrow * 0.5)} ${r2(h - arrow)}`,
  ].join(' ');
  const valueText = formatEngineeringMeasure(h, unit, scaleRatio);
  const labelW = Math.max(size * 3.8, valueText.length * size * 0.72 + size);
  const labelH = size * 1.45;
  const bg = createNode('rect', {
    x: r2(dimX - labelH / 2),
    y: r2(bounds.y + h / 2 - labelW / 2),
    width: r2(labelH),
    height: r2(labelW),
    unit,
  }) as RectNode;
  const text = createNode('text', {
    x: r2(dimX - labelW / 2),
    y: r2(bounds.y + h / 2 - size * 0.68),
    width: r2(labelW),
    height: r2(labelH),
    unit,
  }) as TextNode;

  return createGroup(
    [
      { ...path, name: '垂直标注线', d, closed: false, fill: { kind: 'none' }, stroke: { color: lineColor, width: r2(strokeW) } },
      { ...bg, name: '标注白底', fill: { kind: 'solid', color: '#ffffff' }, stroke: undefined, cornerRadius: 0 },
      { ...text, name: '标注数值', text: valueText, fontSize: r2(size), fontWeight: 700, color, align: 'center', wrap: false, rotation: -90 },
    ],
    `垂直标注 · ${valueText}`,
  );
}

/** 生成工艺引出线标注（起点圆点 + 折线引线 + 工艺文字说明，如 "1.5公分PVC字"） */
export function buildCalloutAnnotation(opts: {
  anchor: { x: number; y: number };
  pageHeight: number;
  unit: Unit;
  text?: string;
  color?: string;
}): GroupNode {
  const { anchor, pageHeight, unit, text = '工艺说明（双击修改）', color = '#111827' } = opts;
  const size = Math.max(9, Math.min(18, pageHeight / 42));
  const dx = size * 4.5;
  const dy = size * 1.8;
  const elbowX = anchor.x + dx * 0.65;
  const endX = anchor.x + dx;
  const endY = anchor.y + dy;
  const dotR = Math.max(2, size * 0.22);

  const line = createNode('path', {
    x: r2(anchor.x),
    y: r2(anchor.y),
    width: r2(dx),
    height: r2(dy),
    unit,
  }) as PathNode;
  const dot = createNode('ellipse', {
    x: r2(anchor.x - dotR),
    y: r2(anchor.y - dotR),
    width: r2(dotR * 2),
    height: r2(dotR * 2),
    unit,
  }) as EllipseNode;
  const labelW = Math.max(size * 8, text.length * size * 1.15);
  const label = createNode('text', {
    x: r2(endX + size * 0.4),
    y: r2(endY - size * 0.72),
    width: r2(labelW),
    height: r2(size * 1.6),
    unit,
  }) as TextNode;

  return createGroup(
    [
      {
        ...line,
        name: '引出折线',
        d: `M 0 0 L ${r2(elbowX - anchor.x)} ${r2(dy)} L ${r2(dx)} ${r2(dy)}`,
        closed: false,
        fill: { kind: 'none' },
        stroke: { color: '#1e293b', width: r2(Math.max(0.9, size / 12)) },
      },
      { ...dot, name: '引出锚点', fill: { kind: 'solid', color: '#1e293b' }, stroke: undefined },
      { ...label, name: '工艺文案', text, fontSize: r2(size), fontWeight: 700, color, align: 'left', wrap: false },
    ],
    `工艺引线 · ${text.slice(0, 10)}`,
  );
}
