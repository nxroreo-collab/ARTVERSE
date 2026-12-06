/**
 * 全局偏好（主题 / 语言 / 编辑器默认值 / 快捷键映射）与 localStorage 持久化。
 *
 * 约定：
 * - 键位字符串写法：`V`、`Ctrl+S`、`Ctrl+Shift+G`、`Delete`。
 *   `Ctrl` 是「主修饰键」：Windows/Linux 上是 Ctrl，macOS 上是 Cmd
 *   （匹配时 ctrlKey 或 metaKey 命中都算，捕获时也统一记成 `Ctrl`）。
 * - 本模块不依赖 React；设置页与编辑器都直接调用这里的函数。
 * - 模块首次加载时会自动套用一次已保存主题（main.tsx 不必额外调用）。
 */

import { CANVAS_PRESETS } from '../shared/design-schema.ts';

export type ThemeMode = 'light' | 'dark' | 'system';
export type Lang = 'zh' | 'en';
export type UiDensity = 'compact' | 'comfortable' | 'spacious';

export interface ExportDefaults {
  format: 'png' | 'jpg' | 'svg' | 'pdf' | 'dxf';
  scale: 1 | 2 | 3;
  dpi: number;
  pdfMode: 'rgb' | 'cmyk' | 'vector';
  outlineText: boolean;
  withBleed: boolean;
  transparent: boolean;
}

export interface AppPrefs {
  theme: ThemeMode;
  lang: Lang;
  /** 界面密度：紧凑 / 标准 / 宽松 */
  density: UiDensity;
  /** 减弱界面过渡动画 */
  reducedMotion: boolean;
  /** 对应 CANVAS_PRESETS 的 key */
  defaultCanvasKey: string;
  /** 撤销步数，20~200 */
  undoDepth: number;
  /** 自动保存间隔（秒），0=关闭，5~120 */
  autosaveSeconds: number;
  /** actionId → 按键，如 { select: 'V' } */
  shortcuts: Record<string, string>;
  showWelcome: boolean;
  /** 默认导出偏好 */
  exportDefaults: ExportDefaults;
}

/** 快捷键动作的元信息：id 与默认键位的唯一来源在下面 DEFAULT_SHORTCUTS */
export interface ShortcutAction {
  id: string;
  group: 'tools' | 'edit' | 'view' | 'file';
  /** i18n 词典键（见 lib/i18n.ts） */
  labelKey: string;
}

export const SHORTCUT_ACTIONS: ShortcutAction[] = [
  { id: 'select', group: 'tools', labelKey: 'shortcut.select' },
  { id: 'rect', group: 'tools', labelKey: 'shortcut.rect' },
  { id: 'ellipse', group: 'tools', labelKey: 'shortcut.ellipse' },
  { id: 'line', group: 'tools', labelKey: 'shortcut.line' },
  { id: 'text', group: 'tools', labelKey: 'shortcut.text' },
  { id: 'image', group: 'tools', labelKey: 'shortcut.image' },
  { id: 'pen', group: 'tools', labelKey: 'shortcut.pen' },
  { id: 'pencil', group: 'tools', labelKey: 'shortcut.pencil' },
  { id: 'brush', group: 'tools', labelKey: 'shortcut.brush' },
  { id: 'pixelBrush', group: 'tools', labelKey: 'shortcut.pixelBrush' },
  { id: 'pixelEraser', group: 'tools', labelKey: 'shortcut.pixelEraser' },
  { id: 'shapebuilder', group: 'tools', labelKey: 'shortcut.shapebuilder' },
  { id: 'polygon', group: 'tools', labelKey: 'shortcut.polygon' },
  { id: 'eyedropper', group: 'tools', labelKey: 'shortcut.eyedropper' },
  { id: 'save', group: 'file', labelKey: 'shortcut.save' },
  { id: 'export', group: 'file', labelKey: 'shortcut.export' },
  { id: 'commandPalette', group: 'view', labelKey: 'shortcut.commandPalette' },
  { id: 'aiCopilot', group: 'edit', labelKey: 'shortcut.aiCopilot' },
  { id: 'undo', group: 'edit', labelKey: 'shortcut.undo' },
  { id: 'redo', group: 'edit', labelKey: 'shortcut.redo' },
  { id: 'group', group: 'edit', labelKey: 'shortcut.group' },
  { id: 'ungroup', group: 'edit', labelKey: 'shortcut.ungroup' },
  { id: 'clipMask', group: 'edit', labelKey: 'shortcut.clipMask' },
  { id: 'duplicate', group: 'edit', labelKey: 'shortcut.duplicate' },
  { id: 'copy', group: 'edit', labelKey: 'shortcut.copy' },
  { id: 'paste', group: 'edit', labelKey: 'shortcut.paste' },
  { id: 'pasteInPlace', group: 'edit', labelKey: 'shortcut.pasteInPlace' },
  { id: 'selectAll', group: 'edit', labelKey: 'shortcut.selectAll' },
  { id: 'delete', group: 'edit', labelKey: 'shortcut.delete' },
  { id: 'flipH', group: 'edit', labelKey: 'shortcut.flipH' },
  { id: 'flipV', group: 'edit', labelKey: 'shortcut.flipV' },
  { id: 'find', group: 'view', labelKey: 'shortcut.find' },
  { id: 'fit', group: 'view', labelKey: 'shortcut.fit' },
  { id: 'zoom100', group: 'view', labelKey: 'shortcut.zoom100' },
  { id: 'toggleRulers', group: 'view', labelKey: 'shortcut.toggleRulers' },
  { id: 'toggleGuides', group: 'view', labelKey: 'shortcut.toggleGuides' },
  { id: 'lockGuides', group: 'view', labelKey: 'shortcut.lockGuides' },
  { id: 'toggleGrid', group: 'view', labelKey: 'shortcut.toggleGrid' },
  { id: 'toggleOutline', group: 'view', labelKey: 'shortcut.toggleOutline' },
];

export const SHORTCUT_GROUP_LABELS: Record<ShortcutAction['group'], string> = {
  tools: 'settings.shortcut.group.tools',
  edit: 'settings.shortcut.group.edit',
  view: 'settings.shortcut.group.view',
  file: 'settings.shortcut.group.file',
};

/** 默认键位（同时作为「恢复默认」的来源） */
export const DEFAULT_SHORTCUTS: Record<string, string> = {
  select: 'V',
  rect: 'R',
  ellipse: 'O',
  line: 'L',
  text: 'T',
  image: 'I',
  pen: 'P',
  pencil: 'N',
  brush: 'B',
  pixelBrush: 'M',
  pixelEraser: 'E',
  shapebuilder: 'S',
  polygon: 'Y',
  eyedropper: 'K',
  commandPalette: 'Ctrl+K',
  aiCopilot: 'Ctrl+J',
  save: 'Ctrl+S',
  undo: 'Ctrl+Z',
  redo: 'Ctrl+Y',
  group: 'Ctrl+G',
  ungroup: 'Ctrl+Shift+G',
  clipMask: 'Ctrl+7',
  duplicate: 'Ctrl+D',
  copy: 'Ctrl+C',
  paste: 'Ctrl+V',
  pasteInPlace: 'Ctrl+Shift+V',
  selectAll: 'Ctrl+A',
  delete: 'Delete',
  flipH: 'Shift+H',
  flipV: 'Shift+V',
  find: 'Ctrl+F',
  fit: 'Ctrl+0',
  zoom100: 'Ctrl+1',
  toggleRulers: 'Ctrl+R',
  toggleGuides: 'Ctrl+;',
  lockGuides: 'Ctrl+Alt+;',
  toggleGrid: "Ctrl+'",
  toggleOutline: 'Ctrl+Shift+O',
  export: 'Ctrl+E',
};

export const DEFAULT_EXPORT_DEFAULTS: ExportDefaults = {
  format: 'png',
  scale: 1,
  dpi: 300,
  pdfMode: 'rgb',
  outlineText: false,
  withBleed: false,
  transparent: false,
};

export const DEFAULT_PREFS: AppPrefs = {
  theme: 'light',
  lang: 'zh',
  density: 'comfortable',
  reducedMotion: false,
  defaultCanvasKey: 'free',
  undoDepth: 100,
  autosaveSeconds: 0,
  shortcuts: { ...DEFAULT_SHORTCUTS },
  showWelcome: true,
  exportDefaults: { ...DEFAULT_EXPORT_DEFAULTS },
};

const STORAGE_KEY = 'artverse.prefs.v1';

/* ------------------------------------------------------------------ 校验 / 归一化 */

const THEMES: readonly ThemeMode[] = ['light', 'dark', 'system'];
const LANGS: readonly Lang[] = ['zh', 'en'];
const DENSITIES: readonly UiDensity[] = ['compact', 'comfortable', 'spacious'];
const EXPORT_FORMATS: readonly ExportDefaults['format'][] = ['png', 'jpg', 'svg', 'pdf', 'dxf'];
const PDF_MODES: readonly ExportDefaults['pdfMode'][] = ['rgb', 'cmyk', 'vector'];
const CANVAS_KEYS = new Set(CANVAS_PRESETS.map((p) => p.key));

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function normalizeTheme(v: unknown): ThemeMode {
  return THEMES.includes(v as ThemeMode) ? (v as ThemeMode) : DEFAULT_PREFS.theme;
}

function normalizeLang(v: unknown): Lang {
  return LANGS.includes(v as Lang) ? (v as Lang) : DEFAULT_PREFS.lang;
}

function normalizeInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  const rounded = Math.round(n);
  return Math.min(max, Math.max(min, rounded));
}

function normalizeAutosave(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return normalizeInt(n, 5, 120, DEFAULT_PREFS.autosaveSeconds);
}

/** 只接受非空、长度合理的键位串；其余回落到默认值 */
function normalizeShortcuts(v: unknown): Record<string, string> {
  const out: Record<string, string> = { ...DEFAULT_SHORTCUTS };
  if (!isRecord(v)) return out;
  for (const [id, binding] of Object.entries(v)) {
    if (typeof binding !== 'string') continue;
    const b = binding.trim();
    if (!b || b.length > 48 || !/^[\x20-\x7e]+$/.test(b)) continue;
    out[id] = b;
  }
  // 保证表里列出的 action 一定有键位
  for (const action of SHORTCUT_ACTIONS) {
    if (!out[action.id]) out[action.id] = DEFAULT_SHORTCUTS[action.id] ?? '';
  }
  return out;
}

function normalizeExportDefaults(v: unknown): ExportDefaults {
  const src = isRecord(v) ? v : {};
  const scaleRaw = Number(src.scale);
  const scale: 1 | 2 | 3 = scaleRaw === 2 ? 2 : scaleRaw === 3 ? 3 : 1;
  return {
    format: EXPORT_FORMATS.includes(src.format as ExportDefaults['format'])
      ? (src.format as ExportDefaults['format'])
      : DEFAULT_EXPORT_DEFAULTS.format,
    scale,
    dpi: normalizeInt(src.dpi, 72, 600, DEFAULT_EXPORT_DEFAULTS.dpi),
    pdfMode: PDF_MODES.includes(src.pdfMode as ExportDefaults['pdfMode'])
      ? (src.pdfMode as ExportDefaults['pdfMode'])
      : DEFAULT_EXPORT_DEFAULTS.pdfMode,
    outlineText: typeof src.outlineText === 'boolean' ? src.outlineText : DEFAULT_EXPORT_DEFAULTS.outlineText,
    withBleed: typeof src.withBleed === 'boolean' ? src.withBleed : DEFAULT_EXPORT_DEFAULTS.withBleed,
    transparent: typeof src.transparent === 'boolean' ? src.transparent : DEFAULT_EXPORT_DEFAULTS.transparent,
  };
}

export function normalizePrefs(raw: unknown): AppPrefs {
  const src = isRecord(raw) ? raw : {};
  return {
    theme: normalizeTheme(src.theme),
    lang: normalizeLang(src.lang),
    density: DENSITIES.includes(src.density as UiDensity) ? (src.density as UiDensity) : DEFAULT_PREFS.density,
    reducedMotion: typeof src.reducedMotion === 'boolean' ? src.reducedMotion : DEFAULT_PREFS.reducedMotion,
    defaultCanvasKey: typeof src.defaultCanvasKey === 'string' && CANVAS_KEYS.has(src.defaultCanvasKey)
      ? src.defaultCanvasKey
      : DEFAULT_PREFS.defaultCanvasKey,
    undoDepth: normalizeInt(src.undoDepth, 20, 200, DEFAULT_PREFS.undoDepth),
    autosaveSeconds: normalizeAutosave(src.autosaveSeconds),
    shortcuts: normalizeShortcuts(src.shortcuts),
    showWelcome: typeof src.showWelcome === 'boolean' ? src.showWelcome : DEFAULT_PREFS.showWelcome,
    exportDefaults: normalizeExportDefaults(src.exportDefaults),
  };
}

function clonePrefs(p: AppPrefs): AppPrefs {
  return { ...p, shortcuts: { ...p.shortcuts }, exportDefaults: { ...p.exportDefaults } };
}

/** 将界面密度与减弱动效应用到 <html> 属性 */
export function applyUiPrefs(p: Pick<AppPrefs, 'density' | 'reducedMotion'>): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (!root || typeof root.setAttribute !== 'function') return;
  root.setAttribute('data-density', p.density);
  root.setAttribute('data-reduced-motion', p.reducedMotion ? '1' : '0');
}

/* ------------------------------------------------------------------ 持久化 */

export function loadPrefs(): AppPrefs {
  if (typeof window === 'undefined') return clonePrefs(DEFAULT_PREFS);
  try {
    const text = window.localStorage.getItem(STORAGE_KEY);
    if (!text) return clonePrefs(DEFAULT_PREFS);
    return normalizePrefs(JSON.parse(text) as unknown);
  } catch {
    return clonePrefs(DEFAULT_PREFS);
  }
}

export function savePrefs(p: AppPrefs): void {
  const next = normalizePrefs(p);
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 隐私模式 / 存储配额满：静默失败，本次会话内仍可用内存中的偏好
  }
}

export function resetPrefs(): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // 忽略
    }
  }
  applyTheme(DEFAULT_PREFS.theme);
}

/* ------------------------------------------------------------------ 主题 */

let systemThemeQuery: MediaQueryList | null = null;
let systemThemeListener: ((e: MediaQueryListEvent) => void) | null = null;

/**
 * 在 <html> 上写 data-theme（取值只会是 light/dark）。
 * system 时监听 prefers-color-scheme，系统切换深浅色会即时跟随。
 */
export function applyTheme(mode: ThemeMode): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  const root = document.documentElement;

  if (systemThemeQuery && systemThemeListener) {
    systemThemeQuery.removeEventListener('change', systemThemeListener);
    systemThemeQuery = null;
    systemThemeListener = null;
  }

  const setResolved = (dark: boolean) => {
    const resolved = dark ? 'dark' : 'light';
    root.setAttribute('data-theme', resolved);
    root.style.colorScheme = resolved;
  };

  if (mode === 'system') {
    if (typeof window.matchMedia !== 'function') {
      setResolved(false);
      return;
    }
    systemThemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
    setResolved(systemThemeQuery.matches);
    systemThemeListener = (e: MediaQueryListEvent) => setResolved(e.matches);
    systemThemeQuery.addEventListener('change', systemThemeListener);
    return;
  }

  setResolved(mode === 'dark');
}

/** 当前实际生效的深浅色（system 已解析），供需要时读取 */
export function getResolvedTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

/* ------------------------------------------------------------------ 快捷键 */

export function getShortcuts(): Record<string, string> {
  return { ...loadPrefs().shortcuts };
}

/** 事件里的按键 token：优先 e.code（不受输入法/Shift 符号影响），特殊键保留名字 */
const CODE_TOKENS: Record<string, string> = {
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  NumpadAdd: 'Num+',
  NumpadSubtract: 'Num-',
  NumpadMultiply: 'Num*',
  NumpadDivide: 'Num/',
  NumpadDecimal: 'Num.',
  NumpadEnter: 'Enter',
};

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock']);

export function keyTokenFromEvent(e: KeyboardEvent): string {
  const code = e.code ?? '';
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return `Num${code.slice(6)}`;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (CODE_TOKENS[code]) return CODE_TOKENS[code];
  const named = [
    'Delete',
    'Backspace',
    'Escape',
    'Enter',
    'Space',
    'Tab',
    'Insert',
    'Home',
    'End',
    'PageUp',
    'PageDown',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
  ];
  if (named.includes(code)) return code === 'Space' ? 'Space' : code;
  // 兜底：单字符 key；否则用 code（避免得到空串）
  if (e.key && e.key.length === 1) return e.key.toUpperCase();
  return code || String(e.key ?? '');
}

/** 纯修饰键按下 → true（捕获快捷键时用来跳过） */
export function isModifierOnly(e: KeyboardEvent): boolean {
  return MODIFIER_KEYS.has(e.key);
}

/** 把 keydown 事件转成持久化用的键位串，如 `Ctrl+Shift+G` */
export function shortcutFromEvent(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(keyTokenFromEvent(e));
  return parts.join('+');
}

interface ParsedBinding {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

function parseBinding(binding: string): ParsedBinding | null {
  if (typeof binding !== 'string') return null;
  // 小键盘加号序列化成 "Num+"/"Ctrl+Num+"，末尾的 + 属于键名而不是分隔符，
  // 直接 split('+') 会把它拆成 ["Num",""] → key="Num"，捕获后永远无法回放。
  let raw = binding.trim();
  let trailingPlus = false;
  if (raw.endsWith('+')) {
    raw = raw.slice(0, -1);
    trailingPlus = true;
  }
  const tokens = raw
    .split('+')
    .map((s) => s.trim())
    .filter(Boolean);
  if (tokens.length === 0) return null;
  const parsed: ParsedBinding = { ctrl: false, alt: false, shift: false, key: '' };
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === 'ctrl' || lower === 'cmd' || lower === 'meta' || lower === 'accel') parsed.ctrl = true;
    else if (lower === 'alt') parsed.alt = true;
    else if (lower === 'shift') parsed.shift = true;
    else if (/^[a-z]$/.test(token)) parsed.key = token.toUpperCase();
    else if (/^[a-z][a-z0-9]+$/.test(token)) parsed.key = token[0].toUpperCase() + token.slice(1);
    else parsed.key = token;
  }
  if (trailingPlus) parsed.key = 'Num+';
  return parsed.key ? parsed : null;
}

/** 判断 keydown 事件是否命中某个键位串 */
export function matchesShortcut(e: KeyboardEvent, binding: string): boolean {
  const parsed = parseBinding(binding);
  if (!parsed) return false;
  if (parsed.ctrl !== (e.ctrlKey || e.metaKey)) return false;
  if (parsed.alt !== e.altKey) return false;
  if (parsed.shift !== e.shiftKey) return false;
  return parsed.key === keyTokenFromEvent(e);
}

/** 显示用格式化，如 `Ctrl+Shift+G`、`Delete`、`V` */
export function formatShortcut(binding: string): string {
  if (typeof binding !== 'string' || binding.trim() === '') return '—';
  const tokens = binding
    .split('+')
    .map((s) => s.trim())
    .filter(Boolean);
  if (tokens.length === 0) return '—';
  const display: string[] = [];
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === 'ctrl' || lower === 'cmd' || lower === 'meta' || lower === 'accel') display.push('Ctrl');
    else if (lower === 'alt') display.push('Alt');
    else if (lower === 'shift') display.push('Shift');
    else display.push(token);
  }
  return display.join('+');
}

/* ------------------------------------------------------------------ 启动时套用主题 */

// 首次 import 即套用已保存主题，避免刷新后先闪一下浅色再变深（不依赖 main.tsx 额外调用）
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  try {
    applyTheme(loadPrefs().theme);
  } catch {
    // 忽略：极端环境下 localStorage / matchMedia 不可用
  }
}
