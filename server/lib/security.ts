/**
 * 轻量安全网关中间件（零外部依赖）：
 * - 生产级安全响应头（兼容反向代理 HTTPS 时的 HSTS）
 * - 可配置 CORS 白名单（默认同源，为未来外网跨域预留）
 * - 内存滑动窗口限流（登录防爆破、访客批注防刷）
 */
import type { Request, RequestHandler } from 'express';
import { HttpError } from './http.ts';

/** 统一安全响应头 */
export const securityHeadersMiddleware: RequestHandler = (req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  // 仅在真正通过 HTTPS 访问（或受信任反代透传 X-Forwarded-Proto: https）时下发 HSTS
  if (req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  }
  next();
};

/** 动态白名单 CORS：未配置白名单时不开放跨域，配置后精确回显允许来源 */
export function createCorsMiddleware(getOrigins: () => string[]): RequestHandler {
  return (req, res, next) => {
    const origin = req.header('origin');
    if (!origin) {
      next();
      return;
    }
    const allowed = getOrigins();
    if (allowed.length === 0) {
      next();
      return;
    }
    const wildcard = allowed.includes('*');
    if (wildcard || allowed.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', wildcard ? '*' : origin);
      if (!wildcard) {
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Credentials', 'true');
      }
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-API-Key,X-Artverse-Session');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  };
}

export interface RateLimiterOptions {
  windowMs: number;
  max: number;
  message?: string;
  keyFn?: (req: Request) => string;
  maxBuckets?: number;
}

/** 轻量内存滑窗限流（单进程适用；不依赖 Redis） */
export function createRateLimiter(options: RateLimiterOptions): RequestHandler {
  const buckets = new Map<string, number[]>();
  const windowMs = Math.max(1000, options.windowMs);
  const max = Math.max(1, options.max);
  const maxBuckets = Math.max(100, options.maxBuckets ?? 10_000);
  const message = options.message ?? '请求过于频繁，请稍后再试';
  let lastPrune = Date.now();

  const pruneExpired = (cutoff: number) => {
    for (const [k, list] of buckets.entries()) {
      const fresh = list.filter((ts) => ts > cutoff);
      if (fresh.length === 0) buckets.delete(k);
      else buckets.set(k, fresh);
    }
  };

  return (req, res, next) => {
    const now = Date.now();
    const cutoff = now - windowMs;

    // 定期清理过期桶，避免长运行内存增长
    if (now - lastPrune > windowMs * 2 && buckets.size > 200) {
      lastPrune = now;
      pruneExpired(cutoff);
    }

    const key = options.keyFn ? options.keyFn(req) : (req.ip || req.socket.remoteAddress || 'unknown');
    if (!buckets.has(key) && buckets.size >= maxBuckets) {
      lastPrune = now;
      pruneExpired(cutoff);
      while (buckets.size >= maxBuckets) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey === undefined) break;
        buckets.delete(oldestKey);
      }
    }

    const hits = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (hits.length >= max) {
      const oldest = hits[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      next(new HttpError(429, 'TOO_MANY_REQUESTS', message, { retryAfterSec }));
      return;
    }
    hits.push(now);
    // 重新插入以维持插入序（最近活跃的在后）
    buckets.delete(key);
    buckets.set(key, hits);
    next();
  };
}
