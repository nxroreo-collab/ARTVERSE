/** HTTP 统一约定：响应包络、错误码、参数解析（对应 docs/05-API契约.md） */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ApiErrorCode } from '../../src/shared/api-types.ts';

export class HttpError extends Error {
  status: number;
  code: ApiErrorCode;
  details?: unknown;
  constructor(status: number, code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const notFound = (what = '资源') => new HttpError(404, 'NOT_FOUND', `${what}不存在`);
export const badRequest = (message: string, details?: unknown) => new HttpError(400, 'VALIDATION_FAILED', message, details);

export function ok<T>(res: Response, data: T, meta?: Record<string, unknown>): void {
  res.json(meta ? { data, meta } : { data });
}

/** 包装处理函数，把抛出的 HttpError 转成统一错误体 */
export function handler(fn: (req: Request<Record<string, string>>, res: Response) => Promise<void> | void): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req as Request<Record<string, string>>, res)).catch(next);
  };
}

export function errorMiddleware(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    return;
  }
  if (err instanceof Error && 'type' in err && (err as { type?: string }).type === 'entity.too.large') {
    res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: '上传内容超出大小限制' } });
    return;
  }
  if (err instanceof SyntaxError && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'VALIDATION_FAILED', message: '请求体 JSON 格式不合法' } });
    return;
  }
  console.error('[api] 未处理异常:', err);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: '服务器内部错误，请查看服务端日志' } });
}

/* ------------------------------------------------------------------ 参数解析 */

export function qString(v: unknown): string | undefined {
  if (typeof v === 'string' && v.trim() !== '') return v.trim();
  return undefined;
}

export function qInt(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/** 从查询串里取分类过滤，忽略 all/空 */
export function qCategory(v: unknown): string | undefined {
  const s = qString(v);
  return !s || s === '全部' || s === 'all' ? undefined : s;
}

export function asRecord(body: unknown): Record<string, unknown> {
  if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  return {};
}

export function requireString(body: Record<string, unknown>, key: string, max = 200): string {
  const v = body[key];
  if (typeof v !== 'string' || v.trim() === '') throw badRequest(`字段 ${key} 不能为空`);
  const s = v.trim();
  if (s.length > max) throw badRequest(`字段 ${key} 长度不能超过 ${max}`);
  return s;
}

export function optionalString(body: Record<string, unknown>, key: string, max = 500): string | undefined {
  const v = body[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw badRequest(`字段 ${key} 必须是字符串`);
  const s = v.trim();
  if (s.length > max) throw badRequest(`字段 ${key} 长度不能超过 ${max}`);
  return s;
}

export function optionalTags(body: Record<string, unknown>): string[] | undefined {
  const v = body.tags;
  if (v === undefined || v === null) return undefined;
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,，\s]+/) : null;
  if (!list) throw badRequest('字段 tags 必须是字符串数组');
  return [...new Set(list.map((x) => String(x).trim()).filter(Boolean))].slice(0, 24);
}
