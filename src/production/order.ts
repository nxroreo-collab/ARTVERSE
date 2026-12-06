import Papa from 'papaparse';
import { createEmptyDocument, translateNode } from '../shared/design-schema.ts';
import type { DesignDocument, Page, SceneNode, TextNode } from '../shared/design-schema.ts';
import { measureTextBlock, textWidth } from '../render/svg.ts';

export const columns = ['编号', '中文', '英文', '规格', '方向', '数量'] as const;
export const sizes = { S: [200, 80], M: [300, 120], L: [400, 160] } as const;
export type OrderRow = {
  key: string;
  cn: string;
  en: string;
  size: string;
  arrow: string;
  quantity: number;
  /** 可选扩展字段：自动绑定自定义母版中的 {{任意字段名}} */
  extras?: Record<string, string>;
};
export interface OrderMasterInfo {
  sizeKey: string;
  pageId: string;
  name: string;
  width: number;
  height: number;
  variables: string[];
}
interface Binding {
  row: OrderRow;
  baseline: Page;
}
interface OrderState {
  items: Binding[];
  revision: number;
  logo?: string;
}
export function orderState(doc: DesignDocument): OrderState | undefined {
  return doc.metadata.doorOrder as OrderState | undefined;
}
export interface DeliveryItem {
  key: string;
  quantity: number;
  page: Page;
}
export function deliveryItems(doc: DesignDocument): DeliveryItem[] {
  const order = orderState(doc);
  if (!order) return doc.pages.map((page) => ({ key: page.id, quantity: 1, page }));
  return order.items.map(({ row, baseline }) => {
    const page = doc.pages.find((p) => p.id === baseline.id);
    if (!page) throw Error(row.key + '：缺少绑定画板，请重新应用清单');
    return { key: row.key, quantity: row.quantity, page };
  });
}
export const sample = Papa.unparse([
  Array.from(columns),
  ...Array.from({ length: 80 }, (_, i) => [
    String(101 + i),
    ['会议室', '设计部', '档案室'][i % 3],
    ['Meeting room', 'Design office', 'Archives'][i % 3],
    ['S', 'M', 'L'][i % 3],
    ['左', '右', ''][i % 3],
    1,
  ]),
]);
export function parseTable(csv: string) {
  const parsed = Papa.parse<string[]>(csv.replace(/^\uFEFF/, ''), { skipEmptyLines: 'greedy' });
  if (parsed.errors.length) throw Error(parsed.errors[0].message);
  return parsed.data;
}
export function readRows(table: string[][], mapping: number[], allowedSizes?: string[]): OrderRow[] {
  if (!table[1]) throw Error('请提供表头及至少一条记录');
  if (mapping.slice(0, 4).some((i) => i < 0)) throw Error('请映射编号、中文、英文和规格列');
  const header = table[0] ?? [];
  const validSizes = new Set(allowedSizes && allowedSizes.length ? allowedSizes : Object.keys(sizes));
  const keys = new Set<string>();
  return table.slice(1).map((cells, i) => {
    const [key, cn, en, size, arrow, qty] = mapping.map((index) => cells[index]?.trim() || '');
    const fail = (message: string): never => {
      throw Error('第 ' + (i + 2) + ' 行（' + key + '）：' + message);
    };
    if (!key || !cn || !en) fail('缺少编号或名称');
    if (keys.has(key)) fail('重复编号');
    keys.add(key);
    if (!validSizes.has(size)) fail('规格应为 ' + Array.from(validSizes).join('、'));
    if (!['', '左', '右', '上', '下', '←', '→', '↑', '↓'].includes(arrow)) fail('无法识别方向');
    const quantity = Number(qty || 1);
    if (!Number.isSafeInteger(quantity) || quantity < 1) fail('数量必须为正整数');
    const extras: Record<string, string> = {};
    header.forEach((colName, idx) => {
      const k = colName.trim();
      if (k) extras[k] = cells[idx]?.trim() || '';
    });
    return { key, cn, en, size, arrow, quantity, extras };
  });
}

/** 扫描文档内所有母版画板（内置 S/M/L 及用户自定义「母版 XXX」），提取规格键与 {{变量}} 列表 */
export function extractOrderMasters(doc: DesignDocument): OrderMasterInfo[] {
  const out: OrderMasterInfo[] = [];
  for (const p of doc.pages) {
    let sizeKey: string | null = null;
    if (p.id.startsWith('door-master-')) sizeKey = p.id.slice('door-master-'.length);
    else if (p.name.startsWith('母版 ')) sizeKey = p.name.slice('母版 '.length).trim();
    if (!sizeKey) continue;
    const vars = new Set<string>();
    const visit = (nodes: SceneNode[]) => {
      for (const n of nodes) {
        if (n.type === 'text') {
          for (const m of n.text.matchAll(/\{\{([^{}]+)\}\}/g)) {
            const v = m[1].trim();
            if (v) vars.add(v);
          }
        }
        if ('children' in n && Array.isArray(n.children)) visit(n.children);
      }
    };
    visit(p.nodes);
    out.push({
      sizeKey,
      pageId: p.id,
      name: p.name,
      width: p.width,
      height: p.height,
      variables: Array.from(vars),
    });
  }
  return out;
}

/** 对溢出的文本框执行二分字号收缩拟合（不改宽高，避免文字被裁切） */
export function fitOverflowText(node: TextNode, minFontSize = 3): TextNode {
  const isOverflow = (n: TextNode) =>
    measureTextBlock(n).overflow > 0.01 || (n.wrap === false && textTooWide(n));
  if (!isOverflow(node)) return node;
  let lo = Math.min(minFontSize, node.fontSize);
  let hi = node.fontSize;
  let best = lo;
  for (let i = 0; i < 12; i++) {
    const mid = Math.round(((lo + hi) / 2) * 100) / 100;
    const probe: TextNode = { ...node, fontSize: mid };
    if (isOverflow(probe)) {
      hi = mid;
    } else {
      best = mid;
      lo = mid;
    }
  }
  return { ...node, fontSize: Math.max(minFontSize, Math.round(best * 100) / 100) };
}
const masterId = (size: string) => 'door-master-' + size;
function makeMaster(size: keyof typeof sizes, index: number): Page {
  const [w, h] = sizes[size],
    x = index * 440;
  function field(key: string, text: string, left: number, top: number, width: number, fontSize: number): TextNode {
    return {
      type: 'text',
      id: size + '-' + key,
      name: key,
      x: x + left * w,
      y: top * h,
      width: w * width,
      height: fontSize * 1.5,
      text,
      fontSize,
      fontFamily: 'Microsoft YaHei',
      fontWeight: 400,
      align: 'left',
      lineHeight: 1.15,
      color: '#12324a',
      wrap: false,
    };
  }
  return {
    id: masterId(size),
    name: '母版 ' + size,
    x,
    y: 0,
    width: w,
    height: h,
    background: { kind: 'solid', color: '#ffffff' },
    nodes: [
      {
        type: 'rect',
        id: size + '-brand',
        name: '品牌色带',
        x,
        y: 0,
        width: w * 0.045,
        height: h,
        fill: { kind: 'solid', color: '#176575' },
      },
      field('房号', '{{编号}}', 0.09, 0.09, 0.65, h * 0.16),
      field('中文名称', '{{中文}}', 0.09, 0.36, 0.77, h * 0.24),
      field('英文名称', '{{英文}}', 0.09, 0.74, 0.82, h * 0.12),
      field('箭头', '{{方向}}', 0.85, 0.34, 0.14, h * 0.22),
      {
        type: 'path',
        id: size + '-cut',
        name: '刀线',
        x,
        y: 0,
        width: w,
        height: h,
        d: `M0 0 H${w} V${h} H0 Z`,
        closed: true,
        fill: { kind: 'none' },
        stroke: { width: 0.1, color: '#ec008c' },
      },
    ],
  };
}
export function newOrder(name: string): DesignDocument {
  const doc = createEmptyDocument({ width: 300, height: 120, unit: 'mm', title: name });
  doc.pages = (Object.keys(sizes) as (keyof typeof sizes)[]).map(makeMaster);
  doc.canvas.bleed = 3;
  doc.metadata.doorOrder = { revision: 0, items: [] };
  return doc;
}
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) =>
    same(Reflect.get(a, key), Reflect.get(b, key)),
  );
}
function mergeNodes(old: SceneNode[], current: SceneNode[], next: SceneNode[]): SceneNode[] {
  if (same(old, current)) return next;
  const result: SceneNode[] = [];
  for (const live of current) {
    const base = old.find((n) => n.id === live.id),
      target = next.find((n) => n.id === live.id);
    if (!base) {
      result.push(live);
      continue;
    }
    if (!target) {
      if (!same(live, base)) result.push(live);
      continue;
    }
    if (same(base, live)) {
      result.push(target);
      continue;
    }
    const merged = { ...target };
    for (const key of new Set([...Object.keys(base), ...Object.keys(live)])) {
      if (key === 'children') continue;
      const value = Reflect.get(live, key);
      if (!same(value, Reflect.get(base, key))) Reflect.set(merged, key, value);
    }
    if ('children' in merged && 'children' in base && 'children' in live && 'children' in target)
      merged.children = mergeNodes(base.children, live.children, target.children);
    result.push(merged);
  }
  for (const node of next) if (!old.some((n) => n.id === node.id)) result.push(node);
  return result;
}
function instance(master: Page, row: OrderRow, x: number, y: number, logo?: string, autoFitText = false): Page {
  const id = 'plate-' + encodeURIComponent(row.key);
  const fields: Record<string, string> = {
    ...(row.extras ?? {}),
    编号: row.key,
    中文: row.cn,
    英文: row.en,
    规格: row.size,
    数量: String(row.quantity),
    方向: ({ 左: '←', 右: '→', 上: '↑', 下: '↓' } as Record<string, string>)[row.arrow] ?? row.arrow,
  };
  const childId = (key: string) => id + '-' + key.replace(/^[SML]-/, '');
  function bind(n: SceneNode): SceneNode {
    let node = { ...n, id: childId(n.id) };
    if (node.type === 'text') {
      const replaced = node.text.replace(/\{\{([^{}]+)\}\}/g, (raw, k: string) => {
        const trimmed = k.trim();
        return Object.hasOwn(fields, trimmed) ? fields[trimmed] : raw;
      });
      node = {
        ...node,
        text: replaced,
        pathId: node.pathId && childId(node.pathId),
      };
      if (autoFitText) node = fitOverflowText(node);
    }
    if ('children' in node) node = { ...node, children: node.children.map(bind) };
    return node;
  }
  const nodes = master.nodes.map((n) => bind(translateNode(n, x - master.x, y - master.y)));
  if (logo)
    nodes.push({
      type: 'image',
      id: id + '-order-logo',
      name: '订单标志',
      x: x + master.width * 0.78,
      y: y + master.height * 0.05,
      width: master.width * 0.17,
      height: master.height * 0.22,
      src: logo,
      assetId: '',
      fit: 'contain',
    });
  return { ...master, id, name: row.key + ' ' + row.cn, x, y, nodes };
}
export function previewOrder(
  doc: DesignDocument,
  rows: OrderRow[],
  logo?: string,
  opts: { autoFitText?: boolean } = {},
) {
  const state = orderState(doc);
  if (!state) throw Error('请从批量设计新建门牌订单');
  const pages = [...doc.pages],
    items = [...state.items],
    changes: string[] = [],
    warnings: string[] = [];
  const byKey = new Map(items.map((item, i) => [item.row.key, i]));
  const masters = extractOrderMasters(doc);
  const masterPageMap = new Map(masters.map((m) => [m.sizeKey, m.pageId]));
  // Missing rows are retained; a partial update must never erase other plates.
  const updates = new Map(rows.map((row) => [row.key, row]));
  for (const old of items) if (!updates.has(old.row.key)) updates.set(old.row.key, old.row);
  for (const row of updates.values()) {
    const targetMasterId = masterPageMap.get(row.size) ?? masterId(row.size);
    const master = pages.find((p) => p.id === targetMasterId);
    if (!master) throw Error('缺少母版 ' + row.size);
    const i = byKey.get(row.key),
      old = i === undefined ? undefined : items[i];
    const pageIndex = old ? pages.findIndex((p) => p.id === old.baseline.id) : -1;
    const live = pages[pageIndex];
    const slot = i ?? items.length;
    const next = instance(
      master,
      row,
      live?.x ?? (slot % 10) * 440,
      live?.y ?? 220 + Math.floor(slot / 10) * 200,
      logo,
      Boolean(opts.autoFitText),
    );
    const changed = !old || !live || !same(old.row, row) || !same(old.baseline, next);
    let page = next;
    if (live && old)
      page = {
        ...next,
        name: live.name === old.baseline.name ? next.name : live.name,
        background: same(live.background, old.baseline.background) ? next.background : live.background,
        nodes: mergeNodes(old.baseline.nodes, live.nodes, next.nodes),
      };
    if (changed) {
      changes.push(row.key);
      if (pageIndex < 0) pages.push(page);
      else pages[pageIndex] = page;
      if (i === undefined) items.push({ row, baseline: next });
      else items[i] = { row, baseline: next };
    }
    for (const n of page.nodes)
      if (n.type === 'text' && (measureTextBlock(n).overflow > 0 || (n.wrap === false && textTooWide(n))))
        warnings.push(row.key + ' · ' + n.name + ' 溢出');
  }
  return {
    changes,
    warnings,
    doc: changes.length
      ? { ...doc, pages, metadata: { ...doc.metadata, doorOrder: { revision: state.revision + 1, items, logo } } }
      : doc,
  };
}

function textTooWide(n: TextNode) {
  return n.text
    .split('\n')
    .some(
      (line) =>
        textWidth(line, n.fontSize, n.fontWeight, n.fontFamily) +
          Math.max(0, line.length - 1) * (n.letterSpacing ?? 0) >
        n.width + 0.01,
    );
}
