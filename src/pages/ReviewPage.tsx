/**
 * 审阅与批注页：/review/:designId
 *
 * 左：设计预览（点击画面可定位留批注，批注点高亮）
 * 右：批注 / 审阅记录 / 变更历史 三个页签
 * 顶部：生成分享链接、打包下载、打开编辑器
 */
import { useEffect, useMemo, useState } from 'react';
import type { MouseEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Design, DesignVersion } from '../shared/api-types.ts';
import type { DesignDocument } from '../shared/design-schema.ts';
import { contentBounds } from '../shared/design-schema.ts';
import { getDesign, getSystemNetwork, listDesignVersions } from '../api.ts';
import { copyText } from '../lib/clipboard.ts';
import { DocumentPreview } from '../components/SvgRenderer.tsx';
import { CustomSelect, EmptyState, Field, Icon, Loading, Modal, Seg, formatDate, useAsync, useDialog, useToast } from '../components/ui.tsx';
import type {
  ActivityLogEntry,
  CollabComment,
  CommentStatus,
  CreatedShareLink,
  ReviewRecord,
  ReviewStatus,
  ShareLinkInfo,
  SharePermission,
} from '../api-collab.ts';
import {
  COMMENT_ROLE_LABELS,
  REVIEW_STATUS_LABELS,
  createComment,
  createReview,
  createShareLink,
  decideReview,
  deleteComment,
  listActivity,
  listComments,
  listReviews,
  listShareLinks,
  packageDownloadUrl,
  restoreVersion,
  revokeShareLink,
  updateComment,
} from '../api-collab.ts';

/* ------------------------------------------------------------------ 预览几何 */

interface Point {
  x: number;
  y: number;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 与 DocumentPreview 的 viewBox 口径一致：画板 ∪ 内容，四周留 2% 边距 */
function previewBox(doc: DesignDocument): Box {
  const bounds = contentBounds(doc);
  const pad = Math.max(1, Math.max(bounds.width, bounds.height) * 0.02);
  return {
    x: bounds.x - pad,
    y: bounds.y - pad,
    width: Math.max(1, bounds.width + pad * 2),
    height: Math.max(1, bounds.height + pad * 2),
  };
}

function percentOf(value: number, start: number, size: number): number {
  return ((value - start) / size) * 100;
}

/* ------------------------------------------------------------------ 文案 */

type CommentFilter = 'all' | CommentStatus;

const REVIEW_COLORS: Record<ReviewStatus, { bg: string; fg: string }> = {
  pending: { bg: 'var(--warn-weak)', fg: 'var(--warn)' },
  approved: { bg: 'var(--ok-weak)', fg: 'var(--ok)' },
  rejected: { bg: 'var(--danger-weak)', fg: 'var(--danger)' },
};

const ACTION_LABELS: Record<string, string> = {
  'comment.created': '新增批注',
  'comment.updated': '修改批注',
  'comment.resolved': '批注已解决',
  'comment.reopened': '批注重新打开',
  'comment.deleted': '删除批注',
  'review.requested': '发起审阅',
  'review.approved': '审阅通过',
  'review.rejected': '审阅驳回',
  'share.created': '生成分享链接',
  'share.revoked': '撤销分享链接',
  'version.restored': '恢复版本',
  'package.export': '导出交付包',
  'design.saved': '保存设计',
  'design.created': '创建设计',
};

function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

function elapsed(iso: string | null): string {
  return iso ? formatDate(iso) : '—';
}

/* ------------------------------------------------------------------ 主页面 */

export function ReviewPage() {
  const { designId } = useParams<{ designId: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const dialog = useDialog();

  const [tab, setTab] = useState<'comments' | 'reviews' | 'history'>('comments');
  const [commentFilter, setCommentFilter] = useState<CommentFilter>('all');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [commentDialog, setCommentDialog] = useState<{ position: Point | null } | null>(null);
  const [reviewDialogOpen, setReviewDialogOpen] = useState(false);
  const [decisionReview, setDecisionReview] = useState<ReviewRecord | null>(null);
  const [shareOpen, setShareOpen] = useState(false);

  const { data, loading, error, reload } = useAsync(async () => {
    if (!designId) throw new Error('缺少设计 ID');
    const [design, comments, reviews, activity, versions] = await Promise.all([
      getDesign(designId),
      listComments(designId),
      listReviews(designId),
      listActivity(designId),
      listDesignVersions(designId),
    ]);
    return { design, comments, reviews, activity, versions };
  }, [designId]);

  const design = data?.design ?? null;
  const comments = data?.comments ?? [];
  const reviews = data?.reviews ?? [];
  const activity = data?.activity ?? [];
  const versions = data?.versions ?? [];

  const box = useMemo(() => (design ? previewBox(design.document) : null), [design]);

  const visibleComments = useMemo(
    () => (commentFilter === 'all' ? comments : comments.filter((c) => c.status === commentFilter)),
    [comments, commentFilter],
  );
  const anchoredComments = useMemo(
    () => comments.filter((c): c is CollabComment & { x: number; y: number } => c.x !== null && c.y !== null),
    [comments],
  );
  const activeAnchored = anchoredComments.find((c) => c.id === activeId) ?? null;
  const pendingReviews = reviews.filter((r) => r.status === 'pending').length;

  if (loading && !data) {
    return (
      <div className="page">
        <Loading text="正在加载设计稿与协作数据…" />
      </div>
    );
  }

  if (!design || !box) {
    return (
      <div className="page">
        <EmptyState
          icon="x"
          title="设计不存在或已删除"
          desc={error ?? '检查一下链接是否完整，或者回到项目列表重新进入。'}
          action={
            <Link className="btn btn-sm btn-primary" to="/projects">
              返回项目列表
            </Link>
          }
        />
      </div>
    );
  }

  function openCommentAt(event: MouseEvent<HTMLDivElement>) {
    if (!box) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const nx = (event.clientX - rect.left) / rect.width;
    const ny = (event.clientY - rect.top) / rect.height;
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
    setCommentDialog({ position: { x: box.x + nx * box.width, y: box.y + ny * box.height } });
  }

  async function toggleComment(c: CollabComment) {
    const next: CommentStatus = c.status === 'open' ? 'resolved' : 'open';
    try {
      await updateComment(c.id, { status: next });
      toast(next === 'resolved' ? '已标记为已解决' : '已重新打开', 'ok');
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : '操作失败', 'error');
    }
  }

  async function removeComment(c: CollabComment) {
    if (!(await dialog.confirm({ title: '删除批注', message: '删除这条批注？删除后不可恢复。', confirmText: '确认删除', danger: true }))) return;
    try {
      await deleteComment(c.id);
      toast('批注已删除', 'ok');
      if (activeId === c.id) setActiveId(null);
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : '删除失败', 'error');
    }
  }

  async function handleRestore(version: DesignVersion) {
    if (!designId) return;
    if (!(await dialog.confirm({ title: '恢复历史版本', message: `恢复到 v${version.versionNo}？当前内容不会丢，会作为新版本保留。`, confirmText: '确认恢复' }))) return;
    try {
      const created = await restoreVersion(designId, version.id);
      toast(`已恢复到 v${version.versionNo}，新版本 v${created.versionNo}`, 'ok');
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : '恢复失败', 'error');
    }
  }

  function backToProject() {
    if (design?.projectId) navigate(`/projects/${design.projectId}`);
    else navigate('/projects');
  }

  return (
    <div className="page">
      <div className="page-head">
        <button className="btn btn-ghost btn-icon" title="返回" onClick={backToProject}>
          <Icon name="arrow-left" />
        </button>
        <div style={{ minWidth: 0 }}>
          <h1 className="page-title" style={{ fontSize: 19 }}>
            {design.name}
          </h1>
          <p className="page-desc">
            v{design.versionNo} · {design.width}×{design.height} {design.unit} · {design.nodeCount} 个元素 · 更新于 {formatDate(design.updatedAt)}
          </p>
        </div>
        <div className="page-head-actions">
          <button className="btn" onClick={() => navigate(`/editor/${design.id}`)}>
            <Icon name="pencil" size={14} /> 打开编辑器
          </button>
          <a className="btn" href={packageDownloadUrl(design.id)} download={`${design.name}-package.zip`}>
            <Icon name="download" size={14} /> 打包下载
          </a>
          <button className="btn btn-primary" onClick={() => setShareOpen(true)}>
            <Icon name="external" size={14} /> 生成分享链接
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        {/* 左：预览 */}
        <div className="card" style={{ flex: '1 1 560px', minWidth: 0, padding: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
            <span className="card-title">设计预览</span>
            <span className="hint" style={{ marginLeft: 'auto' }}>
              点击画面任意位置可定位留批注
            </span>
          </div>
          <div
            className="thumb thumb-paper"
            style={{ position: 'relative', aspectRatio: `${box.width} / ${box.height}`, cursor: 'crosshair', borderRadius: 10 }}
            onClick={openCommentAt}
            title="点击留批注"
          >
            <DocumentPreview doc={design.document} />

            {anchoredComments.map((c, index) => {
              const active = c.id === activeId;
              return (
                <button
                  key={c.id}
                  title={`${c.author}：${c.content}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveId(c.id);
                    setTab('comments');
                  }}
                  style={{
                    position: 'absolute',
                    left: `${percentOf(c.x, box.x, box.width)}%`,
                    top: `${percentOf(c.y, box.y, box.height)}%`,
                    transform: 'translate(-50%, -50%)',
                    width: active ? 28 : 22,
                    height: active ? 28 : 22,
                    borderRadius: '50%',
                    border: '2px solid #fff',
                    background: c.status === 'resolved' ? '#98a2b3' : '#2563eb',
                    color: '#fff',
                    fontSize: 11,
                    fontWeight: 600,
                    lineHeight: 1,
                    padding: 0,
                    display: 'grid',
                    placeItems: 'center',
                    cursor: 'pointer',
                    boxShadow: '0 1px 6px rgba(16, 24, 40, 0.35)',
                    zIndex: 2,
                  }}
                >
                  {index + 1}
                </button>
              );
            })}

            {activeAnchored && (
              <span
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: `${percentOf(activeAnchored.x, box.x, box.width)}%`,
                  top: `${percentOf(activeAnchored.y, box.y, box.height)}%`,
                  width: 46,
                  height: 46,
                  border: '2px solid #2563eb',
                  borderRadius: '50%',
                  transform: 'translate(-50%, -50%)',
                  boxShadow: '0 0 0 4px rgba(37, 99, 235, 0.16)',
                  pointerEvents: 'none',
                  zIndex: 1,
                }}
              />
            )}
          </div>

          <div className="hint" style={{ marginTop: 10, display: 'flex', gap: 14, flexWrap: 'wrap' }}>
            <span>
              <Icon name="cursor" size={12} /> 批注 {comments.length} 条，未解决 {comments.filter((c) => c.status === 'open').length} 条
            </span>
            <span>
              <Icon name="check" size={12} /> 审阅 {reviews.length} 次，待处理 {pendingReviews} 次
            </span>
          </div>
        </div>

        {/* 右：三个页签 */}
        <div className="card" style={{ flex: '1 1 420px', minWidth: 0, padding: 16 }}>
          <div style={{ marginBottom: 12 }}>
            <Seg<'comments' | 'reviews' | 'history'>
              value={tab}
              options={[
                { value: 'comments', label: `批注 ${comments.length}` },
                { value: 'reviews', label: `审阅记录 ${reviews.length}` },
                { value: 'history', label: '变更历史' },
              ]}
              onChange={setTab}
            />
          </div>

          <div style={{ maxHeight: 640, overflowY: 'auto', paddingRight: 2 }}>
            {tab === 'comments' && (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                  <Seg<CommentFilter>
                    value={commentFilter}
                    options={[
                      { value: 'all', label: '全部' },
                      { value: 'open', label: '未解决' },
                      { value: 'resolved', label: '已解决' },
                    ]}
                    onChange={setCommentFilter}
                  />
                  <button className="btn btn-sm btn-primary" style={{ marginLeft: 'auto' }} onClick={() => setCommentDialog({ position: null })}>
                    <Icon name="plus" size={13} /> 新建批注
                  </button>
                </div>

                {visibleComments.length === 0 ? (
                  <EmptyState
                    icon="file"
                    title={comments.length === 0 ? '还没有批注' : '这个筛选下没有批注'}
                    desc={comments.length === 0 ? '点击左侧画面定位留批注，或者直接点「新建批注」写整稿意见。' : undefined}
                  />
                ) : (
                  visibleComments.map((c) => (
                    <div
                      key={c.id}
                      className="card"
                      style={{
                        padding: '10px 12px',
                        marginBottom: 8,
                        cursor: 'pointer',
                        borderColor: c.id === activeId ? 'var(--brand)' : undefined,
                        background: c.id === activeId ? 'var(--brand-weak)' : 'var(--c-surface)',
                        boxShadow: 'none',
                      }}
                      onClick={() => setActiveId(c.id)}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 600, fontSize: 12.5 }}>{c.author}</span>
                        <span className="chip" style={{ height: 18, fontSize: 10.5, padding: '0 7px' }}>
                          {COMMENT_ROLE_LABELS[c.role]}
                        </span>
                        <span className="chip" style={{ height: 18, fontSize: 10.5, padding: '0 7px', background: c.status === 'resolved' ? 'var(--ok-weak)' : 'var(--warn-weak)', color: c.status === 'resolved' ? 'var(--ok)' : 'var(--warn)' }}>
                          {c.status === 'resolved' ? '已解决' : '未解决'}
                        </span>
                        <span className="hint" style={{ marginLeft: 'auto' }}>
                          {formatDate(c.createdAt)}
                        </span>
                      </div>
                      <div style={{ fontSize: 13, lineHeight: 1.65, whiteSpace: 'pre-wrap', color: 'var(--ink-2)' }}>{c.content}</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                        <span className="hint">{c.x !== null && c.y !== null ? `定位 x=${c.x.toFixed(1)}，y=${c.y.toFixed(1)}` : '整稿批注'}</span>
                        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                          <button
                            className="btn btn-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              void toggleComment(c);
                            }}
                          >
                            <Icon name={c.status === 'resolved' ? 'undo' : 'check'} size={12} />
                            {c.status === 'resolved' ? '重新打开' : '标记已解决'}
                          </button>
                          <button
                            className="btn btn-sm btn-danger"
                            onClick={(e) => {
                              e.stopPropagation();
                              void removeComment(c);
                            }}
                          >
                            <Icon name="trash" size={12} />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </>
            )}

            {tab === 'reviews' && (
              <>
                <div style={{ display: 'flex', alignItems: 'center', marginBottom: 10 }}>
                  <span className="hint">共 {reviews.length} 次送审，待处理 {pendingReviews} 次</span>
                  <button className="btn btn-sm btn-primary" style={{ marginLeft: 'auto' }} onClick={() => setReviewDialogOpen(true)}>
                    <Icon name="plus" size={13} /> 发起审阅
                  </button>
                </div>

                {reviews.length === 0 ? (
                  <EmptyState icon="check" title="还没有审阅记录" desc="选一个版本发起审阅，客户或负责人通过 / 驳回后会记录在时间线上。" />
                ) : (
                  reviews.map((r) => {
                    const colors = REVIEW_COLORS[r.status];
                    return (
                      <div key={r.id} className="card" style={{ padding: '10px 12px', marginBottom: 10, borderLeft: `3px solid ${colors.fg}`, boxShadow: 'none' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5, flexWrap: 'wrap' }}>
                          <span className="chip" style={{ height: 20, fontSize: 11, background: colors.bg, color: colors.fg }}>
                            {REVIEW_STATUS_LABELS[r.status]}
                          </span>
                          <span className="chip" style={{ height: 20, fontSize: 11 }}>
                            v{r.versionNo}
                          </span>
                          <span className="hint" style={{ marginLeft: 'auto' }}>
                            {elapsed(r.createdAt)} 发起
                          </span>
                        </div>
                        <div className="hint">
                          {r.requester || '本机用户'} 送审
                          {r.reviewer ? ` · ${r.reviewer} 处理` : ''}
                          {r.decidedAt ? ` · ${elapsed(r.decidedAt)}` : ''}
                        </div>
                        {r.comment && (
                          <div style={{ fontSize: 12.5, lineHeight: 1.65, marginTop: 6, whiteSpace: 'pre-wrap', color: 'var(--ink-2)' }}>{r.comment}</div>
                        )}
                        {r.status === 'pending' && (
                          <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                            <button className="btn btn-sm btn-primary" onClick={() => setDecisionReview(r)}>
                              <Icon name="check" size={12} /> 处理审阅
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </>
            )}

            {tab === 'history' && (
              <>
                <div className="card-title" style={{ marginBottom: 6 }}>
                  版本（{versions.length}）
                </div>
                {versions.length === 0 ? (
                  <div className="hint">还没有历史版本。</div>
                ) : (
                  versions.map((v) => (
                    <div key={v.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0', borderBottom: '1px solid var(--line)' }}>
                      <span className="chip" style={{ height: 20, fontSize: 11 }}>
                        v{v.versionNo}
                      </span>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.message || '保存'}</div>
                        <div className="hint">
                          {v.nodeCount} 个元素 · {formatDate(v.createdAt)}
                        </div>
                      </div>
                      {v.versionNo === design.versionNo ? (
                        <span className="hint" style={{ color: 'var(--ok)' }}>
                          当前版本
                        </span>
                      ) : (
                        <button className="btn btn-sm" onClick={() => void handleRestore(v)}>
                          <Icon name="history" size={12} /> 恢复
                        </button>
                      )}
                    </div>
                  ))
                )}

                <div className="card-title" style={{ margin: '16px 0 6px' }}>
                  变更历史（{activity.length}）
                </div>
                {activity.length === 0 ? (
                  <div className="hint">还没有操作记录。</div>
                ) : (
                  activity.map((a: ActivityLogEntry) => (
                    <div key={a.id} style={{ display: 'flex', gap: 8, padding: '7px 0', borderBottom: '1px solid var(--line)' }}>
                      <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--brand)', marginTop: 6, flex: 'none' }} />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 12.5 }}>
                          <b>{actionLabel(a.action)}</b>
                          {a.detail && <span className="hint"> · {a.detail}</span>}
                        </div>
                        <div className="hint">
                          {a.actor || '本机用户'} · {formatDate(a.createdAt)}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {commentDialog && designId && (
        <CommentDialog
          designId={designId}
          design={design}
          position={commentDialog.position}
          onClose={() => setCommentDialog(null)}
          onSaved={reload}
        />
      )}

      {reviewDialogOpen && designId && (
        <ReviewDialog designId={designId} versions={versions} onClose={() => setReviewDialogOpen(false)} onSaved={reload} />
      )}

      {decisionReview && (
        <DecisionDialog review={decisionReview} onClose={() => setDecisionReview(null)} onSaved={reload} />
      )}

      {shareOpen && <ShareDialog designId={design.id} onClose={() => setShareOpen(false)} />}
    </div>
  );
}

/* ------------------------------------------------------------------ 新建批注 */

function CommentDialog({
  designId,
  design,
  position,
  onClose,
  onSaved,
}: {
  designId: string;
  design: Design;
  position: Point | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [content, setContent] = useState('');
  const [author, setAuthor] = useState('本机用户');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const text = content.trim();
    if (!text) {
      setError('批注内容不能为空');
      return;
    }
    if (text.length > 2000) {
      setError('批注内容不能超过 2000 字');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await createComment(designId, {
        content: text,
        author: author.trim() || undefined,
        role: 'owner',
        pageId: design.document.pages[0]?.id ?? null,
        x: position?.x ?? null,
        y: position?.y ?? null,
      });
      toast('批注已创建', 'ok');
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={position ? '在这处留批注' : '新建批注'}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void submit()} disabled={busy}>
            {busy ? '创建中…' : '创建批注'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="批注人">
          <input className="input" value={author} maxLength={60} onChange={(e) => setAuthor(e.target.value)} />
        </Field>
        <Field label="批注内容" hint="最多 2000 字">
          <textarea
            className="textarea"
            value={content}
            maxLength={2000}
            autoFocus
            placeholder="例如：这里的留白再大一点，品牌名往左上移"
            onChange={(e) => setContent(e.target.value)}
          />
        </Field>
        <div className="hint">
          {position ? `定位：x=${position.x.toFixed(1)}，y=${position.y.toFixed(1)}` : '整稿批注（没有定位坐标）。关闭弹窗后在左侧预览上点击可定位。'}
        </div>
        {error && <div style={{ color: 'var(--danger)', fontSize: 12.5 }}>{error}</div>}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ 发起审阅 */

function ReviewDialog({
  designId,
  versions,
  onClose,
  onSaved,
}: {
  designId: string;
  versions: DesignVersion[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [versionId, setVersionId] = useState(versions[0]?.id ?? '');
  const [requester, setRequester] = useState('本机用户');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await createReview(designId, {
        versionId: versionId || undefined,
        requester: requester.trim() || undefined,
        comment: comment.trim() || undefined,
      });
      toast('已发起审阅', 'ok');
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '发起失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="发起审阅"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void submit()} disabled={busy}>
            {busy ? '提交中…' : '发起审阅'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="送审版本">
          <CustomSelect
            ariaLabel="送审版本"
            value={versionId}
            options={
              versions.length === 0
                ? [{ value: '', label: '当前版本' }]
                : versions.map((v) => ({
                    value: v.id,
                    label: `v${v.versionNo} · ${v.message || '保存'} · ${formatDate(v.createdAt)}`,
                  }))
            }
            onChange={(v) => setVersionId(v)}
          />
        </Field>
        <Field label="送审人">
          <input className="input" value={requester} maxLength={60} onChange={(e) => setRequester(e.target.value)} />
        </Field>
        <Field label="审阅说明" hint="可选，告诉对方这次重点看什么">
          <textarea
            className="textarea"
            value={comment}
            maxLength={2000}
            placeholder="例如：客户确认主视觉与价格信息排版"
            onChange={(e) => setComment(e.target.value)}
          />
        </Field>
        {error && <div style={{ color: 'var(--danger)', fontSize: 12.5 }}>{error}</div>}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ 审阅结论 */

function DecisionDialog({ review, onClose, onSaved }: { review: ReviewRecord; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [decision, setDecision] = useState<'approved' | 'rejected'>('approved');
  const [comment, setComment] = useState('');
  const [reviewer, setReviewer] = useState('本机用户');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (decision === 'rejected' && comment.trim() === '') {
      setError('驳回需要填写审阅意见');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await decideReview(review.id, {
        decision,
        comment: comment.trim() || undefined,
        reviewer: reviewer.trim() || undefined,
      });
      toast(decision === 'approved' ? '审阅已通过' : '审阅已驳回', 'ok');
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '提交失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`处理审阅 · v${review.versionNo}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void submit()} disabled={busy}>
            {busy ? '提交中…' : '提交结论'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="结论">
          <Seg<'approved' | 'rejected'>
            value={decision}
            options={[
              { value: 'approved', label: '通过' },
              { value: 'rejected', label: '驳回' },
            ]}
            onChange={setDecision}
          />
        </Field>
        <Field label="审阅人">
          <input className="input" value={reviewer} maxLength={60} onChange={(e) => setReviewer(e.target.value)} />
        </Field>
        <Field label="审阅意见" hint={decision === 'rejected' ? '驳回必填，说明要改哪里' : '可选'}>
          <textarea
            className="textarea"
            value={comment}
            maxLength={2000}
            placeholder={decision === 'rejected' ? '例如：主标题字号偏小，二维码位置需要留白' : '例如：版式没问题，可以进入后道'}
            onChange={(e) => setComment(e.target.value)}
          />
        </Field>
        {error && <div style={{ color: 'var(--danger)', fontSize: 12.5 }}>{error}</div>}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ 分享链接 */

type ExpiryHours = '24' | '168' | '720' | '0';

function permissionLabels(permissions: SharePermission[]): string {
  return permissions.map((p) => (p === 'comment' ? '可批注' : '只读')).join(' · ');
}

function shareStatus(link: ShareLinkInfo): { text: string; color: string } {
  if (link.revokedAt) return { text: '已撤销', color: 'var(--muted-2)' };
  if (link.expiresAt && new Date(link.expiresAt).getTime() <= Date.now()) return { text: '已过期', color: 'var(--danger)' };
  return { text: '有效', color: 'var(--ok)' };
}

function ShareDialog({ designId, onClose }: { designId: string; onClose: () => void }) {
  const toast = useToast();
  const dialog = useDialog();
  const [links, setLinks] = useState<ShareLinkInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [created, setCreated] = useState<CreatedShareLink | null>(null);
  const [allowComment, setAllowComment] = useState(true);
  const [hours, setHours] = useState<ExpiryHours>('168');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shareOrigin, setShareOrigin] = useState(() => window.location.origin);

  useEffect(() => {
    let alive = true;
    getSystemNetwork()
      .then((info) => {
        if (alive && info.shareBaseUrl) setShareOrigin(info.shareBaseUrl);
      })
      .catch(() => {
        /* 保持 window.location.origin 兜底 */
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    listShareLinks(designId)
      .then((list) => {
        if (alive) setLinks(list);
      })
      .catch(() => {
        /* 列表加载失败不阻塞新建，错误在下面操作时再提示 */
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [designId]);

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      const link = await createShareLink({
        designId,
        permissions: allowComment ? ['view', 'comment'] : ['view'],
        expiresInHours: hours === '0' ? undefined : Number(hours),
      });
      setCreated(link);
      setLinks((prev) => [link, ...prev]);
      toast('分享链接已生成', 'ok');
    } catch (e) {
      setError(e instanceof Error ? e.message : '生成失败');
    } finally {
      setBusy(false);
    }
  }

  const normalizedShareOrigin = shareOrigin.replace(/\/+$/, '');

  async function copyLink(url: string) {
    const absolute = url.startsWith('http') ? url : `${normalizedShareOrigin}${url}`;
    const copied = await copyText(absolute);
    if (copied) {
      toast('链接已复制', 'ok');
    } else {
      toast('复制失败，请手动选中输入框内容复制', 'error');
    }
  }

  async function revoke(id: string) {
    if (!(await dialog.confirm({ title: '撤销分享链接', message: '撤销这条分享链接？撤销后对方打开会提示失效。', confirmText: '确认撤销', danger: true }))) return;
    try {
      await revokeShareLink(id);
      setLinks((prev) => prev.map((l) => (l.id === id ? { ...l, revokedAt: new Date().toISOString() } : l)));
      toast('分享链接已撤销', 'ok');
    } catch (e) {
      toast(e instanceof Error ? e.message : '撤销失败', 'error');
    }
  }

  return (
    <Modal
      title="生成分享链接"
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            关闭
          </button>
          <button className="btn btn-primary" onClick={() => void generate()} disabled={busy}>
            {busy ? '生成中…' : created ? '再生成一条' : '生成链接'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="row-2" style={{ display: 'grid', gap: 12 }}>
          <Field label="权限" hint="可批注 = 访客能在预览上留批注；关闭则只读">
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
              <input type="checkbox" checked={allowComment} onChange={(e) => setAllowComment(e.target.checked)} />
              允许访客批注
            </label>
          </Field>
          <Field label="有效期" hint="到期后链接自动失效">
            <CustomSelect
              ariaLabel="有效期"
              value={hours}
              options={[
                { value: '24', label: '1 天' },
                { value: '168', label: '7 天' },
                { value: '720', label: '30 天' },
                { value: '0', label: '长期有效' },
              ]}
              onChange={(v) => setHours(v as ExpiryHours)}
            />
          </Field>
        </div>

        {created && (
          <div className="card" style={{ padding: 12, background: 'var(--brand-weak)', borderColor: 'color-mix(in srgb, var(--c-brand) 42%, transparent)' }}>
            <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>链接已生成（明文只显示这一次）</div>
            <div className="inline">
              <input className="input" readOnly value={`${normalizedShareOrigin}${created.url}`} onFocus={(e) => e.currentTarget.select()} />
              <button className="btn btn-primary" onClick={() => void copyLink(created.url)}>
                <Icon name="copy" size={13} /> 复制
              </button>
            </div>
            <div className="hint" style={{ marginTop: 6 }}>
              {permissionLabels(created.permissions)} · {created.expiresAt ? `有效期至 ${new Date(created.expiresAt).toLocaleString('zh-CN')}` : '长期有效'} · 服务端只保存哈希，关闭后无法再取回明文
            </div>
          </div>
        )}

        {error && <div style={{ color: 'var(--danger)', fontSize: 12.5 }}>{error}</div>}

        <div>
          <div className="card-title" style={{ marginBottom: 6 }}>
            已创建的链接
          </div>
          {loading ? (
            <div className="hint">加载中…</div>
          ) : links.length === 0 ? (
            <div className="hint">还没有分享链接。</div>
          ) : (
            links.map((link) => {
              const status = shareStatus(link);
              return (
                <div
                  key={link.id}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 0', borderBottom: '1px solid var(--line)', flexWrap: 'wrap' }}
                >
                  <span className="hint">{new Date(link.createdAt).toLocaleString('zh-CN')}</span>
                  <span className="chip" style={{ height: 20, fontSize: 11 }}>
                    {permissionLabels(link.permissions)}
                  </span>
                  <span className="hint">{link.expiresAt ? `${new Date(link.expiresAt).toLocaleString('zh-CN')} 到期` : '长期有效'}</span>
                  <span className="hint" style={{ color: status.color }}>
                    {status.text}
                  </span>
                  {!link.revokedAt && (
                    <button className="btn btn-sm btn-danger" style={{ marginLeft: 'auto' }} onClick={() => void revoke(link.id)}>
                      撤销
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </Modal>
  );
}
