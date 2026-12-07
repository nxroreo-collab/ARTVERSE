import { Modal } from '../components/ui.tsx';
import type { DesignVersion } from '../shared/api-types.ts';
import type { DesignDocument } from '../shared/design-schema.ts';

export interface PendingDesignImport {
  fileName: string;
  name?: string;
  document: DesignDocument;
}

export interface EditorVersionModalsProps {
  pendingDesignImport: PendingDesignImport | null;
  onClosePendingImport: () => void;
  onReplacePendingImport: (imported: PendingDesignImport) => void;
  onAppendPendingImport: (imported: PendingDesignImport) => void;
  shareUrl: string | null;
  onCloseShareUrl: () => void;
  versionsOpen: boolean;
  versions: DesignVersion[];
  onCloseVersions: () => void;
  onCompareVersion: (versionId: string) => void;
  onRestoreVersion: (versionId: string) => void;
  compare: { versionId: string; diff: string[] } | null;
  onCloseCompare: () => void;
}

/** 编辑器协作与版本弹窗集合（.artverse 源文件导入确认、分享链接、历史版本与版本对比） */
export function EditorVersionModals({
  pendingDesignImport,
  onClosePendingImport,
  onReplacePendingImport,
  onAppendPendingImport,
  shareUrl,
  onCloseShareUrl,
  versionsOpen,
  versions,
  onCloseVersions,
  onCompareVersion,
  onRestoreVersion,
  compare,
  onCloseCompare,
}: EditorVersionModalsProps) {
  return (
    <>
      {pendingDesignImport && (
        <Modal
          title="导入设计源文件"
          onClose={onClosePendingImport}
          footer={
            <>
              <button type="button" className="btn" onClick={onClosePendingImport}>
                取消
              </button>
              <button type="button" className="btn" onClick={() => onReplacePendingImport(pendingDesignImport)}>
                替换当前文档
              </button>
              <button type="button" className="btn btn-primary" onClick={() => onAppendPendingImport(pendingDesignImport)}>
                追加为新画板（推荐）
              </button>
            </>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div>
              已解析设计源文件 <strong>{pendingDesignImport.fileName}</strong>
              {pendingDesignImport.name ? `（${pendingDesignImport.name}）` : ''}，包含{' '}
              <strong>{pendingDesignImport.document.pages.length}</strong> 个画板。
            </div>
            <div className="hint" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
              推荐选择「追加为新画板」以保留现有内容；两种方式均进入撤销栈，随时可按 Ctrl+Z 回退。
            </div>
          </div>
        </Modal>
      )}

      {shareUrl && (
        <Modal title="分享链接" onClose={onCloseShareUrl}>
          <div className="hint" style={{ marginBottom: 8 }}>
            拿到链接的人无需登录即可查看并留批注，7 天后失效。
          </div>
          <input className="input" readOnly value={shareUrl} onFocus={(e) => e.currentTarget.select()} />
        </Modal>
      )}

      {versionsOpen && (
        <Modal title={`历史版本 · ${versions.length} 个`} wide onClose={onCloseVersions}>
          {versions.length === 0 ? (
            <div className="hint">还没有版本。点「保存」会生成第一个版本。</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {versions.map((v) => (
                <div
                  key={v.id}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 8 }}
                >
                  <span className="badge badge-in_progress">v{v.versionNo}</span>
                  <span style={{ fontSize: 12.5 }}>{v.message || '保存'}</span>
                  <span className="hint" style={{ marginLeft: 'auto', fontSize: 11.5 }}>
                    {v.nodeCount} 元素 · {new Date(v.createdAt).toLocaleString('zh-CN')}
                  </span>
                  <button className="btn btn-sm" onClick={() => onCompareVersion(v.id)}>
                    对比
                  </button>
                  <button className="btn btn-sm" onClick={() => onRestoreVersion(v.id)}>
                    回滚
                  </button>
                </div>
              ))}
            </div>
          )}
        </Modal>
      )}

      {compare && (
        <Modal title="版本对比" onClose={onCloseCompare}>
          {compare.diff.length === 0 ? (
            <div className="hint">与这个版本没有差异。</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 380, overflowY: 'auto' }}>
              {compare.diff.map((d, i) => (
                <div
                  key={i}
                  className="hint"
                  style={{
                    fontSize: 12.5,
                    color: d.startsWith('新增') ? 'var(--ok)' : d.startsWith('删除') ? 'var(--danger)' : 'var(--ink-2)',
                  }}
                >
                  {d}
                </div>
              ))}
              <div className="hint" style={{ marginTop: 6 }}>
                对比基于顶层对象集合；子元素变更会合并显示为上层的「修改」。
              </div>
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
