#!/usr/bin/env node
/**
 * 测试闸门 —— 给 git hook 用，也可以手动跑。
 *
 *   node scripts/test-gate.mjs fast   类型检查 + 单元 + 接口（约 6 秒）
 *   node scripts/test-gate.mjs full   上面 + 构建 + 端到端（约 2.5 分钟）
 *
 * 环境变量：
 *   SKIP_GATE=1        临时跳过检查（会打印醒目提示）
 *   GATE_FORCE_FAIL=1  自检用：强制失败，用来验证 hook 真的会拦
 *
 * 设计说明：
 * - 走 `process.execPath` 直接调用本地 bin，不依赖 npm.cmd / shell / PATH，
 *   避免 Windows 上 npm.ps1 被执行策略拦掉的老问题。
 * - 只改文档的提交会跳过 fast（文档改不动代码），但 push 永远跑全量。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const MODE = process.argv[2] === 'full' ? 'full' : 'fast';
const HOOK = process.argv.includes('--hook');

const C = process.stdout.isTTY
  ? { dim: '\x1b[2m', bold: '\x1b[1m', green: '\x1b[32m', red: '\x1b[31m', yellow: '\x1b[33m', reset: '\x1b[0m' }
  : { dim: '', bold: '', green: '', red: '', yellow: '', reset: '' };

const log = (msg = '') => console.log(msg);

/** 文档类改动不影响代码，可以跳过 fast 闸门 */
function stagedFiles() {
  const result = spawnSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACDMRT'], { cwd: ROOT, encoding: 'utf8' });
  if (result.status !== 0) return null;
  return result.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
}

const DOC_PATTERN = /(\.md$|\.txt$|^docs\/|^README|^LICENSE|\.gitignore$)/i;

function isDocsOnly() {
  const files = stagedFiles();
  if (!files || files.length === 0) return false;
  return files.every((file) => DOC_PATTERN.test(file));
}

function pickBin(relative) {
  const full = path.join(ROOT, relative);
  return fs.existsSync(full) ? full : null;
}

function runStep(label, scriptPath, args, { timeoutMs = 900000 } = {}) {
  const started = Date.now();
  const result = spawnSync(scriptPath, args, { cwd: ROOT, stdio: 'inherit', env: process.env, timeout: timeoutMs });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);

  if (result.error) {
    log(`${C.red}✗${C.reset} ${label} ${C.dim}运行失败：${result.error.message}${C.reset}`);
    return { label, ok: false, seconds };
  }
  if (result.status !== 0) {
    const reason = result.signal ? `被信号 ${result.signal} 中断` : `退出码 ${result.status}`;
    log(`${C.red}✗${C.reset} ${label} ${C.dim}${seconds}s · ${reason}${C.reset}`);
    return { label, ok: false, seconds };
  }
  log(`${C.green}✓${C.reset} ${label} ${C.dim}${seconds}s${C.reset}`);
  return { label, ok: true, seconds };
}

function selfCheckFail() {
  log(`${C.yellow}${C.bold}[自检] GATE_FORCE_FAIL=1，故意让闸门失败${C.reset}`);
  log(`${C.dim}如果这次 commit 被拦下了，说明 hook 生效。${C.reset}`);
  return false;
}

async function main() {
  log('');
  log(`${C.bold}绘界 ARTVERSE · 测试闸门${C.reset} ${C.dim}(${MODE === 'full' ? '全量：含构建与端到端' : '快速：类型检查 + 单元 + 接口'})${C.reset}`);

  if (process.env.GATE_FORCE_FAIL === '1') {
    process.exitCode = selfCheckFail() ? 0 : 1;
    return;
  }

  if (process.env.SKIP_GATE === '1') {
    log(`${C.yellow}⚠ SKIP_GATE=1 —— 本次跳过全部检查${C.reset}`);
    log(`${C.dim}  绕过检查请确认不是习惯性操作。${C.reset}`);
    return;
  }

  // 只改文档的提交不必跑类型检查与测试
  if (MODE === 'fast' && isDocsOnly()) {
    const files = stagedFiles() ?? [];
    log(`${C.dim}仅文档改动（${files.length} 个文件），跳过代码检查。${C.reset}`);
    return;
  }

  // 注意：node_modules/.bin 下是 shim，Windows 上不能直接 spawn；
  // 一律用 process.execPath 去跑真正的 JS 入口。
  const tsc = pickBin('node_modules/typescript/lib/tsc.js');
  const vite = pickBin('node_modules/vite/bin/vite.js');
  const runTests = pickBin('scripts/run-tests.mjs');

  const steps = [];
  if (!tsc) {
    log(`${C.red}✗ 未找到本地 tsc（请先运行 npm install），无法执行类型检查${C.reset}`);
    process.exitCode = 1;
    return;
  }
  steps.push(['类型检查', process.execPath, [tsc, '--noEmit']]);
  if (fs.existsSync(path.join(ROOT, 'tsconfig.test.json'))) {
    steps.push(['测试类型检查', process.execPath, [tsc, '-p', 'tsconfig.test.json', '--noEmit']]);
  }

  if (!runTests) {
    log(`${C.red}✗ 未找到 scripts/run-tests.mjs，无法执行测试${C.reset}`);
    process.exitCode = 1;
    return;
  }
  steps.push(['单元测试', process.execPath, [runTests, 'tests/unit']]);
  steps.push(['接口测试', process.execPath, [runTests, 'tests/api']]);

  if (MODE === 'full') {
    if (!vite) {
      log(`${C.red}✗ 未找到本地 vite（请先运行 npm install），无法构建前端${C.reset}`);
      process.exitCode = 1;
      return;
    }
    steps.push(['构建前端', process.execPath, [vite, 'build']]);
    steps.push(['端到端测试', process.execPath, [runTests, '--concurrency=1', 'tests/e2e']]);
  }

  const results = [];
  for (const [label, bin, args] of steps) {
    const result = runStep(label, bin, args);
    results.push(result);
    if (!result.ok) break; // 快速失败：后面的步骤依赖前面的产物
  }

  const failed = results.filter((item) => !item.ok);
  const totalSeconds = results.reduce((sum, item) => sum + Number(item.seconds), 0).toFixed(1);

  log('');
  if (failed.length > 0) {
    log(`${C.red}${C.bold}闸门未通过${C.reset} ${C.dim}（${failed.map((item) => item.label).join(' / ')} 失败，已跳过后续步骤）${C.reset}`);
    log(`${C.dim}修复后重试。确实需要绕过：git commit --no-verify 或 SKIP_GATE=1${C.reset}`);
    process.exitCode = 1;
    return;
  }

  log(`${C.green}${C.bold}闸门通过${C.reset} ${C.dim}${results.length} 项检查 · 共 ${totalSeconds}s${C.reset}`);
  if (MODE === 'fast' && HOOK) {
    log(`${C.dim}推送前还会自动跑全量（含构建与端到端）。${C.reset}`);
  }
  log('');
}

main().catch((error) => {
  log(`${C.red}闸门执行异常：${error.message}${C.reset}`);
  process.exitCode = 1;
});
