/**
 * 前后端共享的 API 数据契约。
 * 服务端与前端都从这里取类型，避免一份结构写两遍。
 */
import type { DesignDocument, Unit } from './design-schema.ts';

/* ------------------------------------------------------------------ 枚举 */

export const PROJECT_STATUSES = ['planning', 'in_progress', 'review', 'done', 'archived'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  planning: '规划中',
  in_progress: '进行中',
  review: '待审阅',
  done: '已完成',
  archived: '已归档',
};

export const TEMPLATE_CATEGORIES = ['海报', '宣传单', '易拉宝', '名片', '门头', '电商'] as const;

export const ASSET_CATEGORIES = ['背景', '装饰', '图标', '图片', '纹理'] as const;

/* ------------------------------------------------------------------ 实体 */

export interface Project {
  id: string;
  name: string;
  customer: string;
  status: ProjectStatus;
  description: string;
  color: string;
  createdAt: string;
  updatedAt: string;
  designCount?: number;
}

export interface DesignSummary {
  id: string;
  projectId: string | null;
  name: string;
  templateId: string | null;
  width: number;
  height: number;
  unit: Unit;
  thumbnail: string | null;
  nodeCount: number;
  versionNo: number;
  createdAt: string;
  updatedAt: string;
}

export interface Design extends DesignSummary {
  draftRevision: number;
  document: DesignDocument;
}

export interface DesignVersion {
  id: string;
  designId: string;
  versionNo: number;
  message: string;
  nodeCount: number;
  createdAt: string;
}

export interface Template {
  id: string;
  name: string;
  category: string;
  tags: string[];
  width: number;
  height: number;
  unit: Unit;
  thumbnail: string | null;
  /** true = 内置模板（只读）；false = 用户自建模板（可编辑删除） */
  builtIn: boolean;
  usageCount: number;
  /** 由哪个设计稿存成的模板 */
  sourceDesignId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TemplateDetail extends Template {
  document: DesignDocument;
}

export interface Asset {
  id: string;
  name: string;
  category: string;
  tags: string[];
  mimeType: string;
  size: number;
  url: string;
  createdAt: string;
  /** 收藏 */
  favorite: boolean;
  /** 最近一次被插入画布的时间；用于「最近使用」 */
  usedAt: string | null;
  /** 授权类型：自有 / 平台 / CC0 / 商用已购 / 仅内部 */
  license: string;
  /** 颜色签名（上传时前端计算）：{ c: [r,g,b, r,g,b, r,g,b], ar: 宽高比 }，用于以图搜图 */
  signature: string | null;
}

export const ASSET_LICENSES = ['自有', '平台', 'CC0', '商用已购', '仅内部'] as const;

export interface WorkbenchData {
  stats: {
    projects: number;
    designs: number;
    templates: number;
    assets: number;
  };
  recentProjects: Project[];
  /** 列表接口一并返回 document，前端用同一套 SVG 渲染器画缩略图，无需额外请求 */
  recentDesigns: Design[];
  featuredTemplates: TemplateDetail[];
  recentAssets: Asset[];
}

/* ------------------------------------------------------------------ 响应包络 */

export interface ApiMeta {
  total?: number;
  page?: number;
  pageSize?: number;
}

export interface ApiSuccess<T> {
  data: T;
  meta?: ApiMeta;
}

export type ApiErrorCode =
  | 'VALIDATION_FAILED'
  | 'UNAUTHORIZED'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'FORBIDDEN'
  | 'TOO_MANY_REQUESTS'
  | 'SCHEMA_INVALID'
  | 'UNSUPPORTED_FORMAT'
  | 'PAYLOAD_TOO_LARGE'
  | 'INTERNAL_ERROR';

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: unknown;
  };
}

/* ------------------------------------------------------------------ 请求体 */

export interface CreateProjectInput {
  name: string;
  customer?: string;
  description?: string;
  status?: ProjectStatus;
  color?: string;
}

export interface UpdateProjectInput extends Partial<CreateProjectInput> {}

export interface CreateDesignInput {
  name: string;
  projectId?: string | null;
  templateId?: string | null;
  width?: number;
  height?: number;
  unit?: Unit;
}

export interface UpdateDesignInput {
  name?: string;
  document?: DesignDocument;
  thumbnail?: string | null;
  saveVersion?: boolean;
}

export interface UseTemplateInput {
  projectId?: string | null;
  name?: string;
}

/** 创建自定义模板：既可来自已有设计稿，也可直接提交文档（编辑器「存为模板」） */
export interface SaveTemplateInput {
  name: string;
  category: string;
  tags?: string[];
  designId?: string;
  document?: DesignDocument;
}

export interface UpdateTemplateInput {
  name?: string;
  category?: string;
  tags?: string[];
}

export interface CreateAssetInput {
  name: string;
  category?: string;
  tags?: string[];
}
