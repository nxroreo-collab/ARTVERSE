/** 统一前端 HTTP 客户端：包络解析、401 鉴权派发与路径编码工具 */

export const API_BASE = '/api';

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export const seg = (value: string): string => encodeURIComponent(value);

export function qs(params: Record<string, string | number | undefined | null>): string {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

function isBinaryBody(body: BodyInit | null | undefined): boolean {
  if (!body) return false;
  return (
    body instanceof Blob ||
    body instanceof FormData ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body)
  );
}

function dispatchAuthRequiredIfNeeded(status: number, path: string): void {
  if (
    status === 401 &&
    !path.startsWith('/auth/login') &&
    !path.startsWith('/shared/') &&
    typeof window !== 'undefined'
  ) {
    window.dispatchEvent(new CustomEvent('artverse:auth-required'));
  }
}

async function parseErrorPayload(res: Response): Promise<{ code?: string; message?: string } | undefined> {
  const text = await res.text().catch(() => '');
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as { error?: { code?: string; message?: string } } | null;
    return parsed?.error;
  } catch {
    return undefined;
  }
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body && !isBinaryBody(init.body) ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });

  if (res.status === 204) return undefined as T;

  const text = await res.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!res.ok) {
    const err = (payload as { error?: { code?: string; message?: string } } | null)?.error;
    dispatchAuthRequiredIfNeeded(res.status, path);
    throw new ApiError(res.status, err?.code ?? 'HTTP_ERROR', err?.message ?? `请求失败（${res.status}）`);
  }

  if (!payload || typeof payload !== 'object' || !('data' in payload)) {
    throw new ApiError(res.status, 'INVALID_RESPONSE', '服务端响应格式无效');
  }

  return (payload as { data: T }).data;
}

/** 二进制下载等非 JSON 包络接口使用，统一附带凭证与 401 派发 */
export async function requestRaw(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'same-origin',
    ...init,
  });

  if (!res.ok) {
    const err = await parseErrorPayload(res);
    dispatchAuthRequiredIfNeeded(res.status, path);
    throw new ApiError(res.status, err?.code ?? 'HTTP_ERROR', err?.message ?? `请求失败（${res.status}）`);
  }

  return res;
}
