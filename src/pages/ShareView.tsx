/**
 * 免登录分享看稿页：/share/:token
 *
 * - 只读渲染设计稿（DocumentPreview），不加载编辑器；
 * - 分享链接带 comment 权限时可点击画面任意位置留批注；
 * - 链接过期 / 被撤销 / 不存在时显示友好提示，不白屏。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent, ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { DesignDocument } from '../shared/design-schema.ts';
import { contentBounds } from '../shared/design-schema.ts';
import { DocumentPreview } from '../components/SvgRenderer.tsx';
import { LogoLockup } from '../components/Logo.tsx';
import { EmptyState, Field, Icon, Loading, Modal, Seg, formatDate, useToast } from '../components/ui.tsx';
import type { CollabComment, CommentStatus, SharedView } from '../api-collab.ts';
import { COMMENT_ROLE_LABELS, createSharedComment, getSharedView } from '../api-collab.ts';

type Filter = 'all' | CommentStatus;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 与 DocumentPreview 的 viewBox 保持一致：画板 ∪ 内容，四周留 2% 边距 */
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

/** 文档坐标 → 预览容器内的百分比 */
function percentOf(value: number, start: number, size: number): number {
  return ((value - start) / size) * 100;
}

const FULL_BG: CSSProperties = { minHeight: '100vh', background: 'var(--bg)', padding: '24px 16px 56px' };
const WRAP: CSSProperties = { maxWidth: 1120, margin: '0 auto' };

function PageFrame({ children }: { children: ReactNode }) {
  return (
    <div style={FULL_BG}>
      <div style={WRAP}>{children}</div>
    </div>
  );
}

function Brand() {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <LogoLockup size={34} />
      <span className="chip" style={{ height: 22, fontSize: 11, padding: '0 8px' }}>
        只读分享预览
      </span>
    </div>
  );
}

export function ShareView() {
  const { token } = useParams<{ token: string }>();
  const toast = useToast();

  const [view, setView] = useState<SharedView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ x: number; y: number } | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [content, setContent] = useState('');
  const [author, setAuthor] = useState('');
  const [busy, setBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const loadSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    if (!token) {
      setError('链接缺少 token');
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await getSharedView(token);
      if (seq !== loadSeqRef.current) return;
      setView(data);
      setError(null);
    } catch (e) {
      if (seq !== loadSeqRef.current) return;
      setView(null);
      setError(e instanceof Error ? e.message : '加载失败');
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
    return () => {
      loadSeqRef.current += 1;
    };
  }, [load]);

  const doc = view?.design.document;
  const box = useMemo(() => (doc ? previewBox(doc) : null), [doc]);
  const comments = useMemo<CollabComment[]>(() => view?.comments ?? [], [view]);
  const canComment = view?.permissions.includes('comment') ?? false;

  const visibleComments = useMemo(
    () => (filter === 'all' ? comments : comments.filter((c) => c.status === filter)),
    [comments, filter],
  );

  const anchored = useMemo(
    () => comments.filter((c): c is CollabComment & { x: number; y: number } => c.x !== null && c.y !== null),
    [comments],
  );
  const activeAnchored = anchored.find((c) => c.id === activeId) ?? null;

  function openAtPoint(event: MouseEvent<HTMLDivElement>) {
    if (!canComment || !box) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const nx = (event.clientX - rect.left) / rect.width;
    const ny = (event.clientY - rect.top) / rect.height;
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
    setDraft({ x: box.x + nx * box.width, y: box.y + ny * box.height });
    setModalError(null);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setModalError(null);
  }

  async function submit() {
    if (!token || !view) return;
    const text = content.trim();
    if (!text) {
      setModalError('批注内容不能为空');
      return;
    }
    if (text.length > 2000) {
      setModalError('批注内容不能超过 2000 字');
      return;
    }
    setBusy(true);
    setModalError(null);
    try {
      const created = await createSharedComment(token, {
        content: text,
        author: author.trim() || undefined,
        x: draft?.x ?? null,
        y: draft?.y ?? null,
      });
      setView((prev) => (prev ? { ...prev, comments: [created, ...prev.comments] } : prev));
      setActiveId(created.id);
      setContent('');
      setDraft(null);
      setModalOpen(false);
      toast('批注已提交', 'ok');
    } catch (e) {
      setModalError(e instanceof Error ? e.message : '提交失败');
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <PageFrame>
        <div className="card" style={{ padding: 20 }}>
          <Loading text="正在打开分享的设计稿…" />
        </div>
      </PageFrame>
    );
  }

  if (error || !view || !box) {
    return (
      <PageFrame>
        <div style={{ marginBottom: 18 }}>
          <Brand />
        </div>
        <div className="card" style={{ padding: '10px 18px 22px' }}>
          <EmptyState
            icon="x"
            title="分享链接已失效"
            desc={error ?? '链接可能已过期、被撤销或不存在，请联系设计者重新获取分享链接。'}
            action={
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-sm" onClick={() => void load()}>
                  重试
                </button>
                <Link className="btn btn-sm btn-primary" to="/">
                  返回首页
                </Link>
              </div>
            }
          />
        </div>
      </PageFrame>
    );
  }

  const design = view.design;
  const permissionsText = canComment ? '可查看 · 可批注' : '仅可查看';
  const expiryText = view.expiresAt ? `有效期至 ${new Date(view.expiresAt).toLocaleString('zh-CN')}` : '长期有效';

  return (
    <PageFrame>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap', marginBottom: 16 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ marginBottom: 10 }}>
            <Brand />
          </div>
          <h1 style={{ fontSize: 20, letterSpacing: '-0.2px', margin: 0 }}>{design.name}</h1>
          <div className="page-desc" style={{ marginTop: 6 }}>
            {design.width}×{design.height} {design.unit} · {design.nodeCount} 个元素 · 更新于 {formatDate(design.updatedAt)}
          </div>
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="chip">{permissionsText}</span>
          <span className="chip">
            <Icon name="clock" size={12} /> {expiryText}
          </span>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div className="card" style={{ flex: '1 1 560px', minWidth: 0, padding: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
            <span className="card-title">设计预览</span>
            <span className="hint" style={{ marginLeft: 'auto' }}>
              {canComment ? '点击画面任意位置留批注' : '只读，不可编辑'}
            </span>
          </div>
          <div
            className="thumb thumb-paper"
            style={{ position: 'relative', aspectRatio: `${box.width} / ${box.height}`, cursor: canComment ? 'crosshair' : 'default', borderRadius: 10 }}
            onClick={openAtPoint}
            title={canComment ? '点击留批注' : undefined}
          >
            <DocumentPreview doc={design.document} />

            {anchored.map((c, index) => {
              const active = c.id === activeId;
              return (
                <button
                  key={c.id}
                  title={`${c.author}：${c.content}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveId(c.id);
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

            {draft && (
              <span
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: `${percentOf(draft.x, box.x, box.width)}%`,
                  top: `${percentOf(draft.y, box.y, box.height)}%`,
                  width: 28,
                  height: 28,
                  border: '2px dashed #2563eb',
                  borderRadius: '50%',
                  transform: 'translate(-50%, -50%)',
                  pointerEvents: 'none',
                  zIndex: 2,
                }}
              />
            )}
          </div>
        </div>

        <div className="card" style={{ flex: '1 1 340px', minWidth: 0, padding: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
            <span className="card-title">批注 {comments.length > 0 ? `(${comments.length})` : ''}</span>
            <div style={{ marginLeft: 'auto' }}>
              <Seg<Filter>
                value={filter}
                options={[
                  { value: 'all', label: '全部' },
                  { value: 'open', label: '未解决' },
                  { value: 'resolved', label: '已解决' },
                ]}
                onChange={setFilter}
              />
            </div>
          </div>

          {canComment && (
            <button
              className="btn btn-primary"
              style={{ width: '100%', marginBottom: 12 }}
              onClick={() => {
                setDraft(null);
                setModalError(null);
                setModalOpen(true);
              }}
            >
              <Icon name="plus" size={14} /> 写一条批注
            </button>
          )}

          {visibleComments.length === 0 ? (
            <EmptyState
              icon="file"
              title={comments.length === 0 ? '还没有批注' : '这个筛选下没有批注'}
              desc={comments.length === 0 ? (canComment ? '点击左侧画面任意位置，即可留下定位批注。' : '设计者暂时没有开放批注权限。') : undefined}
            />
          ) : (
            <div style={{ maxHeight: 560, overflowY: 'auto', paddingRight: 2 }}>
              {visibleComments.map((c) => (
                <div
                  key={c.id}
                  onClick={() => setActiveId(c.id)}
                  className="card"
                  style={{
                    padding: '10px 12px',
                    marginBottom: 8,
                    cursor: 'pointer',
                    borderColor: c.id === activeId ? 'var(--brand)' : undefined,
                    background: c.id === activeId ? 'var(--brand-weak)' : 'var(--panel)',
                    boxShadow: 'none',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <span style={{ fontWeight: 600, fontSize: 12.5 }}>{c.author}</span>
                    <span className="chip" style={{ height: 18, fontSize: 10.5, padding: '0 7px' }}>
                      {COMMENT_ROLE_LABELS[c.role]}
                    </span>
                    <span className="hint" style={{ marginLeft: 'auto' }}>
                      {formatDate(c.createdAt)}
                    </span>
                  </div>
                  <div style={{ fontSize: 13, lineHeight: 1.65, whiteSpace: 'pre-wrap', color: 'var(--ink-2)' }}>{c.content}</div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
                    <span className="hint" style={{ color: c.status === 'resolved' ? 'var(--ok)' : 'var(--warn)' }}>
                      {c.status === 'resolved' ? '✓ 已解决' : '● 未解决'}
                    </span>
                    <span className="hint">{c.x !== null && c.y !== null ? '· 已定位' : '· 整稿批注'}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {modalOpen && (
        <Modal
          title={draft ? '在这处留批注' : '写一条批注'}
          onClose={closeModal}
          footer={
            <>
              <button className="btn" onClick={closeModal} disabled={busy}>
                取消
              </button>
              <button className="btn btn-primary" onClick={() => void submit()} disabled={busy}>
                {busy ? '提交中…' : '提交批注'}
              </button>
            </>
          }
        >
          <div className="form-grid">
            <Field label="你的名字" hint="会显示在批注上，留空则显示「访客」">
              <input className="input" value={author} maxLength={60} placeholder="访客" onChange={(e) => setAuthor(e.target.value)} />
            </Field>
            <Field label="批注内容" hint="最多 2000 字">
              <textarea
                className="textarea"
                value={content}
                maxLength={2000}
                placeholder="例如：标题再大一点，和主视觉的距离拉开一些"
                autoFocus
                onChange={(e) => setContent(e.target.value)}
              />
            </Field>
            <div className="hint" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              {draft ? (
                <>
                  <Icon name="cursor" size={13} /> 已选点：x={draft.x.toFixed(1)}，y={draft.y.toFixed(1)}
                  <button className="btn btn-sm btn-ghost" onClick={closeModal} style={{ marginLeft: 'auto' }}>
                    重新选点
                  </button>
                </>
              ) : (
                <>
                  <Icon name="cursor" size={13} /> 未选位置（整稿批注）。关闭弹窗后在画面点击可定位。
                </>
              )}
            </div>
            {modalError && <div style={{ color: 'var(--danger)', fontSize: 12.5 }}>{modalError}</div>}
          </div>
        </Modal>
      )}
    </PageFrame>
  );
}
