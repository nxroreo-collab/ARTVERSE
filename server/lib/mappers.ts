/** 数据库行 → API DTO 的映射，集中放一处避免各路由自己拼装 */
import type { Asset, Design, DesignSummary, Project, ProjectStatus, Template, TemplateDetail, DesignVersion } from '../../src/shared/api-types.ts';
import { PROJECT_STATUSES } from '../../src/shared/api-types.ts';
import type { DesignDocument, Unit } from '../../src/shared/design-schema.ts';
import { createEmptyDocument, ensureDocumentDefaults } from '../../src/shared/design-schema.ts';
import type { AssetRow, DesignRow, ProjectRow, TemplateRow, VersionRow } from '../db.ts';
import { parseTags } from '../db.ts';

function safeParseDocument(raw: string, fallback: { width: number; height: number; unit: string; title: string }): DesignDocument {
  try {
    return ensureDocumentDefaults(JSON.parse(raw) as DesignDocument);
  } catch {
    return createEmptyDocument({
      width: fallback.width > 0 ? fallback.width : 210,
      height: fallback.height > 0 ? fallback.height : 297,
      unit: asUnit(fallback.unit),
      title: fallback.title || '损坏文档兜底',
    });
  }
}

function asStatus(s: string): ProjectStatus {
  return (PROJECT_STATUSES as readonly string[]).includes(s) ? (s as ProjectStatus) : 'planning';
}

function asUnit(u: string): Unit {
  if (u === 'px' || u === 'mm' || u === 'cm' || u === 'm') return u;
  return 'mm';
}

export function assetUrl(filename: string): string {
  return `/uploads/${encodeURIComponent(filename)}`;
}

export function toProject(r: ProjectRow): Project {
  return {
    id: r.id,
    name: r.name,
    customer: r.customer,
    status: asStatus(r.status),
    description: r.description,
    color: r.color,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    designCount: r.design_count === undefined ? undefined : Number(r.design_count),
  };
}

export function toDesignSummary(r: DesignRow): DesignSummary {
  return {
    id: r.id,
    projectId: r.project_id,
    name: r.name,
    templateId: r.template_id,
    width: r.width,
    height: r.height,
    unit: asUnit(r.unit),
    thumbnail: r.thumbnail,
    nodeCount: r.node_count,
    versionNo: r.version_no,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function toDesign(r: DesignRow): Design {
  return { ...toDesignSummary(r), draftRevision: r.draft_revision, document: safeParseDocument(r.document, { width: r.width, height: r.height, unit: r.unit, title: r.name }) };
}

export function toVersion(r: VersionRow): DesignVersion {
  return {
    id: r.id,
    designId: r.design_id,
    versionNo: r.version_no,
    message: r.message,
    nodeCount: r.node_count,
    createdAt: r.created_at,
  };
}

export function toTemplate(r: TemplateRow): Template {
  return {
    id: r.id,
    name: r.name,
    category: r.category,
    tags: parseTags(r.tags),
    width: r.width,
    height: r.height,
    unit: asUnit(r.unit),
    thumbnail: r.thumbnail,
    builtIn: Number(r.built_in) === 1,
    usageCount: Number(r.usage_count),
    sourceDesignId: r.source_design_id ?? null,
    createdAt: r.created_at,
    // 迁移前的老行 / seed 走默认值写入的行，updated_at 可能为空，用创建时间兜底
    updatedAt: r.updated_at || r.created_at,
  };
}

export function toTemplateDetail(r: TemplateRow): TemplateDetail {
  return { ...toTemplate(r), document: safeParseDocument(r.document, { width: r.width, height: r.height, unit: r.unit, title: r.name }) };
}

export function toAsset(r: AssetRow): Asset {
  return {
    id: r.id,
    name: r.name,
    category: r.category,
    tags: parseTags(r.tags),
    mimeType: r.mime_type,
    size: Number(r.size),
    url: assetUrl(r.filename),
    createdAt: r.created_at,
    favorite: Number(r.favorite) === 1,
    usedAt: r.used_at || null,
    // 迁移前的老行由列默认值兜底成 '自有'
    license: r.license || '自有',
    signature: r.signature || null,
  };
}
