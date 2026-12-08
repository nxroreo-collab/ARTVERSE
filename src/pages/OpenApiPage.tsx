/** 开放平台页面：管理本地 /api/v1 访问密钥与在线调试接口 */
import { useEffect, useState } from 'react';
import { createApiKey, listApiKeys, revokeApiKey, type ApiKeyDto } from '../api.ts';
import { Icon, useDialog, useToast } from '../components/ui.tsx';

export function OpenApiPage() {
  const toast = useToast();
  const dialog = useDialog();
  const [keys, setKeys] = useState<ApiKeyDto[]>([]);
  const [name, setName] = useState('');
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [probeKey, setProbeKey] = useState('');
  const [probeOut, setProbeOut] = useState('');

  async function load() {
    try {
      setKeys(await listApiKeys());
    } catch (err) {
      toast(err instanceof Error ? err.message : '加载 API Key 列表失败', 'error');
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    try {
      const created = await createApiKey(name.trim());
      setName('');
      if (created.secret) {
        setNewSecret(created.secret);
        setProbeKey(created.secret);
      }
      await load();
      toast('已生成 API Key（明文仅展示一次，请妥善保存）', 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : '创建失败', 'error');
    }
  }

  async function handleRevoke(id: string) {
    const confirmed = await dialog.confirm({
      title: '吊销 API Key',
      message: '确认吊销此 API Key 吗？吊销后使用该密钥的外部集成将立即失效。',
      confirmText: '确认吊销',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await revokeApiKey(id);
      await load();
      toast('API Key 已吊销', 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : '操作失败', 'error');
    }
  }

  async function testV1Status() {
    try {
      const res = await fetch('/api/v1/status', { headers: { 'X-API-Key': probeKey.trim() } });
      const text = await res.text();
      setProbeOut(`HTTP ${res.status}\n${text}`);
    } catch (err) {
      setProbeOut(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">开放平台</h1>
          <p className="page-desc">面向 ERP、门店订单系统与自动化脚本的本地 REST API（/api/v1），使用 API Key 鉴权访问设计稿、品牌规范与批量流水线。</p>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, alignItems: 'start' }}>
        <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ fontWeight: 600, fontSize: 15 }}>API Key 密钥管理</div>
          <form onSubmit={handleCreate} style={{ display: 'flex', gap: 8 }}>
            <input
              className="input"
              placeholder="输入应用名称（例如：门店 ERP 同步脚本）"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <button className="btn btn-primary" type="submit" disabled={!name.trim()}>
              <Icon name="plus" size={14} /> 生成密钥
            </button>
          </form>

          {newSecret && (
            <div style={{ padding: 12, borderRadius: 'var(--r-sm)', background: 'var(--c-brand-weak)', border: '1px solid var(--c-brand)' }}>
              <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>新密钥明文（仅显示一次）：</div>
              <input className="input" readOnly value={newSecret} onFocus={(e) => e.currentTarget.select()} />
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {keys.length === 0 ? (
              <div className="hint">尚未创建 API Key。</div>
            ) : (
              keys.map((k) => (
                <div
                  key={k.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '10px 12px',
                    border: '1px solid var(--c-line)',
                    borderRadius: 'var(--r-sm)',
                    opacity: k.active ? 1 : 0.55,
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{k.name}</div>
                    <div className="hint" style={{ fontSize: 11.5 }}>
                      <code>{k.prefix}</code> · {k.active ? '启用中' : '已吊销'}
                    </div>
                  </div>
                  {k.active && (
                    <button className="btn btn-sm" style={{ color: 'var(--c-danger)' }} onClick={() => void handleRevoke(k.id)}>
                      吊销
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontWeight: 600, fontSize: 15 }}>在线调试台（/api/v1）</div>
          <div className="hint" style={{ lineHeight: 1.7 }}>
            只读端点（<code>read</code>）：<code>GET /api/v1/status</code> · <code>GET /api/v1/designs</code> · <code>GET /api/v1/designs/:id</code> · <code>GET /api/v1/templates</code> · <code>GET /api/v1/brands</code>
            <br />
            写入自动化（<code>write</code>）：<code>POST /api/v1/designs/from-template</code> · <code>POST /api/v1/batch/merge</code>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              className="input"
              placeholder="粘贴 X-API-Key 测试鉴权…"
              value={probeKey}
              onChange={(e) => setProbeKey(e.target.value)}
            />
            <button className="btn btn-primary" onClick={() => void testV1Status()}>
              测试连通
            </button>
          </div>
          {probeOut && (
            <pre
              style={{
                margin: 0,
                padding: 12,
                borderRadius: 'var(--r-sm)',
                background: 'var(--c-surface-2)',
                border: '1px solid var(--c-line)',
                fontSize: 12,
                overflow: 'auto',
                maxHeight: 240,
              }}
            >
              {probeOut}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
