/**
 * 设置中心（路由 /settings，二级菜单分栏结构）。
 *
 * 二级菜单结构（4 大分类 × 8 个子页面，支持关键词搜索与 URL ?tab= 同步）：
 * - 通用偏好：外观与语言 / 画布与工作区
 * - 绘图与生产：绘图与笔刷 / 导出与字体
 * - 效率与智能：快捷键 / AI 与模型网关
 * - 系统维护：数据与备份 / 关于与诊断
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CANVAS_PRESETS } from '../shared/design-schema.ts';
import { getAiConfig, listBrands, saveAiConfig, type AiConfigDto } from '../api.ts';
import { Icon, Modal, Seg, useToast } from '../components/ui.tsx';
import { deletePreset, loadPresets } from '../export/presets.ts';
import type { ExportPreset } from '../export/types.ts';
import {
  DEFAULT_PREFS as DEFAULT_EDITOR_PREFS,
  loadPrefs as loadEditorPrefs,
  savePrefs as saveEditorPrefs,
  type DrawRulerMode,
  type DrawSettings,
  type EditorPrefs,
  type WorkspaceMode,
} from '../editor/types.ts';
import { t } from '../lib/i18n.ts';
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTIONS,
  SHORTCUT_GROUP_LABELS,
  applyTheme,
  applyUiPrefs,
  formatShortcut,
  isModifierOnly,
  loadPrefs,
  normalizePrefs,
  resetPrefs,
  savePrefs,
  shortcutFromEvent,
  type AppPrefs,
  type ExportDefaults,
  type ShortcutAction,
  type ThemeMode,
  type UiDensity,
} from '../lib/prefs.ts';

type SettingsTab = 'appearance' | 'workspace' | 'drawing' | 'export' | 'shortcuts' | 'ai' | 'data' | 'about';

interface NavGroup {
  group: string;
  items: { id: SettingsTab; label: string; icon: string; keywords: string }[];
}

const SETTINGS_NAV: NavGroup[] = [
  {
    group: '通用偏好',
    items: [
      { id: 'appearance', label: '外观与主题', icon: 'sun', keywords: '主题 浅色 深色 跟随系统 语言 密度 动画 欢迎' },
      { id: 'workspace', label: '画布与工作区', icon: 'layout', keywords: '画布 预设 标尺 网格 参考线 吸附 撤销 自动保存 悬浮栏 模式' },
    ],
  },
  {
    group: '绘图与生产',
    items: [
      { id: 'drawing', label: '绘图与笔刷', icon: 'pen', keywords: '画笔 铅笔 压感 防抖 稳定器 像素 对称尺 透视 书法 干笔' },
      { id: 'export', label: '导出与字体', icon: 'download', keywords: '导出 PNG JPG SVG PDF DXF CMYK 矢量 DPI 转曲 字体 预设 出血' },
    ],
  },
  {
    group: '效率与智能',
    items: [
      { id: 'shortcuts', label: '快捷键', icon: 'edit', keywords: '快捷键 键位 冲突 绑定 重置' },
      { id: 'ai', label: 'AI 与模型网关', icon: 'sparkles', keywords: 'AI 模型 OpenAI Ollama Gemini DeepSeek Key 离线' },
    ],
  },
  {
    group: '系统维护',
    items: [
      { id: 'data', label: '数据与备份', icon: 'save', keywords: '备份 恢复 清空 数据库 缓存 草稿 导入导出 JSON' },
      { id: 'about', label: '关于与诊断', icon: 'info', keywords: '关于 版本 健康 状态 统计 隐私 目录' },
    ],
  },
];

const VALID_TABS = new Set<SettingsTab>(SETTINGS_NAV.flatMap((g) => g.items.map((i) => i.id)));
const GROUP_ORDER: ShortcutAction['group'][] = ['tools', 'edit', 'view', 'file'];
const MAX_BACKUP_BYTES = 200 * 1024 * 1024;

interface HealthInfo {
  ok?: boolean;
  version?: string;
  dataDir?: string;
}

interface WorkbenchStats {
  projects?: number;
  designs?: number;
  templates?: number;
  assets?: number;
}

interface SystemFontItem {
  file: string;
  name: string;
}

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

/* ------------------------------------------------------------------ 通用布局组件 */

function Section({ title, desc, actions, children }: { title: string; desc?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="card">
      <div className="card-head" style={{ alignItems: 'flex-start' }}>
        <div style={{ minWidth: 0 }}>
          <div className="card-title">{title}</div>
          {desc && (
            <div className="hint" style={{ marginTop: 4 }}>
              {desc}
            </div>
          )}
        </div>
        {actions && <div className="page-head-actions">{actions}</div>}
      </div>
      <div className="card-pad">{children}</div>
    </section>
  );
}

function Row({ label, hint, first, children }: { label: string; hint?: string; first?: boolean; children: ReactNode }) {
  return (
    <div className={`settings-row${first ? ' first' : ''}`}>
      <div>
        <div className="label">{label}</div>
        {hint && (
          <div className="hint" style={{ marginTop: 4 }}>
            {hint}
          </div>
        )}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>{children}</div>
    </div>
  );
}

function ToggleCard({
  checked,
  title,
  desc,
  onChange,
}: {
  checked: boolean;
  title: string;
  desc: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className={`settings-toggle-card${checked ? ' checked' : ''}`}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        style={{ marginTop: 2, flex: 'none' }}
      />
      <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--c-ink)' }}>{title}</span>
        <span className="hint" style={{ fontSize: 11.5 }}>
          {desc}
        </span>
      </span>
    </label>
  );
}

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

function inspectLocalStorageCache(): { draftCount: number; viewBookmarkCount: number; totalKb: number } {
  let draftCount = 0;
  let viewBookmarkCount = 0;
  let totalChars = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      const v = localStorage.getItem(k) ?? '';
      totalChars += k.length + v.length;
      if (k.startsWith('artverse.draft.')) draftCount++;
      if (k.startsWith('artverse.views.')) viewBookmarkCount++;
    }
  } catch {
    /* ignore */
  }
  return { draftCount, viewBookmarkCount, totalKb: Math.max(1, Math.round((totalChars * 2) / 1024)) };
}

/* ------------------------------------------------------------------ 主设置页面 */

export function Settings() {
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = (() => {
    const q = searchParams.get('tab') as SettingsTab | null;
    return q && VALID_TABS.has(q) ? q : 'appearance';
  })();
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [menuQuery, setMenuQuery] = useState('');

  const selectTab = (tab: SettingsTab) => {
    setActiveTab(tab);
    setSearchParams({ tab }, { replace: true });
  };

  /* ---------------- 全局偏好 & 编辑器偏好 ---------------- */

  const [prefs, setPrefs] = useState<AppPrefs>(() => loadPrefs());
  const prefsRef = useRef<AppPrefs>(prefs);
  prefsRef.current = prefs;

  const [editorPrefs, setEditorPrefs] = useState<EditorPrefs>(() => loadEditorPrefs());

  const commitPrefs = useCallback((next: AppPrefs, message?: string) => {
    const normalized = normalizePrefs(next);
    prefsRef.current = normalized;
    setPrefs(normalized);
    savePrefs(normalized);
    applyTheme(normalized.theme);
    applyUiPrefs(normalized);
    if (message) toast(message, 'ok');
  }, [toast]);

  const commitEditorPrefs = useCallback((next: EditorPrefs, message?: string) => {
    setEditorPrefs(next);
    saveEditorPrefs(next);
    if (message) toast(message, 'ok');
  }, [toast]);

  const patchExportDefaults = (patch: Partial<ExportDefaults>) => {
    commitPrefs({ ...prefsRef.current, exportDefaults: { ...prefsRef.current.exportDefaults, ...patch } }, t('settings.saved'));
  };

  const patchDraw = (patch: Partial<DrawSettings>) => {
    commitEditorPrefs({ ...editorPrefs, draw: { ...editorPrefs.draw, ...patch } });
  };

  /* ---------------- 快捷键状态 ---------------- */

  const [capturing, setCapturing] = useState<string | null>(null);
  const [shortcutFilter, setShortcutFilter] = useState('');
  const [shortcutGroup, setShortcutGroup] = useState<'all' | ShortcutAction['group']>('all');

  useEffect(() => {
    if (!capturing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (isModifierOnly(e)) return;
      if (e.key === 'Escape') {
        setCapturing(null);
        return;
      }
      const binding = shortcutFromEvent(e);
      const current = prefsRef.current;
      commitPrefs({ ...current, shortcuts: { ...current.shortcuts, [capturing]: binding } }, t('settings.shortcut.saved'));
      setCapturing(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [capturing, commitPrefs]);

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

  /* ---------------- 导出预设 & 本机字体 ---------------- */

  const [exportPresets, setExportPresets] = useState<ExportPreset[]>(() => loadPresets());
  const [fonts, setFonts] = useState<SystemFontItem[]>([]);
  const [fontsLoading, setFontsLoading] = useState(false);
  const [fontQuery, setFontQuery] = useState('');

  const loadSystemFonts = useCallback(async () => {
    setFontsLoading(true);
    try {
      const res = await fetch('/api/fonts');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = (await res.json()) as { data?: SystemFontItem[] };
      setFonts(payload.data ?? []);
    } catch {
      setFonts([]);
    } finally {
      setFontsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'export' && fonts.length === 0) void loadSystemFonts();
  }, [activeTab, fonts.length, loadSystemFonts]);

  /* ---------------- AI 网关状态 ---------------- */

  const [aiCfg, setAiCfg] = useState<AiConfigDto | null>(null);
  const [aiKeyDraft, setAiKeyDraft] = useState('');
  const [aiSaving, setAiSaving] = useState(false);

  useEffect(() => {
    if (activeTab === 'ai' && !aiCfg) {
      getAiConfig().then(setAiCfg).catch(() => {});
    }
  }, [activeTab, aiCfg]);

  const handleSaveAi = async () => {
    if (!aiCfg) return;
    setAiSaving(true);
    try {
      const saved = await saveAiConfig({
        provider: aiCfg.provider,
        endpoint: aiCfg.endpoint,
        model: aiCfg.model,
        ...(aiKeyDraft.trim() ? { apiKey: aiKeyDraft.trim() } : {}),
      });
      setAiCfg(saved);
      setAiKeyDraft('');
      toast('AI 网关配置已保存', 'ok');
    } catch (e) {
      toast(`保存失败：${errText(e)}`, 'error');
    } finally {
      setAiSaving(false);
    }
  };

  /* ---------------- 数据备份 / 系统诊断 ---------------- */

  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [healthFailed, setHealthFailed] = useState(false);
  const [stats, setStats] = useState<WorkbenchStats | null>(null);
  const [brandCount, setBrandCount] = useState<number>(0);
  const [cacheInfo, setCacheInfo] = useState(() => inspectLocalStorageCache());
  const [busy, setBusy] = useState<null | 'backup' | 'restore' | 'reset'>(null);
  const [pendingRestore, setPendingRestore] = useState<File | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetInput, setResetInput] = useState('');
  const [restartNote, setRestartNote] = useState<string | null>(null);
  const backupFileRef = useRef<HTMLInputElement | null>(null);
  const prefsFileRef = useRef<HTMLInputElement | null>(null);

  const refreshDiagnostics = useCallback(async () => {
    try {
      const res = await fetch('/api/health');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = (await res.json()) as { data?: HealthInfo };
      setHealth(payload.data ?? null);
      setHealthFailed(false);
    } catch {
      setHealthFailed(true);
    }
    try {
      const res = await fetch('/api/workbench');
      if (res.ok) {
        const payload = (await res.json()) as { data?: { stats?: WorkbenchStats } };
        setStats(payload.data?.stats ?? null);
      }
    } catch {
      /* ignore */
    }
    listBrands()
      .then((b) => setBrandCount(b.length))
      .catch(() => {});
    setCacheInfo(inspectLocalStorageCache());
  }, []);

  useEffect(() => {
    void refreshDiagnostics();
  }, [refreshDiagnostics]);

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
    e.target.value = '';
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
      const payload = (await res.json().catch(() => null)) as { data?: { message?: string }; error?: { message?: string } } | null;
      if (!res.ok) throw new Error(payload?.error?.message ?? `HTTP ${res.status}`);
      setPendingRestore(null);
      setRestartNote(payload?.data?.message ?? t('settings.restore.needRestart'));
      toast(t('settings.restore.done'), 'ok');
      void refreshDiagnostics();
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
      const payload = (await res.json().catch(() => null)) as { data?: { message?: string }; error?: { message?: string } } | null;
      if (!res.ok) throw new Error(payload?.error?.message ?? `HTTP ${res.status}`);
      setResetOpen(false);
      setResetInput('');
      setRestartNote(payload?.data?.message ?? t('settings.reset.needRestart'));
      toast(t('settings.reset.done'), 'ok');
      void refreshDiagnostics();
    } catch (e) {
      toast(`${t('settings.reset.failed')}：${errText(e)}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  const exportSettingsJson = () => {
    const bundle = {
      schema: 'artverse.settings',
      exportedAt: new Date().toISOString(),
      appPrefs: prefs,
      editorPrefs,
    };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `artverse-settings-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast('偏好配置 JSON 已导出', 'ok');
  };

  const importSettingsJson = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { appPrefs?: unknown; editorPrefs?: Partial<EditorPrefs> };
      if (parsed.appPrefs) commitPrefs(normalizePrefs(parsed.appPrefs));
      if (parsed.editorPrefs) {
        commitEditorPrefs({
          ...DEFAULT_EDITOR_PREFS,
          ...parsed.editorPrefs,
          draw: { ...DEFAULT_EDITOR_PREFS.draw, ...(parsed.editorPrefs.draw ?? {}) },
        });
      }
      toast('已成功导入并应用偏好配置', 'ok');
    } catch {
      toast('配置文件格式无效，请选择绘界导出的 JSON 文件', 'error');
    }
  };

  const clearLocalDrafts = () => {
    let removed = 0;
    try {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.startsWith('artverse.draft.') || k.startsWith('artverse.views.'))) keys.push(k);
      }
      for (const k of keys) {
        localStorage.removeItem(k);
        removed++;
      }
    } catch {
      /* ignore */
    }
    setCacheInfo(inspectLocalStorageCache());
    toast(removed > 0 ? `已清理 ${removed} 条本地草稿与视图缓存` : '当前没有残留草稿缓存', 'ok');
  };

  const resetAllSettingsToFactory = () => {
    if (!window.confirm('确认将全部外观、画布、笔刷与快捷键偏好恢复为出厂默认值吗？（不会删除你的设计稿与素材）')) return;
    resetPrefs();
    const freshApp = loadPrefs();
    setPrefs(freshApp);
    applyTheme(freshApp.theme);
    applyUiPrefs(freshApp);
    commitEditorPrefs(DEFAULT_EDITOR_PREFS);
    toast('全部偏好设置已恢复出厂默认', 'ok');
  };

  /* ---------------- 二级菜单过滤 ---------------- */

  const filteredNav = useMemo(() => {
    const q = menuQuery.trim().toLowerCase();
    if (!q) return SETTINGS_NAV;
    return SETTINGS_NAV.map((g) => ({
      ...g,
      items: g.items.filter((it) => `${it.label} ${it.keywords} ${g.group}`.toLowerCase().includes(q)),
    })).filter((g) => g.items.length > 0);
  }, [menuQuery]);

  const currentPreset = CANVAS_PRESETS.find((p) => p.key === prefs.defaultCanvasKey) ?? CANVAS_PRESETS[0];

  const filteredFonts = useMemo(() => {
    const q = fontQuery.trim().toLowerCase();
    if (!q) return fonts.slice(0, 80);
    return fonts.filter((f) => f.name.toLowerCase().includes(q) || f.file.toLowerCase().includes(q)).slice(0, 80);
  }, [fonts, fontQuery]);

  /* ------------------------------------------------------------------ 渲染 */

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">{t('settings.title')}</h1>
          <p className="page-desc">集中管理外观主题、画布工作区、绘图笔刷、印刷导出、快捷键、AI 网关与本机数据备份。</p>
        </div>
        <div className="page-head-actions">
          <button className="btn btn-sm" onClick={exportSettingsJson}>
            <Icon name="download" size={14} /> 导出配置
          </button>
          <button className="btn btn-sm" onClick={() => prefsFileRef.current?.click()}>
            <Icon name="upload" size={14} /> 导入配置
          </button>
          <input ref={prefsFileRef} type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={(e) => void importSettingsJson(e)} />
        </div>
      </div>

      {restartNote && (
        <div
          className="card"
          style={{
            marginBottom: 16,
            borderColor: 'var(--c-warn)',
            background: 'color-mix(in srgb, var(--c-warn) 10%, var(--c-surface))',
          }}
        >
          <div className="card-pad" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <Icon name="alert" size={18} />
            <div style={{ flex: 1, fontSize: 13 }}>{restartNote}</div>
            <button className="btn btn-sm" onClick={() => setRestartNote(null)}>
              我知道了
            </button>
          </div>
        </div>
      )}

      <div className="settings-shell">
        {/* 左侧二级菜单导航 */}
        <aside className="settings-nav-card" aria-label="设置二级菜单">
          <div className="settings-search">
            <span className="settings-search-ico">
              <Icon name="search" size={14} />
            </span>
            <input
              className="input"
              placeholder="搜索设置项（如：主题、笔刷、备份）…"
              value={menuQuery}
              onChange={(e) => setMenuQuery(e.target.value)}
            />
          </div>

          <nav className="settings-nav-groups">
            {filteredNav.length === 0 ? (
              <div className="hint" style={{ padding: '12px 8px', textAlign: 'center' }}>
                没有匹配的设置分组
              </div>
            ) : (
              filteredNav.map((group) => (
                <div key={group.group}>
                  <div className="settings-nav-group-title">{group.group}</div>
                  <div className="settings-nav-list">
                    {group.items.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        data-settings-tab={item.id}
                        aria-current={activeTab === item.id ? 'page' : undefined}
                        className={`settings-nav-item${activeTab === item.id ? ' active' : ''}`}
                        onClick={() => selectTab(item.id)}
                      >
                        <Icon name={item.icon} size={15} />
                        <span>{item.label}</span>
                        {item.id === 'shortcuts' && conflicts.length > 0 && (
                          <span className="settings-nav-badge" style={{ color: 'var(--c-danger)' }}>
                            {conflicts.length} 冲突
                          </span>
                        )}
                        {item.id === 'ai' && aiCfg && <span className="settings-nav-badge">{aiCfg.provider}</span>}
                      </button>
                    ))}
                  </div>
                </div>
              ))
            )}
          </nav>

          <div style={{ borderTop: '1px solid var(--c-line)', paddingTop: 10 }}>
            <button type="button" className="btn btn-sm" style={{ width: '100%' }} onClick={resetAllSettingsToFactory}>
              恢复全部出厂默认
            </button>
          </div>
        </aside>

        {/* 右侧对应二级面板 */}
        <div className="settings-main" data-settings-panel={activeTab}>
          {/* 1. 外观与主题 */}
          {activeTab === 'appearance' && (
            <>
              <Section title="外观与主题" desc="切换明暗外观、界面排版密度与动效减弱策略，改动即时生效并保存于本机。">
                <Row label="主题模式" hint="支持明亮白纸、深邃暗夜或随操作系统日夜自动切换。" first>
                  <Seg
                    value={prefs.theme}
                    options={[
                      { value: 'light' as ThemeMode, label: '浅色' },
                      { value: 'dark' as ThemeMode, label: '深色' },
                      { value: 'system' as ThemeMode, label: '跟随系统' },
                    ]}
                    onChange={(mode) => commitPrefs({ ...prefs, theme: mode }, t('settings.theme.applied'))}
                  />
                  <div className="theme-preview-grid">
                    {(
                      [
                        {
                          mode: 'light' as ThemeMode,
                          name: '浅色白纸',
                          bg: 'linear-gradient(135deg, #ffffff 0%, #f1f5f9 100%)',
                          accent: '#7c3aed',
                        },
                        {
                          mode: 'dark' as ThemeMode,
                          name: '深色专注',
                          bg: 'linear-gradient(135deg, #18181b 0%, #09090b 100%)',
                          accent: '#a78bfa',
                        },
                        {
                          mode: 'system' as ThemeMode,
                          name: '跟随系统',
                          bg: 'linear-gradient(135deg, #ffffff 50%, #18181b 50%)',
                          accent: '#06b6d4',
                        },
                      ] as const
                    ).map((card) => (
                      <button
                        key={card.mode}
                        type="button"
                        className={`theme-preview-card${prefs.theme === card.mode ? ' active' : ''}`}
                        onClick={() => commitPrefs({ ...prefs, theme: card.mode }, t('settings.theme.applied'))}
                      >
                        <div className="theme-swatch-box" style={{ background: card.bg }}>
                          <span
                            style={{
                              position: 'absolute',
                              right: 8,
                              bottom: 8,
                              width: 24,
                              height: 8,
                              borderRadius: 999,
                              background: card.accent,
                            }}
                          />
                        </div>
                        <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--c-ink)' }}>{card.name}</span>
                      </button>
                    ))}
                  </div>
                </Row>

                <Row label="界面密度" hint="紧凑模式可在一屏展示更多面板与列表内容；宽松模式更舒展。">
                  <Seg
                    value={prefs.density}
                    options={[
                      { value: 'compact' as UiDensity, label: '紧凑' },
                      { value: 'comfortable' as UiDensity, label: '标准' },
                      { value: 'spacious' as UiDensity, label: '宽松' },
                    ]}
                    onChange={(density) => commitPrefs({ ...prefs, density }, '界面密度已更新')}
                  />
                </Row>

                <Row label="界面语言" hint="设置页与快捷键词典支持即时切换，其他页面正持续补齐英文翻译。">
                  <Seg
                    value={prefs.lang}
                    options={[
                      { value: 'zh' as AppPrefs['lang'], label: '简体中文' },
                      { value: 'en' as AppPrefs['lang'], label: 'English' },
                    ]}
                    onChange={(lang) => commitPrefs({ ...prefs, lang }, t('settings.lang.applied'))}
                  />
                </Row>

                <Row label="交互辅助与动效">
                  <div className="settings-toggle-grid">
                    <ToggleCard
                      checked={prefs.reducedMotion}
                      title="减弱界面动效"
                      desc="关闭页面过渡与微交互动画，适合低配设备或偏好零延迟响应。"
                      onChange={(reducedMotion) => commitPrefs({ ...prefs, reducedMotion }, t('settings.saved'))}
                    />
                    <ToggleCard
                      checked={prefs.showWelcome}
                      title="显示欢迎与快速上手提示"
                      desc="在工作台与空列表展示快捷模板、功能引导与操作建议。"
                      onChange={(showWelcome) => commitPrefs({ ...prefs, showWelcome }, t('settings.saved'))}
                    />
                  </div>
                </Row>
              </Section>
            </>
          )}

          {/* 2. 画布与工作区 */}
          {activeTab === 'workspace' && (
            <>
              <Section title="画布默认值与工作区人格" desc="配置新建设计稿的默认规格、默认打开的工作区模式，以及撤销栈与自动保存策略。">
                <Row label="默认工作区模式" hint="进入编辑器时的界面形态，随时可在编辑器顶栏一键切换。" first>
                  <Seg
                    value={editorPrefs.workspaceMode}
                    options={[
                      { value: 'lite' as WorkspaceMode, label: '轻设计（极简）' },
                      { value: 'pro' as WorkspaceMode, label: '专业设计（全功能）' },
                      { value: 'draw' as WorkspaceMode, label: '自由绘图（沉浸）' },
                    ]}
                    onChange={(workspaceMode) => commitEditorPrefs({ ...editorPrefs, workspaceMode }, '默认工作区模式已保存')}
                  />
                </Row>

                <Row label="新建设计默认规格" hint="项目管理与工作台新建设计时默认选中的画板尺寸。">
                  <select
                    className="select"
                    style={{ maxWidth: 360 }}
                    value={prefs.defaultCanvasKey}
                    onChange={(e) => commitPrefs({ ...prefs, defaultCanvasKey: e.target.value }, t('settings.saved'))}
                  >
                    {CANVAS_PRESETS.map((p) => (
                      <option key={p.key} value={p.key}>
                        {p.label}（{p.width}×{p.height} {p.unit}）
                      </option>
                    ))}
                  </select>
                  <span className="hint">
                    当前规格：{currentPreset.width} × {currentPreset.height} {currentPreset.unit}
                    {currentPreset.note ? ` · ${currentPreset.note}` : ''}
                  </span>
                </Row>

                <Row label="撤销历史深度" hint="可保留的最大撤销步数（20–200）。越大越方便回溯，但内存占用略增。">
                  <NumberField
                    value={prefs.undoDepth}
                    min={20}
                    max={200}
                    suffix="步"
                    onCommit={(undoDepth) => commitPrefs({ ...prefs, undoDepth }, t('settings.saved'))}
                  />
                </Row>

                <Row label="自动保存间隔" hint="填 0 表示关闭定时自动保存；建议 15–60 秒防止意外关页丢稿。">
                  <NumberField
                    value={prefs.autosaveSeconds}
                    min={5}
                    max={120}
                    allowOff
                    suffix={prefs.autosaveSeconds === 0 ? '秒（当前已关闭）' : '秒'}
                    onCommit={(autosaveSeconds) => commitPrefs({ ...prefs, autosaveSeconds }, t('settings.saved'))}
                  />
                </Row>
              </Section>

              <Section title="画布辅助线、网格与交互偏好" desc="这些选项与编辑器属性面板实时双向同步。">
                <Row label="网格规格" first>
                  <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                    <NumberField
                      value={editorPrefs.grid}
                      min={2}
                      max={200}
                      suffix="间距"
                      onCommit={(grid) => commitEditorPrefs({ ...editorPrefs, grid }, t('settings.saved'))}
                    />
                    <NumberField
                      value={editorPrefs.gridSubdivisions}
                      min={1}
                      max={20}
                      suffix="细分"
                      onCommit={(gridSubdivisions) => commitEditorPrefs({ ...editorPrefs, gridSubdivisions }, t('settings.saved'))}
                    />
                    <Seg
                      value={editorPrefs.gridStyle}
                      options={[
                        { value: 'line' as const, label: '线条网格' },
                        { value: 'dot' as const, label: '点阵网格' },
                      ]}
                      onChange={(gridStyle) => commitEditorPrefs({ ...editorPrefs, gridStyle }, t('settings.saved'))}
                    />
                  </div>
                </Row>

                <Row label="默认开启项">
                  <div className="settings-toggle-grid">
                    <ToggleCard
                      checked={editorPrefs.showFloatingToolbar}
                      title="上下文悬浮迷你工具栏"
                      desc="选中对象时在选区旁浮现快捷换色、字号、偏移与 AI 按钮。"
                      onChange={(showFloatingToolbar) => commitEditorPrefs({ ...editorPrefs, showFloatingToolbar }, t('settings.saved'))}
                    />
                    <ToggleCard
                      checked={editorPrefs.snap}
                      title="智能吸附对齐"
                      desc="移动元素时自动吸附画板中心、边缘与相邻元素等距线。"
                      onChange={(snap) => commitEditorPrefs({ ...editorPrefs, snap }, t('settings.saved'))}
                    />
                    <ToggleCard
                      checked={editorPrefs.showRulers}
                      title="显示顶部与左侧标尺"
                      desc="支持拖出参考线与自定义零点原点。"
                      onChange={(showRulers) => commitEditorPrefs({ ...editorPrefs, showRulers }, t('settings.saved'))}
                    />
                    <ToggleCard
                      checked={editorPrefs.showBleed}
                      title="显示印刷出血与安全区"
                      desc="在画板外围以虚线标示裁切出血范围。"
                      onChange={(showBleed) => commitEditorPrefs({ ...editorPrefs, showBleed }, t('settings.saved'))}
                    />
                    <ToggleCard
                      checked={editorPrefs.canvasDark}
                      title="深色画布工作区底色"
                      desc="在浅色 UI 主题下单独把画布背景调暗以突出画面色彩。"
                      onChange={(canvasDark) => commitEditorPrefs({ ...editorPrefs, canvasDark }, t('settings.saved'))}
                    />
                    <ToggleCard
                      checked={editorPrefs.aspectLock}
                      title="默认锁定宽高比缩放"
                      desc="调整元素宽高数值时自动保持原比例不变形。"
                      onChange={(aspectLock) => commitEditorPrefs({ ...editorPrefs, aspectLock }, t('settings.saved'))}
                    />
                  </div>
                </Row>
              </Section>
            </>
          )}

          {/* 3. 绘图与笔刷 */}
          {activeTab === 'drawing' && (
            <>
              <Section title="矢量手绘与压感笔刷" desc="配置自由铅笔 (N)、压感矢量画笔 (B) 的默认笔触手感与数位板压感策略。">
                <Row label="默认笔触颜色与粗细" first>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                      <input
                        type="color"
                        value={editorPrefs.draw.strokeColor}
                        onChange={(e) => patchDraw({ strokeColor: e.target.value })}
                        style={{ width: 34, height: 34, border: 0, background: 'none', cursor: 'pointer' }}
                      />
                      <code style={{ fontSize: 12.5 }}>{editorPrefs.draw.strokeColor.toUpperCase()}</code>
                    </label>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <span className="hint">粗细 {editorPrefs.draw.strokeWidth}px</span>
                      <input
                        type="range"
                        min={1}
                        max={64}
                        value={editorPrefs.draw.strokeWidth}
                        onChange={(e) => patchDraw({ strokeWidth: Number(e.target.value) })}
                        style={{ width: 160 }}
                      />
                    </div>
                  </div>
                </Row>

                <Row label="默认矢量笔刷预设" hint="压感变宽笔刷会自动生成可转曲、可激光切割的闭合矢量轮廓。">
                  <Seg
                    value={editorPrefs.draw.brushPreset}
                    options={[
                      { value: 'round' as const, label: '圆头压感' },
                      { value: 'calligraphy' as const, label: '45° 书法' },
                      { value: 'marker' as const, label: '宽头马克' },
                      { value: 'dry' as const, label: '干笔飞白' },
                    ]}
                    onChange={(brushPreset) => {
                      patchDraw({ brushPreset });
                      toast('默认笔刷预设已更新', 'ok');
                    }}
                  />
                </Row>

                <Row label="绳索防抖稳定器" hint="模拟 Lazy Nezumi 绳索拉线防抖；鼠标手绘建议 30%–55%，数位板建议 15%–30%。">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={editorPrefs.draw.stabilizer}
                      onChange={(e) => patchDraw({ stabilizer: Number(e.target.value) })}
                      style={{ width: 220 }}
                    />
                    <strong style={{ minWidth: 42 }}>{editorPrefs.draw.stabilizer}%</strong>
                  </div>
                </Row>

                <Row label="数位板压感策略" hint="自动模式在检测到数位板压感时优先用硬件压力，纯鼠标自动用运笔速度模拟粗细。">
                  <Seg
                    value={editorPrefs.draw.pressureMode}
                    options={[
                      { value: 'auto' as const, label: '智能自动' },
                      { value: 'velocity' as const, label: '运笔速度模拟' },
                      { value: 'pen' as const, label: '仅数位板物理压感' },
                    ]}
                    onChange={(pressureMode) => {
                      patchDraw({ pressureMode });
                      toast('压感策略已保存', 'ok');
                    }}
                  />
                </Row>
              </Section>

              <Section title="像素绘画层与辅助绘图尺" desc="控制像素画笔 (M) 的羽化硬度、透明度，以及对称/透视/等距辅助尺默认行为。">
                <Row label="像素笔刷硬度与流量" first>
                  <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', alignItems: 'center' }}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <span className="hint">硬度 {Math.round(editorPrefs.draw.pixelHardness * 100)}%</span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={Math.round(editorPrefs.draw.pixelHardness * 100)}
                        onChange={(e) => patchDraw({ pixelHardness: Number(e.target.value) / 100 })}
                        style={{ width: 140 }}
                      />
                    </label>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <span className="hint">不透明度 {Math.round(editorPrefs.draw.pixelOpacity * 100)}%</span>
                      <input
                        type="range"
                        min={5}
                        max={100}
                        value={Math.round(editorPrefs.draw.pixelOpacity * 100)}
                        onChange={(e) => patchDraw({ pixelOpacity: Number(e.target.value) / 100 })}
                        style={{ width: 140 }}
                      />
                    </label>
                  </div>
                </Row>

                <Row label="默认辅助绘图尺">
                  <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                    <select
                      className="select"
                      style={{ width: 200 }}
                      value={editorPrefs.draw.rulerMode}
                      onChange={(e) => {
                        patchDraw({ rulerMode: e.target.value as DrawRulerMode });
                        toast('默认辅助尺已更新', 'ok');
                      }}
                    >
                      <option value="none">关闭辅助尺</option>
                      <option value="mirror-v">左右镜像对称</option>
                      <option value="mirror-h">上下镜像对称</option>
                      <option value="quad">四象限双轴对称</option>
                      <option value="radial">万花筒放射对称</option>
                      <option value="perspective-1">1 点透视网格</option>
                      <option value="perspective-2">2 点透视网格</option>
                      <option value="isometric">2.5D 等距轴测网格</option>
                    </select>
                    <NumberField
                      value={editorPrefs.draw.radialSegments}
                      min={3}
                      max={24}
                      suffix="瓣（万花筒）"
                      onCommit={(radialSegments) => patchDraw({ radialSegments })}
                    />
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <ToggleCard
                      checked={editorPrefs.draw.snapPerspective}
                      title="开启透视 / 等距方向吸附"
                      desc="在透视网格或等距网格下运笔时，自动向灭点射线或 30°/90°/150° 轴测线吸附。"
                      onChange={(snapPerspective) => {
                        patchDraw({ snapPerspective });
                        toast(t('settings.saved'), 'ok');
                      }}
                    />
                  </div>
                </Row>
              </Section>
            </>
          )}

          {/* 4. 导出与字体 */}
          {activeTab === 'export' && (
            <>
              <Section title="默认导出与印刷规格" desc="设定导出弹窗的偏好默认值，方便日常高频出图或发印刷厂。">
                <Row label="默认导出格式与倍率" first>
                  <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                    <Seg
                      value={prefs.exportDefaults.format}
                      options={[
                        { value: 'png' as const, label: 'PNG' },
                        { value: 'jpg' as const, label: 'JPG' },
                        { value: 'svg' as const, label: 'SVG' },
                        { value: 'pdf' as const, label: 'PDF' },
                        { value: 'dxf' as const, label: 'DXF' },
                      ]}
                      onChange={(format) => patchExportDefaults({ format })}
                    />
                    <Seg
                      value={String(prefs.exportDefaults.scale)}
                      options={[
                        { value: '1', label: '1x' },
                        { value: '2', label: '2x' },
                        { value: '3', label: '3x' },
                      ]}
                      onChange={(v) => patchExportDefaults({ scale: Number(v) as 1 | 2 | 3 })}
                    />
                  </div>
                </Row>

                <Row label="印刷默认 DPI 与 PDF 模式" hint="px 文档导出始终默认 1:1（96 DPI基准），mm 印刷稿将优先应用此处的 DPI 设定。">
                  <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                    <NumberField
                      value={prefs.exportDefaults.dpi}
                      min={72}
                      max={600}
                      suffix="DPI"
                      onCommit={(dpi) => patchExportDefaults({ dpi })}
                    />
                    <Seg
                      value={prefs.exportDefaults.pdfMode}
                      options={[
                        { value: 'rgb' as const, label: '位图 RGB' },
                        { value: 'cmyk' as const, label: '胶印 DeviceCMYK' },
                        { value: 'vector' as const, label: '真矢量 PDF' },
                      ]}
                      onChange={(pdfMode) => patchExportDefaults({ pdfMode })}
                    />
                  </div>
                </Row>

                <Row label="印前默认开关">
                  <div className="settings-toggle-grid">
                    <ToggleCard
                      checked={prefs.exportDefaults.outlineText}
                      title="PDF / SVG 默认文字转曲"
                      desc="交付印刷或发客户时防止对方电脑缺字体变样。"
                      onChange={(outlineText) => patchExportDefaults({ outlineText })}
                    />
                    <ToggleCard
                      checked={prefs.exportDefaults.withBleed}
                      title="默认包含出血区域"
                      desc="按文档出血设定自动外扩输出画幅。"
                      onChange={(withBleed) => patchExportDefaults({ withBleed })}
                    />
                    <ToggleCard
                      checked={prefs.exportDefaults.transparent}
                      title="PNG / SVG 默认透明底"
                      desc="适合 Logo、图标与免抠贴纸素材输出。"
                      onChange={(transparent) => patchExportDefaults({ transparent })}
                    />
                  </div>
                </Row>
              </Section>

              <Section
                title={`已保存导出预设（${exportPresets.length}）`}
                desc="在导出弹窗中保存的常用规格会集中展示在此，可随时清理。"
              >
                {exportPresets.length === 0 ? (
                  <div className="hint">暂无自定义导出预设。可在编辑器按 Ctrl+E 打开导出弹窗后保存常用预设。</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {exportPresets.map((p) => (
                      <div
                        key={p.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 10,
                          padding: '9px 12px',
                          borderRadius: 10,
                          border: '1px solid var(--c-line)',
                          background: 'var(--c-surface-2)',
                        }}
                      >
                        <strong style={{ fontSize: 13 }}>{p.name}</strong>
                        <span className="chip">{p.options.format.toUpperCase()}</span>
                        <span className="hint" style={{ fontSize: 12 }}>
                          {p.options.scale}x · {p.options.dpi} DPI{p.options.withBleed ? ' · 含出血' : ''}
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm"
                          style={{ marginLeft: 'auto', color: 'var(--c-danger)' }}
                          onClick={() => {
                            setExportPresets(deletePreset(p.id, exportPresets));
                            toast(`已删除导出预设「${p.name}」`, 'ok');
                          }}
                        >
                          删除
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </Section>

              <Section
                title={`本机可用转曲字体库（${fonts.length}）`}
                desc="服务端自动读取本机 TrueType（.ttf / .ttc）字体用于文字轮廓化与转曲交付。"
                actions={
                  <button className="btn btn-sm" onClick={() => void loadSystemFonts()} disabled={fontsLoading}>
                    {fontsLoading ? '扫描中…' : '重新扫描字体'}
                  </button>
                }
              >
                <input
                  className="input"
                  placeholder="搜索本机已识别字体名或文件名（如 msyh / arial / simhei）…"
                  value={fontQuery}
                  onChange={(e) => setFontQuery(e.target.value)}
                  style={{ marginBottom: 10, maxWidth: 380 }}
                />
                {fonts.length === 0 ? (
                  <div className="hint">{fontsLoading ? '正在读取本机字体目录…' : '未读取到字体列表，请确认本地服务已运行。'}</div>
                ) : (
                  <div className="settings-font-list">
                    {filteredFonts.map((f) => (
                      <span key={f.file} className="chip" title={f.file}>
                        {f.name}
                      </span>
                    ))}
                  </div>
                )}
              </Section>
            </>
          )}

          {/* 5. 快捷键 */}
          {activeTab === 'shortcuts' && (
            <Section
              title={t('settings.section.shortcuts')}
              desc={t('settings.section.shortcuts.desc')}
              actions={
                <button
                  className="btn btn-sm"
                  onClick={() => commitPrefs({ ...prefs, shortcuts: { ...DEFAULT_SHORTCUTS } }, t('settings.shortcut.restored'))}
                >
                  {t('settings.shortcut.restoreAll')}
                </button>
              }
            >
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}>
                <input
                  className="input"
                  placeholder="筛选操作名或快捷键（如：铅笔、对齐、Ctrl+K）…"
                  value={shortcutFilter}
                  onChange={(e) => setShortcutFilter(e.target.value)}
                  style={{ flex: '1 1 220px', maxWidth: 320 }}
                />
                <Seg
                  value={shortcutGroup}
                  options={[
                    { value: 'all' as const, label: '全部' },
                    { value: 'tools' as const, label: '工具' },
                    { value: 'edit' as const, label: '编辑' },
                    { value: 'view' as const, label: '视图' },
                    { value: 'file' as const, label: '文件' },
                  ]}
                  onChange={setShortcutGroup}
                />
              </div>

              {conflicts.length > 0 && (
                <div
                  style={{
                    marginBottom: 12,
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'color-mix(in srgb, var(--c-danger) 10%, transparent)',
                    border: '1px solid color-mix(in srgb, var(--c-danger) 35%, transparent)',
                    fontSize: 12.5,
                    color: 'var(--c-danger)',
                  }}
                >
                  <strong>{t('settings.shortcut.conflict')}：</strong>
                  {conflicts.map(([k, ids]) => `${formatShortcut(k)} → ${ids.map(actionLabel).join(' / ')}`).join('；')}
                </div>
              )}

              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{t('settings.shortcut.col.action')}</th>
                      <th style={{ width: 200 }}>{t('settings.shortcut.col.binding')}</th>
                      <th style={{ width: 96, textAlign: 'right' }}>{t('settings.shortcut.col.reset')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {GROUP_ORDER.filter((g) => shortcutGroup === 'all' || shortcutGroup === g).map((group) => {
                      const q = shortcutFilter.trim().toLowerCase();
                      const actions = SHORTCUT_ACTIONS.filter((a) => {
                        if (a.group !== group) return false;
                        if (!q) return true;
                        const lbl = t(a.labelKey).toLowerCase();
                        const bind = (prefs.shortcuts[a.id] ?? '').toLowerCase();
                        return lbl.includes(q) || bind.includes(q) || a.id.toLowerCase().includes(q);
                      });
                      if (actions.length === 0) return null;
                      return (
                        <Fragment key={group}>
                          <tr>
                            <td colSpan={3} style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--c-muted)', background: 'var(--c-surface-2)' }}>
                              {t(SHORTCUT_GROUP_LABELS[group])}（{actions.length}）
                            </td>
                          </tr>
                          {actions.map((action) => {
                            const binding = prefs.shortcuts[action.id] ?? '';
                            const isDefault = binding === DEFAULT_SHORTCUTS[action.id];
                            const isCapturing = capturing === action.id;
                            const isConflict = conflicts.some(([, ids]) => ids.includes(action.id));
                            return (
                              <tr key={action.id}>
                                <td style={{ fontWeight: 500 }}>{t(action.labelKey)}</td>
                                <td>
                                  <button
                                    type="button"
                                    className={`btn btn-sm${isCapturing ? ' btn-primary' : ''}`}
                                    style={isConflict && !isCapturing ? { borderColor: 'var(--c-danger)', color: 'var(--c-danger)' } : undefined}
                                    onClick={() => setCapturing(isCapturing ? null : action.id)}
                                  >
                                    {isCapturing ? t('settings.shortcut.capturing') : formatShortcut(binding) || '未设置'}
                                  </button>
                                </td>
                                <td style={{ textAlign: 'right' }}>
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    disabled={isDefault}
                                    onClick={() =>
                                      commitPrefs(
                                        { ...prefs, shortcuts: { ...prefs.shortcuts, [action.id]: DEFAULT_SHORTCUTS[action.id] ?? '' } },
                                        t('settings.shortcut.restored'),
                                      )
                                    }
                                  >
                                    默认
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Section>
          )}

          {/* 6. AI 与模型网关 */}
          {activeTab === 'ai' && (
            <>
              <Section title="AI 设计副驾网关配置" desc="支持零依赖纯本地离线版式编译器，也支持配置 OpenAI 兼容协议、Gemini 或本机 Ollama 大模型。">
                {aiCfg ? (
                  <>
                    <Row label="推理引擎" hint="离线模式完全无需网络与 API Key；配置大模型后若遇超时也会自动安全降级至离线引擎。" first>
                      <select
                        className="select"
                        style={{ maxWidth: 360 }}
                        value={aiCfg.provider}
                        onChange={(e) => setAiCfg({ ...aiCfg, provider: e.target.value as AiConfigDto['provider'] })}
                      >
                        <option value="offline">纯本地离线版式编译器（零依赖推荐）</option>
                        <option value="openai">OpenAI 兼容接口（DeepSeek / GPT / 通义等）</option>
                        <option value="ollama">本机 Ollama（127.0.0.1:11434）</option>
                        <option value="gemini">Google Gemini API</option>
                      </select>
                    </Row>

                    <Row label="API 接口地址（Endpoint）" hint="留空则使用所选服务商的默认标准地址。">
                      <input
                        className="input"
                        placeholder="如 https://api.openai.com/v1/chat/completions"
                        value={aiCfg.endpoint}
                        onChange={(e) => setAiCfg({ ...aiCfg, endpoint: e.target.value })}
                      />
                    </Row>

                    <Row label="模型名称（Model）" hint="例如 gpt-4o-mini、deepseek-chat、qwen2.5、gemini-2.5-flash。">
                      <input
                        className="input"
                        placeholder="留空按引擎默认选择"
                        value={aiCfg.model}
                        onChange={(e) => setAiCfg({ ...aiCfg, model: e.target.value })}
                      />
                    </Row>

                    <Row label="API Key 密钥" hint={aiCfg.hasApiKey ? '本机数据库已加密保存密钥；留空则保持原密钥不变。' : '仅保存在本机 SQLite，绝不上传第三方。'}>
                      <input
                        className="input"
                        type="password"
                        placeholder={aiCfg.hasApiKey ? '已配置（输入新密钥以覆盖）' : 'sk-...'}
                        value={aiKeyDraft}
                        onChange={(e) => setAiKeyDraft(e.target.value)}
                      />
                      <div style={{ marginTop: 6 }}>
                        <button className="btn btn-primary btn-sm" disabled={aiSaving} onClick={() => void handleSaveAi()}>
                          <Icon name="save" size={14} /> {aiSaving ? '保存中…' : '保存 AI 网关配置'}
                        </button>
                      </div>
                    </Row>
                  </>
                ) : (
                  <div className="hint">正在读取 AI 网关配置…</div>
                )}
              </Section>

              <Section title="智能与生态快捷入口" desc="快速前往品牌规范管理、AI 整稿生成工坊与开放平台 API 密钥台。">
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <Link className="btn" to="/ai">
                    <Icon name="sparkles" size={15} /> 打开 AI 设计工坊
                  </Link>
                  <Link className="btn" to="/brand">
                    <Icon name="palette" size={15} /> 管理品牌中心规范
                  </Link>
                  <Link className="btn" to="/openapi">
                    <Icon name="plug" size={15} /> 管理开放平台 API Key
                  </Link>
                </div>
              </Section>
            </>
          )}

          {/* 7. 数据与备份 */}
          {activeTab === 'data' && (
            <>
              <Section title={t('settings.section.data')} desc={t('settings.section.data.desc')}>
                <Row label={t('settings.data.dir')} hint={t('settings.data.dir.hint')} first>
                  <code style={{ fontSize: 12.5, wordBreak: 'break-all' }}>
                    {healthFailed ? t('settings.data.healthFailed') : (health?.dataDir ?? t('settings.data.loading'))}
                  </code>
                </Row>

                <Row label={t('settings.data.download')} hint={t('settings.data.download.hint')}>
                  <div>
                    <button className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => void downloadBackup()}>
                      <Icon name="download" size={14} /> {busy === 'backup' ? t('settings.backup.downloading') : t('settings.data.download')}
                    </button>
                  </div>
                </Row>

                <Row label={t('settings.data.restore')} hint={t('settings.data.restore.hint')}>
                  <div>
                    <button className="btn btn-sm" disabled={busy !== null} onClick={() => backupFileRef.current?.click()}>
                      <Icon name="upload" size={14} /> {busy === 'restore' ? t('settings.restore.uploading') : t('settings.data.restore')}
                    </button>
                    <input ref={backupFileRef} type="file" accept=".zip,application/zip" style={{ display: 'none' }} onChange={onPickBackupFile} />
                  </div>
                </Row>

                <Row label="偏好配置导入与导出" hint="仅备份/迁移主题、画布默认值、笔刷手感、导出偏好与自定义快捷键（轻量 JSON）。">
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button className="btn btn-sm" onClick={exportSettingsJson}>
                      <Icon name="download" size={14} /> 导出偏好 JSON
                    </button>
                    <button className="btn btn-sm" onClick={() => prefsFileRef.current?.click()}>
                      <Icon name="upload" size={14} /> 导入偏好 JSON
                    </button>
                  </div>
                </Row>

                <Row label="浏览器本地草稿与缓存" hint="清理本地自动保存草稿与视图书签缓存，不会影响已保存到数据库的设计稿。">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <span className="hint">
                      草稿 {cacheInfo.draftCount} 份 · 视图书签 {cacheInfo.viewBookmarkCount} 组 · 约 {cacheInfo.totalKb} KB
                    </span>
                    <button className="btn btn-sm" onClick={clearLocalDrafts}>
                      清理草稿缓存
                    </button>
                  </div>
                </Row>

                <Row label={t('settings.data.reset')} hint={t('settings.data.reset.hint')}>
                  <div>
                    <button
                      className="btn btn-sm"
                      style={{ color: 'var(--c-danger)', borderColor: 'color-mix(in srgb, var(--c-danger) 40%, transparent)' }}
                      disabled={busy !== null}
                      onClick={() => setResetOpen(true)}
                    >
                      <Icon name="trash" size={14} /> {t('settings.data.reset')}
                    </button>
                  </div>
                </Row>
              </Section>
            </>
          )}

          {/* 8. 关于与诊断 */}
          {activeTab === 'about' && (
            <>
              <Section
                title="本地服务运行诊断"
                desc="单机零云端架构：所有设计文档、素材原图、像素图层与品牌资产均保存在本机。"
                actions={
                  <button className="btn btn-sm" onClick={() => void refreshDiagnostics()}>
                    刷新状态
                  </button>
                }
              >
                <div className="settings-stat-grid" style={{ marginBottom: 14 }}>
                  <div className="settings-stat-box">
                    <div className="hint" style={{ fontSize: 11.5 }}>服务状态</div>
                    <div className="settings-stat-num" style={{ color: health?.ok ? 'var(--c-ok)' : 'var(--c-danger)' }}>
                      {health?.ok ? '在线' : '离线'}
                    </div>
                  </div>
                  <div className="settings-stat-box">
                    <div className="hint" style={{ fontSize: 11.5 }}>项目数</div>
                    <div className="settings-stat-num">{stats?.projects ?? '—'}</div>
                  </div>
                  <div className="settings-stat-box">
                    <div className="hint" style={{ fontSize: 11.5 }}>设计稿</div>
                    <div className="settings-stat-num">{stats?.designs ?? '—'}</div>
                  </div>
                  <div className="settings-stat-box">
                    <div className="hint" style={{ fontSize: 11.5 }}>模板 / 素材</div>
                    <div className="settings-stat-num">
                      {stats?.templates ?? '—'} / {stats?.assets ?? '—'}
                    </div>
                  </div>
                  <div className="settings-stat-box">
                    <div className="hint" style={{ fontSize: 11.5 }}>品牌规范</div>
                    <div className="settings-stat-num">{brandCount}</div>
                  </div>
                </div>

                <Row label="当前版本" first>
                  <strong>绘界 ARTVERSE · 全能创作版 v2.0（内核 {health?.version ?? '0.7.0'}）</strong>
                </Row>
                <Row label="核心技术底座">
                  <span className="hint">
                    React 19 · Vite 6 · Express 5 · Node 内置 SQLite (WAL) · 单一 SVG 序列化器 · Clipper 矢量内核 · 稀疏图块像素层
                  </span>
                </Row>
                <Row label="数据目录">
                  <code style={{ fontSize: 12.5, wordBreak: 'break-all' }}>{health?.dataDir ?? 'data/'}</code>
                </Row>
              </Section>
            </>
          )}
        </div>
      </div>

      {/* 恢复备份二次确认弹窗 */}
      {pendingRestore && (
        <Modal
          title={t('settings.restore.confirm.title')}
          onClose={() => !busy && setPendingRestore(null)}
          footer={
            <>
              <button className="btn" disabled={busy !== null} onClick={() => setPendingRestore(null)}>
                {t('settings.cancel')}
              </button>
              <button className="btn btn-primary" disabled={busy !== null} onClick={() => void confirmRestore()}>
                {busy === 'restore' ? t('settings.restore.uploading') : t('settings.restore.confirm.ok')}
              </button>
            </>
          }
        >
          <p style={{ margin: 0, lineHeight: 1.65 }}>
            {t('settings.restore.confirm.body').replace('{file}', pendingRestore.name)}
          </p>
        </Modal>
      )}

      {/* 清空数据二次确认弹窗 */}
      {resetOpen && (
        <Modal
          title={t('settings.reset.confirm.title')}
          onClose={() => !busy && setResetOpen(false)}
          footer={
            <>
              <button className="btn" disabled={busy !== null} onClick={() => setResetOpen(false)}>
                {t('settings.cancel')}
              </button>
              <button
                className="btn btn-primary"
                style={{ background: 'var(--c-danger)' }}
                disabled={busy !== null || resetInput.trim().toUpperCase() !== 'RESET'}
                onClick={() => void confirmReset()}
              >
                {busy === 'reset' ? t('settings.reset.working') : t('settings.reset.confirm.ok')}
              </button>
            </>
          }
        >
          <p style={{ marginTop: 0, lineHeight: 1.65 }}>{t('settings.reset.confirm.body')}</p>
          <input
            className="input"
            placeholder="输入 RESET 确认清空"
            value={resetInput}
            onChange={(e) => setResetInput(e.target.value)}
          />
        </Modal>
      )}
    </div>
  );
}
