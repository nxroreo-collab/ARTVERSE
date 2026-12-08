/**
 * 工作区访问口令门禁：
 * - 由外层单一 AuthProvider 维护认证状态，避免工作台与编辑器切换时重复鉴权与整屏闪烁；
 * - 监听 artverse:auth-required 与跨标签页 storage('artverse:auth-sync') 事件，登出/过期即时锁屏；
 * - getAuthStatus() 网络异常时展示带重试按钮的错误态，不 Fail-Open 放行。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { LogoLockup } from './Logo.tsx';
import { Icon, Loading } from './ui.tsx';
import { getAuthStatus, loginWithPasscode, type AuthStatusDto } from '../api.ts';

export const AUTH_SYNC_KEY = 'artverse:auth-sync';

export function emitAuthSync(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AUTH_SYNC_KEY, String(Date.now()));
  } catch {
    /* 隐私模式忽略 */
  }
}

interface AuthContextValue {
  status: AuthStatusDto | null;
  checking: boolean;
  networkError: string | null;
  refresh: () => Promise<void>;
  setAuthenticatedStatus: (next: AuthStatusDto) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatusDto | null>(null);
  const [checking, setChecking] = useState(true);
  const [networkError, setNetworkError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setChecking(true);
    setNetworkError(null);
    try {
      const next = await getAuthStatus();
      setStatus(next);
    } catch (err) {
      setNetworkError(err instanceof Error ? err.message : '无法连接到绘界服务');
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void refresh();

    const onAuthRequired = () => {
      setStatus((prev) => ({
        mode: 'passcode',
        hasPasscode: true,
        authenticated: false,
        session: prev?.session ?? null,
      }));
      setNetworkError(null);
      setChecking(false);
    };

    const onStorage = (e: StorageEvent) => {
      if (e.key === AUTH_SYNC_KEY) {
        void refresh();
      }
    };

    window.addEventListener('artverse:auth-required', onAuthRequired);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('artverse:auth-required', onAuthRequired);
      window.removeEventListener('storage', onStorage);
    };
  }, [refresh]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      checking,
      networkError,
      refresh,
      setAuthenticatedStatus: (next) => {
        setStatus(next);
        setNetworkError(null);
        setChecking(false);
      },
    }),
    [status, checking, networkError, refresh],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function AuthGate({ children }: { children: ReactNode }) {
  const ctx = useContext(AuthContext);
  const [passcode, setPasscode] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!ctx) {
    throw new Error('AuthGate 必须在 AuthProvider 内使用');
  }

  const { status, checking, networkError, refresh, setAuthenticatedStatus } = ctx;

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
      setAuthenticatedStatus(refreshed);
      emitAuthSync();
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  if (checking && !status) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'var(--c-bg)' }}>
        <Loading text="正在连接绘界工作区…" />
      </div>
    );
  }

  if (networkError && !status) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 20, background: 'var(--c-bg)' }}>
        <div className="card" style={{ width: '100%', maxWidth: 420, padding: 28, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <LogoLockup size={36} />
          <div style={{ fontSize: 17, fontWeight: 700, color: 'var(--c-ink)' }}>无法连接到绘界服务</div>
          <div className="hint" style={{ lineHeight: 1.6 }}>
            {networkError}。请确认本地服务已启动且网络连接正常后重试。
          </div>
          <button type="button" className="btn btn-primary" onClick={() => void refresh()} style={{ justifyContent: 'center' }}>
            <Icon name="refresh" size={15} /> 重试连接
          </button>
        </div>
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
