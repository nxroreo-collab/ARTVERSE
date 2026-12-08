#!/usr/bin/env node
/**
 * ARTVERSE i18n 覆盖率核查（静态启发式）。
 *
 * 扫描 src 下所有 .ts/.tsx（排除测试文件与 src/lib/i18n.ts 词典本身），统计：
 * - 可翻译文案数：仍是硬编码中文（含汉字）的界面文案去重数量
 *   （启发式收集：字符串 / 模板字符串字面量、JSX 文本、aria-label/placeholder/title 等属性值；
 *    注释与 console.* 行排除）；
 * - 已走 t() 数：去重后的 t('...') 键数量；
 * - 覆盖率 = 已走 t() / (已走 t() + 可翻译文案)。
 *
 * 用法：
 *   node scripts/i18n-audit.mjs                # 表格 + Top 未覆盖字符串，退出码恒 0
 *   node scripts/i18n-audit.mjs --strict       # 核心界面覆盖率低于阈值时退出码 1
 *   node scripts/i18n-audit.mjs --threshold=95 # 调整阈值（默认 90，仅 --strict 生效）
 *   node scripts/i18n-audit.mjs --file=Dashboard  # 只看文件名含该子串的文件 & 其 Top 字符串
 *   node scripts/i18n-audit.mjs --top=30       # Top 未覆盖字符串条数（默认 15）
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC = join(ROOT, 'src');
/** 词典文件本身不计入覆盖率（它是翻译的“答案”，不是待翻译界面） */
const DICTIONARY = 'src/lib/i18n.ts';

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const CJK_G = new RegExp(CJK.source, 'g');

/** 核心界面：覆盖率低于阈值时 --strict 失败 */
const CORE_FILES = [
  'src/App.tsx',
  'src/pages/Dashboard.tsx',
  'src/pages/Projects.tsx',
  'src/pages/Templates.tsx',
  'src/pages/Assets.tsx',
];

/* ------------------------------------------------------------------ 参数 */

const argv = process.argv.slice(2);
const hasFlag = (name) => argv.includes(name);
const valueOf = (name, fallback) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit === undefined ? fallback : hit.slice(name.length + 3);
};

const STRICT = hasFlag('--strict');
const FILE_FILTER = valueOf('file', '');
const TOP = Math.max(1, Number(valueOf('top', '15')) || 15);
const parsedThreshold = Number(valueOf('threshold', '90'));
const THRESHOLD = Number.isFinite(parsedThreshold) ? parsedThreshold : 90;

/* ------------------------------------------------------------------ 文件收集 */

function collectFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function relPath(full) {
  return relative(ROOT, full).split(sep).join('/');
}

/* ------------------------------------------------------------------ 去注释（保留行号） */

/**
 * 把 // 行注释与块注释替换成等长空白（换行保留），避免把中文注释算成文案。
 * 字符串状态机保证 'http://...'、'/* 字面量' 之类不被误删。
 */
function stripComments(text) {
  let out = '';
  let state = null; // null | 'line' | 'block' | 'single' | 'double' | 'template'
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (state === null) {
      if (ch === '/' && next === '/') {
        state = 'line';
        out += '  ';
        i += 2;
      } else if (ch === '/' && next === '*') {
        state = 'block';
        out += '  ';
        i += 2;
      } else if (ch === "'") {
        state = 'single';
        out += ch;
        i += 1;
      } else if (ch === '"') {
        state = 'double';
        out += ch;
        i += 1;
      } else if (ch === '`') {
        state = 'template';
        out += ch;
        i += 1;
      } else {
        out += ch;
        i += 1;
      }
      continue;
    }
    if (state === 'line') {
      if (ch === '\n') {
        state = null;
        out += ch;
      } else {
        out += ' ';
      }
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') {
        out += '  ';
        i += 2;
        state = null;
      } else {
        out += ch === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    // 字符串内部：处理转义后原样保留
    if (ch === '\\') {
      out += ch + (next ?? '');
      i += 2;
      continue;
    }
    if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"') || (state === 'template' && ch === '`')) {
      state = null;
      out += ch;
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/* ------------------------------------------------------------------ 单文件分析 */

const STRING_RE = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g;
const STRING_RE_ALL = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g;
const T_CALL_RE = /\bt\(\s*(['"])((?:\\.|(?!\1)[^\\\n])*)\1/g;
const CONSOLE_RE = /\bconsole\.(?:log|warn|error|info|debug|trace|table|dir|assert)\s*\(/;

/** 收集某行是否是 console.* 行（整行跳过，避免把调试文案算进覆盖率） */
function consoleLineSet(lines) {
  const set = new Set();
  lines.forEach((line, index) => {
    if (CONSOLE_RE.test(line)) set.add(index);
  });
  return set;
}

/** 字符串字面量文本（去掉首尾引号/反引号，折叠空白） */
function normalize(text) {
  return text.trim().replace(/\s+/g, ' ');
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) if (text[i] === '\n') line += 1;
  return line;
}

function analyze(full) {
  const source = readFileSync(full, 'utf8').replace(/^\uFEFF/, '');
  const stripped = stripComments(source);
  const lines = stripped.split('\n');
  const skipLines = consoleLineSet(lines);
  const lineStart = [];
  let offset = 0;
  for (const line of lines) {
    lineStart.push(offset);
    offset += line.length + 1;
  }
  const lineIndexAt = (index) => {
    let lo = 0;
    let hi = lineStart.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lineStart[mid] <= index) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  };

  /* 1) 已走 t()：去重键 */
  const tKeys = new Set();
  for (const match of stripped.matchAll(T_CALL_RE)) {
    const key = match[2];
    if (!key) continue;
    if (skipLines.has(lineIndexAt(match.index ?? 0))) continue;
    tKeys.add(key);
  }

  /* 2) 未覆盖的中文字符串字面量 */
  const candidates = new Map(); // text -> { text, line, count }
  const addCandidate = (text, line) => {
    const clean = normalize(text);
    if (!clean || !CJK.test(clean)) return;
    const existing = candidates.get(clean);
    if (existing) {
      existing.count += 1;
    } else {
      candidates.set(clean, { text: clean, line, count: 1 });
    }
  };

  for (const match of stripped.matchAll(STRING_RE_ALL)) {
    const raw = match[0];
    if (raw.length < 2) continue;
    const body = raw.slice(1, -1);
    if (!CJK.test(body)) continue;
    const idx = match.index ?? 0;
    const lineIdx = lineIndexAt(idx);
    if (skipLines.has(lineIdx)) continue;
    addCandidate(body, lineIdx + 1);
  }

  /* 3) 未覆盖的 JSX 文本：逐行剥掉字符串 / 标签 / {...} 后剩余的中文 */
  lines.forEach((line, index) => {
    if (skipLines.has(index)) return;
    if (!CJK.test(line)) return;
    let rest = line
      .replace(STRING_RE, (m) => ' '.repeat(m.length))
      .replace(/<[^>]*>/g, ' ')
      .replace(/\{[^{}]*\}/g, ' ');
    // 处理嵌套表达式：{a ? {b} : c} 之类再剥两层
    for (let i = 0; i < 2; i += 1) rest = rest.replace(/\{[^{}]*\}/g, ' ');
    if (!CJK.test(rest)) return;
    // 只保留含中文的片段，按空白切分后合并相邻片段
    const chunks = rest
      .split(/\s{2,}/)
      .map((s) => s.trim())
      .filter((s) => s && CJK.test(s));
    for (const chunk of chunks) addCandidate(chunk, index + 1);
  });

  const translatable = candidates.size;
  const covered = tKeys.size;
  const total = translatable + covered;
  const coverage = total === 0 ? 100 : (covered / total) * 100;

  return {
    file: relPath(full),
    translatable,
    covered,
    coverage,
    candidates: [...candidates.values()],
    tKeys: [...tKeys],
  };
}

/* ------------------------------------------------------------------ 输出 */

function displayWidth(text) {
  let width = 0;
  for (const ch of text) width += CJK.test(ch) ? 2 : 1;
  return width;
}

function pad(text, width) {
  const gap = width - displayWidth(text);
  return gap > 0 ? text + ' '.repeat(gap) : text;
}

function pct(value) {
  return `${value.toFixed(1)}%`;
}

function main() {
  const files = collectFiles(SRC).filter((full) => relPath(full) !== DICTIONARY);
  const results = files.map(analyze);
  results.sort((a, b) => b.translatable - a.translatable || a.file.localeCompare(b.file));

  console.log('ARTVERSE i18n 覆盖率核查（静态启发式）');
  console.log(`根目录: ${ROOT}`);
  console.log(`扫描: src/**/*.ts|tsx   文件数: ${results.length}   已排除词典: ${DICTIONARY}`);
  console.log('口径: 可翻译 = 仍硬编码中文的去重文案；已走 t() = 去重 t() 键；覆盖率 = t / (t + 可翻译)');
  console.log('');

  const matched = FILE_FILTER ? results.filter((r) => r.file.includes(FILE_FILTER)) : results;

  console.log(
    `${pad('文件', 46)}${pad('可翻译', 8)}${pad('已走 t()', 10)}${pad('覆盖率', 9)}`,
  );
  console.log('-'.repeat(73));
  for (const r of matched) {
    const flag = CORE_FILES.includes(r.file) ? '*' : ' ';
    console.log(`${pad(`${flag} ${r.file}`, 46)}${pad(String(r.translatable), 8)}${pad(String(r.covered), 10)}${pad(pct(r.coverage), 9)}`);
  }
  console.log('');

  // 核心界面阈值检查
  const byFile = new Map(results.map((r) => [r.file, r]));
  const coreRows = CORE_FILES.map((file) => {
    const row = byFile.get(file);
    const coverage = row ? row.coverage : 100;
    return { file, coverage, ok: coverage >= THRESHOLD };
  });
  console.log(`核心界面（* 标记，阈值 ${THRESHOLD}%${STRICT ? '，--strict' : ''}）：`);
  for (const row of coreRows) {
    console.log(`  ${row.ok ? '✓' : '✗'} ${pad(row.file, 34)} ${pct(row.coverage)}`);
  }
  console.log('');

  // Top 未覆盖字符串
  const pool = FILE_FILTER ? matched : results;
  const uncovered = [];
  for (const r of pool) {
    for (const c of r.candidates) uncovered.push({ ...c, file: r.file });
  }
  uncovered.sort((a, b) => b.count - a.count || a.file.localeCompare(b.file) || a.line - b.line);
  const top = uncovered.slice(0, TOP);

  console.log(`Top 未覆盖字符串（最多 ${TOP} 条${FILE_FILTER ? `，过滤: ${FILE_FILTER}` : ''}）：`);
  if (top.length === 0) {
    console.log('  （无）');
  } else {
    for (const [i, item] of top.entries()) {
      const label = `${i + 1}. [${item.count}×] ${item.file}:${item.line}`;
      console.log(`  ${label}`);
      console.log(`     ${item.text}`);
    }
  }

  if (STRICT) {
    const failed = coreRows.filter((row) => !row.ok);
    if (failed.length > 0) {
      console.error('');
      console.error(`--strict 失败：${failed.length} 个核心界面覆盖率低于 ${THRESHOLD}%`);
      for (const row of failed) console.error(`  - ${row.file}: ${pct(row.coverage)}`);
      process.exitCode = 1;
      return;
    }
    console.log('');
    console.log(`--strict 通过：全部核心界面覆盖率 ≥ ${THRESHOLD}%`);
  }
}

main();
