/**
 * 批量文案导入：把多行文字一次性生成多个文本框，纵向堆叠。
 *
 * 为什么需要：130 元素的海报逐条新建文本节点需要上千次操作，
 * 编辑器此前没有批量能力，只能靠文档接口写入（见 docs/14）。
 */
import type { DesignDocument, SceneNode, TextNode } from '../shared/design-schema.ts';
import { createNode } from '../shared/design-schema.ts';
import { measureTextBlock } from '../render/svg.ts';

export interface BatchTextOptions {
  /** 每行一条文案；空行会被跳过 */
  lines: string[];
  x: number;
  y: number;
  width: number;
  fontSize: number;
  lineHeight: number;
  /** 相邻文本框的垂直间距 */
  gap: number;
  fontFamily?: string;
  fontWeight?: number;
  color?: string;
  /** 名称前缀，最终为「前缀 1 / 前缀 2 …」 */
  namePrefix?: string;
  align?: 'left' | 'center' | 'right';
}

/**
 * 生成文本框节点（不修改文档），每行一个节点，高度按内容量自动计算。
 * 调用方负责把它们塞进页面。
 */
export function buildTextStack(doc: DesignDocument, opts: BatchTextOptions): SceneNode[] {
  const out: SceneNode[] = [];
  let cursor = opts.y;
  const prefix = opts.namePrefix?.trim() || '文案';

  for (const raw of opts.lines) {
    const text = raw.replace(/\s+$/, '');
    if (!text.trim()) continue;

    const base = createNode('text', { unit: doc.canvas.unit }) as TextNode;
    const draft: TextNode = {
      ...base,
      x: opts.x,
      y: cursor,
      width: Math.max(8, opts.width),
      height: 1, // 先给个占位，下面按内容量修正
      text,
      fontSize: opts.fontSize,
      lineHeight: opts.lineHeight,
      fontFamily: opts.fontFamily ?? base.fontFamily,
      fontWeight: opts.fontWeight ?? base.fontWeight,
      color: opts.color ?? '#1f2328',
      align: opts.align ?? 'left',
      wrap: true,
      name: `${prefix} ${out.length + 1}`,
    };
    const height = Math.max(opts.fontSize, measureTextBlock(draft).height);
    const node: TextNode = { ...draft, height };
    out.push(node);
    cursor += height + opts.gap;
  }

  return out;
}
