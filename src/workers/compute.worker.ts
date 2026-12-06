/**
 * 浏览器 Web Worker 重计算通道：
 * 承接位图描摹（image-trace）、一键去背（bg-remove）与大规模板材自动拼版（nesting），避免阻塞 UI 主线程。
 */
import { removeBackgroundBuffer, type BgRemoveOptions } from '../drawing/bg-remove.ts';
import { tracePixelBufferToPaths, type ImageTraceOptions, type PixelBuffer } from '../drawing/image-trace.ts';
import { computeNesting, type NestingOptions, type NestingPart } from '../production/nesting.ts';
import type { Rect } from '../shared/design-schema.ts';

type ComputeRequest =
  | { id: number; kind: 'nesting'; parts: NestingPart[]; opts: NestingOptions }
  | { id: number; kind: 'trace'; buf: PixelBuffer; targetRect: Rect; opts?: ImageTraceOptions }
  | { id: number; kind: 'bgRemove'; buf: PixelBuffer; opts?: BgRemoveOptions };

self.addEventListener('message', (event: MessageEvent<ComputeRequest>) => {
  const msg = event.data;
  try {
    if (msg.kind === 'nesting') {
      const result = computeNesting(msg.parts, msg.opts);
      self.postMessage({ id: msg.id, ok: true, result });
      return;
    }
    if (msg.kind === 'trace') {
      const result = tracePixelBufferToPaths(msg.buf, msg.targetRect, msg.opts);
      self.postMessage({ id: msg.id, ok: true, result });
      return;
    }
    if (msg.kind === 'bgRemove') {
      const result = removeBackgroundBuffer(msg.buf, msg.opts);
      self.postMessage({ id: msg.id, ok: true, result });
      return;
    }
    self.postMessage({ id: (msg as { id: number }).id, ok: false, error: '未知计算任务类型' });
  } catch (err) {
    self.postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});
