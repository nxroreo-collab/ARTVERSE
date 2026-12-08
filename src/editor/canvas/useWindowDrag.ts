import { useCallback, useEffect, useRef } from 'react';

export interface WindowDragHandlers {
  onMove: (ev: PointerEvent) => void;
  onUp?: (ev: PointerEvent) => void;
  onCancel?: (ev: PointerEvent) => void;
  onCleanup?: () => void;
}

/**
 * 绑定全局 window pointermove / pointerup / pointercancel 监听，并返回幂等清理函数。
 */
export function startWindowDrag(
  handlers: WindowDragHandlers,
  registry?: Set<() => void>,
): () => void {
  let cleaned = false;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    registry?.delete(cleanup);
    handlers.onCleanup?.();
  };

  const onMove = (ev: PointerEvent) => {
    handlers.onMove(ev);
  };

  const onUp = (ev: PointerEvent) => {
    cleanup();
    handlers.onUp?.(ev);
  };

  const onCancel = (ev: PointerEvent) => {
    cleanup();
    if (handlers.onCancel) {
      handlers.onCancel(ev);
    } else {
      handlers.onUp?.(ev);
    }
  };

  registry?.add(cleanup);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  return cleanup;
}

/**
 * 管理组件内的全局拖拽监听，在 pointerup / pointercancel / 组件卸载时自动清理监听并执行 onCleanup。
 */
export function useWindowDrag() {
  const activeRef = useRef<Set<() => void>>(new Set());

  useEffect(() => {
    const active = activeRef.current;
    return () => {
      for (const cleanup of [...active]) {
        cleanup();
      }
      active.clear();
    };
  }, []);

  return useCallback(
    (handlers: WindowDragHandlers) => startWindowDrag(handlers, activeRef.current),
    [],
  );
}
