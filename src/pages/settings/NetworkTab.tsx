/**
 * 设置中心 · 网络与访问面板（局域网联机、工作区数据目录自检、访问口令与外网演进配置）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  getSystemNetwork,
  listAuthSessions,
  logoutSession,
  revokeAllAuthSessions,
  updateAuthSettings,
  updateSystemNetwork,
  type AuthSessionDto,
  type SystemNetworkDto,
} from '../../api.ts';
import { Icon, Seg, formatDate, useToast } from '../../components/ui.tsx';
import { copyText } from '../../lib/clipboard.ts';
import { buildQrSvg } from '../../lib/qrcode.ts';
import { Row, Section, errText } from './shared.tsx';

function QrBox({ url }: { url: string }) {
  const qr = useMemo(() => buildQrSvg(url), [url]);
  if (!qr) return null;
  return (
    <div
      style={{
        display: 'inline-flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 6,
        padding: 10,
        borderRadius: 12,
        border: '1px solid var(--c-line)',
        background: '#ffffff',
        flex: 'none',
      }}
      title={url}
    >
      <svg width={120} height={120} viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges" aria-label="局域网访问二维码">
        <rect width={qr.size} height={qr.size} fill="#ffffff" />
        <path d={qr.path} fill="#0f172a" />
      </svg>
      <span style={{ fontSize: 11, color: '#475569' }}>扫码在同网段打开</span>
    </div>
  );
}

export function NetworkTab({ onNeedRestart }: { onNeedRestart?: (msg: string) => void }) {
  const toast = useToast();
  const [info, setInfo] = useState<SystemNetworkDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessions, setSessions] = useState<AuthSessionDto[]>([]);

  // 网络配置草稿
  const [accessMode, setAccessMode] = useState<'lan' | 'local'>('lan');
  const [portDraft, setPortDraft] = useState('8787');
  const [publicBaseUrl, setPublicBaseUrl] = useState('');
  const [trustProxy, setTrustProxy] = useState('false');
  const [corsOrigins, setCorsOrigins] = useState('');
  const [savingNet, setSavingNet] = useState(false);

  // 访问口令草稿
  const [authMode, setAuthMode] = useState<'off' | 'passcode'>('off');
  const [currentPasscodeDraft, setCurrentPasscodeDraft] = useState('');
  const [passcodeDraft, setPasscodeDraft] = useState('');
  const [savingAuth, setSavingAuth] = useState(false);
  const [revoking, setRevoking] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [net, sess] = await Promise.all([
        getSystemNetwork(),
        listAuthSessions().catch(() => [] as AuthSessionDto[]),
      ]);
      setInfo(net);
      setSessions(sess);
      setAccessMode(net.pendingHost === '0.0.0.0' || net.pendingHost === '::' ? 'lan' : 'local');
      setPortDraft(String(net.pendingPort));
      setPublicBaseUrl(net.publicBaseUrl);
      setTrustProxy(net.trustProxy);
      setCorsOrigins(net.corsOrigins.join(', '));
      setAuthMode(net.auth.mode);
    } catch (e) {
      toast(`读取网络状态失败：${errText(e)}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const copyUrl = async (url: string, label = '地址') => {
    const ok = await copyText(url);
    toast(ok ? `${label}已复制：${url}` : '复制失败，请手动选中复制', ok ? 'ok' : 'error');
  };

  const handleSaveNetwork = async () => {
    const portNum = Number(portDraft.trim());
    if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
      toast('端口号必须是 1024 ~ 65535 之间的整数', 'error');
      return;
    }
    setSavingNet(true);
    try {
      const res = await updateSystemNetwork({
        accessMode,
        port: portNum,
        publicBaseUrl: publicBaseUrl.trim(),
        trustProxy,
        corsOrigins,
      });
      if (res.needRestart) {
        const msg = `网络监听配置已写入工作区 .env（${res.pendingHost}:${res.pendingPort}），重启服务后正式生效。`;
        onNeedRestart?.(msg);
        toast('已保存至工作区 .env，请重启服务生效', 'ok');
      } else {
        toast('网络与外网预备配置已保存并立即生效', 'ok');
      }
      await load();
    } catch (e) {
      toast(`保存失败：${errText(e)}`, 'error');
    } finally {
      setSavingNet(false);
    }
  };

  const handleSaveAuth = async () => {
    const needCurrentPasscode = info?.auth.mode === 'passcode' && (authMode === 'off' || passcodeDraft.trim() !== '');
    if (needCurrentPasscode && !currentPasscodeDraft.trim()) {
      toast('修改或关闭口令保护需先输入当前口令', 'error');
      return;
    }
    if (authMode === 'passcode' && !info?.auth.hasPasscode && passcodeDraft.trim().length < 6) {
      toast('首次开启访问口令保护时，请输入至少 6 位口令', 'error');
      return;
    }
    if (passcodeDraft.trim() && passcodeDraft.trim().length < 6) {
      toast('新口令长度不能少于 6 位', 'error');
      return;
    }
    setSavingAuth(true);
    try {
      await updateAuthSettings({
        mode: authMode,
        ...(passcodeDraft.trim() ? { passcode: passcodeDraft.trim() } : {}),
        ...(currentPasscodeDraft.trim() ? { currentPasscode: currentPasscodeDraft.trim() } : {}),
        revokeOthers: true,
      });
      setPasscodeDraft('');
      setCurrentPasscodeDraft('');
      toast(authMode === 'passcode' ? '工作区访问口令保护已生效' : '已关闭工作区口令保护', 'ok');
      await load();
    } catch (e) {
      toast(`更新访问保护失败：${errText(e)}`, 'error');
    } finally {
      setSavingAuth(false);
    }
  };

  const handleRevokeOthers = async () => {
    setRevoking(true);
    try {
      const res = await revokeAllAuthSessions(true);
      toast(`已注销 ${res.revoked} 个其他设备会话`, 'ok');
      await load();
    } catch (e) {
      toast(`注销失败：${errText(e)}`, 'error');
    } finally {
      setRevoking(false);
    }
  };

  const handleLogoutCurrent = async () => {
    try {
      await logoutSession();
      toast('当前设备已退出登录', 'ok');
      window.location.reload();
    } catch (e) {
      toast(`退出失败：${errText(e)}`, 'error');
    }
  };

  if (loading && !info) {
    return (
      <Section title="局域网接入与外网准备" desc="正在读取本机网卡、端口监听与工作区安全配置…">
        <div className="hint">加载中…</div>
      </Section>
    );
  }

  const qrTarget = info?.publicBaseUrl || info?.recommendedLanUrl || info?.localUrl || '';

  return (
    <>
      <Section
        title="局域网连接状态"
        desc="同局域网内的其他电脑、平板或手机打开下方局域网地址即可实时访问同一份本地工作区数据。"
        actions={
          <button type="button" className="btn btn-sm" onClick={() => void load()}>
            刷新检测
          </button>
        }
      >
        <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', alignItems: 'flex-start', marginBottom: 14 }}>
          <div style={{ flex: '1 1 340px', minWidth: 0 }}>
            <div className="settings-stat-grid" style={{ marginBottom: 12 }}>
              <div className="settings-stat-box">
                <div className="hint" style={{ fontSize: 11.5 }}>当前监听模式</div>
                <div
                  className="settings-stat-num"
                  style={{ fontSize: 17, color: info?.mode === 'lan' ? 'var(--c-ok)' : 'var(--c-warn)' }}
                >
                  {info?.mode === 'lan' ? '局域网已开放' : '仅本机'}
                </div>
              </div>
              <div className="settings-stat-box">
                <div className="hint" style={{ fontSize: 11.5 }}>监听端口</div>
                <div className="settings-stat-num" style={{ fontSize: 17 }}>
                  {info?.port ?? 8787}
                </div>
              </div>
              <div className="settings-stat-box">
                <div className="hint" style={{ fontSize: 11.5 }}>访问保护</div>
                <div
                  className="settings-stat-num"
                  style={{ fontSize: 17, color: info?.auth.mode === 'passcode' ? 'var(--c-ok)' : 'var(--c-muted)' }}
                >
                  {info?.auth.mode === 'passcode' ? '口令保护中' : '免密直连'}
                </div>
              </div>
            </div>

            {info?.mode === 'local' && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  marginBottom: 12,
                  border: '1px solid color-mix(in srgb, var(--c-warn) 45%, transparent)',
                  background: 'color-mix(in srgb, var(--c-warn) 10%, var(--c-surface))',
                  fontSize: 12.5,
                  lineHeight: 1.6,
                }}
              >
                当前服务仅监听本机 <code>127.0.0.1</code>。如需局域网同事访问，请在下方将监听范围切换为「局域网开放（0.0.0.0）」或使用{' '}
                <code>npm run start:lan</code> 启动。
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {info?.lanAddresses.length ? (
                info.lanAddresses.map((item) => (
                  <div
                    key={item.address}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      flexWrap: 'wrap',
                      padding: '9px 12px',
                      borderRadius: 10,
                      border: item.recommended ? '1px solid var(--c-brand)' : '1px solid var(--c-line)',
                      background: item.recommended ? 'color-mix(in srgb, var(--c-brand) 6%, var(--c-surface))' : 'var(--c-surface-2)',
                    }}
                  >
                    <code style={{ fontSize: 13.5, fontWeight: 600 }}>{item.url}</code>
                    <span className="chip">{item.interfaceName}</span>
                    {item.recommended && (
                      <span className="chip" style={{ color: 'var(--c-brand)', borderColor: 'var(--c-brand)' }}>
                        推荐局域网地址
                      </span>
                    )}
                    {item.virtual && <span className="chip">虚拟网卡</span>}
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ marginLeft: 'auto' }}
                      onClick={() => void copyUrl(item.url, '局域网地址')}
                    >
                      <Icon name="copy" size={13} /> 复制
                    </button>
                  </div>
                ))
              ) : (
                <div className="hint">暂未检测到活跃的私有局域网 IPv4 地址，请检查网卡连接。</div>
              )}

              {info && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    flexWrap: 'wrap',
                    padding: '8px 12px',
                    borderRadius: 10,
                    border: '1px solid var(--c-line)',
                    background: 'var(--c-surface-2)',
                  }}
                >
                  <span className="hint" style={{ fontSize: 12 }}>本机访问：</span>
                  <code style={{ fontSize: 12.5 }}>{info.localUrl}</code>
                  <span className="hint" style={{ fontSize: 12, marginLeft: 8 }}>分享链接前缀：</span>
                  <code style={{ fontSize: 12.5 }}>{info.shareBaseUrl}</code>
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ marginLeft: 'auto' }}
                    onClick={() => void copyUrl(info.shareBaseUrl, '分享前缀')}
                  >
                    <Icon name="copy" size={13} /> 复制
                  </button>
                </div>
              )}
            </div>
          </div>

          {qrTarget && <QrBox url={qrTarget} />}
        </div>

        <div className="hint" style={{ lineHeight: 1.65 }}>
          Windows 防火墙提示：若局域网其他电脑打不开上述地址，请在工作区根目录用管理员 PowerShell 运行{' '}
          <code>powershell -ExecutionPolicy Bypass -File scripts/lan-firewall.ps1 -Action enable</code> 放行专用网络端口 {info?.port ?? 8787}。
        </div>
      </Section>

      <Section
        title="监听模式与后续上外网准备"
        desc="此处配置会保存到本地工作区 .env 与 SQLite 数据库中，未来接入域名、Caddy/Nginx 或内网穿透时可零改代码平滑切换。"
      >
        <Row label="服务监听范围" hint="局域网模式绑定 0.0.0.0；修改监听范围或端口后需重启服务生效。" first>
          <Seg
            value={accessMode}
            options={[
              { value: 'lan' as const, label: '局域网开放 (0.0.0.0)' },
              { value: 'local' as const, label: '仅本机 (127.0.0.1)' },
            ]}
            onChange={setAccessMode}
          />
          {info?.needRestart && (
            <span className="hint" style={{ color: 'var(--c-warn)' }}>
              已写入工作区 .env（目标 {info.pendingHost}:{info.pendingPort}），重启服务后生效。
            </span>
          )}
        </Row>

        <Row label="服务端口（PORT）" hint="默认 8787，单进程同时提供网页界面与 /api 接口。">
          <input
            className="input"
            type="number"
            min={1024}
            max={65535}
            style={{ maxWidth: 160 }}
            value={portDraft}
            onChange={(e) => setPortDraft(e.target.value)}
          />
        </Row>

        <Row
          label="对外访问基础地址（PUBLIC_BASE_URL）"
          hint="局域网阶段留空（自动用推荐内网 IP）；后续上外网时填 https://design.example.com，分享链接会自动切换为外网域名。"
        >
          <input
            className="input"
            placeholder="留空自动识别，外网如 https://art.yourcompany.com"
            value={publicBaseUrl}
            onChange={(e) => setPublicBaseUrl(e.target.value)}
          />
        </Row>

        <Row
          label="反向代理信任（TRUST_PROXY）"
          hint="直连局域网保持「关闭」；未来经由 Nginx / Caddy / Cloudflare Tunnel / FRP 转发时建议选「信任本机反代」。"
        >
          <Seg
            value={trustProxy === 'true' || trustProxy === '1' || trustProxy === 'loopback' ? trustProxy : 'false'}
            options={[
              { value: 'false', label: '关闭（直连）' },
              { value: 'loopback', label: '信任本机反代 (loopback)' },
              { value: '1', label: '信任 1 跳反代 (1)' },
            ]}
            onChange={setTrustProxy}
          />
        </Row>

        <Row label="跨域白名单（CORS_ORIGINS）" hint="默认留空（仅同源访问）；多个域名用逗号分隔。">
          <input
            className="input"
            placeholder="留空表示同源，例：https://art.yourcompany.com"
            value={corsOrigins}
            onChange={(e) => setCorsOrigins(e.target.value)}
          />
          <div style={{ marginTop: 8 }}>
            <button type="button" className="btn btn-primary btn-sm" disabled={savingNet} onClick={() => void handleSaveNetwork()}>
              <Icon name="save" size={14} /> {savingNet ? '保存中…' : '保存网络配置'}
            </button>
          </div>
        </Row>
      </Section>

      <Section
        title="工作区访问口令与在线设备"
        desc="建议在多人局域网或开放外网前启用团队访问口令。免登录客户分享页（/share/:token）与开放平台 API Key 均不受影响。"
      >
        <Row label="访问保护模式" hint="口令以 scrypt 加盐哈希保存在本地数据库，浏览器通过 HttpOnly Cookie 保持 7 天登录态。" first>
          <Seg
            value={authMode}
            options={[
              { value: 'off' as const, label: '免密直连' },
              { value: 'passcode' as const, label: '工作区访问口令' },
            ]}
            onChange={setAuthMode}
          />
        </Row>

        {info?.auth.mode === 'passcode' && (
          <Row label="当前口令验证" hint="修改访问口令或关闭口令保护时，必须先验证当前正在使用的口令。">
            <input
              className="input"
              type="password"
              placeholder="输入当前口令"
              value={currentPasscodeDraft}
              onChange={(e) => setCurrentPasscodeDraft(e.target.value)}
              style={{ maxWidth: 360 }}
            />
          </Row>
        )}

        <Row
          label={info?.auth.hasPasscode ? '重置访问口令（可选）' : '设置访问口令'}
          hint={
            info?.auth.hasPasscode
              ? '已配置口令；留空仅切换开关，填写 6 位以上新口令将同步踢出其他已登录设备。'
              : '至少 6 位字符，建议包含字母与数字。开启后将自动为当前浏览器签发管理员会话，不会把自己锁在外面。'
          }
        >
          <input
            className="input"
            type="password"
            placeholder={info?.auth.hasPasscode ? '留空保持原口令，或输入新口令（≥6 位）' : '输入工作区口令（至少 6 位）'}
            value={passcodeDraft}
            onChange={(e) => setPasscodeDraft(e.target.value)}
            style={{ maxWidth: 360 }}
          />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
            <button type="button" className="btn btn-primary btn-sm" disabled={savingAuth} onClick={() => void handleSaveAuth()}>
              <Icon name="lock" size={14} /> {savingAuth ? '应用中…' : '保存访问保护设置'}
            </button>
            {info?.auth.mode === 'passcode' && (
              <>
                <button type="button" className="btn btn-sm" disabled={revoking} onClick={() => void handleRevokeOthers()}>
                  注销其他全部设备
                </button>
                <button type="button" className="btn btn-sm" onClick={() => void handleLogoutCurrent()}>
                  退出当前设备
                </button>
              </>
            )}
          </div>
        </Row>

        {sessions.length > 0 && (
          <Row label={`已验证设备会话（${sessions.length}）`} hint="全部会话记录均保存在本地 data/artverse.db 的 auth_sessions 表中。">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {sessions.map((s) => (
                <div
                  key={s.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    flexWrap: 'wrap',
                    padding: '8px 10px',
                    borderRadius: 10,
                    border: '1px solid var(--c-line)',
                    background: 'var(--c-surface-2)',
                    fontSize: 12.5,
                  }}
                >
                  <strong>{s.label || '未知设备'}</strong>
                  <span className="chip">{s.ip || '本机'}</span>
                  {s.current && (
                    <span className="chip" style={{ color: 'var(--c-ok)', borderColor: 'var(--c-ok)' }}>
                      当前设备
                    </span>
                  )}
                  <span className="hint" style={{ marginLeft: 'auto', fontSize: 11.5 }}>
                    最近活跃 {formatDate(s.lastSeenAt)}
                  </span>
                </div>
              ))}
            </div>
          </Row>
        )}
      </Section>

      {info && (
        <Section
          title="工作区本地存储自检"
          desc="所有数据库、素材原图、像素图层、CAD 临时文件、备份与运行日志均严格保存在本地工作区内，不依赖任何云服务。"
        >
          <Row label="工作区根目录" first>
            <code style={{ fontSize: 12, wordBreak: 'break-all' }}>{info.workspace.root}</code>
          </Row>
          <Row label="数据库与素材目录">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <code>SQLite 数据库：{info.workspace.dbFile}</code>
              <code>素材原图目录：{info.workspace.uploadDir}</code>
              <code>像素图层目录：{info.workspace.rasterDir}</code>
              <code>临时转换目录：{info.workspace.tmpDir}</code>
              <code>本地备份目录：{info.workspace.backupDir}</code>
              <code>服务日志目录：{info.workspace.logDir}</code>
            </div>
          </Row>
          <Row label="环境与构建状态">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="chip" style={{ color: info.workspace.distBuilt ? 'var(--c-ok)' : 'var(--c-warn)' }}>
                前端产物 dist/：{info.workspace.distBuilt ? '已构建' : '未构建'}
              </span>
              <span className="chip">
                工作区 .env：{info.workspace.envLoaded ? '已加载' : '使用默认配置'}
              </span>
              <span className="chip">
                当前客户端：{info.client.ip || '127.0.0.1'} ({info.client.protocol.toUpperCase()})
              </span>
            </div>
          </Row>
        </Section>
      )}
    </>
  );
}
