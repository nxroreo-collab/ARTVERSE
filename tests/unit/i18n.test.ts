/**
 * i18n 单测：src/lib/i18n.ts
 *
 * 覆盖：
 * - ZH / EN 键集合完全一致、无空值、源码级无重复 key；
 * - App 导航 key 齐全（并检查核心界面里所有 t('...') 字面量 key 都能解析）；
 * - t() 在 zh / en 下返回词典值（非 key 本身），中文默认文案与现状一致（E2E 依赖）；
 * - 缺失 key 的 fallback：自定义 fallback → key 本身；英文缺条目回落中文；
 * - 没有 window（Node 环境）时默认语言为 zh。
 *
 * 不引入 jsdom：用最小 localStorage / window stub 注入语言偏好。
 * 运行：node --test tests/unit/i18n.test.ts
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { EN, LANGS, ZH, getLang, hasTranslation, t } from '../../src/lib/i18n.ts';

/** 与 src/lib/prefs.ts 内部常量一致（未导出） */
const STORAGE_KEY = 'artverse.prefs.v1';

class MemoryStorage {
  map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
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

const globals = globalThis as unknown as Record<string, unknown>;

function setLang(lang: 'zh' | 'en'): void {
  const storage = new MemoryStorage();
  storage.map.set(STORAGE_KEY, JSON.stringify({ lang }));
  globals.localStorage = storage;
  globals.window = { localStorage: storage };
}

beforeEach(() => {
  delete globals.window;
  delete globals.localStorage;
  delete globals.document;
});

afterEach(() => {
  delete globals.window;
  delete globals.localStorage;
  delete globals.document;
});

/** 从 i18n.ts 源码里按 const 块提取 key，用于检测“对象字面量重复 key”（运行时会后者覆盖前者） */
function sourceKeys(header: string): string[] {
  const source = readFileSync(new URL('../../src/lib/i18n.ts', import.meta.url), 'utf8');
  const start = source.indexOf(header);
  assert.ok(start >= 0, `i18n.ts 中找不到块：${header}`);
  const open = source.indexOf('{', start);
  const end = source.indexOf('\n};', open);
  assert.ok(open >= 0 && end > open, `i18n.ts 中找不到块结束：${header}`);
  const body = source.slice(open + 1, end);
  return [...body.matchAll(/^\s*'([^']+)'\s*:/gm)].map((m) => m[1]);
}

function duplicates(keys: string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) dup.add(key);
    seen.add(key);
  }
  return [...dup];
}

/** 从界面源码里抓所有 t('...') / t("...") 字面量 key，确保都能在词典里解析 */
function literalTKeys(file: string): string[] {
  const source = readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8');
  const keys = new Set<string>();
  for (const match of source.matchAll(/\bt\(\s*(['"])([^'"]+)\1/g)) {
    if (match[2]) keys.add(match[2]);
  }
  return [...keys];
}

/* ------------------------------------------------------------------ 词典一致性 */

test('ZH / EN 键集合完全一致，没有空值', () => {
  const zhKeys = Object.keys(ZH).sort();
  const enKeys = Object.keys(EN).sort();
  assert.deepEqual(enKeys, zhKeys, '中英词条 key 必须一一对应');

  // 词典规模：现有 300+ 词条，补齐核心界面后不应缩水
  assert.ok(zhKeys.length >= 300, `词条数量异常：${zhKeys.length}`);
  assert.ok(enKeys.length >= 300, `词条数量异常：${enKeys.length}`);

  for (const key of zhKeys) {
    assert.equal(typeof ZH[key], 'string', `${key} 中文词条不是字符串`);
    assert.ok((ZH[key] ?? '').trim().length > 0, `${key} 中文词条为空`);
    assert.equal(typeof EN[key], 'string', `${key} 英文词条不是字符串`);
    assert.ok((EN[key] ?? '').trim().length > 0, `${key} 英文词条为空`);
  }
});

test('词典源码里没有重复 key（重复会被运行时静默覆盖）', () => {
  const zhSource = sourceKeys('export const ZH: Record<string, string> =');
  const enSource = sourceKeys('export const EN: Record<string, string> =');

  assert.deepEqual(duplicates(zhSource), [], 'ZH 存在重复 key');
  assert.deepEqual(duplicates(enSource), [], 'EN 存在重复 key');

  // 源码解析出的 key 数必须与运行时对象一致，防止正则漏匹配掩盖重复
  assert.equal(zhSource.length, Object.keys(ZH).length, 'ZH 源码 key 数与运行时不一致');
  assert.equal(enSource.length, Object.keys(EN).length, 'EN 源码 key 数与运行时不一致');
});

test('词典含占位符的 key 在中英两边都保留同一占位符', () => {
  const placeholders: Record<string, string> = {
    'projects.countHint': '{count}',
    'templates.created': '{name}',
    'templates.createdNamed': '{name}',
    'templates.delete.message': '{name}',
    'templates.sourceDesign': '{id}',
    'assets.cleared': '{count}',
    'assets.forceCleared': '{count}',
    'assets.partialReferenced.body': '{msg}',
    'assets.delete.message': '{name}',
    'assets.referenced.body': '{msg}',
    'assets.similarHint': '{count}',
  };
  for (const [key, placeholder] of Object.entries(placeholders)) {
    assert.ok(ZH[key]?.includes(placeholder), `ZH ${key} 缺少占位符 ${placeholder}`);
    assert.ok(EN[key]?.includes(placeholder), `EN ${key} 缺少占位符 ${placeholder}`);
  }
});

/* ------------------------------------------------------------------ 导航 key */

test('App 导航 key 齐全，且 App.tsx 中所有 t() 字面量 key 都能解析', () => {
  const navKeys = [
    'nav.group.create',
    'nav.group.ecosystem',
    'nav.workbench',
    'nav.projects',
    'nav.templates',
    'nav.batch',
    'nav.assets',
    'nav.ai',
    'nav.brand',
    'nav.openapi',
    'nav.settings',
    'nav.soon',
  ];
  for (const key of navKeys) {
    assert.ok(key in ZH, `ZH 缺少导航 key：${key}`);
    assert.ok(key in EN, `EN 缺少导航 key：${key}`);
  }

  const appKeys = literalTKeys('App.tsx');
  assert.ok(appKeys.length >= 5, `App.tsx 中 t() 调用过少：${appKeys.length}`);
  for (const key of appKeys) {
    assert.ok(key in ZH, `App.tsx 使用了不存在的中文 key：${key}`);
    assert.ok(key in EN, `App.tsx 使用了不存在的英文 key：${key}`);
  }
});

test('核心界面源码中所有 t() 字面量 key 都在中英词典里', () => {
  const coreFiles = ['App.tsx', 'pages/Dashboard.tsx', 'pages/Projects.tsx', 'pages/Templates.tsx', 'pages/Assets.tsx'];
  let total = 0;
  for (const file of coreFiles) {
    const keys = literalTKeys(file);
    total += keys.length;
    assert.ok(keys.length > 0, `${file} 没有接入任何 t() 调用`);
    for (const key of keys) {
      assert.ok(hasTranslation(key), `${file} 使用了不存在的 key：${key}`);
      assert.ok((ZH[key] ?? '').trim().length > 0, `${file} 的 key ${key} 中文词条为空`);
      assert.ok((EN[key] ?? '').trim().length > 0, `${file} 的 key ${key} 英文词条为空`);
    }
  }
  assert.ok(total >= 120, `核心界面 t() 调用总数偏少：${total}`);
});

/* ------------------------------------------------------------------ t() 行为 */

test('t()：zh / en 下返回词典值而不是 key 本身', () => {
  setLang('zh');
  assert.equal(getLang(), 'zh');
  assert.equal(t('nav.workbench'), '工作台');
  assert.equal(t('app.edition'), '全能创作版');

  setLang('en');
  assert.equal(getLang(), 'en');
  assert.equal(t('nav.workbench'), 'Workbench');
  assert.equal(t('app.settings'), 'Settings');

  setLang('zh');
  for (const key of Object.keys(ZH)) {
    assert.equal(t(key, '__fallback__'), ZH[key], `ZH 词条不一致：${key}`);
  }
  setLang('en');
  for (const key of Object.keys(EN)) {
    assert.equal(t(key, '__fallback__'), EN[key], `EN 词条不一致：${key}`);
  }
});

test('t() fallback：缺失 key 用自定义 fallback，再退回 key 本身；英文缺条目回落中文', () => {
  setLang('zh');
  assert.equal(t('__missing.key__'), '__missing.key__');
  assert.equal(t('__missing.key__', '兜底文案'), '兜底文案');

  // 英文词典缺条目时回落到中文，保证不会出现空字符串
  setLang('en');
  assert.equal(getLang(), 'en');
  const zhOnlyKey = '__test.zhOnly__';
  ZH[zhOnlyKey] = '仅中文';
  try {
    assert.equal(t(zhOnlyKey), '仅中文');
    assert.equal(t(zhOnlyKey, '__fallback__'), '仅中文');
  } finally {
    delete ZH[zhOnlyKey];
  }
  assert.equal(t('__missing.key__', 'fallback'), 'fallback');

  // Node 环境（没有 window）默认中文
  delete globals.window;
  delete globals.localStorage;
  assert.equal(getLang(), 'zh');
  assert.equal(t('nav.workbench'), '工作台');
});

test('LANGS / hasTranslation / 默认中文文案与现状一致（E2E 断言依赖）', () => {
  assert.deepEqual(
    LANGS.map((item) => item.value),
    ['zh', 'en'],
  );
  assert.equal(LANGS[0].label, '中文');
  assert.equal(LANGS[1].label, 'English');

  setLang('zh');
  assert.equal(hasTranslation('nav.workbench'), true);
  assert.equal(hasTranslation('__missing.key__'), false);

  // 现有 E2E 直接断言这些中文文案，改动必须保持一字不差
  const expectedZh: Record<string, string> = {
    'nav.workbench': '工作台',
    'nav.projects': '项目管理',
    'nav.templates': '模板库',
    'nav.assets': '素材库',
    'app.settings': '设置',
    'app.edition': '全能创作版',
    'dashboard.title': '设计工作台',
    'dashboard.starter.boards.title': '多画板制作稿',
    'dashboard.starter.sign.title': '户外宣传牌',
    'dashboard.continueEditing': '继续编辑 →',
    'projects.new': '新建项目',
    'templates.use': '使用这个模板',
    'assets.findSimilar': '以图搜图',
    'assets.clearAll': '清空素材库',
  };
  for (const [key, value] of Object.entries(expectedZh)) {
    assert.equal(t(key), value, `${key} 的中文默认值被改动`);
  }
});
