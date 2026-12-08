/** 前端 API 客户端：统一包络解析与错误提示 */
import type {
  Asset,
  CreateProjectInput,
  Design,
  DesignSummary,
  DesignVersion,
  Project,
  SaveTemplateInput,
  TemplateDetail,
  UpdateProjectInput,
  UpdateTemplateInput,
  UseTemplateInput,
  WorkbenchData,
} from './shared/api-types.ts';
import type { DesignDocument } from './shared/design-schema.ts';

const BASE = '/api';

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}),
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
    if (res.status === 401 && !path.startsWith('/auth/login') && typeof window !== 'undefined') {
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

const json = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });
const patch = (body: unknown): RequestInit => ({ method: 'PATCH', body: JSON.stringify(body) });

/* ------------------------------------------------------------------ 工作台 */

export const getWorkbench = () => request<WorkbenchData>('/workbench');

/* ------------------------------------------------------------------ 项目 */

export const listProjects = (params: { status?: string; q?: string } = {}) => request<Project[]>(`/projects${qs(params)}`);
export const getProject = (id: string) => request<Project>(`/projects/${id}`);
export const createProject = (input: CreateProjectInput) => request<Project>('/projects', json(input));
export const updateProject = (id: string, input: UpdateProjectInput) => request<Project>(`/projects/${id}`, patch(input));
export const deleteProject = (id: string) => request<void>(`/projects/${id}`, { method: 'DELETE' });
export const listProjectDesigns = (id: string) => request<Design[]>(`/projects/${id}/designs`);

/* ------------------------------------------------------------------ 模板 */

export const listTemplates = (params: { category?: string; q?: string; scope?: 'all' | 'custom' | 'builtin' } = {}) =>
  request<TemplateDetail[]>(`/templates${qs(params)}`);
export const listTemplateCategories = () => request<{ name: string; count: number }[]>('/templates/categories');
export const getTemplate = (id: string) => request<TemplateDetail>(`/templates/${id}`);
export const useTemplate = (id: string, input: UseTemplateInput) => request<Design>(`/templates/${id}/use`, json(input));
export const createTemplate = (input: SaveTemplateInput) => request<TemplateDetail>('/templates', json(input));
export const updateTemplate = (id: string, input: UpdateTemplateInput) => request<TemplateDetail>(`/templates/${id}`, patch(input));
export const deleteTemplate = (id: string) => request<void>(`/templates/${id}`, { method: 'DELETE' });

/* ------------------------------------------------------------------ 素材 */

export const listAssets = (params: { category?: string; q?: string; favorite?: boolean; recent?: boolean; license?: string } = {}) =>
  request<Asset[]>(`/assets${qs({ ...params, favorite: params.favorite ? '1' : undefined, recent: params.recent ? '1' : undefined })}`);
export const listAssetCategories = () => request<{ name: string; count: number }[]>('/assets/categories');

/** 计算颜色签名（3 段主色 + 宽高比），用于以图搜图 */
export async function computeAssetSignature(file: Blob): Promise<string | null> {
  try {
    const url = URL.createObjectURL(file);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    const size = 24;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;
    // 按色相粗分 3 桶，取每桶平均色
    const buckets: { r: number; g: number; b: number; n: number }[] = [
      { r: 0, g: 0, b: 0, n: 0 },
      { r: 0, g: 0, b: 0, n: 0 },
      { r: 0, g: 0, b: 0, n: 0 },
    ];
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      if (max - min < 24 && max > 235) continue; // 跳过纯白背景
      const bucket = r >= g && r >= b ? 0 : g >= b ? 1 : 2;
      const t = buckets[bucket];
      t.r += r;
      t.g += g;
      t.b += b;
      t.n += 1;
    }
    const colors: number[] = [];
    for (const t of buckets) {
      if (t.n === 0) {
        colors.push(0, 0, 0);
      } else {
        colors.push(Math.round(t.r / t.n), Math.round(t.g / t.n), Math.round(t.b / t.n));
      }
    }
    URL.revokeObjectURL(url);
    const ar = Math.round((img.naturalWidth / Math.max(1, img.naturalHeight)) * 100) / 100;
    return JSON.stringify({ c: colors, ar });
  } catch {
    return null;
  }
}

export async function uploadAsset(
  file: File,
  meta: { name?: string; category?: string; tags?: string[]; license?: string; signature?: string | null; addToLibrary?: boolean },
): Promise<Asset> {
  const params = qs({
    name: meta.name ?? file.name.replace(/\.[^.]+$/, ''),
    category: meta.category,
    tags: meta.tags?.length ? meta.tags.join(',') : undefined,
    license: meta.license,
    signature: meta.signature ?? undefined,
    library: meta.addToLibrary === false ? '0' : undefined,
  });
  return request<Asset>(`/assets/upload${params}`, {
    method: 'POST',
    body: file,
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
  });
}

export const updateAsset = (id: string, input: { name?: string; category?: string; tags?: string[]; license?: string }) =>
  request<Asset>(`/assets/${id}`, patch(input));
export const setAssetFavorite = (id: string, favorite: boolean) => request<Asset>(`/assets/${id}`, patch({ favorite }));
export const touchAsset = (id: string) => request<Asset>(`/assets/${id}/use`, { method: 'POST' });
export const findSimilarAssets = (assetId: string) => request<Asset[]>(`/assets/similar?assetId=${encodeURIComponent(assetId)}`);
export const deleteAsset = (id: string, opts?: { force?: boolean }) =>
  request<void>(`/assets/${id}${opts?.force ? '?force=1' : ''}`, { method: 'DELETE' });
export const clearAllAssets = (opts?: { force?: boolean }) =>
  request<{ deleted: number }>(`/assets${opts?.force ? '?force=1' : ''}`, { method: 'DELETE' });

/* ------------------------------------------------------------------ 设计 */

export const listDoorOrders = () => request<Pick<Design, 'id' | 'name'>[]>('/designs/door-orders');
export const listDesigns = (params: { project_id?: string; limit?: number; page?: number; includeDocument?: boolean } = {}) =>
  request<DesignSummary[]>(`/designs${qs({ ...params, includeDocument: params.includeDocument ? 1 : undefined })}`);
export const getDesign = (id: string) => request<Design>(`/designs/${id}`);
export const createDesign = (input: { name: string; kind?: 'door-order' | 'free' | 'poster' | 'boards'; projectId?: string | null; templateId?: string | null; width?: number; height?: number; unit?: 'mm' | 'cm' | 'm' | 'px' }) =>
  request<Design>('/designs', json(input));
export const saveDesign = (
  id: string,
  input: { name?: string; document?: DesignDocument; saveVersion?: boolean; message?: string; baseVersionNo?: number },
) => request<Design>(`/designs/${id}`, patch(input));
export const deleteDesign = (id: string) => request<void>(`/designs/${id}`, { method: 'DELETE' });
export const listDesignVersions = (id: string) => request<DesignVersion[]>(`/designs/${id}/versions`);
export const snapshotDesign = (id: string, message: string) => request<Design>(`/designs/${id}/versions`, json({ message }));

/* ------------------------------------------------------------------ 品牌中心 */

export interface BrandColorItem {
  name: string;
  hex: string;
  role: 'primary' | 'secondary' | 'accent' | 'bg' | 'ink';
}

export interface BrandKitDto {
  id: string;
  name: string;
  description: string;
  colors: BrandColorItem[];
  fonts: string[];
  logoAssetId: string | null;
  logoSrc: string | null;
  safeMargin: number;
  createdAt: string;
  updatedAt: string;
}

export const listBrands = () => request<BrandKitDto[]>('/brands');
export const createBrand = (input: {
  name: string;
  description?: string;
  colors: BrandColorItem[];
  fonts: string[];
  logoAssetId?: string | null;
  logoSrc?: string | null;
  safeMargin?: number;
}) => request<BrandKitDto>('/brands', json(input));
export const updateBrand = (id: string, input: Partial<BrandKitDto>) => request<BrandKitDto>(`/brands/${id}`, patch(input));
export const deleteBrand = (id: string) => request<{ deleted: boolean; id: string }>(`/brands/${id}`, { method: 'DELETE' });

/* ------------------------------------------------------------------ AI 副驾网关 */

export interface AiConfigDto {
  provider: 'offline' | 'openai' | 'gemini' | 'ollama';
  endpoint: string;
  model: string;
  hasApiKey: boolean;
  updatedAt: string;
}

export const getAiConfig = () => request<AiConfigDto>('/ai/config');
export const saveAiConfig = (input: {
  provider: AiConfigDto['provider'];
  endpoint?: string;
  model?: string;
  apiKey?: string;
}) => request<AiConfigDto>('/ai/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });

export const generateAiDesign = (input: {
  prompt: string;
  palette?: { primary?: string; secondary?: string; accent?: string; bg?: string; ink?: string; fontFamily?: string; name?: string };
}) => request<{ spec: Record<string, unknown>; document: DesignDocument; source: string; fallbackReason?: string }>('/ai/generate', json(input));

export const testAiConnection = (input?: {
  provider?: AiConfigDto['provider'];
  endpoint?: string;
  model?: string;
  apiKey?: string;
}) =>
  request<{ ok: boolean; provider: string; model: string; latencyMs: number; message?: string; error?: string }>(
    '/ai/test',
    json(input ?? {}),
  );

export const editAiDesign = (input: {
  document: DesignDocument;
  pageIndex: number;
  selectedIds: string[];
  instruction: string;
}) =>
  request<{ document: DesignDocument; summary: string; changes: number; source: string; fallbackReason?: string }>(
    '/ai/edit',
    json(input),
  );

export const replicateReferenceImage = (input: {
  imageDataUrl: string;
  prompt?: string;
  targetWidth?: number;
  targetHeight?: number;
  unit?: 'px' | 'mm';
  includeOverlay?: boolean;
  offlinePlan?: Record<string, unknown>;
}) =>
  request<{
    plan: Record<string, unknown>;
    document: DesignDocument;
    source: string;
    fallbackReason?: string;
    referenceAssetId?: string;
    referenceUrl?: string;
  }>('/ai/replicate', json(input));

/* ------------------------------------------------------------------ 像素绘图层存储 */

export const saveRasterLayer = (id: string, dataUrl: string) =>
  request<{ id: string; src: string; bytes: number }>(`/raster/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dataUrl }),
  });

/* ------------------------------------------------------------------ 开放平台 */

export interface ApiKeyDto {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  active: boolean;
  secret?: string;
}

export const listApiKeys = () => request<ApiKeyDto[]>('/openapi/keys');
export const createApiKey = (name: string, scopes: string[] = ['read', 'write']) =>
  request<ApiKeyDto>('/openapi/keys', json({ name, scopes }));
export const revokeApiKey = (id: string) => request<ApiKeyDto>(`/openapi/keys/${id}/revoke`, { method: 'POST' });

/* ------------------------------------------------------------------ CAD 桥接 */

export interface CadCapabilitiesDto {
  dxfNative: boolean;
  dwgConverterAvailable: boolean;
  converterPath?: string;
}

export const getCadCapabilities = () => request<CadCapabilitiesDto>('/cad/capabilities');

export async function convertDwgToDxf(file: File): Promise<{ dxf: string; dwgVersion: string; bytes: number }> {
  const buf = await file.arrayBuffer();
  const res = await fetch('/api/cad/convert-dwg', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: buf,
  });
  const payload = (await res.json()) as { data?: { dxf: string; dwgVersion: string; bytes: number }; error?: { code?: string; message?: string } };
  if (!res.ok || !payload.data) {
    throw new Error(payload.error?.message || `DWG 转换失败 (HTTP ${res.status})`);
  }
  return payload.data;
}

/* ------------------------------------------------------------------ 局域网与访问安全 */

export interface LanAddressDto {
  interfaceName: string;
  address: string;
  cidr: string | null;
  url: string;
  recommended: boolean;
  virtual: boolean;
}

export interface SystemNetworkDto {
  listenHost: string;
  port: number;
  mode: 'lan' | 'local';
  localUrl: string;
  lanAddresses: LanAddressDto[];
  recommendedLanUrl: string | null;
  shareBaseUrl: string;
  publicBaseUrl: string;
  trustProxy: string;
  corsOrigins: string[];
  pendingHost: string;
  pendingPort: number;
  needRestart: boolean;
  auth: {
    mode: 'off' | 'passcode';
    hasPasscode: boolean;
    activeSessions: number;
  };
  workspace: {
    root: string;
    dataDir: string;
    dbFile: string;
    uploadDir: string;
    rasterDir: string;
    tmpDir: string;
    backupDir: string;
    logDir: string;
    distBuilt: boolean;
    envFile: string;
    envLoaded: boolean;
  };
  client: {
    ip: string;
    protocol: string;
    secure: boolean;
    host: string;
  };
}

export interface AuthStatusDto {
  mode: 'off' | 'passcode';
  hasPasscode: boolean;
  authenticated: boolean;
  session: {
    id: string;
    label: string;
    ip: string;
    createdAt: string;
    expiresAt: string;
  } | null;
}

export interface AuthSessionDto {
  id: string;
  label: string;
  ip: string;
  userAgent: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  current: boolean;
}

export const getSystemNetwork = () => request<SystemNetworkDto>('/system/network');
export const updateSystemNetwork = (input: {
  accessMode?: 'lan' | 'local';
  port?: number;
  publicBaseUrl?: string;
  trustProxy?: string;
  corsOrigins?: string | string[];
}) =>
  request<{
    saved: boolean;
    envSaved: boolean;
    needRestart: boolean;
    publicBaseUrl: string;
    trustProxy: string;
    corsOrigins: string[];
    pendingHost: string;
    pendingPort: number;
  }>('/system/network', {
    method: 'PUT',
    body: JSON.stringify(input),
  });

export const updateAuthSettings = (input: {
  mode?: 'off' | 'passcode';
  passcode?: string;
  currentPasscode?: string;
  revokeOthers?: boolean;
}) =>
  request<{ mode: 'off' | 'passcode'; hasPasscode: boolean; activeSessions: number }>('/system/auth', {
    method: 'PUT',
    body: JSON.stringify(input),
  });

export const getAuthStatus = () => request<AuthStatusDto>('/auth/status');
export const loginWithPasscode = (passcode: string, label?: string) =>
  request<{ authenticated: boolean; mode: 'off' | 'passcode'; session: AuthStatusDto['session'] }>('/auth/login', json({ passcode, label }));
export const logoutSession = () => request<{ ok: boolean }>('/auth/logout', { method: 'POST' });
export const listAuthSessions = () => request<AuthSessionDto[]>('/auth/sessions');
export const revokeAllAuthSessions = (keepCurrent = true) =>
  request<{ revoked: number; keepCurrent: boolean }>('/auth/sessions/revoke-all', json({ keepCurrent }));

