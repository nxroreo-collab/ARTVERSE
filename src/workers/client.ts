/**
 * 异步重计算客户端：
 * - 在浏览器环境优先通过 Vite Module Worker 后台线程执行，防主线程卡顿
 * - 在 Node 单元测试环境或 Worker 不可用时无缝直调纯函数，保持 100% 同构兼容
 */
import { removeBackgroundBuffer, type BgRemoveOptions } from '../drawing/bg-remove.ts';
import { tracePixelBufferToPaths, type ImageTraceOptions, type PixelBuffer } from '../drawing/image-trace.ts';
import { computeNesting, type NestingOptions, type NestingPart, type NestingResult } from '../production/nesting.ts';
import type { PathNode, Rect } from '../shared/design-schema.ts';

let workerSingleton: Worker | null = null;
let seq = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (workerSingleton) return workerSingleton;
  try {
    const w = new Worker(new URL('./compute.worker.ts', import.meta.url), { type: 'module' });
    w.addEventListener('message', (event: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const { id, ok, result, error } = event.data;
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      if (ok) entry.resolve(result);
      else entry.reject(new Error(error || 'Worker 计算失败'));
    });
    w.addEventListener('error', (err) => {
      for (const entry of pending.values()) entry.reject(new Error(err.message || 'Worker 异常退出'));
      pending.clear();
      workerSingleton = null;
    });
    workerSingleton = w;
    return w;
  } catch {
    return null;
  }
}

function callWorker<T>(payload: Record<string, unknown>): Promise<T> | null {
  const w = getWorker();
  if (!w) return null;
  const id = seq++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    w.postMessage({ id, ...payload });
  });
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
  const p = callWorker<PathNode[]>({ kind: 'trace', buf, targetRect, opts });
  return p ?? tracePixelBufferToPaths(buf, targetRect, opts);
}

export async function runBgRemoveAsync(
  buf: PixelBuffer,
  opts?: BgRemoveOptions,
): Promise<{ data: Uint8ClampedArray; removedPixels: number }> {
  const p = callWorker<{ data: Uint8ClampedArray; removedPixels: number }>({ kind: 'bgRemove', buf, opts });
  return p ?? removeBackgroundBuffer(buf, opts);
}
