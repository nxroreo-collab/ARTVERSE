#!/usr/bin/env node
/**
 * 测试入口封装：把「目录」展开成显式的测试文件列表，再交给 `node --test`。
 *
 * 为什么需要它：`node --test tests/unit/` 的目录参数在 Node 24 与 Node 26 行为不一致
 * （CI 上 Node 24 会把目录当模块 import，报 Cannot find module），而项目要在两个版本上
 * 都跑同一套测试。展开成文件列表后，各版本行为一致，Windows / Linux 也都不依赖 shell 通配。
 *
 * 用法：
 *   node scripts/run-tests.mjs tests/unit tests/api
 *   node scripts/run-tests.mjs --concurrency=1 tests/e2e
 *   node scripts/run-tests.mjs tests/e2e/visual.test.mjs
 *
 * 规则：
 * - 目录会递归收集 `*.test.{ts,tsx,mts,js,mjs,cjs}`；
 * - 文件参数原样保留（也支持显式文件，便于只跑单个用例）；
 * - `--concurrency=N` 映射为 `node --test-concurrency=N`；
 * - 找不到任何测试文件时以退出码 1 失败（避免「0 个用例也算通过」）。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const TEST_FILE = /\.test\.(ts|tsx|mts|js|mjs|cjs)$/;
const passthrough = [];
const targets = [];

function collect(target) {
  const abs = path.resolve(ROOT, target);
  const stat = fs.statSync(abs, { throwIfNoEntry: false });
  if (!stat) {
    console.error(`[run-tests] 找不到测试路径：${target}`);
    process.exitCode = 1;
    return [];
  }
  if (stat.isFile()) {
    if (!TEST_FILE.test(abs)) console.warn(`[run-tests] 跳过非测试文件：${target}`);
    return TEST_FILE.test(abs) ? [abs] : [];
  }
  const files = [];
  for (const entry of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const child = path.join(abs, entry.name);
    if (entry.isDirectory()) files.push(...collect(child));
    else if (entry.isFile() && TEST_FILE.test(entry.name)) files.push(child);
  }
  return files;
}

for (const arg of process.argv.slice(2)) {
  if (/^--concurrency=\d+$/.test(arg)) passthrough.push(`--test-concurrency=${arg.slice('--concurrency='.length)}`);
  else if (arg.startsWith('--')) passthrough.push(`--${arg.slice(2)}`);
  else targets.push(arg);
}

if (targets.length === 0) {
  console.error('[run-tests] 至少给一个目录或测试文件，例如：node scripts/run-tests.mjs tests/unit');
  process.exit(1);
}

const files = [...new Set(targets.flatMap((target) => collect(target)))].sort();
if (files.length === 0 || process.exitCode === 1) {
  console.error('[run-tests] 没有可运行的测试文件');
  process.exitCode = 1;
  process.exit();
}

const relative = files.map((file) => path.relative(ROOT, file));
console.log(`[run-tests] ${relative.length} 个测试文件（${files.length === 1 ? relative[0] : `${relative[0]} … ${relative.at(-1)}`}）`);
const result = spawnSync(process.execPath, ['--test', ...passthrough, ...relative], { cwd: ROOT, stdio: 'inherit' });
if (result.error) {
  console.error(`[run-tests] 启动 node --test 失败：${result.error.message}`);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
