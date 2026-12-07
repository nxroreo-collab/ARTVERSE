/**
 * 协作与版本（五）的前端 API 客户端。
 *
 * 这份文件同时是「协作域」的 DTO 契约来源：服务端 server/modules/collab.ts
 * 以 `import type` 引用这里的类型，前后端字段只写一遍。
 * 注意：这里全部是运行时会被 vite 打包的前端代码，服务端只做类型引用（会被擦除）。
 */
import type { Design, DesignVersion } from './shared/api-types.ts';
import type { DesignDocument } from './shared/design-schema.ts';
import { ApiError } from './api.ts';

const BASE = '/api';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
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
    if (res.status === 401 && !path.startsWith('/shared/') && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('artverse:auth-required'));
    }
    throw new ApiError(res.status, err?.code ?? 'HTTP_ERROR', err?.message ?? `请求失败（${res.status}）`);
  }
  return (payload as { data: T }).data;
}

function qs(params: Record<string, string | number | undefined | null>): string {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

const seg = (v: string) => encodeURIComponent(v);
const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });
const patch = (body: unknown): RequestInit => ({ method: 'PATCH', body: JSON.stringify(body) });

/* ------------------------------------------------------------------ 枚举与文案 */

export const COMMENT_STATUSES = ['open', 'resolved'] as const;
export type CommentStatus = (typeof COMMENT_STATUSES)[number];
export const COMMENT_STATUS_LABELS: Record<CommentStatus, string> = {
  open: '未解决',
  resolved: '已解决',
};

export const COMMENT_ROLES = ['owner', 'designer', 'reviewer', 'client', 'guest'] as const;
export type CommentRole = (typeof COMMENT_ROLES)[number];
export const COMMENT_ROLE_LABELS: Record<CommentRole, string> = {
  owner: '负责人',
  designer: '设计师',
  reviewer: '审阅人',
  client: '客户',
  guest: '访客',
};

export const REVIEW_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];
export const REVIEW_STATUS_LABELS: Record<ReviewStatus, string> = {
  pending: '待审阅',
  approved: '已通过',
  rejected: '已驳回',
};

export const SHARE_PERMISSIONS = ['view', 'comment'] as const;
export type SharePermission = (typeof SHARE_PERMISSIONS)[number];
export const SHARE_PERMISSION_LABELS: Record<SharePermission, string> = {
  view: '查看',
  comment: '批注',
};

/* ------------------------------------------------------------------ DTO */

export interface CollabComment {
  id: string;
  designId: string;
  pageId: string | null;
  nodeId: string | null;
  x: number | null;
  y: number | null;
  author: string;
  role: CommentRole;
  content: string;
  status: CommentStatus;
  createdAt: string;
  updatedAt: string;
}

export interface CreateCommentInput {
  pageId?: string | null;
  nodeId?: string | null;
  x?: number | null;
  y?: number | null;
  content: string;
  author?: string;
  role?: CommentRole;
}

export interface UpdateCommentInput {
  content?: string;
  status?: CommentStatus;
}

export interface ActivityLogEntry {
  id: string;
  designId: string;
  action: string;
  detail: string;
  actor: string;
  createdAt: string;
}

export interface ReviewRecord {
  id: string;
  designId: string;
  versionId: string | null;
  versionNo: number;
  status: ReviewStatus;
  requester: string;
  reviewer: string;
  comment: string;
  createdAt: string;
  decidedAt: string | null;
}

export interface CreateReviewInput {
  versionId?: string | null;
  comment?: string;
  requester?: string;
}

export interface ReviewDecisionInput {
  decision: Exclude<ReviewStatus, 'pending'>;
  comment?: string;
  reviewer?: string;
}

export interface ShareLinkInfo {
  id: string;
  designId: string;
  permissions: SharePermission[];
  expiresAt: string | null;
  createdAt: string;
  revokedAt: string | null;
}

/** 创建响应是唯一一次拿到明文 token 的地方（服务端只存 sha256） */
export interface CreatedShareLink extends ShareLinkInfo {
  token: string;
  /** 服务端返回的相对地址，如 `/share/<token>` */
  url: string;
}

export interface CreateShareLinkInput {
  designId: string;
  permissions?: SharePermission[];
  /** 有效小时数；不传 = 长期有效 */
  expiresInHours?: number;
}

/** 免登录看稿页的数据：设计 + 批注 + 链接能力 */
export interface SharedView {
  design: Design;
  comments: CollabComment[];
  permissions: SharePermission[];
  expiresAt: string | null;
  linkId: string;
}

export interface CreateSharedCommentInput {
  pageId?: string | null;
  x?: number | null;
  y?: number | null;
  content: string;
  author?: string;
}

/** 版本详情：完整文档，供审阅与恢复使用 */
export interface VersionDetail extends DesignVersion {
  document: DesignDocument;
}

/* ------------------------------------------------------------------ 批注 */

export const listComments = (designId: string, status?: CommentStatus) =>
  request<CollabComment[]>(`/designs/${seg(designId)}/comments${qs({ status })}`);

export const createComment = (designId: string, input: CreateCommentInput) =>
  request<CollabComment>(`/designs/${seg(designId)}/comments`, post(input));

export const updateComment = (id: string, input: UpdateCommentInput) =>
  request<CollabComment>(`/comments/${seg(id)}`, patch(input));

export const deleteComment = (id: string) => request<void>(`/comments/${seg(id)}`, { method: 'DELETE' });

/* ------------------------------------------------------------------ 活动流 */

export const listActivity = (designId: string, limit = 100) =>
  request<ActivityLogEntry[]>(`/designs/${seg(designId)}/activity${qs({ limit })}`);

/* ------------------------------------------------------------------ 审阅 */

export const listReviews = (designId: string) => request<ReviewRecord[]>(`/designs/${seg(designId)}/reviews`);

export const createReview = (designId: string, input: CreateReviewInput) =>
  request<ReviewRecord>(`/designs/${seg(designId)}/reviews`, post(input));

export const decideReview = (reviewId: string, input: ReviewDecisionInput) =>
  request<ReviewRecord>(`/reviews/${seg(reviewId)}/decision`, post(input));

/* ------------------------------------------------------------------ 分享链接 */

export const createShareLink = (input: CreateShareLinkInput) => request<CreatedShareLink>('/share-links', post(input));

export const listShareLinks = (designId: string) => request<ShareLinkInfo[]>(`/share-links${qs({ designId })}`);

export const revokeShareLink = (id: string) => request<void>(`/share-links/${seg(id)}`, { method: 'DELETE' });

/* ------------------------------------------------------------------ 免登录分享视图 */

export const getSharedView = (token: string) => request<SharedView>(`/shared/${seg(token)}`);

export const createSharedComment = (token: string, input: CreateSharedCommentInput) =>
  request<CollabComment>(`/shared/${seg(token)}/comments`, post(input));

/* ------------------------------------------------------------------ 版本 */

export const getVersionDetail = (designId: string, versionId: string) =>
  request<VersionDetail>(`/designs/${seg(designId)}/versions/${seg(versionId)}`);

export const restoreVersion = (designId: string, versionId: string) =>
  request<DesignVersion>(`/designs/${seg(designId)}/versions/${seg(versionId)}/restore`, { method: 'POST' });

/** 交付包是二进制接口，不能走 JSON 包络；直接当下载地址用 */
export const packageDownloadUrl = (designId: string) => `${BASE}/designs/${seg(designId)}/package`;
