/** 品牌中心页面：管理多套品牌规范（标准色板、字体白名单、安全边距），供编辑器一键换肤与 AI 设计强绑定 */
import { useEffect, useRef, useState } from 'react';
import { createBrand, deleteBrand, listBrands, updateBrand, type BrandColorItem, type BrandKitDto } from '../api.ts';
import { EmptyState, Icon, Loading, useDialog, useToast } from '../components/ui.tsx';

const DEFAULT_COLORS: BrandColorItem[] = [
  { name: '品牌主色', hex: '#7c3aed', role: 'primary' },
  { name: '辅助色', hex: '#06b6d4', role: 'secondary' },
  { name: '强调色', hex: '#f59e0b', role: 'accent' },
  { name: '浅背景', hex: '#f8fafc', role: 'bg' },
  { name: '正文墨色', hex: '#0f172a', role: 'ink' },
];

export function BrandCenter() {
  const toast = useToast();
  const dialog = useDialog();
  const [brands, setBrands] = useState<BrandKitDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const saveSeqRef = useRef(0);
  const colorTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (colorTimerRef.current !== null) {
        window.clearTimeout(colorTimerRef.current);
      }
    };
  }, []);

  async function load() {
    setLoading(true);
    try {
      const list = await listBrands();
      setBrands(list);
      setSelectedId((prev) => (prev && list.some((b) => b.id === prev) ? prev : list[0]?.id ?? null));
    } catch (e) {
      toast(e instanceof Error ? e.message : '加载品牌规范失败', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const current = brands.find((b) => b.id === selectedId) ?? null;

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    try {
      const created = await createBrand({
        name: newName.trim(),
        description: newDesc.trim(),
        colors: DEFAULT_COLORS,
        fonts: ['"Microsoft YaHei", "PingFang SC", sans-serif'],
        safeMargin: 12,
      });
      setNewName('');
      setNewDesc('');
      setCreating(false);
      await load();
      setSelectedId(created.id);
      toast(`已创建品牌规范「${created.name}」`, 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : '创建失败', 'error');
    }
  }

  async function saveCurrent(patch: Partial<BrandKitDto>, targetId?: string) {
    const id = targetId ?? current?.id;
    if (!id) return;
    const reqSeq = ++saveSeqRef.current;
    try {
      const updated = await updateBrand(id, patch);
      if (reqSeq !== saveSeqRef.current) return;
      setBrands((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
      toast('品牌规范已保存', 'ok');
    } catch (err) {
      if (reqSeq !== saveSeqRef.current) return;
      toast(err instanceof Error ? err.message : '保存失败', 'error');
    }
  }

  async function handleDelete(id: string) {
    if (!(await dialog.confirm({ title: '删除品牌规范', message: '确认删除这套品牌规范吗？删除后无法恢复。', confirmText: '确认删除', danger: true }))) return;
    try {
      await deleteBrand(id);
      await load();
      toast('已删除品牌规范', 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : '删除失败', 'error');
    }
  }

  if (loading) return <Loading text="正在加载品牌中心…" />;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">品牌中心</h1>
          <p className="page-desc">沉淀企业的标准色板、字体白名单与版式安全区；在编辑器与 AI 设计中可一键套用品牌换肤。</p>
        </div>
        <button className="btn btn-primary" onClick={() => setCreating((v) => !v)}>
          <Icon name="plus" size={15} /> {creating ? '取消新建' : '新建品牌规范'}
        </button>
      </div>

      {creating && (
        <form className="card card-pad" style={{ marginBottom: 16, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }} onSubmit={handleCreate}>
          <input
            className="input"
            placeholder="输入品牌名称（例如：XX 连锁茶饮 2026 VI）"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            style={{ flex: '1 1 220px' }}
          />
          <input
            className="input"
            placeholder="用途说明（可选）"
            value={newDesc}
            onChange={(e) => setNewDesc(e.target.value)}
            style={{ flex: '2 1 280px' }}
          />
          <button className="btn btn-primary" type="submit" disabled={!newName.trim()}>
            立即创建
          </button>
        </form>
      )}

      {brands.length === 0 ? (
        <EmptyState icon="palette" title="暂无品牌规范" desc="点击右上角创建第一套品牌视觉规范。" />
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(240px, 300px) 1fr', gap: 16, alignItems: 'start' }}>
          {/* 左侧品牌列表 */}
          <div className="card" style={{ overflow: 'hidden' }}>
            <div className="card-head">
              <div className="card-title">品牌列表（{brands.length}）</div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', padding: 8, gap: 6 }}>
              {brands.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setSelectedId(b.id)}
                  style={{
                    textAlign: 'left',
                    padding: '10px 12px',
                    borderRadius: 'var(--r-sm)',
                    border: `1px solid ${b.id === selectedId ? 'var(--c-brand)' : 'var(--c-line)'}`,
                    background: b.id === selectedId ? 'var(--c-brand-weak)' : 'var(--c-surface)',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <strong style={{ fontSize: 13.5, color: 'var(--c-ink)' }}>{b.name}</strong>
                  <div style={{ display: 'flex', gap: 5 }}>
                    {b.colors.slice(0, 6).map((c, idx) => (
                      <span
                        key={idx}
                        style={{
                          width: 18,
                          height: 18,
                          borderRadius: 5,
                          background: c.hex,
                          border: '1px solid rgba(0,0,0,0.12)',
                        }}
                        title={`${c.name} ${c.hex}`}
                      />
                    ))}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* 右侧规范详情编辑 */}
          {current && (
            <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                <div style={{ flex: 1 }}>
                  <h2 style={{ margin: 0, fontSize: 20 }}>{current.name}</h2>
                  <p className="hint" style={{ marginTop: 4 }}>{current.description || '未填写品牌说明'}</p>
                </div>
                {current.id !== 'brand_artverse_default' && (
                  <button className="btn btn-sm" style={{ color: 'var(--c-danger)' }} onClick={() => void handleDelete(current.id)}>
                    <Icon name="trash" size={14} /> 删除
                  </button>
                )}
              </div>

              <div>
                <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 10 }}>标准品牌色板（点击色块可实时调色）</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 10 }}>
                  {current.colors.map((c, idx) => (
                    <div
                      key={idx}
                      style={{
                        border: '1px solid var(--c-line)',
                        borderRadius: 'var(--r-sm)',
                        padding: 10,
                        background: 'var(--c-surface-2)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                        <input
                          type="color"
                          value={c.hex}
                          onChange={(e) => {
                            const hex = e.target.value;
                            const next = current.colors.map((item, i) => (i === idx ? { ...item, hex } : item));
                            const targetBrandId = current.id;
                            setBrands((prev) => prev.map((b) => (b.id === targetBrandId ? { ...b, colors: next } : b)));
                            if (colorTimerRef.current !== null) {
                              window.clearTimeout(colorTimerRef.current);
                            }
                            colorTimerRef.current = window.setTimeout(() => {
                              colorTimerRef.current = null;
                              void saveCurrent({ colors: next }, targetBrandId);
                            }, 300);
                          }}
                          style={{ width: 32, height: 32, border: 0, background: 'none', cursor: 'pointer' }}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 600 }}>{c.name}</div>
                          <div className="hint" style={{ fontSize: 11 }}>{c.hex.toUpperCase()} · {c.role}</div>
                        </div>
                      </label>
                    </div>
                  ))}
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 160px', gap: 12 }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 6 }}>品牌主字体栈</div>
                  <input
                    className="input"
                    value={current.fonts[0] ?? ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setBrands((prev) => prev.map((b) => (b.id === current.id ? { ...b, fonts: [val, ...b.fonts.slice(1)] } : b)));
                    }}
                    onBlur={() => void saveCurrent({ fonts: current.fonts })}
                  />
                </div>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 6 }}>默认安全边距</div>
                  <input
                    className="input"
                    type="number"
                    min={0}
                    max={200}
                    value={current.safeMargin}
                    onChange={(e) => {
                      const safeMargin = Number(e.target.value) || 0;
                      setBrands((prev) => prev.map((b) => (b.id === current.id ? { ...b, safeMargin } : b)));
                    }}
                    onBlur={() => void saveCurrent({ safeMargin: current.safeMargin })}
                  />
                </div>
              </div>

              <div className="hint" style={{ borderTop: '1px solid var(--c-line)', paddingTop: 12 }}>
                提示：在「AI 设计」中选择本品牌规范即可强制按品牌色生成稿件；在编辑器属性面板中也可一键应用品牌换肤。
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
