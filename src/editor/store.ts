/** 编辑器状态：文档、撤销栈、脏标记。所有修改都走这里，保证撤销可靠。 */
import { useCallback, useMemo, useReducer } from 'react';
import type { DesignDocument } from '../shared/design-schema.ts';
import { reflowAutoLayouts } from './ops.ts';

interface EditorState {
  doc: DesignDocument;
  past: DesignDocument[];
  future: DesignDocument[];
  saved: DesignDocument;
}

type Action =
  | { type: 'commit'; fn: (d: DesignDocument) => DesignDocument }
  | { type: 'live'; fn: (d: DesignDocument) => DesignDocument }
  | { type: 'push'; snapshot: DesignDocument }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'markSaved'; doc: DesignDocument }
  | { type: 'reset'; doc: DesignDocument };

const MAX_HISTORY = 100;

function reducer(state: EditorState, action: Action): EditorState {
  switch (action.type) {
    case 'commit': {
      const next = action.fn(state.doc);
      if (next === state.doc) return state;
      // 提交后统一执行自动布局，保证「开着布局的编组」始终成立
      return { doc: reflowAutoLayouts(next), past: [...state.past, state.doc].slice(-MAX_HISTORY), future: [], saved: state.saved };
    }
    case 'live':
      return { ...state, doc: reflowAutoLayouts(action.fn(state.doc)) };
    case 'push':
      return { ...state, past: [...state.past, action.snapshot].slice(-MAX_HISTORY), future: [] };
    case 'undo': {
      if (state.past.length === 0) return state;
      const prev = state.past[state.past.length - 1];
      return { doc: prev, past: state.past.slice(0, -1), future: [state.doc, ...state.future], saved: state.saved };
    }
    case 'redo': {
      if (state.future.length === 0) return state;
      const next = state.future[0];
      return { doc: next, past: [...state.past, state.doc].slice(-MAX_HISTORY), future: state.future.slice(1), saved: state.saved };
    }
    case 'markSaved':
      return { ...state, saved: action.doc };
    case 'reset':
      return { doc: reflowAutoLayouts(action.doc), past: [], future: [], saved: action.doc };
    default:
      return state;
  }
}

export function useEditorStore(initial: DesignDocument) {
  const [state, dispatch] = useReducer(reducer, { doc: initial, past: [], future: [], saved: initial });

  const commit = useCallback((fn: (d: DesignDocument) => DesignDocument) => dispatch({ type: 'commit', fn }), []);
  const live = useCallback((fn: (d: DesignDocument) => DesignDocument) => dispatch({ type: 'live', fn }), []);
  const pushHistory = useCallback((snapshot: DesignDocument) => dispatch({ type: 'push', snapshot }), []);
  const undo = useCallback(() => dispatch({ type: 'undo' }), []);
  const redo = useCallback(() => dispatch({ type: 'redo' }), []);
  const markSaved = useCallback((doc: DesignDocument) => dispatch({ type: 'markSaved', doc }), []);
  const reset = useCallback((doc: DesignDocument) => dispatch({ type: 'reset', doc }), []);

  return useMemo(
    () => ({
      doc: state.doc,
      dirty: state.doc !== state.saved,
      canUndo: state.past.length > 0,
      canRedo: state.future.length > 0,
      historyDepth: state.past.length,
      commit,
      live,
      pushHistory,
      undo,
      redo,
      markSaved,
      reset,
    }),
    [state, commit, live, pushHistory, undo, redo, markSaved, reset],
  );
}

export type EditorStore = ReturnType<typeof useEditorStore>;
