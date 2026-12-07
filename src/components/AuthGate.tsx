/**
 * 工作区访问口令门禁：
 * - 口令保护关闭时完全透明零阻塞；
 * - 口令保护开启且当前设备未通过验证时，展示简洁的解锁界面（不影响 /share/:token 免登录看稿页）；
 * - 监听全局 artverse:auth-required 事件，会话过期/被注销时自动重新弹出解锁页。
 */
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { LogoLockup } from './Logo.tsx';
import { Icon, Loading } from './ui.tsx';
import { getAuthStatus, loginWithPasscode, type AuthStatusDto } from '../api.ts';

export function AuthGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatusDto | null>(null);
  const [checking, setChecking] = useState(true);
  const [passcode, setPasscode] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    try {
      const next = await getAuthStatus();
      setStatus(next);
      setError(null);
    } catch {
      // 后端离线或网络瞬断时不强行卡死界面，交由页面自身展示离线状态
      setStatus({ mode: 'off', hasPasscode: false, authenticated: true, session: null });
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void check();
    const onAuthRequired = () => {
      setStatus((prev) => ({
        mode: 'passcode',
        hasPasscode: true,
        authenticated: false,
        session: prev?.session ?? null,
      }));
      setChecking(false);
    };
    window.addEventListener('artverse:auth-required', onAuthRequired);
    return () => window.removeEventListener('artverse:auth-required', onAuthRequired);
  }, [check]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const code = passcode.trim();
    if (!code) {
      setError('请输入工作区访问口令');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await loginWithPasscode(code, label.trim() || undefined);
      setPasscode('');
      const refreshed = await getAuthStatus();
      setStatus(refreshed);
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  if (checking) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'var(--c-bg)' }}>
        <Loading text="正在连接绘界工作区…" />
      </div>
    );
  }

  if (status && status.mode === 'passcode' && !status.authenticated) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'grid',
          placeItems: 'center',
          padding: 20,
          background: 'var(--c-bg)',
        }}
      >
        <form
          className="card"
          onSubmit={(e) => void handleSubmit(e)}
          style={{ width: '100%', maxWidth: 420, padding: 28, display: 'flex', flexDirection: 'column', gap: 16 }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <LogoLockup size={36} />
            <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--c-ink)', marginTop: 6 }}>
              工作区访问验证
            </div>
            <div className="hint" style={{ lineHeight: 1.6 }}>
              当前绘界服务已开启团队访问口令保护。请输入口令以进入工作区（所有数据保存在主机本地工作区内）。
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label className="label" htmlFor="artverse-passcode">
              访问口令
            </label>
            <input
              id="artverse-passcode"
              className="input"
              type="password"
              autoFocus
              autoComplete="current-password"
              placeholder="请输入工作区口令"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label className="label" htmlFor="artverse-device-label">
              设备备注（可选）
            </label>
            <input
              id="artverse-device-label"
              className="input"
              maxLength={60}
              placeholder="如：设计部 2 号机 / 客户接待台"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </div>

          {error && (
            <div
              style={{
                padding: '9px 12px',
                borderRadius: 10,
                background: 'color-mix(in srgb, var(--c-danger) 10%, transparent)',
                color: 'var(--c-danger)',
                fontSize: 12.5,
              }}
            >
              {error}
            </div>
          )}

          <button type="submit" className="btn btn-primary" disabled={busy} style={{ width: '100%', justifyContent: 'center' }}>
            <Icon name="unlock" size={15} /> {busy ? '验证中…' : '验证并进入工作区'}
          </button>
        </form>
      </div>
    );
  }

  return <>{children}</>;
}
