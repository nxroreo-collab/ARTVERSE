import { Link } from 'react-router-dom';
import type { Asset, Design, Project, TemplateDetail } from '../shared/api-types.ts';
import { PROJECT_STATUS_LABELS } from '../shared/api-types.ts';
import { DocumentPreview } from './SvgRenderer.tsx';
import { Badge, formatBytes, formatDate, Icon } from './ui.tsx';

export function DesignTile({ design, onOpen, onDelete }: { design: Design; onOpen: (d: Design) => void; onDelete?: (d: Design) => void }) {
  return (
    <div className="tile">
      <div className="tile-cover" style={{ padding: 0, background: '#eef0f3', cursor: 'pointer' }} onClick={() => onOpen(design)}>
        <div className="thumb thumb-paper thumb-4x3" style={{ borderRadius: 0 }}>
          <DocumentPreview doc={design.document} />
        </div>
      </div>
      <div className="tile-body" style={{ cursor: 'pointer' }} onClick={() => onOpen(design)}>
        <div className="tile-title">{design.name}</div>
        <div className="tile-meta">
          <span>
            {design.width}×{design.height} {design.unit}
          </span>
          <span>·</span>
          <span>{design.nodeCount} 元素</span>
          <span>·</span>
          <span>{formatDate(design.updatedAt)}</span>
        </div>
      </div>
      <div className="tile-actions">
        <button className="btn btn-sm btn-primary" style={{ flex: 1 }} onClick={() => onOpen(design)}>
          打开编辑
        </button>
        {onDelete && (
          <button className="btn btn-sm btn-danger" title="删除设计" onClick={() => onDelete(design)}>
            <Icon name="trash" size={13} />
          </button>
        )}
      </div>
    </div>
  );
}

export function TemplateTile({ template, onUse, onPreview }: { template: TemplateDetail; onUse: (t: TemplateDetail) => void; onPreview?: (t: TemplateDetail) => void }) {
  return (
    <div className="tile">
      <div className="tile-cover" style={{ padding: 0 }}>
        <div className="thumb thumb-paper" style={{ borderRadius: 0, aspectRatio: '4 / 3' }} onClick={() => onPreview?.(template)}>
          <DocumentPreview doc={template.document} />
        </div>
      </div>
      <div className="tile-body">
        <div className="tile-title">{template.name}</div>
        <div className="tile-meta">
          <span className="chip" style={{ height: 20, fontSize: 11 }}>{template.category}</span>
          <span>
            {template.width}×{template.height} {template.unit}
          </span>
          <span>·</span>
          <span>用过 {template.usageCount} 次</span>
        </div>
      </div>
      <div className="tile-actions">
        <button className="btn btn-sm btn-primary" style={{ flex: 1 }} onClick={() => onUse(template)}>
          使用模板
        </button>
        <button className="btn btn-sm" onClick={() => onPreview?.(template)}>
          预览
        </button>
      </div>
    </div>
  );
}

export function ProjectCard({ project }: { project: Project }) {
  return (
    <Link to={`/projects/${project.id}`} className="card" style={{ display: 'block', padding: 16, position: 'relative', overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span style={{ width: 6, height: 34, borderRadius: 3, background: project.color, flex: 'none' }} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 14.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{project.name}</div>
          <div className="hint" style={{ marginTop: 3 }}>
            {project.customer || '内部项目'} · {project.designCount ?? 0} 个设计
          </div>
        </div>
        <Badge status={project.status} label={PROJECT_STATUS_LABELS[project.status]} />
      </div>
      {project.description && (
        <div className="hint" style={{ marginTop: 10, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', lineHeight: 1.6 }}>
          {project.description}
        </div>
      )}
      <div className="hint" style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 5 }}>
        <Icon name="clock" size={12} /> 更新于 {formatDate(project.updatedAt)}
      </div>
    </Link>
  );
}

export function AssetTile({ asset, onClick, action }: { asset: Asset; onClick?: () => void; action?: React.ReactNode }) {
  return (
    <div className="tile">
      <div className="thumb" style={{ aspectRatio: '1 / 1', background: '#f9fafb', cursor: onClick ? 'pointer' : 'default' }} onClick={onClick}>
        <img src={asset.url} alt={asset.name} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
      </div>
      <div className="tile-body">
        <div className="tile-title" title={asset.name}>{asset.name}</div>
        <div className="tile-meta">
          <span className="chip" style={{ height: 20, fontSize: 11 }}>{asset.category}</span>
          <span>{formatBytes(asset.size)}</span>        </div>
      </div>
      {action && <div className="tile-actions">{action}</div>}
    </div>
  );
}
