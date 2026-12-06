/** 编辑器状态：文档、可视化撤销历史栈、脏标记。所有修改都走这里，保证撤销可靠。 */
import { useCallback, useMemo, useReducer } from 'react';
import type { DesignDocument } from '../shared/design-schema.ts';
import { reflowAutoLayouts } from './ops.ts';

export interface HistoryEntry {
  doc: DesignDocument;
  label: string;
  at: number;
}

interface EditorState {
  doc: DesignDocument;
  currentLabel: string;
  currentAt: number;
  past: HistoryEntry[];
  future: HistoryEntry[];
  saved: DesignDocument;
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

/** 根据文档画板数与节点规模动态调整历史步数上限，防止 80+ 画板批量订单内存膨胀 */
export function maxHistoryForDoc(doc: DesignDocument): number {
  const pageCount = doc.pages.length;
  let approxNodes = 0;
  for (const p of doc.pages) approxNodes += p.nodes.length;
  if (pageCount >= 60 || approxNodes >= 1500) return 30;
  if (pageCount >= 20 || approxNodes >= 500) return 60;
  return MAX_HISTORY;
}

export function editorReducer(state: EditorState, action: Action): EditorState {
  switch (action.type) {
    case 'commit': {
      const next = action.fn(state.doc);
      if (next === state.doc) return state;
      const flowed = reflowAutoLayouts(next);
      const cap = maxHistoryForDoc(flowed);
      // 提交后统一执行自动布局，保证「开着布局的编组」始终成立
      const entry: HistoryEntry = { doc: state.doc, label: state.currentLabel, at: state.currentAt };
      return {
        doc: flowed,
        currentLabel: action.label ?? '编辑画布',
        currentAt: Date.now(),
        past: [...state.past, entry].slice(-cap),
        future: [],
        saved: state.saved,
      };
    }
    case 'live':
      return { ...state, doc: reflowAutoLayouts(action.fn(state.doc)) };
    case 'push': {
      const cap = maxHistoryForDoc(state.doc);
      const entry: HistoryEntry = { doc: action.snapshot, label: action.label ?? '画布变换', at: Date.now() };
      return {
        ...state,
        currentLabel: action.label ?? '画布变换',
        currentAt: Date.now(),
        past: [...state.past, entry].slice(-cap),
        future: [],
      };
    }
    case 'undo': {
      if (state.past.length === 0) return state;
      const prev = state.past[state.past.length - 1];
      const currentEntry: HistoryEntry = { doc: state.doc, label: state.currentLabel, at: state.currentAt };
      return {
        doc: prev.doc,
        currentLabel: prev.label,
        currentAt: prev.at,
        past: state.past.slice(0, -1),
        future: [currentEntry, ...state.future],
        saved: state.saved,
      };
    }
    case 'redo': {
      if (state.future.length === 0) return state;
      const next = state.future[0];
      const currentEntry: HistoryEntry = { doc: state.doc, label: state.currentLabel, at: state.currentAt };
      const cap = maxHistoryForDoc(next.doc);
      return {
        doc: next.doc,
        currentLabel: next.label,
        currentAt: next.at,
        past: [...state.past, currentEntry].slice(-cap),
        future: state.future.slice(1),
        saved: state.saved,
      };
    }
    case 'jump': {
      const timeline: HistoryEntry[] = [
        ...state.past,
        { doc: state.doc, label: state.currentLabel, at: state.currentAt },
        ...state.future,
      ];
      if (action.index < 0 || action.index >= timeline.length || action.index === state.past.length) {
        return state;
      }
      const target = timeline[action.index];
      return {
        doc: target.doc,
        currentLabel: target.label,
        currentAt: target.at,
        past: timeline.slice(0, action.index),
        future: timeline.slice(action.index + 1),
        saved: state.saved,
      };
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
      canUndo: state.past.length > 0,
      canRedo: state.future.length > 0,
      historyDepth: state.past.length,
      pastEntries: state.past,
      futureEntries: state.future,
      currentEntry: { doc: state.doc, label: state.currentLabel, at: state.currentAt },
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
