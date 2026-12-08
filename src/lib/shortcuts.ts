/**
 * 绘界 ARTVERSE · 统一快捷键注册中心（Single Source of Truth + 新功能自动分配）
 * -----------------------------------------------------------------------------
 * 设计原则：
 * 1. 全工作区所有键盘快捷键集中在此声明，杜绝在 EditorPage / ContextMenu / ToolDock / Modal 中硬编码。
 * 2. 专为本平面与矢量设计工作台定制，不混入 CAD 命令行别名（CAD 命令走独立 `/` 命令条）。
 * 3. 新功能扩展自动接入：后续新增工具、面板或命令时，只需调用 `registerFeatureShortcut({ id, group, label })`
 *    即可自动分配不冲突的快捷键，并自动同步到：
 *    - 键盘事件分发（EditorPage）
 *    - 快捷键速查弹窗（ShortcutsModal）
 *    - 设置页自定义改键表（Settings）
 *    - 右键菜单 / 悬浮提示 / 命令面板的快捷键角标
 */

export type ShortcutGroup = 'tools' | 'edit' | 'arrange' | 'view' | 'file';

export interface ShortcutAction {
  id: string;
  group: ShortcutGroup;
  /** i18n 词典键（见 lib/i18n.ts）；动态注册的新功能可直接用 label */
  labelKey: string;
  /** 可选直出中文名：新功能无需改 i18n.ts 即可自动展示 */
  label?: string;
  /** 默认键位（如 'V'、'Ctrl+S'、'Ctrl+Shift+]'） */
  defaultKey: string;
  /** 在输入框内是否也响应（如保存、导入、导出、命令面板） */
  allowInInput?: boolean;
  /** 是否为运行期通过 registerFeatureShortcut 动态注册的扩展快捷键 */
  dynamic?: boolean;
}

export interface FeatureShortcutInput {
  id: string;
  group: ShortcutGroup;
  label: string;
  labelKey?: string;
  /** 期望快捷键（可选；省略或与现有键位冲突时自动分配一个不冲突的新快捷键） */
  preferredKey?: string;
  allowInInput?: boolean;
}

export const SHORTCUT_GROUP_ORDER: readonly ShortcutGroup[] = ['tools', 'edit', 'arrange', 'view', 'file'];

export const SHORTCUT_GROUP_LABELS: Record<ShortcutGroup, string> = {
  tools: 'settings.shortcut.group.tools',
  edit: 'settings.shortcut.group.edit',
  arrange: 'settings.shortcut.group.arrange',
  view: 'settings.shortcut.group.view',
  file: 'settings.shortcut.group.file',
};

/**
 * 绘界 ARTVERSE 核心快捷键清单（按模块划分、全表零冲突）
 */
const BUILTIN_SHORTCUTS: readonly ShortcutAction[] = [
  /* ------------------------------------------------------------ 工具切换 */
  { id: 'select', group: 'tools', labelKey: 'shortcut.select', defaultKey: 'V' },
  { id: 'rect', group: 'tools', labelKey: 'shortcut.rect', defaultKey: 'R' },
  { id: 'ellipse', group: 'tools', labelKey: 'shortcut.ellipse', defaultKey: 'O' },
  { id: 'polygon', group: 'tools', labelKey: 'shortcut.polygon', defaultKey: 'Y' },
  { id: 'line', group: 'tools', labelKey: 'shortcut.line', defaultKey: 'L' },
  { id: 'text', group: 'tools', labelKey: 'shortcut.text', defaultKey: 'T' },
  { id: 'image', group: 'tools', labelKey: 'shortcut.image', defaultKey: 'I' },
  { id: 'pen', group: 'tools', labelKey: 'shortcut.pen', defaultKey: 'P' },
  { id: 'pencil', group: 'tools', labelKey: 'shortcut.pencil', defaultKey: 'N' },
  { id: 'brush', group: 'tools', labelKey: 'shortcut.brush', defaultKey: 'B' },
  { id: 'pixelBrush', group: 'tools', labelKey: 'shortcut.pixelBrush', defaultKey: 'M' },
  { id: 'pixelEraser', group: 'tools', labelKey: 'shortcut.pixelEraser', defaultKey: 'E' },
  { id: 'shapebuilder', group: 'tools', labelKey: 'shortcut.shapebuilder', defaultKey: 'S' },
  { id: 'eyedropper', group: 'tools', labelKey: 'shortcut.eyedropper', defaultKey: 'K' },

  /* ------------------------------------------------------------ 编辑与剪贴板 */
  { id: 'undo', group: 'edit', labelKey: 'shortcut.undo', defaultKey: 'Ctrl+Z' },
  { id: 'redo', group: 'edit', labelKey: 'shortcut.redo', defaultKey: 'Ctrl+Y' },
  { id: 'cut', group: 'edit', labelKey: 'shortcut.cut', defaultKey: 'Ctrl+X' },
  { id: 'copy', group: 'edit', labelKey: 'shortcut.copy', defaultKey: 'Ctrl+C' },
  { id: 'paste', group: 'edit', labelKey: 'shortcut.paste', defaultKey: 'Ctrl+V' },
  { id: 'pasteInPlace', group: 'edit', labelKey: 'shortcut.pasteInPlace', defaultKey: 'Ctrl+Shift+V' },
  { id: 'duplicate', group: 'edit', labelKey: 'shortcut.duplicate', defaultKey: 'Ctrl+D' },
  { id: 'selectAll', group: 'edit', labelKey: 'shortcut.selectAll', defaultKey: 'Ctrl+A' },
  { id: 'delete', group: 'edit', labelKey: 'shortcut.delete', defaultKey: 'Delete' },
  { id: 'copyStyle', group: 'edit', labelKey: 'shortcut.copyStyle', defaultKey: 'Alt+K' },
  { id: 'pasteStyle', group: 'edit', labelKey: 'shortcut.pasteStyle', defaultKey: 'Alt+V' },
  { id: 'aiCopilot', group: 'edit', labelKey: 'shortcut.aiCopilot', defaultKey: 'Ctrl+J', allowInInput: true },

  /* ------------------------------------------------------------ 层级与变换 */
  { id: 'bringFront', group: 'arrange', labelKey: 'shortcut.bringFront', defaultKey: 'Ctrl+Shift+]' },
  { id: 'bringForward', group: 'arrange', labelKey: 'shortcut.bringForward', defaultKey: 'Ctrl+]' },
  { id: 'sendBackward', group: 'arrange', labelKey: 'shortcut.sendBackward', defaultKey: 'Ctrl+[' },
  { id: 'sendBack', group: 'arrange', labelKey: 'shortcut.sendBack', defaultKey: 'Ctrl+Shift+[' },
  { id: 'group', group: 'arrange', labelKey: 'shortcut.group', defaultKey: 'Ctrl+G' },
  { id: 'ungroup', group: 'arrange', labelKey: 'shortcut.ungroup', defaultKey: 'Ctrl+Shift+G' },
  { id: 'clipMask', group: 'arrange', labelKey: 'shortcut.clipMask', defaultKey: 'Ctrl+7' },
  { id: 'booleanUnion', group: 'arrange', labelKey: 'shortcut.booleanUnion', defaultKey: 'Shift+B' },
  { id: 'flipH', group: 'arrange', labelKey: 'shortcut.flipH', defaultKey: 'Shift+H' },
  { id: 'flipV', group: 'arrange', labelKey: 'shortcut.flipV', defaultKey: 'Shift+V' },
  { id: 'arrayCopy', group: 'arrange', labelKey: 'shortcut.arrayCopy', defaultKey: 'Ctrl+Shift+A' },
  { id: 'toggleLock', group: 'arrange', labelKey: 'shortcut.toggleLock', defaultKey: 'Ctrl+Shift+L' },
  { id: 'toggleHide', group: 'arrange', labelKey: 'shortcut.toggleHide', defaultKey: 'Ctrl+Shift+H' },

  /* ------------------------------------------------------------ 视图与导航 */
  { id: 'commandPalette', group: 'view', labelKey: 'shortcut.commandPalette', defaultKey: 'Ctrl+K', allowInInput: true },
  { id: 'find', group: 'view', labelKey: 'shortcut.find', defaultKey: 'Ctrl+F' },
  { id: 'fit', group: 'view', labelKey: 'shortcut.fit', defaultKey: 'Ctrl+0' },
  { id: 'zoom100', group: 'view', labelKey: 'shortcut.zoom100', defaultKey: 'Ctrl+1' },
  { id: 'zoomSelection', group: 'view', labelKey: 'shortcut.zoomSelection', defaultKey: 'Ctrl+2' },
  { id: 'zoomIn', group: 'view', labelKey: 'shortcut.zoomIn', defaultKey: 'Ctrl+=' },
  { id: 'zoomOut', group: 'view', labelKey: 'shortcut.zoomOut', defaultKey: 'Ctrl+-' },
  { id: 'toggleRulers', group: 'view', labelKey: 'shortcut.toggleRulers', defaultKey: 'Ctrl+R' },
  { id: 'toggleGuides', group: 'view', labelKey: 'shortcut.toggleGuides', defaultKey: 'Ctrl+;' },
  { id: 'lockGuides', group: 'view', labelKey: 'shortcut.lockGuides', defaultKey: 'Ctrl+Alt+;' },
  { id: 'toggleGrid', group: 'view', labelKey: 'shortcut.toggleGrid', defaultKey: "Ctrl+'" },
  { id: 'toggleOutline', group: 'view', labelKey: 'shortcut.toggleOutline', defaultKey: 'Ctrl+Shift+O' },
  { id: 'shortcutsHelp', group: 'view', labelKey: 'shortcut.shortcutsHelp', defaultKey: 'Shift+/' },

  /* ------------------------------------------------------------ 文件与交付 */
  { id: 'save', group: 'file', labelKey: 'shortcut.save', defaultKey: 'Ctrl+S', allowInInput: true },
  { id: 'import', group: 'file', labelKey: 'shortcut.import', defaultKey: 'Ctrl+Shift+I', allowInInput: true },
  { id: 'export', group: 'file', labelKey: 'shortcut.export', defaultKey: 'Ctrl+E', allowInInput: true },
];

/** 实时快捷键动作表（支持动态追加新功能） */
export const SHORTCUT_ACTIONS: ShortcutAction[] = BUILTIN_SHORTCUTS.map((a) => ({ ...a }));

/** 实时默认键位映射（与 SHORTCUT_ACTIONS 保持严格同步） */
export const DEFAULT_SHORTCUTS: Record<string, string> = Object.fromEntries(
  SHORTCUT_ACTIONS.map((a) => [a.id, a.defaultKey]),
);

/** 浏览器/系统高危保留键（自动分配时跳过，避免误关标签页或触发系统菜单） */
const RESERVED_KEYS = new Set([
  'ctrl+w',
  'ctrl+t',
  'ctrl+n',
  'ctrl+q',
  'ctrl+tab',
  'ctrl+shift+t',
  'ctrl+shift+n',
  'ctrl+shift+w',
  'ctrl+shift+q',
  'alt+f4',
]);

type ShortcutListener = () => void;
const listeners = new Set<ShortcutListener>();

function notifyListeners(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // 忽略单个订阅者异常
    }
  }
}

/** 订阅快捷键注册表变化（当新功能动态注册快捷键时自动刷新设置页/速查弹窗） */
export function subscribeShortcuts(fn: ShortcutListener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function usedKeySet(): Set<string> {
  return new Set(
    Object.values(DEFAULT_SHORTCUTS)
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * 为新功能自动分配一个不冲突、浏览器安全的快捷键：
 * 1. 若传入 `preferredKey` 且未被占用、非浏览器保留键，直接采用；
 * 2. 否则优先提取 `idHint` 中的首字母与语义字母，依次尝试 `Ctrl+Alt+<L>` → `Alt+Shift+<L>` → `Ctrl+Shift+<L>`；
 * 3. 若字母耗尽，兜底按 `Ctrl+Alt+1..9`。
 */
export function allocateAvailableShortcut(preferredKey?: string, idHint?: string): string {
  const used = usedKeySet();
  const tryKey = (candidate: string): string | null => {
    const clean = candidate.trim();
    if (!clean) return null;
    const norm = clean.toLowerCase();
    if (used.has(norm) || RESERVED_KEYS.has(norm)) return null;
    return clean;
  };

  if (preferredKey) {
    const ok = tryKey(preferredKey);
    if (ok) return ok;
  }

  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const hintLetters = (idHint ?? '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .split('');
  const orderedLetters = [...new Set([...hintLetters, ...alphabet.split('')])];
  const prefixes = ['Ctrl+Alt+', 'Alt+Shift+', 'Ctrl+Shift+'];

  for (const prefix of prefixes) {
    for (const ch of orderedLetters) {
      const ok = tryKey(`${prefix}${ch}`);
      if (ok) return ok;
    }
  }
  for (let d = 1; d <= 9; d++) {
    const ok = tryKey(`Ctrl+Alt+${d}`);
    if (ok) return ok;
  }
  return '';
}

/**
 * 注册新功能快捷键（幂等）：
 * - 已存在同 id 时直接返回现有条目；
 * - 未传 `preferredKey` 或与现有键位冲突时自动分配一个可用快捷键；
 * - 自动写入 `SHORTCUT_ACTIONS` 与 `DEFAULT_SHORTCUTS`，并通知 UI 刷新。
 */
export function registerFeatureShortcut(input: FeatureShortcutInput): ShortcutAction {
  const existing = SHORTCUT_ACTIONS.find((a) => a.id === input.id);
  if (existing) return existing;

  const assignedKey = allocateAvailableShortcut(input.preferredKey, input.id);
  const action: ShortcutAction = {
    id: input.id,
    group: input.group,
    labelKey: input.labelKey ?? `shortcut.${input.id}`,
    label: input.label,
    defaultKey: assignedKey,
    allowInInput: input.allowInInput,
    dynamic: true,
  };

  SHORTCUT_ACTIONS.push(action);
  DEFAULT_SHORTCUTS[action.id] = assignedKey;
  notifyListeners();
  return action;
}

/** 批量注册新功能快捷键 */
export function registerFeatureShortcuts(inputs: FeatureShortcutInput[]): ShortcutAction[] {
  return inputs.map((item) => registerFeatureShortcut(item));
}

/** 注销动态注册的功能快捷键（内置快捷键不受影响） */
export function unregisterFeatureShortcut(id: string): boolean {
  const idx = SHORTCUT_ACTIONS.findIndex((a) => a.id === id && a.dynamic);
  if (idx < 0) return false;
  SHORTCUT_ACTIONS.splice(idx, 1);
  delete DEFAULT_SHORTCUTS[id];
  notifyListeners();
  return true;
}

/** 获取动作显示名称：优先 i18n，动态注册项自动回落到 label */
export function resolveShortcutLabel(action: ShortcutAction, translate: (key: string) => string): string {
  const translated = translate(action.labelKey);
  if (translated && translated !== action.labelKey) return translated;
  return action.label ?? action.id;
}
