/**
 * 编辑器的纯函数操作层：全部是对文档的不可变变换。
 * 撤销栈只有唯一入口（store.commit），所以这里只算不改。
 */
import type {
  BoolOp,
  ComponentDef,
  DesignDocument,
  GroupNode,
  Guide,
  Page,
  Paint,
  Rect,
  SceneNode,
} from '../shared/design-schema.ts';
import {
  cloneNodeWithNewIds,
  createGroup,
  findNode,
  newId,
  nodeBounds,
  scaleNode,
  translateNode,
  unionBounds,
  walkNodes,
} from '../shared/design-schema.ts';
import { flipPathD, scalePathD } from './path.ts';
import { syncAssociativeDimensionsInDoc } from './annotations.ts';

export type AlignKind = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom';
export type OrderKind = 'front' | 'back' | 'up' | 'down';

export function hasChildren(n: SceneNode): n is Extract<SceneNode, { children: SceneNode[] }> {
  return n.type === 'group' || n.type === 'bool';
}

/* ------------------------------------------------------------------ 文档级 */

export function activePage(doc: DesignDocument, index = 0): Page {
  return doc.pages[Math.min(index, doc.pages.length - 1)] ?? doc.pages[0];
}

export function pageNodes(doc: DesignDocument, pageIndex = 0): SceneNode[] {
  return activePage(doc, pageIndex).nodes;
}

export function registerImageAsset(doc: DesignDocument, asset: { id: string; name: string; mimeType: string; url: string }): DesignDocument {
  if (doc.assets.some(ref => ref.id === asset.id)) return doc;
  return { ...doc, assets: [...doc.assets, { id: asset.id, name: asset.name, kind: 'image', src: asset.url, mimeType: asset.mimeType }] };
}

export function withPageNodes(doc: DesignDocument, nodes: SceneNode[], pageIndex = 0): DesignDocument {
  return { ...doc, pages: doc.pages.map((p, i) => (i === pageIndex ? { ...p, nodes } : p)) };
}

export function withPage(doc: DesignDocument, pageIndex: number, patch: Partial<Page>): DesignDocument {
  return { ...doc, pages: doc.pages.map((p, i) => (i === pageIndex ? { ...p, ...patch } : p)) };
}

export function addPage(doc: DesignDocument, afterIndex?: number): { doc: DesignDocument; index: number } {
  const last = doc.pages[doc.pages.length - 1];
  const at = afterIndex ?? doc.pages.length - 1;
  const page: Page = {
    id: newId('p'),
    name: `画板 ${doc.pages.length + 1}`,
    x: (last?.x ?? 0) + (last?.width ?? doc.canvas.width) + (doc.canvas.width > 400 ? 120 : 40),
    y: last?.y ?? 0,
    width: last?.width ?? doc.canvas.width,
    height: last?.height ?? doc.canvas.height,
    background: last?.background ?? { kind: 'solid', color: doc.canvas.background },
    nodes: [],
  };
  const pages = [...doc.pages];
  pages.splice(at + 1, 0, page);
  return { doc: { ...doc, pages }, index: at + 1 };
}

export function removePage(doc: DesignDocument, index: number): { doc: DesignDocument; index: number } {
  if (doc.pages.length <= 1) return { doc, index: 0 };
  const pages = doc.pages.filter((_, i) => i !== index);
  return { doc: { ...doc, pages }, index: Math.max(0, Math.min(index, pages.length - 1)) };
}

export function duplicatePage(doc: DesignDocument, index: number): { doc: DesignDocument; index: number } {
  const src = doc.pages[index];
  const page: Page = {
    ...src,
    id: newId('p'),
    name: `${src.name} 副本`,
    x: src.x + src.width + (src.width > 400 ? 120 : 40),
    nodes: src.nodes.map((n) => cloneNodeWithNewIds(n, () => newId(n.type === 'group' || n.type === 'bool' ? 'g' : 'n'))),
  };
  const pages = [...doc.pages];
  pages.splice(index + 1, 0, page);
  return { doc: { ...doc, pages }, index: index + 1 };
}

/* ------------------------------------------------------------------ 树操作 */

export function normalizeSelection(nodes: SceneNode[], ids: readonly string[]): string[] {
  const wanted = new Set(ids);
  const result: string[] = [];
  const visit = (list: SceneNode[], blocked: boolean) => {
    for (const node of list) {
      const self = wanted.has(node.id);
      if (self && !blocked) result.push(node.id);
      if (hasChildren(node)) visit(node.children, blocked || self);
    }
  };
  visit(nodes, false);
  return result;
}

/** 在树上「最高匹配层」应用变换 */
export function patchTree(nodes: SceneNode[], ids: Set<string>, fn: (node: SceneNode) => SceneNode): SceneNode[] {
  return nodes.map((node) => {
    if (ids.has(node.id)) return fn(node);
    if (hasChildren(node)) return { ...node, children: patchTree(node.children, ids, fn) };
    return node;
  });
}

/* ------------------------------------------------------------------ 位移缩放 */

export function moveNodes(nodes: SceneNode[], ids: readonly string[], dx: number, dy: number): SceneNode[] {
  if (dx === 0 && dy === 0) return nodes;
  const set = new Set(normalizeSelection(nodes, ids));
  return patchTree(nodes, set, (n) => translateNode(n, dx, dy));
}

const r2Op = (v: number) => {
  const n = Math.round(v * 100) / 100;
  return Object.is(n, -0) || Math.abs(n) < 1e-9 ? 0 : n;
};

function normRot(deg: number): number {
  let d = ((deg % 360) + 360) % 360;
  if (d > 180) d -= 360;
  return r2Op(d);
}

/** 将单个节点绕任意世界坐标基点旋转 deltaDeg 度（含嵌套编组/布尔） */
export function rotateNodeAround(node: SceneNode, pivot: { x: number; y: number }, deltaDeg: number): SceneNode {
  if (Math.abs(deltaDeg) < 1e-6) return node;
  if (hasChildren(node)) {
    const children = node.children.map((c) => rotateNodeAround(c, pivot, deltaDeg));
    const b = unionBounds(children);
    return {
      ...node,
      x: b ? r2Op(b.x) : node.x,
      y: b ? r2Op(b.y) : node.y,
      width: b ? Math.max(0.5, r2Op(b.width)) : node.width,
      height: b ? Math.max(0.5, r2Op(b.height)) : node.height,
      children,
    } as SceneNode;
  }
  const cx = node.x + node.width / 2;
  const cy = node.y + node.height / 2;
  const rad = (deltaDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = cx - pivot.x;
  const dy = cy - pivot.y;
  const nextCx = pivot.x + dx * cos - dy * sin;
  const nextCy = pivot.y + dx * sin + dy * cos;
  return {
    ...node,
    x: r2Op(nextCx - node.width / 2),
    y: r2Op(nextCy - node.height / 2),
    rotation: normRot((node.rotation ?? 0) + deltaDeg),
  } as SceneNode;
}

/** 将选中节点集合绕任意世界坐标基点旋转 deltaDeg 度 */
export function rotateNodesAround(
  nodes: SceneNode[],
  ids: readonly string[],
  pivot: { x: number; y: number },
  deltaDeg: number,
): SceneNode[] {
  if (Math.abs(deltaDeg) < 1e-6) return nodes;
  const set = new Set(normalizeSelection(nodes, ids));
  return patchTree(nodes, set, (n) => (n.locked ? n : rotateNodeAround(n, pivot, deltaDeg)));
}

/** 将单个节点绕任意世界坐标基点等比缩放 factor 倍（精准缩放 path / brushPath / 圆角 / 编组） */
export function scaleNodeAround(node: SceneNode, pivot: { x: number; y: number }, factor: number): SceneNode {
  if (!Number.isFinite(factor) || factor <= 0 || Math.abs(factor - 1) < 1e-6) return node;
  if (hasChildren(node)) {
    const children = node.children.map((c) => scaleNodeAround(c, pivot, factor));
    const b = unionBounds(children);
    return {
      ...node,
      x: b ? r2Op(b.x) : r2Op(pivot.x + (node.x - pivot.x) * factor),
      y: b ? r2Op(b.y) : r2Op(pivot.y + (node.y - pivot.y) * factor),
      width: b ? Math.max(0.5, r2Op(b.width)) : Math.max(0.5, r2Op(node.width * factor)),
      height: b ? Math.max(0.5, r2Op(b.height)) : Math.max(0.5, r2Op(node.height * factor)),
      children,
    } as SceneNode;
  }

  const cx = node.x + node.width / 2;
  const cy = node.y + node.height / 2;
  const nextW = Math.max(0.5, r2Op(node.width * factor));
  const nextH = Math.max(0.5, r2Op(node.height * factor));
  const nextCx = pivot.x + (cx - pivot.x) * factor;
  const nextCy = pivot.y + (cy - pivot.y) * factor;
  const nextX = r2Op(nextCx - nextW / 2);
  const nextY = r2Op(nextCy - nextH / 2);

  if (node.type === 'path') {
    const sx = node.width > 0 ? nextW / node.width : factor;
    const sy = node.height > 0 ? nextH / node.height : factor;
    return { ...node, x: nextX, y: nextY, width: nextW, height: nextH, d: scalePathD(node.d, sx, sy) };
  }
  if (node.type === 'brushPath') {
    const sx = node.width > 0 ? nextW / node.width : factor;
    const sy = node.height > 0 ? nextH / node.height : factor;
    return {
      ...node,
      x: nextX,
      y: nextY,
      width: nextW,
      height: nextH,
      d: scalePathD(node.d, sx, sy),
      outlineD: scalePathD(node.outlineD, sx, sy),
      baseWidth: Math.max(0.5, r2Op(node.baseWidth * factor)),
    };
  }
  if (node.type === 'rect') {
    return {
      ...node,
      x: nextX,
      y: nextY,
      width: nextW,
      height: nextH,
      ...(node.cornerRadius ? { cornerRadius: r2Op(node.cornerRadius * factor) } : {}),
      ...(node.cornerRadii
        ? {
            cornerRadii: node.cornerRadii.map((rv) => r2Op(rv * factor)) as [number, number, number, number],
          }
        : {}),
    };
  }
  if (node.type === 'text') {
    return {
      ...node,
      x: nextX,
      y: nextY,
      width: nextW,
      height: nextH,
      fontSize: Math.max(1, r2Op(node.fontSize * factor)),
    };
  }
  if (node.type === 'table') {
    return {
      ...node,
      x: nextX,
      y: nextY,
      width: nextW,
      height: nextH,
      colWidths: node.colWidths.map((w) => Math.max(4, r2Op(w * factor))),
      rowHeights: node.rowHeights.map((h) => Math.max(4, r2Op(h * factor))),
    };
  }
  return { ...node, x: nextX, y: nextY, width: nextW, height: nextH } as SceneNode;
}

/** 将选中节点集合绕任意世界坐标基点等比缩放 */
export function scaleNodesAround(
  nodes: SceneNode[],
  ids: readonly string[],
  pivot: { x: number; y: number },
  factor: number,
): SceneNode[] {
  if (!Number.isFinite(factor) || factor <= 0 || Math.abs(factor - 1) < 1e-6) return nodes;
  const set = new Set(normalizeSelection(nodes, ids));
  return patchTree(nodes, set, (n) => (n.locked ? n : scaleNodeAround(n, pivot, factor)));
}

/** 克隆选中节点并对其应用自定义几何变换（用于 CAD 复制移动/旋转/缩放） */
export function cloneNodesWithTransform(
  nodes: SceneNode[],
  ids: readonly string[],
  transform: (node: SceneNode) => SceneNode,
): { nodes: SceneNode[]; newIds: string[] } {
  const picked = normalizeSelection(nodes, ids);
  const clones: SceneNode[] = [];
  for (const id of picked) {
    const src = findNode(nodes, id);
    if (!src || src.locked) continue;
    const cloned = cloneNodeWithNewIds(src, () => newId(src.type === 'group' || src.type === 'bool' ? 'g' : 'n'));
    clones.push(transform(cloned));
  }
  if (clones.length === 0) return { nodes, newIds: [] };
  return {
    nodes: [...nodes, ...clones],
    newIds: clones.map((c) => c.id),
  };
}

export function resizeNodeTo(nodes: SceneNode[], id: string, rect: Rect): SceneNode[] {
  return patchTree(nodes, new Set([id]), (node) => {
    const b = nodeBounds(node);
    const nextW = Math.max(0.5, rect.width);
    const nextH = Math.max(0.5, rect.height);
    if (hasChildren(node)) {
      const sx = b.width === 0 ? 1 : nextW / b.width;
      const sy = b.height === 0 ? 1 : nextH / b.height;
      const scaled = scaleNode(node, { x: b.x, y: b.y }, sx, sy);
      return translateNode(scaled, rect.x - b.x, rect.y - b.y);
    }
    if (node.type === 'path') {
      const sx = b.width === 0 ? 1 : nextW / b.width;
      const sy = b.height === 0 ? 1 : nextH / b.height;
      return { ...node, x: rect.x, y: rect.y, width: nextW, height: nextH, d: scalePathD(node.d, sx, sy) };
    }
    return { ...node, x: rect.x, y: rect.y, width: nextW, height: nextH } as SceneNode;
  });
}

function flipSingle(node: SceneNode, cx: number, cy: number, axis: 'h' | 'v'): SceneNode {
  const b = nodeBounds(node);
  const nextX = axis === 'h' ? Math.round((2 * cx - (b.x + b.width)) * 100) / 100 : b.x;
  const nextY = axis === 'v' ? Math.round((2 * cy - (b.y + b.height)) * 100) / 100 : b.y;
  const nextRot = node.rotation ? -node.rotation : node.rotation;

  if (hasChildren(node)) {
    return {
      ...node,
      x: nextX,
      y: nextY,
      rotation: nextRot,
      children: node.children.map((c) => flipSingle(c, cx, cy, axis)),
    } as SceneNode;
  }
  if (node.type === 'path') {
    return {
      ...node,
      x: nextX,
      y: nextY,
      rotation: nextRot,
      d: flipPathD(node.d, node.width, node.height, axis),
    };
  }
  if (node.type === 'line') {
    return {
      ...node,
      x: nextX,
      y: nextY,
      rotation: nextRot,
      dir: node.dir === 'trbl' ? 'tlbr' : 'trbl',
    };
  }
  return { ...node, x: nextX, y: nextY, rotation: nextRot } as SceneNode;
}

/** 按选区中心水平或垂直镜像翻转节点（含嵌套编组、路径、直线） */
export function flipNodes(nodes: SceneNode[], ids: readonly string[], axis: 'h' | 'v'): SceneNode[] {
  const picked = normalizeSelection(nodes, ids);
  if (picked.length === 0) return nodes;
  const targets = picked.map((id) => findNode(nodes, id)).filter((n): n is SceneNode => n !== null && n.locked !== true);
  if (targets.length === 0) return nodes;
  const box = unionBounds(targets);
  if (!box) return nodes;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const set = new Set(targets.map((t) => t.id));
  return patchTree(nodes, set, (n) => flipSingle(n, cx, cy, axis));
}

/* ------------------------------------------------------------------ 编组 / 布尔 */

/** 找到节点从根到自身的 id 路径；找不到返回 null */
function findNodePath(nodes: SceneNode[], id: string, acc: string[] = []): string[] | null {
  for (const node of nodes) {
    if (node.id === id) return [...acc, node.id];
    if (hasChildren(node)) {
      const found = findNodePath(node.children, id, [...acc, node.id]);
      if (found) return found;
    }
  }
  return null;
}

/** 多条节点路径的最深公共父容器路径（不含节点自身） */
function commonParentPath(paths: string[][]): string[] {
  if (paths.length === 0) return [];
  let prefix = paths[0].slice(0, -1);
  for (const path of paths.slice(1)) {
    const next: string[] = [];
    const limit = Math.min(prefix.length, path.length - 1);
    for (let i = 0; i < limit; i += 1) {
      if (prefix[i] !== path[i]) break;
      next.push(prefix[i]);
    }
    prefix = next;
  }
  return prefix;
}

/**
 * 从一组子节点里抽出被选中的节点（递归），返回新的子列表、抽出的节点（文档序）、
 * 以及「第一个含被抽节点的直接子」在原数组里的下标（用于决定新编组插在哪里）。
 * 抽空的容器会被丢弃，避免留下空编组。
 */
function extractSelected(children: SceneNode[], picked: Set<string>): { children: SceneNode[]; removed: SceneNode[]; firstBranchIndex: number } {
  const kept: SceneNode[] = [];
  const removed: SceneNode[] = [];
  let firstBranchIndex = -1;

  children.forEach((child, index) => {
    if (picked.has(child.id)) {
      if (firstBranchIndex < 0) firstBranchIndex = index;
      removed.push(child);
      return;
    }
    if (hasChildren(child)) {
      const inner = extractSelected(child.children, picked);
      if (inner.removed.length > 0) {
        if (firstBranchIndex < 0) firstBranchIndex = index;
        removed.push(...inner.removed);
        if (inner.children.length > 0) kept.push({ ...child, children: inner.children } as SceneNode);
        return;
      }
    }
    kept.push(child);
  });

  return { children: kept, removed, firstBranchIndex };
}

/** 插入编组到指定下标 */
function insertAt(children: SceneNode[], group: SceneNode, index: number): SceneNode[] {
  const at = Math.max(0, Math.min(index, children.length));
  return [...children.slice(0, at), group, ...children.slice(at)];
}

/**
 * 编组选区。
 * 选中项可能在不同的嵌套层级（图层面板可以直接选到深层节点），此时新编组放在
 * 它们的**最深公共父容器**里，节点从各自父级抽出、坐标保持绝对不变。
 */
export function groupSelection(nodes: SceneNode[], ids: readonly string[]): { nodes: SceneNode[]; groupId: string | null } {
  const picked = normalizeSelection(nodes, ids);
  if (picked.length < 2) return { nodes, groupId: null };
  const pickedSet = new Set(picked);
  const paths = picked.map((id) => findNodePath(nodes, id)).filter((path): path is string[] => Boolean(path));
  if (paths.length < 2) return { nodes, groupId: null };

  const parentPath = commonParentPath(paths);

  if (parentPath.length === 0) {
    const flat = extractSelected(nodes, pickedSet);
    if (flat.removed.length < 2) return { nodes, groupId: null };
    const group = createGroup(flat.removed, '编组');
    return { nodes: insertAt(flat.children, group, flat.firstBranchIndex), groupId: group.id };
  }

  // 嵌套：在公共父容器内部完成抽取与插入
  const parentId = parentPath[parentPath.length - 1];
  let groupId: string | null = null;
  const next = patchTree(nodes, new Set([parentId]), (node) => {
    if (!hasChildren(node)) return node;
    const inner = extractSelected(node.children, pickedSet);
    if (inner.removed.length < 2) return node;
    const group = createGroup(inner.removed, '编组');
    groupId = group.id;
    return { ...node, children: insertAt(inner.children, group, inner.firstBranchIndex) } as SceneNode;
  });
  return { nodes: next, groupId };
}

export function ungroupNode(nodes: SceneNode[], id: string): { nodes: SceneNode[]; childIds: string[] } {
  const index = nodes.findIndex((n) => n.id === id);
  if (index >= 0) {
    const node = nodes[index];
    if (!hasChildren(node)) return { nodes, childIds: [] };
    return {
      nodes: [...nodes.slice(0, index), ...node.children, ...nodes.slice(index + 1)],
      childIds: node.children.map((c) => c.id),
    };
  }
  let childIds: string[] = [];
  const next = nodes.map((n) => {
    if (!hasChildren(n)) return n;
    const inner = ungroupNode(n.children, id);
    if (inner.childIds.length) childIds = inner.childIds;
    return inner.nodes === n.children ? n : { ...n, children: inner.nodes };
  });
  return { nodes: next, childIds };
}

/** 布尔运算：把多个形状合成一个非破坏布尔节点 */
export function makeBoolean(nodes: SceneNode[], ids: readonly string[], op: BoolOp): { nodes: SceneNode[]; id: string | null } {
  const picked = normalizeSelection(nodes, ids);
  if (picked.length < 2) return { nodes, id: null };
  const selected = nodes.filter((n) => picked.includes(n.id));
  if (selected.length < 2) return { nodes, id: null };
  const rest = nodes.filter((n) => !picked.includes(n.id));
  const b = unionBounds(selected) ?? { x: 0, y: 0, width: 0, height: 0 };
  const first = selected[0];
  const fill: Paint = 'fill' in first ? (first as { fill: Paint }).fill : { kind: 'solid', color: '#3b82f6' };
  const node: SceneNode = {
    id: newId('b'),
    type: 'bool',
    name: `布尔·${{ union: '并集', subtract: '差集', intersect: '交集', exclude: '排除' }[op]}`,
    op,
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    children: selected,
    fill,
  };
  return { nodes: [...rest, node], id: node.id };
}

export function setGroupFlag(nodes: SceneNode[], id: string, flag: { collapsed?: boolean; clip?: boolean }): SceneNode[] {
  return patchTree(nodes, new Set([id]), (n) => (n.type === 'group' ? { ...n, ...flag } : n));
}

/* ------------------------------------------------------------------ 对齐分布 */

export function alignSelection(nodes: SceneNode[], ids: readonly string[], kind: AlignKind, fallback: Rect): SceneNode[] {
  const picked = normalizeSelection(nodes, ids);
  if (picked.length === 0) return nodes;
  const set = new Set(picked);
  // 选区可能包含嵌套节点（从图层面板选中的），必须全树查找，不能只看顶层
  const targets = picked.map((id) => findNode(nodes, id)).filter((node): node is SceneNode => Boolean(node));
  const bounds = unionBounds(targets);
  if (!bounds) return nodes;
  const frame: Rect = picked.length === 1 ? fallback : bounds;
  return patchTree(nodes, set, (node) => {
    const b = nodeBounds(node);
    let dx = 0;
    let dy = 0;
    switch (kind) {
      case 'left': dx = frame.x - b.x; break;
      case 'hcenter': dx = frame.x + frame.width / 2 - (b.x + b.width / 2); break;
      case 'right': dx = frame.x + frame.width - (b.x + b.width); break;
      case 'top': dy = frame.y - b.y; break;
      case 'vcenter': dy = frame.y + frame.height / 2 - (b.y + b.height / 2); break;
      case 'bottom': dy = frame.y + frame.height - (b.y + b.height); break;
    }
    return translateNode(node, dx, dy);
  });
}

export function distributeSelection(nodes: SceneNode[], ids: readonly string[], axis: 'h' | 'v'): SceneNode[] {
  const picked = normalizeSelection(nodes, ids);
  if (picked.length < 3) return nodes;
  const set = new Set(picked);
  // 同 alignSelection：嵌套节点也要参与分布
  const targets = picked.map((id) => findNode(nodes, id)).filter((node): node is SceneNode => Boolean(node));
  const items = targets.map((n) => ({ node: n, b: nodeBounds(n) })).sort((a, b) => (axis === 'h' ? a.b.x - b.b.x : a.b.y - b.b.y));
  const first = items[0];
  const last = items[items.length - 1];
  const span = axis === 'h' ? last.b.x + last.b.width - first.b.x : last.b.y + last.b.height - first.b.y;
  const used = items.reduce((sum, it) => sum + (axis === 'h' ? it.b.width : it.b.height), 0);
  const gap = (span - used) / (items.length - 1);
  let cursor = axis === 'h' ? first.b.x : first.b.y;
  const deltas = new Map<string, number>();
  for (const it of items) {
    const current = axis === 'h' ? it.b.x : it.b.y;
    deltas.set(it.node.id, cursor - current);
    cursor += (axis === 'h' ? it.b.width : it.b.height) + gap;
  }
  return patchTree(nodes, set, (node) => {
    const delta = deltas.get(node.id) ?? 0;
    return axis === 'h' ? translateNode(node, delta, 0) : translateNode(node, 0, delta);
  });
}

/* ------------------------------------------------------------------ 复制 / 层级 / 标记 */

/** 在同级列表里取一个不重复的名字：标题 → 标题 2 → 标题 3 */
export function uniqueName(siblings: readonly SceneNode[], base: string): string {
  if (!base) return base;
  const used = new Set(siblings.map((n) => n.name).filter(Boolean));
  if (!used.has(base)) return base;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${base} ${i}`;
    if (!used.has(candidate)) return candidate;
  }
  return base;
}

export function duplicateNodes(nodes: SceneNode[], ids: readonly string[], offset: number): { nodes: SceneNode[]; newIds: string[] } {
  const picked = new Set(normalizeSelection(nodes, ids));
  if (picked.size === 0) return { nodes, newIds: [] };
  const created: SceneNode[] = [];
  const cloneOf = (node: SceneNode, siblings: SceneNode[]): SceneNode => {
    let copy = translateNode(cloneNodeWithNewIds(node, () => newId(hasChildren(node) ? 'g' : 'n')), offset, offset);
    // 副本自动编号，避免图层面板里出现一堆同名节点（此前只有「标题白描边」×8 无从区分）
    if (copy.name) copy = { ...copy, name: uniqueName([...siblings, ...created], copy.name) };
    created.push(copy);
    return copy;
  };
  const visit = (list: SceneNode[]): SceneNode[] => {
    const out: SceneNode[] = [];
    for (const node of list) {
      if (picked.has(node.id)) out.push(node, cloneOf(node, list));
      else if (hasChildren(node)) out.push({ ...node, children: visit(node.children) });
      else out.push(node);
    }
    return out;
  };
  return { nodes: visit(nodes), newIds: created.map((n) => n.id) };
}

function findPath(nodes: SceneNode[], id: string): number[] | null {
  for (let i = 0; i < nodes.length; i++) {
    if (nodes[i].id === id) return [i];
    const node = nodes[i];
    if (hasChildren(node)) {
      const sub = findPath(node.children, id);
      if (sub) return [i, ...sub];
    }
  }
  return null;
}

function rebuildWithList(nodes: SceneNode[], parentPath: number[], nextList: SceneNode[]): SceneNode[] {
  const [head, ...rest] = parentPath;
  return nodes.map((n, i) => {
    if (i !== head || !hasChildren(n)) return n;
    if (rest.length === 0) return { ...n, children: nextList };
    return { ...n, children: rebuildWithList(n.children, rest, nextList) };
  });
}

export function reorderNodes(nodes: SceneNode[], id: string, dir: OrderKind): SceneNode[] {
  const path = findPath(nodes, id);
  if (!path) return nodes;
  let list: SceneNode[] = nodes;
  for (const step of path.slice(0, -1)) {
    const node = list[step];
    if (!hasChildren(node)) return nodes;
    list = node.children;
  }
  const index = path[path.length - 1];
  const next = [...list];
  const [node] = next.splice(index, 1);
  if (dir === 'front') next.push(node);
  else if (dir === 'back') next.unshift(node);
  else if (dir === 'up') next.splice(Math.min(index + 1, next.length), 0, node);
  else next.splice(Math.max(index - 1, 0), 0, node);
  if (path.length === 1) return next;
  return rebuildWithList(nodes, path.slice(0, -1), next);
}

/** 拖拽排序：把 dragId 放到 targetId 之前/之后（同一容器内） */
export function reorderByDrop(nodes: SceneNode[], dragId: string, targetId: string, position: 'before' | 'after'): SceneNode[] {
  if (dragId === targetId) return nodes;
  const from = findPath(nodes, dragId);
  const to = findPath(nodes, targetId);
  if (!from || !to) return nodes;
  // 仅支持同一容器内的排序，跨容器拖拽会直接忽略（避免坐标语义错乱）
  if (from.length !== to.length || from.slice(0, -1).join() !== to.slice(0, -1).join()) return nodes;

  const list = from.length === 1 ? nodes : (() => {
    let l = nodes;
    for (const step of from.slice(0, -1)) {
      const n = l[step];
      if (!hasChildren(n)) return l;
      l = n.children;
    }
    return l;
  })();

  const arr = [...list];
  const fromIndex = arr.findIndex((n) => n.id === dragId);
  if (fromIndex < 0) return nodes;
  const [moved] = arr.splice(fromIndex, 1);
  const targetIndex = arr.findIndex((n) => n.id === targetId);
  if (targetIndex < 0) return nodes;
  arr.splice(position === 'after' ? targetIndex + 1 : targetIndex, 0, moved);
  return from.length === 1 ? arr : rebuildWithList(nodes, from.slice(0, -1), arr);
}

export function setNodeFlag(nodes: SceneNode[], id: string, flag: { locked?: boolean; visible?: boolean }): SceneNode[] {
  return patchTree(nodes, new Set([id]), (n) => ({ ...n, ...flag }) as SceneNode);
}

export function renameNode(nodes: SceneNode[], id: string, name: string): SceneNode[] {
  return patchTree(nodes, new Set([id]), (n) => ({ ...n, name }));
}

export function setNodeNote(nodes: SceneNode[], id: string, note: string): SceneNode[] {
  return patchTree(nodes, new Set([id]), (n) => ({ ...n, note }));
}

/* ------------------------------------------------------------------ 样式批量 */

const STYLE_KEYS = ['fill', 'stroke', 'effects', 'opacity', 'blendMode'] as const;

export function copyStyleOf(node: SceneNode): Partial<SceneNode> {
  const style: Record<string, unknown> = {};
  for (const k of STYLE_KEYS) {
    if (k in node) style[k] = (node as unknown as Record<string, unknown>)[k];
  }
  return style as Partial<SceneNode>;
}

export function applyStyleTo(nodes: SceneNode[], ids: readonly string[], style: Partial<SceneNode>): SceneNode[] {
  const set = new Set(ids);
  return patchTree(nodes, set, (n) => {
    const next: Record<string, unknown> = { ...n };
    for (const [k, v] of Object.entries(style)) {
      if (k === 'fill' && 'fill' in n) next.fill = v;
      else if (k === 'stroke' && 'stroke' in n) next.stroke = v;
      else next[k] = v;
    }
    return next as unknown as SceneNode;
  });
}

/** 全局替换颜色：在所有节点、渐变、token、画板背景上替换 */
export function replaceColorInDoc(doc: DesignDocument, from: string, to: string): { doc: DesignDocument; count: number } {
  const f = from.toLowerCase();
  let count = 0;

  const mapPaint = (p: Paint): Paint => {
    if (p.kind === 'solid' && p.color.toLowerCase() === f) {
      count++;
      return { ...p, color: to };
    }
    if ((p.kind === 'linear' || p.kind === 'radial') && p.stops.some((s) => s.color.toLowerCase() === f)) {
      count++;
      return { ...p, stops: p.stops.map((s) => (s.color.toLowerCase() === f ? { ...s, color: to } : s)) };
    }
    return p;
  };

  const mapNode = (n: SceneNode): SceneNode => {
    const next = { ...n } as SceneNode & { fill?: Paint; stroke?: { color: string } };
    if ('fill' in next && next.fill) next.fill = mapPaint(next.fill);
    if ('stroke' in next && next.stroke && next.stroke.color.toLowerCase() === f) {
      count++;
      next.stroke = { ...next.stroke, color: to };
    }
    if (next.type === 'text' && next.color.toLowerCase() === f) {
      count++;
      next.color = to;
    }
    if (hasChildren(next)) return { ...next, children: next.children.map(mapNode) };
    return next;
  };

  const styles = { ...doc.styles, colors: Object.fromEntries(Object.entries(doc.styles.colors).map(([k, v]) => [k, v.toLowerCase() === f ? to : v])) };
  const pages = doc.pages.map((p) => ({ ...p, background: mapPaint(p.background), nodes: p.nodes.map(mapNode) }));
  return { doc: { ...doc, pages, styles }, count };
}

/* ------------------------------------------------------------------ 组件 */

export function createComponentFromSelection(doc: DesignDocument, ids: readonly string[], name: string): { doc: DesignDocument; componentId: string | null; nodes: SceneNode[] } {
  const nodes = pageNodes(doc);
  const picked = normalizeSelection(nodes, ids);
  if (picked.length === 0) return { doc, componentId: null, nodes };
  const selected = nodes.filter((n) => picked.includes(n.id));
  const master = selected.length === 1 ? selected[0] : createGroup(selected, name);
  const component: ComponentDef = { id: newId('cmp'), name, family: name, variant: '默认', node: master, createdAt: new Date().toISOString() };
  return {
    doc: { ...doc, components: [...(doc.components ?? []), component] },
    componentId: component.id,
    nodes,
  };
}

export function insertComponentInstance(doc: DesignDocument, component: ComponentDef, at: { x: number; y: number }): { doc: DesignDocument; node: SceneNode } {
  const cloned = cloneNodeWithNewIds(component.node, () => newId(hasChildren(component.node) ? 'g' : 'n'));
  const b = nodeBounds(cloned);
  const moved = translateNode(cloned, at.x - b.x, at.y - b.y);
  // 只有编组形态的实例能挂 componentId；单个叶节点直接放一个副本
  const instance: SceneNode = moved.type === 'group' ? { ...moved, componentId: component.id, name: component.name } : moved;
  return { doc: withPageNodes(doc, [...pageNodes(doc), instance]), node: instance };
}

/** 把实例内容同步回主组件当前样子 */
export function syncComponentInstance(doc: DesignDocument, instanceId: string): DesignDocument {
  const nodes = pageNodes(doc);
  const instance = findNode(nodes, instanceId);
  if (!instance || instance.type !== 'group' || !instance.componentId) return doc;
  const component = (doc.components ?? []).find((c) => c.id === instance.componentId);
  if (!component) return doc;
  const b = nodeBounds(instance);
  const cloned = cloneNodeWithNewIds(component.node, () => newId(hasChildren(component.node) ? 'g' : 'n')) as SceneNode;
  const master = nodeBounds(cloned);
  const moved = translateNode(cloned, b.x - master.x, b.y - master.y);
  return withPageNodes(
    doc,
    nodes.map((n) => (n.id === instanceId ? ({ ...(moved as object), id: instanceId, componentId: component.id, name: instance.name } as SceneNode) : n)),
  );
}

/* ------------------------------------------------------------------ 参考线 */

export function addGuide(doc: DesignDocument, axis: 'x' | 'y', position: number, pageId?: string | null): DesignDocument {
  const guide: Guide = { id: newId('gd'), axis, position: Math.round(position * 100) / 100, ...(pageId ? { pageId } : {}) };
  return { ...doc, guides: [...(doc.guides ?? []), guide] };
}

export function addGuidesBatch(doc: DesignDocument, items: Omit<Guide, 'id'>[]): DesignDocument {
  if (items.length === 0) return doc;
  const existing = doc.guides ?? [];
  const added: Guide[] = [];
  for (const item of items) {
    const pos = Math.round(item.position * 100) / 100;
    const dup = existing.some((g) => g.axis === item.axis && Math.abs(g.position - pos) < 0.05 && (g.pageId ?? null) === (item.pageId ?? null));
    if (!dup) added.push({ ...item, id: newId('gd'), position: pos });
  }
  if (added.length === 0) return doc;
  return { ...doc, guides: [...existing, ...added] };
}

export function updateGuide(doc: DesignDocument, id: string, patch: Partial<Guide>): DesignDocument {
  return { ...doc, guides: (doc.guides ?? []).map((g) => (g.id === id ? { ...g, ...patch } : g)) };
}

export function removeGuide(doc: DesignDocument, id: string): DesignDocument {
  return { ...doc, guides: (doc.guides ?? []).filter((g) => g.id !== id) };
}

export function clearGuides(doc: DesignDocument, pageId?: string | null): DesignDocument {
  if (!pageId) return { ...doc, guides: [] };
  return { ...doc, guides: (doc.guides ?? []).filter((g) => g.pageId && g.pageId !== pageId) };
}

export function setAllGuidesLock(doc: DesignDocument, locked: boolean, pageId?: string | null): DesignDocument {
  return {
    ...doc,
    guides: (doc.guides ?? []).map((g) => (!pageId || !g.pageId || g.pageId === pageId ? { ...g, locked } : g)),
  };
}

/* ------------------------------------------------------------------ 智能布局 */

/** 按布局规则重新排布一个编组（幂等） */
export function reflowGroup(group: GroupNode): GroupNode {
  const L = group.layout;
  if (!L || group.children.length === 0) return group;
  const isRow = L.direction === 'row';
  const pad = Math.max(0, L.padding);
  const gap = Math.max(0, L.gap);
  const kids = group.children.map((c) => ({ node: c, b: nodeBounds(c) }));
  const maxCross = Math.max(...kids.map((k) => (isRow ? k.b.height : k.b.width)));

  let cursor = 0;
  let childrenChanged = false;
  const next = kids.map((k) => {
    const mainSize = isRow ? k.b.width : k.b.height;
    const crossSize = isRow ? k.b.height : k.b.width;
    let crossOffset = 0;
    let crossScale = 1;
    if (L.align === 'center') crossOffset = (maxCross - crossSize) / 2;
    else if (L.align === 'end') crossOffset = maxCross - crossSize;
    else if (L.align === 'stretch') crossScale = crossSize === 0 ? 1 : maxCross / crossSize;

    const targetX = group.x + pad + (isRow ? cursor : crossOffset);
    const targetY = group.y + pad + (isRow ? crossOffset : cursor);

    let n = k.node;
    if (crossScale !== 1) n = scaleNode(n, { x: k.b.x, y: k.b.y }, isRow ? 1 : crossScale, isRow ? crossScale : 1);
    const nb = nodeBounds(n);
    const dx = targetX - nb.x;
    const dy = targetY - nb.y;
    if (dx !== 0 || dy !== 0) n = translateNode(n, dx, dy);
    if (n !== k.node) childrenChanged = true;

    cursor += mainSize + gap;
    return n;
  });

  const totalMain = kids.reduce((s, k) => s + (isRow ? k.b.width : k.b.height), 0) + gap * (kids.length - 1);
  const nextWidth = (isRow ? totalMain : maxCross) + pad * 2;
  const nextHeight = (isRow ? maxCross : totalMain) + pad * 2;
  if (!childrenChanged && nextWidth === group.width && nextHeight === group.height) {
    return group;
  }
  return {
    ...group,
    children: childrenChanged ? next : group.children,
    width: nextWidth,
    height: nextHeight,
  };
}

function reflowTree(nodes: SceneNode[]): SceneNode[] {
  let changed = false;
  const next = nodes.map((n) => {
    if (n.type === 'bool') {
      const nextChildren = reflowTree(n.children);
      if (nextChildren === n.children) return n;
      changed = true;
      return { ...n, children: nextChildren };
    }
    if (n.type !== 'group') return n;
    const nextChildren = reflowTree(n.children);
    const withKids: GroupNode = nextChildren === n.children ? n : { ...n, children: nextChildren };
    const reflowed = withKids.layout ? reflowGroup(withKids) : withKids;
    if (reflowed !== n) changed = true;
    return reflowed;
  });
  return changed ? next : nodes;
}

/** 对整个文档执行一次自动布局与动态关联尺寸标注同步（实时预览与提交后自动保持一致） */
export function reflowAutoLayouts(doc: DesignDocument): DesignDocument {
  let pagesChanged = false;
  const nextPages = doc.pages.map((p) => {
    const nextNodes = reflowTree(p.nodes);
    if (nextNodes === p.nodes) return p;
    pagesChanged = true;
    return { ...p, nodes: nextNodes };
  });
  const layouted = pagesChanged ? { ...doc, pages: nextPages } : doc;
  return syncAssociativeDimensionsInDoc(layouted);
}

export function setGroupLayout(nodes: SceneNode[], id: string, layout: GroupNode['layout']): SceneNode[] {
  return patchTree(nodes, new Set([id]), (n) => (n.type === 'group' ? reflowGroup({ ...n, layout }) : n));
}

/* ------------------------------------------------------------------ 组件变体 */

/** 把组件按族分组，供组件面板展示 */
export function groupComponentsByFamily(components: ComponentDef[]): { family: string; items: ComponentDef[] }[] {
  const map = new Map<string, ComponentDef[]>();
  for (const c of components) {
    const family = c.family || c.name;
    map.set(family, [...(map.get(family) ?? []), c]);
  }
  return [...map.entries()].map(([family, items]) => ({ family, items }));
}

/** 基于已有组件新增一个变体（复用同族 family） */
export function addComponentVariant(doc: DesignDocument, ids: readonly string[], family: string, variant: string): { doc: DesignDocument; componentId: string | null } {
  const nodes = pageNodes(doc);
  const picked = normalizeSelection(nodes, ids);
  if (picked.length === 0) return { doc, componentId: null };
  const selected = nodes.filter((n) => picked.includes(n.id));
  const master = selected.length === 1 ? selected[0] : createGroup(selected, `${family} · ${variant}`);
  const component: ComponentDef = {
    id: newId('cmp'),
    name: `${family} · ${variant}`,
    family,
    variant,
    node: master,
    createdAt: new Date().toISOString(),
  };
  return { doc: { ...doc, components: [...(doc.components ?? []), component] }, componentId: component.id };
}

/** 把实例切换到同族的另一个变体，保持位置与尺寸 */
export function switchInstanceComponent(doc: DesignDocument, instanceId: string, componentId: string): DesignDocument {
  const nodes = pageNodes(doc);
  const instance = findNode(nodes, instanceId);
  const component = (doc.components ?? []).find((c) => c.id === componentId);
  if (!instance || instance.type !== 'group' || !component) return doc;
  const b = nodeBounds(instance);
  const cloned = cloneNodeWithNewIds(component.node, () => newId(hasChildren(component.node) ? 'g' : 'n'));
  const mb = nodeBounds(cloned);
  const moved = translateNode(cloned, b.x - mb.x, b.y - mb.y);
  const replaced: SceneNode =
    moved.type === 'group' ? { ...moved, id: instanceId, componentId: component.id, name: component.name } : moved;
  return withPageNodes(
    doc,
    nodes.map((n) => (n.id === instanceId ? replaced : n)),
  );
}

/* ------------------------------------------------------------------ 查询 */

export interface LayerRow {
  node: SceneNode;
  depth: number;
  ancestors: string[];
  hasChildren: boolean;
  pageIndex: number;
}

export function buildLayerRows(nodes: SceneNode[], depth = 0, ancestors: string[] = [], pageIndex = 0, reveal: readonly string[] = [], searchAll = false): LayerRow[] {
  const rows: LayerRow[] = [];
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    rows.push({ node, depth, ancestors, hasChildren: hasChildren(node) && node.children.length > 0, pageIndex });
    if (hasChildren(node) && node.type === 'group' && (!node.collapsed || searchAll || reveal.some(id => findNode(node.children,id)))) {
      rows.push(...buildLayerRows(node.children, depth + 1, [...ancestors, node.id], pageIndex, reveal, searchAll));
    } else if (node.type === 'bool') {
      rows.push(...buildLayerRows(node.children, depth + 1, [...ancestors, node.id], pageIndex, reveal, searchAll));
    }
  }
  return rows;
}

export function hitOrder(nodes: SceneNode[]): SceneNode[] {
  return [...nodes].reverse();
}

export function collectLeafCount(nodes: SceneNode[]): number {
  let n = 0;
  walkNodes(nodes, (node) => {
    if (node.type !== 'group' && node.type !== 'bool') n++;
  });
  return n;
}

/** 快捷剪贴蒙版（PowerClip / Ctrl+7）：编组并开启 clip，底层节点作为容器精确裁剪其余内容 */
export function createClipMask(nodes: SceneNode[], ids: readonly string[]): { nodes: SceneNode[]; groupId: string | null } {
  const res = groupSelection(nodes, ids);
  if (!res.groupId) return res;
  const next = patchTree(res.nodes, new Set([res.groupId]), (n) =>
    n.type === 'group' ? { ...n, clip: true, name: uniqueName(res.nodes, '剪贴蒙版') } : n,
  );
  return { nodes: next, groupId: res.groupId };
}

/** 步进与重复（线性阵列）：按指定份数与 (dx, dy) 步距一次性批量生成等距副本 */
export function stepRepeatNodes(
  nodes: SceneNode[],
  ids: readonly string[],
  count: number,
  dx: number,
  dy: number,
): { nodes: SceneNode[]; newIds: string[] } {
  const copies = Math.max(1, Math.min(100, Math.round(count)));
  const picked = normalizeSelection(nodes, ids);
  const sources = picked.map((id) => findNode(nodes, id)).filter((n): n is SceneNode => n !== null);
  if (sources.length === 0) return { nodes, newIds: [] };
  const added: SceneNode[] = [];
  for (let step = 1; step <= copies; step++) {
    for (const src of sources) {
      const cloned = cloneNodeWithNewIds(src, () => newId(hasChildren(src) ? 'g' : 'n'));
      added.push(translateNode(cloned, Math.round(dx * step * 100) / 100, Math.round(dy * step * 100) / 100));
    }
  }
  return { nodes: [...nodes, ...added], newIds: added.map((n) => n.id) };
}
