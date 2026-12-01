/**
 * 设置页（路由 /settings，由 App.tsx 挂载）。
 *
 * 分区：外观 / 语言 / 编辑器 / 快捷键 / 数据与备份 / 关于。
 * - 偏好改动即时写入 localStorage（lib/prefs.ts），主题立即套用；
 * - 数据备份走 server/modules/backup.ts 提供的 /api/backup、/api/restore、/api/reset。
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, ReactNode } from 'react';
import { CANVAS_PRESETS } from '../shared/design-schema.ts';
import { Icon, Modal, Seg, useToast } from '../components/ui.tsx';
import { t } from '../lib/i18n.ts';
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTIONS,
  SHORTCUT_GROUP_LABELS,
  applyTheme,
  formatShortcut,
  isModifierOnly,
  loadPrefs,
  normalizePrefs,
  savePrefs,
  shortcutFromEvent,
} from '../lib/prefs.ts';
import type { AppPrefs, ShortcutAction, ThemeMode } from '../lib/prefs.ts';

interface HealthInfo {
  ok?: boolean;
  version?: string;
  dataDir?: string;
}

const MAX_BACKUP_BYTES = 200 * 1024 * 1024;
const GROUP_ORDER: ShortcutAction['group'][] = ['tools', 'edit', 'view', 'file'];

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function readErrorMessage(res: Response): Promise<string> {
  try {
    const payload = (await res.json()) as { error?: { message?: string } };
    return payload.error?.message ?? `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

/* ------------------------------------------------------------------ 小布局件 */

function Section({ title, desc, actions, children }: { title: string; desc?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="card" style={{ marginBottom: 16 }}>
      <div className="card-head" style={{ alignItems: 'flex-start' }}>
        <div style={{ minWidth: 0 }}>
          <div className="card-title">{title}</div>
          {desc && <div className="hint" style={{ marginTop: 4 }}>{desc}</div>}
        </div>
        {actions && <div className="page-head-actions">{actions}</div>}
      </div>
      <div className="card-pad">{children}</div>
    </section>
  );
}

function Row({ label, hint, first, children }: { label: string; hint?: string; first?: boolean; children: ReactNode }) {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(150px, 210px) minmax(0, 1fr)',
        gap: 18,
        padding: '13px 0',
        borderTop: first ? 'none' : '1px solid var(--line)',
        alignItems: 'start',
      }}
    >
      <div>
        <div className="label">{label}</div>
        {hint && <div className="hint" style={{ marginTop: 4 }}>{hint}</div>}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>{children}</div>
    </div>
  );
}

/** 数字输入：允许中间态，失焦/回车时归一化并回调（0 在 allowOff 时表示关闭） */
function NumberField({
  value,
  min,
  max,
  allowOff,
  suffix,
  onCommit,
}: {
  value: number;
  min: number;
  max: number;
  allowOff?: boolean;
  suffix?: string;
  onCommit: (n: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = () => {
    const raw = Number(draft.trim());
    if (!Number.isFinite(raw)) {
      setDraft(String(value));
      return;
    }
    let next = Math.round(raw);
    if (allowOff && next === 0) {
      setDraft('0');
      if (value !== 0) onCommit(0);
      return;
    }
    if (next < min) next = min;
    if (next > max) next = max;
    setDraft(String(next));
    if (next !== value) onCommit(next);
  };

  return (
    <div className="inline">
      <input
        className="input"
        type="number"
        min={allowOff ? 0 : min}
        max={max}
        style={{ width: 120 }}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      {suffix && <span className="hint">{suffix}</span>}
    </div>
  );
}

/* ------------------------------------------------------------------ 页面 */

export function Settings() {
  const toast = useToast();
  const [prefs, setPrefs] = useState<AppPrefs>(() => loadPrefs());
  const prefsRef = useRef<AppPrefs>(prefs);
  prefsRef.current = prefs;

  const commit = useCallback((next: AppPrefs) => {
    const normalized = normalizePrefs(next);
    prefsRef.current = normalized;
    setPrefs(normalized);
    savePrefs(normalized);
    applyTheme(normalized.theme);
  }, []);

  /* ------------------------------ 数据与备份状态 ------------------------------ */

  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [healthFailed, setHealthFailed] = useState(false);
  const [busy, setBusy] = useState<null | 'backup' | 'restore' | 'reset'>(null);
  const [pendingRestore, setPendingRestore] = useState<File | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetInput, setResetInput] = useState('');
  const [restartNote, setRestartNote] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const refreshHealth = useCallback(async () => {
    try {
      const res = await fetch('/api/health');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = (await res.json()) as { data?: HealthInfo };
      setHealth(payload.data ?? null);
      setHealthFailed(false);
    } catch {
      setHealthFailed(true);
    }
  }, []);

  useEffect(() => {
    void refreshHealth();
  }, [refreshHealth]);

  /* ------------------------------ 外观 / 语言 ------------------------------ */

  const onTheme = (mode: ThemeMode) => {
    if (mode === prefsRef.current.theme) return;
    commit({ ...prefsRef.current, theme: mode });
    toast(t('settings.theme.applied'), 'ok');
  };

  const onLang = (lang: AppPrefs['lang']) => {
    if (lang === prefsRef.current.lang) return;
    commit({ ...prefsRef.current, lang });
    toast(t('settings.lang.applied'), 'ok');
  };

  const onToggleWelcome = () => {
    commit({ ...prefsRef.current, showWelcome: !prefsRef.current.showWelcome });
    toast(t('settings.saved'), 'ok');
  };

  /* ------------------------------ 编辑器 ------------------------------ */

  const currentPreset = CANVAS_PRESETS.find((p) => p.key === prefs.defaultCanvasKey) ?? CANVAS_PRESETS[0];

  const onCanvasKey = (key: string) => {
    commit({ ...prefsRef.current, defaultCanvasKey: key });
    toast(t('settings.saved'), 'ok');
  };

  const onUndoDepth = (n: number) => {
    commit({ ...prefsRef.current, undoDepth: n });
    toast(t('settings.saved'), 'ok');
  };

  const onAutosave = (n: number) => {
    commit({ ...prefsRef.current, autosaveSeconds: n });
    toast(t('settings.saved'), 'ok');
  };

  /* ------------------------------ 快捷键 ------------------------------ */

  const [capturing, setCapturing] = useState<string | null>(null);

  useEffect(() => {
    if (!capturing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (isModifierOnly(e)) return; // 等组合键按完
      if (e.key === 'Escape') {
        setCapturing(null);
        return;
      }
      const binding = shortcutFromEvent(e);
      const current = prefsRef.current;
      commit({ ...current, shortcuts: { ...current.shortcuts, [capturing]: binding } });
      setCapturing(null);
      toast(t('settings.shortcut.saved'), 'ok');
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [capturing, commit, toast]);

  const resetShortcut = (id: string) => {
    const current = prefsRef.current;
    commit({ ...current, shortcuts: { ...current.shortcuts, [id]: DEFAULT_SHORTCUTS[id] ?? '' } });
    toast(t('settings.shortcut.restored'), 'ok');
  };

  const resetAllShortcuts = () => {
    commit({ ...prefsRef.current, shortcuts: { ...DEFAULT_SHORTCUTS } });
    toast(t('settings.shortcut.restored'), 'ok');
  };

  const conflicts = useMemo(() => {
    const byBinding = new Map<string, string[]>();
    for (const action of SHORTCUT_ACTIONS) {
      const binding = (prefs.shortcuts[action.id] ?? '').trim();
      if (!binding) continue;
      const key = binding.toLowerCase();
      byBinding.set(key, [...(byBinding.get(key) ?? []), action.id]);
    }
    return [...byBinding.entries()].filter(([, ids]) => ids.length > 1);
  }, [prefs.shortcuts]);

  const actionLabel = (id: string) => {
    const action = SHORTCUT_ACTIONS.find((a) => a.id === id);
    return action ? t(action.labelKey) : id;
  };

  /* ------------------------------ 数据与备份操作 ------------------------------ */

  const downloadBackup = async () => {
    setBusy('backup');
    try {
      const res = await fetch('/api/backup');
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition') ?? '';
      const matched = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
      const filename = matched ? decodeURIComponent(matched[1]) : `artverse-backup-${Date.now()}.zip`;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast(t('settings.backup.done'), 'ok');
    } catch (e) {
      toast(`${t('settings.backup.failed')}：${errText(e)}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  const onPickBackupFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    e.target.value = ''; // 允许再次选择同一个文件
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) {
      toast(t('settings.restore.badFile'), 'error');
      return;
    }
    if (file.size > MAX_BACKUP_BYTES) {
      toast(t('settings.restore.tooLarge'), 'error');
      return;
    }
    setPendingRestore(file);
  };

  const confirmRestore = async () => {
    const file = pendingRestore;
    if (!file) return;
    setBusy('restore');
    try {
      const buffer = await file.arrayBuffer();
      const res = await fetch('/api/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip' },
        body: buffer,
      });
      const payload = (await res.json().catch(() => null)) as
        | { data?: { message?: string }; error?: { message?: string } }
        | null;
      if (!res.ok) throw new Error(payload?.error?.message ?? `HTTP ${res.status}`);
      setPendingRestore(null);
      setRestartNote(payload?.data?.message ?? t('settings.restore.needRestart'));
      toast(t('settings.restore.done'), 'ok');
      void refreshHealth();
    } catch (e) {
      toast(`${t('settings.restore.failed')}：${errText(e)}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  const confirmReset = async () => {
    setBusy('reset');
    try {
      const res = await fetch('/api/reset', { method: 'POST' });
      const payload = (await res.json().catch(() => null)) as
        | { data?: { message?: string }; error?: { message?: string } }
        | null;
      if (!res.ok) throw new Error(payload?.error?.message ?? `HTTP ${res.status}`);
      setResetOpen(false);
      setResetInput('');
      setRestartNote(payload?.data?.message ?? t('settings.reset.needRestart'));
      toast(t('settings.reset.done'), 'ok');
      void refreshHealth();
    } catch (e) {
      toast(`${t('settings.reset.failed')}：${errText(e)}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  const copyDataDir = async () => {
    const dir = health?.dataDir;
    if (!dir) return;
    try {
      await navigator.clipboard.writeText(dir);
      toast(t('common.copied'), 'ok');
    } catch (e) {
      toast(errText(e), 'error');
    }
  };

  /* ------------------------------ 渲染 ------------------------------ */

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('settings.title')}</h1>
          <p className="page-desc">{t('settings.desc')}</p>
        </div>
      </div>

      {/* 外观 */}
      <Section title={t('settings.section.appearance')} desc={t('settings.section.appearance.desc')}>
        <Row label={t('settings.theme')} first>
          <Seg
            value={prefs.theme}
            options={[
              { value: 'light', label: t('settings.theme.light') },
              { value: 'dark', label: t('settings.theme.dark') },
              { value: 'system', label: t('settings.theme.system') },
            ]}
            onChange={onTheme}
          />
        </Row>
        <Row label={t('settings.showWelcome')} hint={t('settings.showWelcome.hint')}>
          <label className="inline" style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={prefs.showWelcome} onChange={onToggleWelcome} />
            <span className="hint" style={{ color: 'var(--ink-2)' }}>
              {prefs.showWelcome ? t('settings.on') : t('settings.off')}
            </span>
          </label>
        </Row>
      </Section>

      {/* 语言 */}
      <Section title={t('settings.section.language')} desc={t('settings.section.language.desc')}>
        <Row label={t('settings.section.language')} first>
          <Seg
            value={prefs.lang}
            options={[
              { value: 'zh', label: '中文' },
              { value: 'en', label: 'English' },
            ]}
            onChange={onLang}
          />
        </Row>
      </Section>

      {/* 编辑器 */}
      <Section title={t('settings.section.editor')} desc={t('settings.section.editor.desc')}>
        <Row label={t('settings.defaultCanvas')} hint={t('settings.defaultCanvas.hint')} first>
          <select className="select" style={{ maxWidth: 340 }} value={prefs.defaultCanvasKey} onChange={(e) => onCanvasKey(e.target.value)}>
            {CANVAS_PRESETS.map((preset) => (
              <option key={preset.key} value={preset.key}>
                {preset.label}
              </option>
            ))}
          </select>
          <span className="hint">
            {currentPreset.width}×{currentPreset.height}{currentPreset.unit}
            {currentPreset.note ? ` · ${currentPreset.note}` : ''}
          </span>
        </Row>
        <Row label={t('settings.undoDepth')} hint={t('settings.undoDepth.hint')}>
          <NumberField value={prefs.undoDepth} min={20} max={200} onCommit={onUndoDepth} />
        </Row>
        <Row label={t('settings.autosave')} hint={t('settings.autosave.hint')}>
          <NumberField
            value={prefs.autosaveSeconds}
            min={5}
            max={120}
            allowOff
            suffix={prefs.autosaveSeconds === 0 ? t('settings.autosave.off') : t('settings.autosave.seconds')}
            onCommit={onAutosave}
          />
        </Row>
      </Section>

      {/* 快捷键 */}
      <Section
        title={t('settings.section.shortcuts')}
        desc={t('settings.section.shortcuts.desc')}
        actions={
          <button className="btn btn-sm" onClick={resetAllShortcuts}>
            {t('settings.shortcut.restoreAll')}
          </button>
        }
      >
        <table className="shortcut-table">
          <thead>
            <tr>
              <th style={{ textAlign: 'left', fontWeight: 600, paddingBottom: 6, color: 'var(--muted)', fontSize: 12 }}>
                {t('settings.shortcut.col.action')}
              </th>
              <th style={{ textAlign: 'right', fontWeight: 600, paddingBottom: 6, color: 'var(--muted)', fontSize: 12 }}>
                {t('settings.shortcut.col.binding')}
              </th>
              <th style={{ width: 48 }} />
            </tr>
          </thead>
          <tbody>
            {GROUP_ORDER.map((group) => (
              <Fragment key={group}>
                <tr>
                  <td colSpan={3} style={{ paddingTop: 14, paddingBottom: 2, color: 'var(--muted)', fontSize: 11.5, letterSpacing: '0.4px' }}>
                    {t(SHORTCUT_GROUP_LABELS[group])}
                  </td>
                </tr>
                {SHORTCUT_ACTIONS.filter((action) => action.group === group).map((action) => {
                  const active = capturing === action.id;
                  return (
                    <tr
                      key={action.id}
                      onClick={() => setCapturing(active ? null : action.id)}
                      style={{ cursor: 'pointer', background: active ? 'var(--brand-weak)' : undefined }}
                    >
                      <td style={{ color: active ? 'var(--brand-ink)' : 'var(--ink-2)', fontWeight: active ? 600 : 400 }}>
                        {t(action.labelKey)}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {active ? (
                          <span className="hint" style={{ color: 'var(--brand-ink)' }}>{t('settings.shortcut.capturing')}</span>
                        ) : (
                          <kbd>{formatShortcut(prefs.shortcuts[action.id] ?? '')}</kbd>
                        )}
                      </td>
                      <td style={{ textAlign: 'right', width: 48 }}>
                        <button
                          className="btn btn-ghost btn-sm"
                          title={t('settings.shortcut.col.reset')}
                          aria-label={t('settings.shortcut.col.reset')}
                          onClick={(e) => {
                            e.stopPropagation();
                            resetShortcut(action.id);
                          }}
                        >
                          ↺
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </Fragment>
            ))}
          </tbody>
        </table>
        {conflicts.length > 0 && (
          <div className="hint" style={{ marginTop: 12, color: 'var(--warn)', lineHeight: 1.7 }}>
            {t('settings.shortcut.conflict')}：
            {conflicts.map(([binding, ids]) => `${formatShortcut(binding)}（${ids.map(actionLabel).join('、')}）`).join('；')}
          </div>
        )}
      </Section>

      {/* 数据与备份 */}
      <Section title={t('settings.section.data')} desc={t('settings.section.data.desc')}>
        <Row label={t('settings.data.dir')} hint={t('settings.data.dir.hint')} first>
          <div className="inline" style={{ flexWrap: 'wrap' }}>
            <code
              style={{
                fontFamily: 'var(--mono)',
                fontSize: 12.5,
                background: 'var(--bg)',
                border: '1px solid var(--line)',
                borderRadius: 6,
                padding: '6px 10px',
                wordBreak: 'break-all',
              }}
            >
              {health?.dataDir ?? (healthFailed ? t('settings.data.healthFailed') : t('settings.data.loading'))}
            </code>
            {health?.dataDir && (
              <button className="btn btn-sm" onClick={() => void copyDataDir()}>
                {t('common.copy')}
              </button>
            )}
          </div>
        </Row>
        <Row label={t('settings.data.download')} hint={t('settings.data.download.hint')}>
          <div>
            <button className="btn" disabled={busy !== null} onClick={() => void downloadBackup()}>
              <Icon name="download" size={14} /> {busy === 'backup' ? t('settings.backup.downloading') : t('settings.data.download')}
            </button>
          </div>
        </Row>
        <Row label={t('settings.data.restore')} hint={t('settings.data.restore.hint')}>
          <div>
            <button className="btn" disabled={busy !== null} onClick={() => fileRef.current?.click()}>
              <Icon name="upload" size={14} /> {busy === 'restore' ? t('settings.restore.uploading') : t('settings.data.restore')}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".zip,application/zip,application/x-zip-compressed"
              style={{ display: 'none' }}
              onChange={onPickBackupFile}
            />
          </div>
        </Row>
        <Row label={t('settings.data.reset')} hint={t('settings.data.reset.hint')}>
          <div>
            <button className="btn btn-danger" disabled={busy !== null} onClick={() => { setResetInput(''); setResetOpen(true); }}>
              <Icon name="trash" size={14} /> {busy === 'reset' ? t('settings.reset.working') : t('settings.data.reset')}
            </button>
          </div>
        </Row>
        {restartNote && (
          <div
            style={{
              marginTop: 12,
              padding: '10px 12px',
              borderRadius: 8,
              background: 'var(--warn-weak)',
              color: 'var(--warn)',
              fontSize: 12.5,
              lineHeight: 1.7,
            }}
          >
            {restartNote}
            <div style={{ marginTop: 4 }}>{t('settings.about.restart')}</div>
          </div>
        )}
      </Section>

      {/* 关于 */}
      <Section title={t('settings.section.about')} desc={t('settings.section.about.desc')}>
        <Row label={t('settings.about.version')} first>
          <span style={{ fontFamily: 'var(--mono)', fontSize: 13 }}>v{health?.version ?? '0.1.0'}</span>
        </Row>
        <Row label={t('settings.about.stack')}>
          <span className="hint">{t('settings.about.stack.value')}</span>
        </Row>
        <Row label={t('settings.about.data')}>
          <span className="hint">
            {t('settings.about.data.value')}
            {health?.dataDir ? `（${health.dataDir}）` : ''}
          </span>
        </Row>
        <Row label={t('settings.about.limits')}>
          <ul className="soon-list">
            {[1, 2, 3, 4, 5].map((i) => (
              <li key={i}>{t(`settings.about.limits.${i}`)}</li>
            ))}
          </ul>
          <span className="hint" style={{ marginTop: 4 }}>{t('settings.about.restart')}</span>
        </Row>
      </Section>

      {/* 恢复确认 */}
      {pendingRestore && (
        <Modal
          title={t('settings.restore.confirm.title')}
          onClose={() => {
            if (busy !== 'restore') setPendingRestore(null);
          }}
          footer={
            <>
              <button className="btn" disabled={busy === 'restore'} onClick={() => setPendingRestore(null)}>
                {t('settings.cancel')}
              </button>
              <button className="btn btn-danger" disabled={busy === 'restore'} onClick={() => void confirmRestore()}>
                {busy === 'restore' ? t('settings.restore.uploading') : t('settings.restore.confirm.ok')}
              </button>
            </>
          }
        >
          <p style={{ fontSize: 13, lineHeight: 1.7, color: 'var(--ink-2)' }}>
            {t('settings.restore.confirm.body').replace('{file}', pendingRestore.name)}
          </p>
          <p className="hint" style={{ marginTop: 8 }}>
            {pendingRestore.name} · {(pendingRestore.size / 1024 / 1024).toFixed(2)} MB
          </p>
        </Modal>
      )}

      {/* 清空确认：必须输入 RESET */}
      {resetOpen && (
        <Modal
          title={t('settings.reset.confirm.title')}
          onClose={() => {
            if (busy !== 'reset') setResetOpen(false);
          }}
          footer={
            <>
              <button className="btn" disabled={busy === 'reset'} onClick={() => setResetOpen(false)}>
                {t('settings.cancel')}
              </button>
              <button
                className="btn btn-danger"
                disabled={busy === 'reset' || resetInput.trim() !== 'RESET'}
                onClick={() => void confirmReset()}
              >
                {busy === 'reset' ? t('settings.reset.working') : t('settings.reset.confirm.ok')}
              </button>
            </>
          }
        >
          <p style={{ fontSize: 13, lineHeight: 1.7, color: 'var(--ink-2)' }}>{t('settings.reset.confirm.body')}</p>
          <div className="field" style={{ marginTop: 12 }}>
            <span className="label">RESET</span>
            <input
              className="input"
              autoFocus
              value={resetInput}
              placeholder="RESET"
              onChange={(e) => setResetInput(e.target.value)}
            />
          </div>
        </Modal>
      )}
    </div>
  );
}

export default Settings;
