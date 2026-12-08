/**
 * 编辑器状态：文档、基于结构共享增量补丁（DocPatch）的撤销历史栈、脏标记。
 *
 * 内存优化（Phase 1）：
 * - 历史栈不再每步保存整份 DesignDocument 深拷贝，而是只记录发生引用变化的画板与节点增量（PagePatch / NodeDiff）；
 * - 80+ 画板批量门牌订单在单画板拖拽/改字时，每步撤销仅持有 1 个变更节点的引用，内存占用显著降低；
 * - 历史条目仍保留完整的 label / at 元数据，100% 兼容 HistoryPopover 与时间线任意步跳转。
 */
import { useCallback, useMemo, useReducer } from 'react';
import type { DesignDocument, Page, SceneNode } from '../shared/design-schema.ts';
import { reflowAutoLayouts } from './ops.ts';

/* ------------------------------------------------------------------ 增量补丁引擎 */

interface NodeArrayPatch {
  length: number;
  changes: { index: number; node: SceneNode }[];
}

type PageChange =
  | { kind: 'replace'; index: number; page: Page }
  | {
      kind: 'patch';
      index: number;
      /** 除 nodes 外，仅记录发生引用变化的画板标量/背景属性 */
      props?: Partial<Omit<Page, 'nodes'>>;
      nodes?: NodeArrayPatch;
    };

export interface DocPatch {
  canvas?: DesignDocument['canvas'];
  styles?: DesignDocument['styles'];
  textStyles?: DesignDocument['textStyles'];
  hasTextStyles?: boolean;
  assets?: DesignDocument['assets'];
  guides?: DesignDocument['guides'];
  hasGuides?: boolean;
  components?: DesignDocument['components'];
  hasComponents?: boolean;
  metadata?: DesignDocument['metadata'];
  pages?: {
    length: number;
    changes: PageChange[];
  };
}

function diffNodeArray(from: SceneNode[], to: SceneNode[]): NodeArrayPatch {
  const changes: { index: number; node: SceneNode }[] = [];
  for (let i = 0; i < to.length; i += 1) {
    if (i >= from.length || from[i] !== to[i]) {
      changes.push({ index: i, node: to[i] });
    }
  }
  return { length: to.length, changes };
}

function applyNodeArrayPatch(base: SceneNode[], patch: NodeArrayPatch): SceneNode[] {
  const next = base.slice(0, patch.length);
  if (next.length < patch.length) next.length = patch.length;
  for (const { index, node } of patch.changes) {
    next[index] = node;
  }
  return next;
}

function diffPage(from: Page, to: Page, index: number): PageChange {
  if (from.id !== to.id) {
    return { kind: 'replace', index, page: to };
  }
  const props: Partial<Omit<Page, 'nodes'>> = {};
  let hasProps = false;
  if (from.name !== to.name) {
    props.name = to.name;
    hasProps = true;
  }
  if (from.x !== to.x) {
    props.x = to.x;
    hasProps = true;
  }
  if (from.y !== to.y) {
    props.y = to.y;
    hasProps = true;
  }
  if (from.width !== to.width) {
    props.width = to.width;
    hasProps = true;
  }
  if (from.height !== to.height) {
    props.height = to.height;
    hasProps = true;
  }
  if (from.background !== to.background) {
    props.background = to.background;
    hasProps = true;
  }
  const nodes = from.nodes !== to.nodes ? diffNodeArray(from.nodes, to.nodes) : undefined;
  return {
    kind: 'patch',
    index,
    ...(hasProps ? { props } : {}),
    ...(nodes ? { nodes } : {}),
  };
}

/** 计算从 from 到 to 的最小结构共享补丁（保持所有未变画板与节点的原始引用） */
export function computeDocPatch(from: DesignDocument, to: DesignDocument): DocPatch {
  const patch: DocPatch = {};
  if (from.canvas !== to.canvas) patch.canvas = to.canvas;
  if (from.styles !== to.styles) patch.styles = to.styles;
  if (from.textStyles !== to.textStyles) {
    patch.hasTextStyles = true;
    patch.textStyles = to.textStyles;
  }
  if (from.assets !== to.assets) patch.assets = to.assets;
  if (from.guides !== to.guides) {
    patch.hasGuides = true;
    patch.guides = to.guides;
  }
  if (from.components !== to.components) {
    patch.hasComponents = true;
    patch.components = to.components;
  }
  if (from.metadata !== to.metadata) patch.metadata = to.metadata;

  if (from.pages !== to.pages) {
    const changes: PageChange[] = [];
    for (let i = 0; i < to.pages.length; i += 1) {
      if (i >= from.pages.length) {
        changes.push({ kind: 'replace', index: i, page: to.pages[i] });
      } else if (from.pages[i] !== to.pages[i]) {
        changes.push(diffPage(from.pages[i], to.pages[i], i));
      }
    }
    patch.pages = { length: to.pages.length, changes };
  }

  return patch;
}

/** 将结构共享补丁应用到基准文档，精确还原目标状态 */
export function applyDocPatch(base: DesignDocument, patch: DocPatch): DesignDocument {
  const next: DesignDocument = { ...base };
  if (patch.canvas !== undefined) next.canvas = patch.canvas;
  if (patch.styles !== undefined) next.styles = patch.styles;
  if (patch.hasTextStyles) {
    if (patch.textStyles === undefined) delete next.textStyles;
    else next.textStyles = patch.textStyles;
  }
  if (patch.assets !== undefined) next.assets = patch.assets;
  if (patch.hasGuides) {
    if (patch.guides === undefined) delete next.guides;
    else next.guides = patch.guides;
  }
  if (patch.hasComponents) {
    if (patch.components === undefined) delete next.components;
    else next.components = patch.components;
  }
  if (patch.metadata !== undefined) next.metadata = patch.metadata;

  if (patch.pages) {
    const nextPages = base.pages.slice(0, patch.pages.length);
    if (nextPages.length < patch.pages.length) nextPages.length = patch.pages.length;
    for (const ch of patch.pages.changes) {
      if (ch.kind === 'replace') {
        nextPages[ch.index] = ch.page;
      } else {
        const curPage = base.pages[ch.index];
        nextPages[ch.index] = {
          ...curPage,
          ...(ch.props ?? {}),
          ...(ch.nodes ? { nodes: applyNodeArrayPatch(curPage.nodes, ch.nodes) } : {}),
        };
      }
    }
    next.pages = nextPages;
  }

  return next;
}

/* ------------------------------------------------------------------ 历史状态机 */

export interface HistoryEntry {
  label: string;
  at: number;
  /** 从后一状态回退到本状态的增量补丁 */
  undoPatch: DocPatch;
  /** 从本状态前进到后一状态的增量补丁 */
  redoPatch: DocPatch;
}

interface EditorState {
  doc: DesignDocument;
  currentLabel: string;
  currentAt: number;
  past: HistoryEntry[];
  future: HistoryEntry[];
  saved: DesignDocument;
  /** 实时预览（live）开始前的基准文档，用于 commit 时生成精确撤销补丁及 undo 还原 */
  liveBase?: DesignDocument | null;
}

type Action =
  | { type: 'commit'; fn: (d: DesignDocument) => DesignDocument; label?: string }
  | { type: 'live'; fn: (d: DesignDocument) => DesignDocument }
  | { type: 'push'; snapshot: DesignDocument; label?: string }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'jump'; index: number }
  | { type: 'markSaved'; doc: DesignDocument }
  | { type: 'reset'; doc: DesignDocument };

const MAX_HISTORY = 100;

/** 根据文档画板数与节点规模动态调整历史步数上限，配合增量补丁进一步收敛内存预算 */
export function maxHistoryForDoc(doc: DesignDocument): number {
  const pageCount = doc.pages.length;
  let approxNodes = 0;
  for (const p of doc.pages) approxNodes += p.nodes.length;
  if (pageCount >= 60 || approxNodes >= 1500) return 30;
  if (pageCount >= 20 || approxNodes >= 500) return 60;
  return MAX_HISTORY;
}

function stepUndo(state: EditorState): EditorState {
  if (state.past.length === 0) return state;
  const prev = state.past[state.past.length - 1];
  const prevDoc = applyDocPatch(state.doc, prev.undoPatch);
  const futureEntry: HistoryEntry = {
    label: state.currentLabel,
    at: state.currentAt,
    undoPatch: prev.undoPatch,
    redoPatch: prev.redoPatch,
  };
  return {
    doc: prevDoc,
    currentLabel: prev.label,
    currentAt: prev.at,
    past: state.past.slice(0, -1),
    future: [futureEntry, ...state.future],
    saved: state.saved,
    liveBase: null,
  };
}

function stepRedo(state: EditorState): EditorState {
  if (state.future.length === 0) return state;
  const next = state.future[0];
  const nextDoc = applyDocPatch(state.doc, next.redoPatch);
  const cap = maxHistoryForDoc(nextDoc);
  const pastEntry: HistoryEntry = {
    label: state.currentLabel,
    at: state.currentAt,
    undoPatch: next.undoPatch,
    redoPatch: next.redoPatch,
  };
  return {
    doc: nextDoc,
    currentLabel: next.label,
    currentAt: next.at,
    past: [...state.past, pastEntry].slice(-cap),
    future: state.future.slice(1),
    saved: state.saved,
    liveBase: null,
  };
}

export function editorReducer(state: EditorState, action: Action): EditorState {
  switch (action.type) {
    case 'commit': {
      const baseDoc = state.liveBase ?? state.doc;
      const next = action.fn(state.doc);
      const flowed = next === state.doc ? state.doc : reflowAutoLayouts(next);
      if (flowed === baseDoc) {
        return state.liveBase != null ? { ...state, doc: baseDoc, liveBase: null } : state;
      }
      const cap = maxHistoryForDoc(flowed);
      const entry: HistoryEntry = {
        label: state.currentLabel,
        at: state.currentAt,
        undoPatch: computeDocPatch(flowed, baseDoc),
        redoPatch: computeDocPatch(baseDoc, flowed),
      };
      return {
        doc: flowed,
        currentLabel: action.label ?? '编辑画布',
        currentAt: Date.now(),
        past: [...state.past, entry].slice(-cap),
        future: [],
        saved: state.saved,
        liveBase: null,
      };
    }
    case 'live': {
      const next = reflowAutoLayouts(action.fn(state.doc));
      return {
        ...state,
        doc: next,
        liveBase: state.liveBase ?? state.doc,
      };
    }
    case 'push': {
      const cap = maxHistoryForDoc(state.doc);
      const entry: HistoryEntry = {
        label: state.currentLabel,
        at: state.currentAt,
        undoPatch: computeDocPatch(state.doc, action.snapshot),
        redoPatch: computeDocPatch(action.snapshot, state.doc),
      };
      return {
        ...state,
        currentLabel: action.label ?? '画布变换',
        currentAt: Date.now(),
        past: [...state.past, entry].slice(-cap),
        future: [],
        liveBase: null,
      };
    }
    case 'undo':
      if (state.liveBase != null) {
        return { ...state, doc: state.liveBase, liveBase: null };
      }
      return stepUndo(state);
    case 'redo':
      return stepRedo(state);
    case 'jump': {
      const total = state.past.length + 1 + state.future.length;
      if (action.index < 0 || action.index >= total || action.index === state.past.length) {
        return state;
      }
      let cur = state;
      if (action.index < state.past.length) {
        const steps = state.past.length - action.index;
        for (let i = 0; i < steps; i += 1) cur = stepUndo(cur);
      } else {
        const steps = action.index - state.past.length;
        for (let i = 0; i < steps; i += 1) cur = stepRedo(cur);
      }
      return cur;
    }
    case 'markSaved':
      return { ...state, saved: action.doc };
    case 'reset':
      return {
        doc: reflowAutoLayouts(action.doc),
        currentLabel: '初始状态',
        currentAt: Date.now(),
        past: [],
        future: [],
        saved: action.doc,
        liveBase: null,
      };
    default:
      return state;
  }
}

export function useEditorStore(initial: DesignDocument) {
  const [state, dispatch] = useReducer(editorReducer, {
    doc: initial,
    currentLabel: '打开文档',
    currentAt: Date.now(),
    past: [],
    future: [],
    saved: initial,
    liveBase: null,
  });

  const commit = useCallback((fn: (d: DesignDocument) => DesignDocument, label?: string) => dispatch({ type: 'commit', fn, label }), []);
  const live = useCallback((fn: (d: DesignDocument) => DesignDocument) => dispatch({ type: 'live', fn }), []);
  const pushHistory = useCallback((snapshot: DesignDocument, label?: string) => dispatch({ type: 'push', snapshot, label }), []);
  const undo = useCallback(() => dispatch({ type: 'undo' }), []);
  const redo = useCallback(() => dispatch({ type: 'redo' }), []);
  const jumpToHistory = useCallback((index: number) => dispatch({ type: 'jump', index }), []);
  const markSaved = useCallback((doc: DesignDocument) => dispatch({ type: 'markSaved', doc }), []);
  const reset = useCallback((doc: DesignDocument) => dispatch({ type: 'reset', doc }), []);

  return useMemo(
    () => ({
      doc: state.doc,
      dirty: state.doc !== state.saved,
      canUndo: state.past.length > 0 || state.liveBase != null,
      canRedo: state.future.length > 0,
      historyDepth: state.past.length,
      pastEntries: state.past,
      futureEntries: state.future,
      currentEntry: { label: state.currentLabel, at: state.currentAt },
      commit,
      live,
      pushHistory,
      undo,
      redo,
      jumpToHistory,
      markSaved,
      reset,
    }),
    [state, commit, live, pushHistory, undo, redo, jumpToHistory, markSaved, reset],
  );
}

export type EditorStore = ReturnType<typeof useEditorStore>;
