/** 设置中心共享导航定义、状态工具与表单布局原语 */
import { useEffect, useState, type ReactNode } from 'react';
import { SHORTCUT_GROUP_ORDER, type ShortcutAction } from '../../lib/prefs.ts';

export type SettingsTab = 'appearance' | 'workspace' | 'drawing' | 'export' | 'shortcuts' | 'ai' | 'network' | 'data' | 'about';

export interface NavGroup {
  group: string;
  items: { id: SettingsTab; label: string; icon: string; keywords: string }[];
}

export const SETTINGS_NAV: NavGroup[] = [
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
      { id: 'network', label: '网络与访问', icon: 'share', keywords: '局域网 LAN 外网 IP 地址 分享 二维码 口令 密码 认证 防火墙 反向代理 CORS' },
      { id: 'data', label: '数据与备份', icon: 'save', keywords: '备份 恢复 清空 数据库 缓存 草稿 导入导出 JSON' },
      { id: 'about', label: '关于与诊断', icon: 'info', keywords: '关于 版本 健康 状态 统计 隐私 目录' },
    ],
  },
];

export const VALID_TABS = new Set<SettingsTab>(SETTINGS_NAV.flatMap((g) => g.items.map((i) => i.id)));
export const GROUP_ORDER: ShortcutAction['group'][] = [...SHORTCUT_GROUP_ORDER];
export const MAX_BACKUP_BYTES = 200 * 1024 * 1024;

export interface HealthInfo {
  ok?: boolean;
  version?: string;
  dataDir?: string;
}

export interface WorkbenchStats {
  projects?: number;
  designs?: number;
  templates?: number;
  assets?: number;
}

export interface SystemFontItem {
  file: string;
  name: string;
}

export function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function readErrorMessage(res: Response): Promise<string> {
  try {
    const payload = (await res.json()) as { error?: { message?: string } };
    return payload.error?.message ?? `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

export function Section({ title, desc, actions, children }: { title: string; desc?: string; actions?: ReactNode; children: ReactNode }) {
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

export function Row({ label, hint, first, children }: { label: string; hint?: string; first?: boolean; children: ReactNode }) {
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

export function ToggleCard({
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

export function NumberField({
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

export function inspectLocalStorageCache(): { draftCount: number; viewBookmarkCount: number; totalKb: number } {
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
