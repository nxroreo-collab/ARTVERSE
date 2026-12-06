/**
 * 高层编辑命令：按钮、快捷键、菜单共用同一套实现。
 *
 * 铁律：所有结果都在派发「之前」用当前文档算好再提交。
 * store.commit 的回调在 reducer 里执行（React 可能延迟到下次渲染），
 * 在里面捕获新 id 再返回，调用方拿到的会是 undefined。踩过这个坑。
 */
import type { BoolOp, ComponentDef, DesignDocument, Paint, Rect, SceneNode } from '../shared/design-schema.ts';
import { findNode, nodeBounds, removeNodeFrom, unionBounds } from '../shared/design-schema.ts';
import * as ops from './ops.ts';
import type { EditorStore } from './store.ts';

function apply(store: EditorStore, doc: DesignDocument): void {
  store.commit(() => doc);
}

export function artboardRect(store: EditorStore, pageIndex = 0): Rect {
  const p = ops.activePage(store.doc, pageIndex);
  return { x: p.x, y: p.y, width: p.width, height: p.height };
}

export function alignCommand(store: EditorStore, ids: string[], kind: ops.AlignKind, pageIndex = 0, base: 'page' | 'selection' = 'page'): void {
  if (ids.length === 0) return;
  const nodes = ops.pageNodes(store.doc, pageIndex);
  const picked = ops.normalizeSelection(nodes, ids);
  const sel = nodes.filter((n) => picked.includes(n.id));
  const bounds = sel.length ? unionBounds(sel) : null;
  const frame = base === 'selection' && bounds ? bounds : artboardRect(store, pageIndex);
  apply(store, ops.withPageNodes(store.doc, ops.alignSelection(nodes, ids, kind, frame), pageIndex));
}

export function distributeCommand(store: EditorStore, ids: string[], axis: 'h' | 'v', pageIndex = 0): void {
  if (ids.length < 3) return;
  apply(store, ops.withPageNodes(store.doc, ops.distributeSelection(ops.pageNodes(store.doc, pageIndex), ids, axis), pageIndex));
}

export function groupCommand(store: EditorStore, ids: string[], pageIndex = 0): string[] {
  if (ids.length < 2) return ids;
  const result = ops.groupSelection(ops.pageNodes(store.doc, pageIndex), ids);
  if (!result.groupId) return ids;
  apply(store, ops.withPageNodes(store.doc, result.nodes, pageIndex));
  return [result.groupId];
}

export function clipMaskCommand(store: EditorStore, ids: string[], pageIndex = 0): string[] {
  if (ids.length < 2) return ids;
  const result = ops.createClipMask(ops.pageNodes(store.doc, pageIndex), ids);
  if (!result.groupId) return ids;
  store.commit(() => ops.withPageNodes(store.doc, result.nodes, pageIndex), '创建剪贴蒙版');
  return [result.groupId];
}

export function stepRepeatCommand(
  store: EditorStore,
  ids: string[],
  count: number,
  dx: number,
  dy: number,
  pageIndex = 0,
): string[] {
  if (ids.length === 0 || count < 1) return ids;
  const result = ops.stepRepeatNodes(ops.pageNodes(store.doc, pageIndex), ids, count, dx, dy);
  if (result.newIds.length === 0) return ids;
  store.commit(() => ops.withPageNodes(store.doc, result.nodes, pageIndex), `步进重复 ×${count}`);
  return result.newIds;
}

export function ungroupCommand(store: EditorStore, ids: string[], pageIndex = 0): string[] {
  let nodes = ops.pageNodes(store.doc, pageIndex);
  const groups = ids.filter((id) => {
    const n = findNode(nodes, id);
    return n?.type === 'group' || n?.type === 'bool';
  });
  if (groups.length === 0) return ids;
  const childIds: string[] = [];
  for (const id of groups) {
    const result = ops.ungroupNode(nodes, id);
    nodes = result.nodes;
    childIds.push(...result.childIds);
  }
  apply(store, ops.withPageNodes(store.doc, nodes, pageIndex));
  return childIds.length ? childIds : ids;
}

export function booleanCommand(store: EditorStore, ids: string[], op: BoolOp, pageIndex = 0): string[] {
  if (ids.length < 2) return ids;
  const result = ops.makeBoolean(ops.pageNodes(store.doc, pageIndex), ids, op);
  if (!result.id) return ids;
  apply(store, ops.withPageNodes(store.doc, result.nodes, pageIndex));
  return [result.id];
}

export function deleteCommand(store: EditorStore, ids: string[], pageIndex = 0): void {
  if (ids.length === 0) return;
  let nodes = ops.pageNodes(store.doc, pageIndex);
  for (const id of ops.normalizeSelection(nodes, ids)) nodes = removeNodeFrom(nodes, id).nodes;
  apply(store, ops.withPageNodes(store.doc, nodes, pageIndex));
}

export function duplicateCommand(store: EditorStore, ids: string[], pageIndex = 0, offset = 8): string[] {
  if (ids.length === 0) return ids;
  const result = ops.duplicateNodes(ops.pageNodes(store.doc, pageIndex), ids, offset);
  if (result.newIds.length === 0) return ids;
  apply(store, ops.withPageNodes(store.doc, result.nodes, pageIndex));
  return result.newIds;
}

export function orderCommand(store: EditorStore, ids: string[], dir: ops.OrderKind, pageIndex = 0): void {
  if (ids.length === 0) return;
  let nodes = ops.pageNodes(store.doc, pageIndex);
  for (const id of ids) nodes = ops.reorderNodes(nodes, id, dir);
  apply(store, ops.withPageNodes(store.doc, nodes, pageIndex));
}

export function nudgeCommand(store: EditorStore, ids: string[], dx: number, dy: number, pageIndex = 0): void {
  if (ids.length === 0) return;
  apply(store, ops.withPageNodes(store.doc, ops.moveNodes(ops.pageNodes(store.doc, pageIndex), ids, dx, dy), pageIndex));
}

export function moveToCommand(store: EditorStore, ids: string[], x: number, y: number, pageIndex = 0): void {
  const node = findNode(ops.pageNodes(store.doc, pageIndex), ids[0] ?? '');
  if (!node) return;
  const b = nodeBounds(node);
  nudgeCommand(store, ids, x - b.x, y - b.y, pageIndex);
}

export function patchNodeCommand(store: EditorStore, id: string, patch: Partial<SceneNode>, pageIndex = 0): void {
  const nodes = ops.pageNodes(store.doc, pageIndex).map((n) =>
    n.id === id ? ({ ...n, ...patch } as SceneNode) : ops.hasChildren(n) ? withDeepPatch(n, id, patch) : n,
  );
  apply(store, ops.withPageNodes(store.doc, nodes, pageIndex));
}

function withDeepPatch(node: SceneNode, id: string, patch: Partial<SceneNode>): SceneNode {
  if (!ops.hasChildren(node)) return node;
  return {
    ...node,
    children: node.children.map((c) => (c.id === id ? ({ ...c, ...patch } as SceneNode) : withDeepPatch(c, id, patch))),
  };
}

export function resizeCommand(store: EditorStore, id: string, rect: Rect, pageIndex = 0): void {
  apply(store, ops.withPageNodes(store.doc, ops.resizeNodeTo(ops.pageNodes(store.doc, pageIndex), id, rect), pageIndex));
}

export function flipCommand(store: EditorStore, ids: string[], axis: 'h' | 'v', pageIndex = 0): void {
  if (ids.length === 0) return;
  apply(store, ops.withPageNodes(store.doc, ops.flipNodes(ops.pageNodes(store.doc, pageIndex), ids, axis), pageIndex));
}

export function rotateByCommand(store: EditorStore, ids: string[], deltaDeg: number, pageIndex = 0): void {
  if (ids.length === 0) return;
  const nodes = ops.pageNodes(store.doc, pageIndex);
  const next = ops.patchTree(nodes, new Set(ids), (n) => {
    if (n.locked) return n;
    let rot = ((n.rotation ?? 0) + deltaDeg) % 360;
    if (rot > 180) rot -= 360;
    if (rot <= -180) rot += 360;
    return { ...n, rotation: Math.round(rot * 100) / 100 } as SceneNode;
  });
  apply(store, ops.withPageNodes(store.doc, next, pageIndex));
}

export function toggleFlagCommand(store: EditorStore, id: string, flag: { locked?: boolean; visible?: boolean }, pageIndex = 0): void {
  apply(store, ops.withPageNodes(store.doc, ops.setNodeFlag(ops.pageNodes(store.doc, pageIndex), id, flag), pageIndex));
}

export function renameCommand(store: EditorStore, id: string, name: string, pageIndex = 0): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  apply(store, ops.withPageNodes(store.doc, ops.renameNode(ops.pageNodes(store.doc, pageIndex), id, trimmed), pageIndex));
}

export function setNoteCommand(store: EditorStore, id: string, note: string, pageIndex = 0): void {
  apply(store, ops.withPageNodes(store.doc, ops.setNodeNote(ops.pageNodes(store.doc, pageIndex), id, note), pageIndex));
}

export function toggleCollapseCommand(store: EditorStore, id: string, pageIndex = 0): void {
  const node = findNode(ops.pageNodes(store.doc, pageIndex), id);
  if (!node || node.type !== 'group') return;
  apply(store, ops.withPageNodes(store.doc, ops.setGroupFlag(ops.pageNodes(store.doc, pageIndex), id, { collapsed: !node.collapsed }), pageIndex));
}

export function reorderByDropCommand(store: EditorStore, dragId: string, targetId: string, position: 'before' | 'after', pageIndex = 0): void {
  apply(store, ops.withPageNodes(store.doc, ops.reorderByDrop(ops.pageNodes(store.doc, pageIndex), dragId, targetId, position), pageIndex));
}

/* ------------------------------------------------------------------ 样式 */

let styleClipboard: Partial<SceneNode> | null = null;

export function copyStyleCommand(store: EditorStore, id: string, pageIndex = 0): boolean {
  const node = findNode(ops.pageNodes(store.doc, pageIndex), id);
  if (!node) return false;
  styleClipboard = ops.copyStyleOf(node);
  return true;
}

export function hasStyleClipboard(): boolean {
  return styleClipboard !== null;
}

export function pasteStyleCommand(store: EditorStore, ids: string[], pageIndex = 0): void {
  if (!styleClipboard || ids.length === 0) return;
  apply(store, ops.withPageNodes(store.doc, ops.applyStyleTo(ops.pageNodes(store.doc, pageIndex), ids, styleClipboard), pageIndex));
}

export function replaceColorCommand(store: EditorStore, from: string, to: string): number {
  const result = ops.replaceColorInDoc(store.doc, from, to);
  if (result.count > 0) apply(store, result.doc);
  return result.count;
}

export function setFillCommand(store: EditorStore, ids: string[], fill: Paint, pageIndex = 0): void {
  let nodes = ops.pageNodes(store.doc, pageIndex);
  for (const id of ids) nodes = ops.patchTree(nodes, new Set([id]), (n) => ('fill' in n ? ({ ...n, fill } as SceneNode) : n));
  apply(store, ops.withPageNodes(store.doc, nodes, pageIndex));
}

/* ------------------------------------------------------------------ 参考线 */

export function addGuideCommand(store: EditorStore, axis: 'x' | 'y', position: number, pageId?: string | null): void {
  apply(store, ops.addGuide(store.doc, axis, position, pageId));
}

export function addGuidesBatchCommand(store: EditorStore, items: Omit<import('../shared/design-schema.ts').Guide, 'id'>[]): void {
  apply(store, ops.addGuidesBatch(store.doc, items));
}

export function moveGuideCommand(store: EditorStore, id: string, position: number): void {
  apply(store, ops.updateGuide(store.doc, id, { position }));
}

export function toggleGuideLockCommand(store: EditorStore, id: string): void {
  const target = (store.doc.guides ?? []).find((g) => g.id === id);
  if (!target) return;
  apply(store, ops.updateGuide(store.doc, id, { locked: !target.locked }));
}

export function removeGuideCommand(store: EditorStore, id: string): void {
  apply(store, ops.removeGuide(store.doc, id));
}

export function clearGuidesCommand(store: EditorStore, pageId?: string | null): void {
  apply(store, ops.clearGuides(store.doc, pageId));
}

/* ------------------------------------------------------------------ 批量替换文本 */

export function replaceTextCommand(
  store: EditorStore,
  opts: { find: string; replace: string; scope: 'page' | 'all'; caseSensitive: boolean; pageIndex?: number },
): number {
  const { find, replace, scope, caseSensitive } = opts;
  if (!find) return 0;
  let count = 0;
  const targets = scope === 'page' ? [opts.pageIndex ?? 0] : store.doc.pages.map((_, i) => i);
  const doc = store.doc;
  const nextPages = doc.pages.map((p, i) => {
    if (!targets.includes(i)) return p;
    const mapTree = (nodes: SceneNode[]): SceneNode[] =>
      nodes.map((n) => {
        if (n.type === 'text') {
          const hay = caseSensitive ? n.text : n.text.toLowerCase();
          const needle = caseSensitive ? find : find.toLowerCase();
          if (!hay.includes(needle)) return n;
          const out = caseSensitive
            ? n.text.split(find).join(replace)
            : n.text.replace(new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), replace);
          const occurrences = caseSensitive ? n.text.split(find).length - 1 : (n.text.match(new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')) ?? []).length;
          count += occurrences;
          return { ...n, text: out };
        }
        if (n.type === 'group' || n.type === 'bool') return { ...n, children: mapTree(n.children) };
        return n;
      });
    return { ...p, nodes: mapTree(p.nodes) };
  });
  if (count > 0) apply(store, { ...doc, pages: nextPages });
  return count;
}


export function addPageCommand(store: EditorStore): number {
  const result = ops.addPage(store.doc);
  apply(store, result.doc);
  return result.index;
}

export function removePageCommand(store: EditorStore, index: number): number {
  const result = ops.removePage(store.doc, index);
  apply(store, result.doc);
  return result.index;
}

export function duplicatePageCommand(store: EditorStore, index: number): number {
  const result = ops.duplicatePage(store.doc, index);
  apply(store, result.doc);
  return result.index;
}

/* ------------------------------------------------------------------ 组件 */

export function createComponentCommand(store: EditorStore, ids: string[], name: string, _pageIndex = 0): string | null {
  const result = ops.createComponentFromSelection(store.doc, ids, name);
  if (!result.componentId) return null;
  apply(store, result.doc);
  return result.componentId;
}

export function insertInstanceCommand(store: EditorStore, component: ComponentDef, at: { x: number; y: number }, _pageIndex = 0): string {
  const result = ops.insertComponentInstance(store.doc, component, at);
  apply(store, result.doc);
  return result.node.id;
}

export function syncInstanceCommand(store: EditorStore, id: string): void {
  apply(store, ops.syncComponentInstance(store.doc, id));
}

/** 为已有组件族新增一个变体（用当前选区作为变体内容） */
export function addVariantCommand(store: EditorStore, ids: string[], family: string, variant: string): string | null {
  const result = ops.addComponentVariant(store.doc, ids, family, variant);
  if (!result.componentId) return null;
  apply(store, result.doc);
  return result.componentId;
}

/** 把实例切换到同族的另一个变体 */
export function switchVariantCommand(store: EditorStore, instanceId: string, componentId: string): void {
  apply(store, ops.switchInstanceComponent(store.doc, instanceId, componentId));
}

/** 开关/调整编组的智能布局 */
export function setLayoutCommand(
  store: EditorStore,
  id: string,
  layout: { direction: 'row' | 'column'; gap: number; padding: number; align: 'start' | 'center' | 'end' | 'stretch' } | undefined,
  pageIndex = 0,
): void {
  apply(store, ops.withPageNodes(store.doc, ops.setGroupLayout(ops.pageNodes(store.doc, pageIndex), id, layout), pageIndex));
}

export function deleteComponentCommand(store: EditorStore, componentId: string): void {
  apply(store, { ...store.doc, components: (store.doc.components ?? []).filter((c) => c.id !== componentId) });
}

export function renameComponentCommand(store: EditorStore, componentId: string, name: string): void {
  apply(store, { ...store.doc, components: (store.doc.components ?? []).map((c) => (c.id === componentId ? { ...c, name } : c)) });
}
