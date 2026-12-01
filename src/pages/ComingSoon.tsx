import { Link } from 'react-router-dom';
import { Icon } from '../components/ui.tsx';

interface ModuleMeta {
  title: string;
  desc: string;
  planned: string[];
  dataReady: string;
}

const MODULES: Record<string, ModuleMeta> = {
  ai: {
    title: 'AI 设计',
    desc: '用一句自然语言生成可编辑的设计稿，而不是一张改不动的图片。',
    planned: [
      '自然语言 → 设计意图（DesignSpec）→ 布局编译器 → 可编辑 DesignDocument',
      '文案生成、模板推荐、素材检索（语义 + 颜色）',
      '自然语言修改：返回增量补丁，应用后可一键撤销',
      '批量设计与 Excel 字段映射',
    ],
    dataReady: 'designs / design_versions / 模板变量结构已就绪，AI 生成的稿件可以直接存入现有表结构。',
  },
  brand: {
    title: '品牌中心',
    desc: '把企业的 LOGO、标准色、标准字体与版式规范固化下来，让每一次创作不出圈。',
    planned: ['品牌资产库（LOGO / 图片 / 辅助图形）', '标准色与字体白名单', '版式规范与安全区模板', 'AI 生成时强制引用品牌规范'],
    dataReady: 'DesignDocument 的 styles.colors 与 metadata 已预留品牌绑定字段，后续接入无需改文档结构。',
  },
  batch: {
    title: '批量设计',
    desc: '一份模板 + 一份 Excel，一次生成上百张门店物料。',
    planned: ['Excel / CSV 数据导入与字段解析', '模板变量映射与必填校验', '行级失败隔离与失败重跑', '批量导出 ZIP 与逐项结果'],
    dataReady: '模板变量以 {{key}} 占位符表达的结构设计已确定，批量渲染只需按行重编译模板。',
  },
  openapi: {
    title: '开放平台',
    desc: '让 ERP、CRM、门店管理系统直接调用设计能力。',
    planned: ['/api/v1 全模块开放、API Key 与应用权限', '分级限流、幂等键、调用日志', 'Webhook 事件回调（签名 + 指数退避重试）', 'TypeScript / Java SDK'],
    dataReady: '当前本地服务的接口已按 RESTful + 统一包络（{ data, meta } / { error }）实现，开放平台只需加鉴权层。',
  },
  admin: {
    title: '系统设置',
    desc: '数据备份、导入导出与运行状态。',
    planned: ['数据库备份与恢复', '设计文件导入导出（JSON）', '账号与多租户（首版为单人本地模式）', '运行日志与健康检查'],
    dataReady: '本地数据文件位于 data/artverse.db 与 data/uploads/，可直接拷贝备份。',
  },
};

export function ComingSoon({ module }: { module: keyof typeof MODULES | string }) {
  const meta = MODULES[module] ?? MODULES.ai;
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{meta.title}</h1>
          <p className="page-desc">{meta.desc}</p>
        </div>
      </div>

      <div className="card card-pad soon-card" style={{ maxWidth: 760 }}>
        <span className="soon-tag">此版本仅保留入口与数据结构</span>
        <div style={{ fontSize: 13.5, fontWeight: 600, marginTop: 4 }}>后续版本计划实现</div>
        <ul className="soon-list">
          {meta.planned.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <div style={{ borderTop: '1px solid var(--line)', paddingTop: 12, marginTop: 4, width: '100%' }}>
          <div className="hint" style={{ display: 'flex', gap: 7, alignItems: 'flex-start' }}>
            <Icon name="check" size={13} />
            <span>{meta.dataReady}</span>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
          <Link className="btn btn-sm" to="/projects">
            去项目管理
          </Link>
          <Link className="btn btn-sm" to="/templates">
            去模板库
          </Link>
        </div>
      </div>
    </div>
  );
}

export function NotFound() {
  return (
    <div className="page">
      <div className="card">
        <div className="empty">
          <div className="empty-icon">
            <Icon name="x" size={22} />
          </div>
          <div className="empty-title">页面不存在</div>
          <div className="empty-desc">地址可能已失效，或者这个模块还没接入。</div>
          <Link className="btn btn-primary btn-sm" to="/">
            回到工作台
          </Link>
        </div>
      </div>
    </div>
  );
}
