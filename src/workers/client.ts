/**
 * 异步重计算客户端：
 * - 在浏览器环境优先通过 Vite Module Worker 后台线程执行，防主线程卡顿
 * - 在 Node 单元测试环境或 Worker 不可用时无缝直调纯函数，保持 100% 同构兼容
 */
import { removeBackgroundBuffer, type BgRemoveOptions } from '../drawing/bg-remove.ts';
import { tracePixelBufferToPaths, type ImageTraceOptions, type PixelBuffer } from '../drawing/image-trace.ts';
import { computeNesting, type NestingOptions, type NestingPart, type NestingResult } from '../production/nesting.ts';
import type { PathNode, Rect } from '../shared/design-schema.ts';

const WORKER_TIMEOUT_MS = 30_000;

let workerSingleton: Worker | null = null;
let seq = 1;
const pending = new Map<
  number,
  { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
>();

function resetWorker(w: Worker, message: string): void {
  try {
    w.terminate();
  } catch {
    // 忽略终止异常
  }
  if (workerSingleton === w) workerSingleton = null;
  for (const [id, entry] of pending.entries()) {
    clearTimeout(entry.timer);
    pending.delete(id);
    entry.reject(new Error(message));
  }
}

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (workerSingleton) return workerSingleton;
  try {
    const w = new Worker(new URL('./compute.worker.ts', import.meta.url), { type: 'module' });
    w.addEventListener('message', (event: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const { id, ok, result, error } = event.data;
      const entry = pending.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(id);
      if (ok) entry.resolve(result);
      else entry.reject(new Error(error || 'Worker 计算失败'));
    });
    w.addEventListener('error', (err) => {
      resetWorker(w, err.message || 'Worker 异常退出');
    });
    w.addEventListener('messageerror', () => {
      resetWorker(w, 'Worker 消息反序列化失败');
    });
    workerSingleton = w;
    return w;
  } catch {
    return null;
  }
}

function callWorker<T>(payload: Record<string, unknown>, transfer?: Transferable[]): Promise<T> | null {
  const w = getWorker();
  if (!w) return null;
  const id = seq++;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      reject(new Error('Worker 计算超时（30s）'));
    }, WORKER_TIMEOUT_MS);
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    try {
      if (transfer?.length) w.postMessage({ id, ...payload }, transfer);
      else w.postMessage({ id, ...payload });
    } catch (err) {
      clearTimeout(timer);
      pending.delete(id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function clonePixelBufferForTransfer(buf: PixelBuffer): { buf: PixelBuffer; transfer: Transferable[] } {
  const copy = new Uint8ClampedArray(buf.data);
  return {
    buf: { ...buf, data: copy },
    transfer: [copy.buffer],
  };
}

export async function runNestingAsync(parts: NestingPart[], opts: NestingOptions): Promise<NestingResult> {
  const p = callWorker<NestingResult>({ kind: 'nesting', parts, opts });
  return p ?? computeNesting(parts, opts);
}

export async function runImageTraceAsync(
  buf: PixelBuffer,
  targetRect: Rect,
  opts?: ImageTraceOptions,
): Promise<PathNode[]> {
  const { buf: cloned, transfer } = clonePixelBufferForTransfer(buf);
  const p = callWorker<PathNode[]>({ kind: 'trace', buf: cloned, targetRect, opts }, transfer);
  return p ?? tracePixelBufferToPaths(buf, targetRect, opts);
}

export async function runBgRemoveAsync(
  buf: PixelBuffer,
  opts?: BgRemoveOptions,
): Promise<{ data: Uint8ClampedArray; removedPixels: number }> {
  const { buf: cloned, transfer } = clonePixelBufferForTransfer(buf);
  const p = callWorker<{ data: Uint8ClampedArray; removedPixels: number }>(
    { kind: 'bgRemove', buf: cloned, opts },
    transfer,
  );
  return p ?? removeBackgroundBuffer(buf, opts);
}
