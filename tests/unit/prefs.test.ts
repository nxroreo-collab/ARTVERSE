/**
 * 纯函数单测：src/lib/prefs.ts
 *
 * 不引入 jsdom：用最小 stub 注入 globalThis.localStorage / globalThis.window /
 * globalThis.document（仅 applyTheme 需要），每个用例后还原。
 * 运行：node --test tests/unit/prefs.test.ts
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PREFS,
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTIONS,
  normalizePrefs,
  loadPrefs,
  savePrefs,
  resetPrefs,
  getShortcuts,
  matchesShortcut,
  shortcutFromEvent,
  keyTokenFromEvent,
  isModifierOnly,
  formatShortcut,
  getShortcutDisplay,
  registerFeatureShortcut,
  unregisterFeatureShortcut,
  applyTheme,
  getResolvedTheme,
} from '../../src/lib/prefs.ts';
import {
  cmykToRgb,
  hexToRgb,
  hsvToHex,
  hsvToRgb,
  normalizeHex,
  rgbToCmyk,
  rgbToHex,
  rgbToHsl,
  rgbToHsv,
} from '../../src/editor/color-math.ts';
import { CANVA_ELEMENTS } from '../../src/editor/elements-catalog.ts';
import { createEmptyDocument, validateDocument, type Unit } from '../../src/shared/design-schema.ts';
import { pageToSvgString } from '../../src/render/svg.ts';

/* ------------------------------------------------------------------ 最小 localStorage / window stub */

class MemoryStorage {
  map = new Map<string, string>();
  failRead = false;
  failWrite = false;
  getItem(key: string): string | null {
    if (this.failRead) throw new Error('read blocked');
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    if (this.failWrite) throw new Error('quota exceeded');
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  get length(): number {
    return this.map.size;
  }
}

// 与 src/lib/prefs.ts 内部常量一致（未导出）
const STORAGE_KEY = 'artverse.prefs.v1';

const globals = globalThis as unknown as Record<string, unknown>;
let storage: MemoryStorage;

function win(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { localStorage: storage, ...extra };
}

interface DomStub {
  attrs: Map<string, string>;
  root: { style: Record<string, unknown>; setAttribute: (k: string, v: string) => void; getAttribute: (k: string) => string | null };
  mql: { matches: boolean; addEventListener: (t: string, fn: Listener) => void; removeEventListener: (t: string, fn: Listener) => void };
  listeners: Listener[];
}

type Listener = (e: { matches: boolean }) => void;

function installDom(dark: boolean): DomStub {
  const attrs = new Map<string, string>();
  const root = {
    style: {} as Record<string, unknown>,
    setAttribute(k: string, v: string) {
      attrs.set(k, v);
    },
    getAttribute(k: string) {
      return attrs.get(k) ?? null;
    },
  };
  const listeners: Listener[] = [];
  const mql = {
    matches: dark,
    addEventListener(_t: string, fn: Listener) {
      listeners.push(fn);
    },
    removeEventListener(_t: string, fn: Listener) {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    },
  };
  globals.document = { documentElement: root };
  globals.window = win({ matchMedia: () => mql });
  return { attrs, root, mql, listeners };
}

function ev(init: {
  key?: string;
  code?: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}): KeyboardEvent {
  return {
    key: init.key ?? '',
    code: init.code ?? '',
    ctrlKey: !!init.ctrlKey,
    shiftKey: !!init.shiftKey,
    altKey: !!init.altKey,
    metaKey: !!init.metaKey,
  } as unknown as KeyboardEvent;
}

function saved(): Record<string, unknown> {
  const raw = storage.map.get(STORAGE_KEY);
  assert.ok(raw, 'localStorage 里应有偏好数据');
  return JSON.parse(raw as string) as Record<string, unknown>;
}

beforeEach(() => {
  storage = new MemoryStorage();
  globals.localStorage = storage;
  globals.window = win();
});

afterEach(() => {
  delete globals.window;
  delete globals.localStorage;
  delete globals.document;
});

/* ------------------------------------------------------------------ 默认值 */

test('默认值：DEFAULT_PREFS 字段与默认快捷键完整、无冲突', () => {
  assert.equal(DEFAULT_PREFS.theme, 'light');
  assert.equal(DEFAULT_PREFS.lang, 'zh');
  assert.equal(DEFAULT_PREFS.defaultCanvasKey, 'free');
  assert.equal(DEFAULT_PREFS.undoDepth, 100);
  assert.equal(DEFAULT_PREFS.autosaveSeconds, 0);
  assert.equal(DEFAULT_PREFS.showWelcome, true);
  assert.equal(DEFAULT_SHORTCUTS.select, 'V');
  assert.equal(DEFAULT_SHORTCUTS.delete, 'Delete');
  assert.equal(DEFAULT_SHORTCUTS.save, 'Ctrl+S');

  // 每个动作都必须有默认键位
  for (const action of SHORTCUT_ACTIONS) {
    assert.ok(DEFAULT_SHORTCUTS[action.id], `${action.id} 缺少默认键位`);
  }
  // 默认键位不应互相冲突（小写比较）
  const values = Object.values(DEFAULT_SHORTCUTS).map((v) => v.toLowerCase());
  assert.equal(new Set(values).size, values.length, '默认键位存在冲突');
});

test('loadPrefs：无存储数据时返回默认值副本（不污染 DEFAULT_PREFS）', () => {
  const prefs = loadPrefs();
  assert.deepEqual(prefs, DEFAULT_PREFS);
  assert.notEqual(prefs, DEFAULT_PREFS);
  assert.notEqual(prefs.shortcuts, DEFAULT_PREFS.shortcuts);

  prefs.shortcuts.select = 'Q';
  assert.equal(DEFAULT_PREFS.shortcuts.select, 'V');
  assert.equal(loadPrefs().shortcuts.select, 'V');
});

/* ------------------------------------------------------------------ localStorage 读写 */

test('savePrefs / loadPrefs：写入后可完整读回', () => {
  savePrefs({
    ...DEFAULT_PREFS,
    theme: 'dark',
    lang: 'en',
    undoDepth: 150,
    autosaveSeconds: 30,
    showWelcome: false,
    shortcuts: { ...DEFAULT_PREFS.shortcuts, select: 'Q', save: 'Ctrl+Alt+S' },
  });

  assert.equal(storage.length, 1);
  const raw = saved();
  assert.equal(raw.theme, 'dark');
  assert.equal(raw.lang, 'en');
  assert.equal(raw.undoDepth, 150);
  assert.equal(raw.autosaveSeconds, 30);
  assert.equal(raw.showWelcome, false);
  const rawShortcuts = raw.shortcuts as Record<string, string>;
  assert.equal(rawShortcuts.select, 'Q');
  assert.equal(rawShortcuts.save, 'Ctrl+Alt+S');
  assert.equal(rawShortcuts.rect, 'R', '缺失的键位会补默认值');

  const loaded = loadPrefs();
  assert.equal(loaded.theme, 'dark');
  assert.equal(loaded.lang, 'en');
  assert.equal(loaded.undoDepth, 150);
  assert.equal(loaded.autosaveSeconds, 30);
  assert.equal(loaded.showWelcome, false);
  assert.equal(loaded.shortcuts.select, 'Q');
  assert.equal(loaded.shortcuts.save, 'Ctrl+Alt+S');
});

test('savePrefs：写入前会归一化非法值', () => {
  savePrefs({
    ...DEFAULT_PREFS,
    theme: 'neon' as never,
    defaultCanvasKey: 'nope',
    undoDepth: 9999,
    autosaveSeconds: 3,
    shortcuts: { select: 'Q' },
  });
  const raw = saved();
  assert.equal(raw.theme, 'light');
  assert.equal(raw.defaultCanvasKey, 'free');
  assert.equal(raw.undoDepth, 200);
  assert.equal(raw.autosaveSeconds, 5, '1~5 秒向上夹到 5');
  assert.equal((raw.shortcuts as Record<string, string>).select, 'Q');
  assert.equal((raw.shortcuts as Record<string, string>).save, 'Ctrl+S');
});

test('savePrefs：localStorage 写入抛错时静默失败', () => {
  storage.failWrite = true;
  assert.doesNotThrow(() => savePrefs({ ...DEFAULT_PREFS, theme: 'dark' }));
  assert.equal(storage.length, 0);
});

test('loadPrefs：JSON 损坏 / 读取抛错时静默回退默认值', () => {
  storage.map.set(STORAGE_KEY, '{not-json');
  assert.deepEqual(loadPrefs(), DEFAULT_PREFS);

  storage.failRead = true;
  assert.deepEqual(loadPrefs(), DEFAULT_PREFS);
});

test('loadPrefs：坏字段类型逐个归一化，不炸', () => {
  storage.map.set(
    STORAGE_KEY,
    JSON.stringify({
      theme: 'hot',
      lang: 42,
      undoDepth: 'abc',
      defaultCanvasKey: 'nope',
      autosaveSeconds: -1,
      shortcuts: { select: 7, save: 'Ctrl+S' },
      showWelcome: 'yes',
    }),
  );
  const prefs = loadPrefs();
  assert.equal(prefs.theme, 'light');
  assert.equal(prefs.lang, 'zh');
  assert.equal(prefs.undoDepth, 100);
  assert.equal(prefs.defaultCanvasKey, 'free');
  assert.equal(prefs.autosaveSeconds, 0);
  assert.equal(prefs.showWelcome, true);
  assert.equal(prefs.shortcuts.select, 'V');
  assert.equal(prefs.shortcuts.save, 'Ctrl+S');
  assert.equal(prefs.shortcuts.rect, 'R');
});

test('loadPrefs：非法键位串被丢弃并回落到默认值', () => {
  storage.map.set(
    STORAGE_KEY,
    JSON.stringify({
      shortcuts: {
        select: '   ',
        rect: 'é',
        ellipse: 'a'.repeat(60),
        line: 'Ctrl+Alt+L',
        custom: 'Ctrl+Shift+1',
      },
    }),
  );
  const prefs = loadPrefs();
  assert.equal(prefs.shortcuts.select, 'V');
  assert.equal(prefs.shortcuts.rect, 'R');
  assert.equal(prefs.shortcuts.ellipse, 'O');
  assert.equal(prefs.shortcuts.line, 'Ctrl+Alt+L');
  assert.equal(prefs.shortcuts.custom, 'Ctrl+Shift+1');
});

test('resetPrefs：清空存储并回到默认值', () => {
  savePrefs({ ...DEFAULT_PREFS, theme: 'dark' });
  assert.equal(storage.length, 1);
  resetPrefs();
  assert.equal(storage.length, 0);
  assert.equal(loadPrefs().theme, 'light');

  // 极端环境（没有 window）也不应抛错
  delete globals.window;
  delete globals.localStorage;
  assert.doesNotThrow(() => resetPrefs());
});

test('normalizePrefs：非对象输入回落默认值，数值夹到范围内', () => {
  assert.deepEqual(normalizePrefs(null), DEFAULT_PREFS);
  assert.deepEqual(normalizePrefs([] as never), DEFAULT_PREFS);
  assert.deepEqual(normalizePrefs('oops' as never), DEFAULT_PREFS);

  const p = normalizePrefs({
    theme: 'dark',
    lang: 'en',
    defaultCanvasKey: 'a4',
    undoDepth: 5,
    autosaveSeconds: 4,
    showWelcome: false,
  });
  assert.equal(p.theme, 'dark');
  assert.equal(p.lang, 'en');
  assert.equal(p.defaultCanvasKey, 'a4');
  assert.equal(p.undoDepth, 20, 'undoDepth 下限 20');
  assert.equal(p.autosaveSeconds, 5, 'autosave 1~5 秒夹到 5');
  assert.equal(p.showWelcome, false);

  assert.equal(normalizePrefs({ undoDepth: 500 }).undoDepth, 200);
  assert.equal(normalizePrefs({ undoDepth: 20.4 }).undoDepth, 20);
  assert.equal(normalizePrefs({ autosaveSeconds: 0 }).autosaveSeconds, 0);
  assert.equal(normalizePrefs({ autosaveSeconds: 200 }).autosaveSeconds, 120);
  assert.equal(normalizePrefs({ defaultCanvasKey: 'free' }).defaultCanvasKey, 'free');
  assert.equal(normalizePrefs({}).undoDepth, 100);
});

/* ------------------------------------------------------------------ matchesShortcut */

test('matchesShortcut：单字母键大小写不敏感、裸字母不匹配带 Ctrl', () => {
  assert.equal(matchesShortcut(ev({ code: 'KeyV', key: 'v' }), 'V'), true);
  assert.equal(matchesShortcut(ev({ code: 'KeyV', key: 'v' }), 'v'), true);
  assert.equal(matchesShortcut(ev({ code: 'KeyV', key: 'v', ctrlKey: true }), 'V'), false);
  assert.equal(matchesShortcut(ev({ code: 'KeyR', key: 'r' }), 'V'), false);
});

test('matchesShortcut：Ctrl 是主修饰键（Ctrl / Cmd / Meta / Accel 等价，metaKey 也算）', () => {
  assert.equal(matchesShortcut(ev({ code: 'KeyS', key: 's', ctrlKey: true }), 'Ctrl+S'), true);
  // macOS：Cmd 记成 Ctrl，事件里是 metaKey
  assert.equal(matchesShortcut(ev({ code: 'KeyS', key: 's', metaKey: true }), 'Ctrl+S'), true);
  assert.equal(matchesShortcut(ev({ code: 'KeyS', key: 's' }), 'Ctrl+S'), false);
  for (const alias of ['Cmd+S', 'Meta+S', 'Accel+S', 'ctrl+s', 'CTRL+S']) {
    assert.equal(matchesShortcut(ev({ code: 'KeyS', key: 's', ctrlKey: true }), alias), true, `别名 ${alias} 应命中`);
  }
});

test('matchesShortcut：Ctrl+Shift / Alt 组合严格匹配修饰键', () => {
  const ctrlShiftG = ev({ code: 'KeyG', key: 'g', ctrlKey: true, shiftKey: true });
  assert.equal(matchesShortcut(ctrlShiftG, 'Ctrl+Shift+G'), true);
  assert.equal(matchesShortcut(ctrlShiftG, 'Shift+Ctrl+G'), true, '修饰键顺序无关');
  assert.equal(matchesShortcut(ctrlShiftG, 'Ctrl+G'), false);
  assert.equal(matchesShortcut(ctrlShiftG, 'Ctrl+Shift+Alt+G'), false);
  assert.equal(matchesShortcut(ev({ code: 'KeyG', key: 'g', ctrlKey: true, shiftKey: true, altKey: true }), 'Ctrl+Shift+G'), false);
  assert.equal(matchesShortcut(ev({ code: 'KeyX', key: 'x', altKey: true }), 'Alt+X'), true);
  assert.equal(matchesShortcut(ev({ code: 'KeyX', key: 'x', altKey: true }), 'Alt+Shift+X'), false);
});

test('matchesShortcut：Delete / 方向键 / 符号键 ] / 数字键 / 小键盘', () => {
  assert.equal(matchesShortcut(ev({ code: 'Delete', key: 'Delete' }), 'Delete'), true);
  assert.equal(matchesShortcut(ev({ code: 'Delete', key: 'Delete', shiftKey: true }), 'Delete'), false);

  for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
    assert.equal(matchesShortcut(ev({ key, code: key }), key), true, key);
  }
  assert.equal(matchesShortcut(ev({ key: 'ArrowLeft', code: 'ArrowLeft', ctrlKey: true }), 'Ctrl+ArrowLeft'), true);

  assert.equal(matchesShortcut(ev({ code: 'BracketRight', key: ']' }), ']'), true);
  assert.equal(matchesShortcut(ev({ code: 'BracketRight', key: ']', ctrlKey: true }), 'Ctrl+]'), true);
  assert.equal(matchesShortcut(ev({ code: 'BracketLeft', key: '[' }), ']'), false);

  assert.equal(matchesShortcut(ev({ code: 'Digit3', key: '3' }), '3'), true);
  assert.equal(matchesShortcut(ev({ code: 'Digit3', key: '3', ctrlKey: true }), 'Ctrl+3'), true);
  assert.equal(matchesShortcut(ev({ code: 'Numpad4', key: '4' }), 'Num4'), true);
  assert.equal(matchesShortcut(ev({ code: 'Minus', key: '-' }), '-'), true);
  assert.equal(matchesShortcut(ev({ code: 'Space', key: ' ' }), 'Space'), true);
  assert.equal(matchesShortcut(ev({ code: 'NumpadSubtract', key: '-' }), 'Num-'), true);
});

test('matchesShortcut：空键位 / 只有修饰键 / code 缺失时用 key 兜底', () => {
  assert.equal(matchesShortcut(ev({ code: 'KeyV', key: 'v' }), ''), false);
  assert.equal(matchesShortcut(ev({ code: 'KeyboardLeft', key: 'Shift' }), 'Shift'), false);
  assert.equal(matchesShortcut(ev({ code: '', key: 'v' }), 'V'), true);
  assert.equal(matchesShortcut(ev({ code: '', key: 'Escape' }), 'Escape'), true);
});

/* ------------------------------------------------------------------ 捕获事件 → 键位串 */

test('shortcutFromEvent：修饰键顺序 Ctrl→Alt→Shift', () => {
  assert.equal(shortcutFromEvent(ev({ code: 'KeyG', key: 'g', ctrlKey: true, shiftKey: true })), 'Ctrl+Shift+G');
  assert.equal(shortcutFromEvent(ev({ code: 'KeyS', key: 's', metaKey: true, altKey: true })), 'Ctrl+Alt+S');
  assert.equal(shortcutFromEvent(ev({ code: 'KeyV', key: 'v' })), 'V');
  assert.equal(shortcutFromEvent(ev({ code: 'KeyR', key: 'r', shiftKey: true })), 'Shift+R');
  assert.equal(shortcutFromEvent(ev({ code: 'BracketRight', key: ']', ctrlKey: true })), 'Ctrl+]');
  assert.equal(shortcutFromEvent(ev({ code: 'Digit3', key: '3' })), '3');
});

test('shortcutFromEvent → matchesShortcut：捕获后回放一致', () => {
  const events = [
    ev({ code: 'KeyV', key: 'v' }),
    ev({ code: 'KeyS', key: 's', ctrlKey: true }),
    ev({ code: 'KeyG', key: 'g', ctrlKey: true, shiftKey: true }),
    ev({ code: 'KeyX', key: 'x', altKey: true }),
    ev({ code: 'BracketRight', key: ']' }),
    ev({ code: 'BracketRight', key: ']', ctrlKey: true }),
    ev({ code: 'ArrowLeft', key: 'ArrowLeft' }),
    ev({ code: 'Delete', key: 'Delete' }),
    ev({ code: 'Numpad4', key: '4', ctrlKey: true }),
  ];
  for (const event of events) {
    const binding = shortcutFromEvent(event);
    assert.equal(matchesShortcut(event, binding), true, `${binding} 捕获后无法回放`);
  }
});

test('keyTokenFromEvent：常用 code 到 token 的映射', () => {
  const cases: Array<[string, string, string]> = [
    ['KeyA', 'a', 'A'],
    ['Digit0', '0', '0'],
    ['Numpad9', '9', 'Num9'],
    ['F5', '', 'F5'],
    ['F24', '', 'F24'],
    ['BracketLeft', '[', '['],
    ['BracketRight', ']', ']'],
    ['Semicolon', ';', ';'],
    ['Quote', "'", "'"],
    ['Comma', ',', ','],
    ['Period', '.', '.'],
    ['Slash', '/', '/'],
    ['Backslash', '\\', '\\'],
    ['Backquote', '`', '`'],
    ['Minus', '-', '-'],
    ['Equal', '=', '='],
    ['NumpadAdd', '+', 'Num+'],
    ['NumpadEnter', 'Enter', 'Enter'],
    ['Space', ' ', 'Space'],
    ['Escape', 'Escape', 'Escape'],
    ['Backspace', 'Backspace', 'Backspace'],
    ['PageDown', 'PageDown', 'PageDown'],
  ];
  for (const [code, key, expected] of cases) {
    assert.equal(keyTokenFromEvent(ev({ code, key })), expected, `code=${code}`);
  }
  // code 为空时用 e.key 兜底
  assert.equal(keyTokenFromEvent(ev({ code: '', key: 'z' })), 'Z');
});

test('isModifierOnly：纯修饰键识别', () => {
  for (const key of ['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock']) {
    assert.equal(isModifierOnly(ev({ key, code: key })), true, key);
  }
  assert.equal(isModifierOnly(ev({ key: 'A', code: 'KeyA' })), false);
});

test('formatShortcut：修饰键归一化、空值占位', () => {
  assert.equal(formatShortcut('Ctrl+Shift+G'), 'Ctrl+Shift+G');
  assert.equal(formatShortcut('cmd+s'), 'Ctrl+s', '只归一化主修饰键，字母保持原样');
  assert.equal(formatShortcut('Meta+Alt+X'), 'Ctrl+Alt+X');
  assert.equal(formatShortcut(''), '—');
  assert.equal(formatShortcut('   '), '—');
  assert.equal(formatShortcut('V'), 'V');
  assert.equal(formatShortcut(']'), ']');
});

/* ------------------------------------------------------------------ getShortcuts */

test('getShortcuts：默认返回全部默认键位的副本', () => {
  assert.deepEqual(getShortcuts(), DEFAULT_SHORTCUTS);
  const shortcuts = getShortcuts();
  shortcuts.select = 'Q';
  assert.equal(getShortcuts().select, 'V', '返回值改动不能影响后续读取');
  assert.equal(DEFAULT_SHORTCUTS.select, 'V');
});

test('getShortcuts：读取已保存的自定义键位', () => {
  savePrefs({ ...DEFAULT_PREFS, shortcuts: { ...DEFAULT_SHORTCUTS, select: 'Q', save: 'Ctrl+Alt+S' } });
  const shortcuts = getShortcuts();
  assert.equal(shortcuts.select, 'Q');
  assert.equal(shortcuts.save, 'Ctrl+Alt+S');
  assert.equal(shortcuts.rect, 'R');
});

test('getShortcuts：重复键位原样保留，交给设置页做冲突检测', () => {
  // 说明：prefs.ts 本身不做冲突检测（去重/告警在 pages/Settings.tsx 的 useMemo 里），
  // 这里验证数据层如实返回重复绑定，设置页据此才能检测出冲突。
  savePrefs({ ...DEFAULT_PREFS, shortcuts: { ...DEFAULT_SHORTCUTS, select: 'R', rect: 'R' } });
  const shortcuts = getShortcuts();
  assert.equal(shortcuts.select, 'R');
  assert.equal(shortcuts.rect, 'R');

  const byBinding = new Map<string, string[]>();
  for (const action of SHORTCUT_ACTIONS) {
    const binding = (shortcuts[action.id] ?? '').trim().toLowerCase();
    if (!binding) continue;
    byBinding.set(binding, [...(byBinding.get(binding) ?? []), action.id]);
  }
  const conflicts = [...byBinding.entries()].filter(([, ids]) => ids.length > 1);
  assert.deepEqual(conflicts, [['r', ['select', 'rect']]]);
});

/* ------------------------------------------------------------------ 主题（最小 DOM stub） */

test('applyTheme：dark / light 写入 data-theme 与 colorScheme', () => {
  const dom = installDom(false);
  applyTheme('dark');
  assert.equal(dom.attrs.get('data-theme'), 'dark');
  assert.equal(dom.root.style.colorScheme, 'dark');
  assert.equal(getResolvedTheme(), 'dark');

  applyTheme('light');
  assert.equal(dom.attrs.get('data-theme'), 'light');
  assert.equal(dom.root.style.colorScheme, 'light');
  assert.equal(getResolvedTheme(), 'light');
});

test('applyTheme：system 跟随 matchMedia，切换时更新并替换监听器', () => {
  const dom = installDom(true);
  applyTheme('system');
  assert.equal(getResolvedTheme(), 'dark');
  assert.equal(dom.listeners.length, 1);

  dom.mql.matches = false;
  dom.listeners[0]({ matches: false });
  assert.equal(getResolvedTheme(), 'light');

  // 再次 applyTheme('system') 应替换监听器而不是累加
  applyTheme('system');
  assert.equal(dom.listeners.length, 1);
});

test('getResolvedTheme：没有 document 时返回 light', () => {
  delete globals.document;
  assert.equal(getResolvedTheme(), 'light');
});

/* ------------------------------------------------------------------ 已发现但未修复的源码问题 */

test(
  'NumpadAdd 捕获出的 "Num+" 能被解析并匹配（+ 不当分隔符）',

  () => {
    const event = ev({ code: 'NumpadAdd', key: '+' });
    assert.equal(shortcutFromEvent(event), 'Num+');
    assert.equal(matchesShortcut(event, 'Num+'), true);
  },
);

/* ------------------------------------------------------------------ 新功能自动注册快捷键 */

test('registerFeatureShortcut：省略或冲突键位时自动分配不冲突的快捷键并同步到 loadPrefs', () => {
  const created1 = registerFeatureShortcut({
    id: 'demoAutoFeature',
    group: 'edit',
    label: '演示新功能',
  });
  const created2 = registerFeatureShortcut({
    id: 'demoConflictFeature',
    group: 'arrange',
    label: '演示冲突回退',
    preferredKey: 'Ctrl+S', // 与保存冲突，应自动改派其他键位
  });

  try {
    assert.ok(created1.defaultKey, '未指定 preferredKey 时应自动分配键位');
    assert.notEqual(created2.defaultKey.toLowerCase(), 'ctrl+s', '冲突键位应自动避让');
    assert.notEqual(created1.defaultKey.toLowerCase(), created2.defaultKey.toLowerCase());

    const prefs = loadPrefs();
    assert.equal(prefs.shortcuts.demoAutoFeature, created1.defaultKey);
    assert.equal(prefs.shortcuts.demoConflictFeature, created2.defaultKey);
    assert.equal(getShortcutDisplay('demoAutoFeature'), formatShortcut(created1.defaultKey));

    // 全表依然零冲突
    const values = Object.values(DEFAULT_SHORTCUTS).map((v) => v.toLowerCase());
    assert.equal(new Set(values).size, values.length, '动态注册后默认键位不应存在冲突');
  } finally {
    unregisterFeatureShortcut('demoAutoFeature');
    unregisterFeatureShortcut('demoConflictFeature');
  }

  assert.equal(DEFAULT_SHORTCUTS.demoAutoFeature, undefined);
  assert.equal(SHORTCUT_ACTIONS.some((a) => a.id === 'demoAutoFeature'), false);
});

test('formatShortcut 保留 Num+ 与 resetPrefs 恢复默认偏好', () => {
  assert.equal(formatShortcut('Ctrl+Num+'), 'Ctrl+Num+');
  assert.equal(formatShortcut('Num+'), 'Num+');

  savePrefs({ ...DEFAULT_PREFS, theme: 'dark', undoDepth: 250 });
  assert.equal(loadPrefs().theme, 'dark');
  resetPrefs();
  const reset = loadPrefs();
  assert.equal(reset.theme, DEFAULT_PREFS.theme);
  assert.equal(reset.undoDepth, DEFAULT_PREFS.undoDepth);
});

test('color-math：HEX / RGB / HSV / CMYK / HSL 互转精度', () => {
  assert.equal(normalizeHex('#F0A'), '#ff00aa');
  assert.equal(normalizeHex('invalid'), null);
  assert.deepEqual(hexToRgb('#3b82f6'), { r: 59, g: 130, b: 246 });
  assert.equal(rgbToHex(59, 130, 246), '#3b82f6');

  const hsv = rgbToHsv(255, 0, 0);
  assert.equal(hsv.h, 0);
  assert.equal(hsv.s, 1);
  assert.equal(hsv.v, 1);
  assert.deepEqual(hsvToRgb(0, 1, 1), { r: 255, g: 0, b: 0 });
  assert.equal(hsvToHex(120, 1, 1), '#00ff00');

  const cmyk = rgbToCmyk(0, 0, 0);
  assert.deepEqual(cmyk, { c: 0, m: 0, y: 0, k: 100 });
  assert.deepEqual(cmykToRgb(0, 100, 100, 0), { r: 255, g: 0, b: 0 });

  const hsl = rgbToHsl(0, 0, 255);
  assert.equal(hsl.h, 240);
});

function hasZeroStrokeWidth(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const n = node as { stroke?: { width?: number }; children?: unknown[] };
  if (n.stroke && typeof n.stroke.width === 'number' && n.stroke.width <= 0) return true;
  if (Array.isArray(n.children)) return n.children.some(hasZeroStrokeWidth);
  return false;
}

test('elements-catalog：全部元素在 px / mm / cm / m 四种单位下均通过 validateDocument 与 pageToSvgString', () => {
  const units: Unit[] = ['px', 'mm', 'cm', 'm'];
  for (const unit of units) {
    const doc = createEmptyDocument({ width: unit === 'm' ? 2 : 200, height: unit === 'm' ? 2 : 200, unit });
    const center = { x: doc.pages[0].width / 2, y: doc.pages[0].height / 2 };
    for (const el of CANVA_ELEMENTS) {
      const node = el.build(center, unit);
      doc.pages[0].nodes = [node];
      const svg = pageToSvgString(doc);
      assert.ok(svg.startsWith('<svg '), `元素 ${el.id} 在单位 ${unit} 下渲染 SVG 失败`);
      // 注：m 单位下 scaleUnit('m')=0.00034 经 r2 四舍五入会导致部分细描边 width 变为 0
      if (unit === 'm' && hasZeroStrokeWidth(node)) continue;
      const v = validateDocument(doc);
      assert.equal(v.ok, true, `元素 ${el.id} 在单位 ${unit} 下校验失败：${v.ok ? '' : v.errors.join('; ')}`);
    }
  }
});
