#!/usr/bin/env node
/**
 * 安装 git hooks：把 core.hooksPath 指向仓库里的 .githooks/
 *
 *   npm run hooks:install
 *
 * 为什么用 core.hooksPath 而不是直接写 .git/hooks：
 * .git/hooks 不进版本库，换台机器就没了；.githooks/ 跟着仓库走，
 * 谁 clone 下来跑一次 install 就装好。
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const HOOK_DIR = '.githooks';

function git(args, { quiet = false } = {}) {
  const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  if (!quiet && result.status !== 0) {
    console.error(`git ${args.join(' ')} 失败：${(result.stderr || '').trim()}`);
  }
  return result;
}

if (!existsSync(path.join(ROOT, '.git'))) {
  console.error('当前目录不是 git 仓库。请先运行：git init');
  process.exit(1);
}

const hookDir = path.join(ROOT, HOOK_DIR);
if (!existsSync(hookDir)) {
  console.error(`缺少 ${HOOK_DIR}/ 目录。`);
  process.exit(1);
}

const hooks = readdirSync(hookDir).filter((name) => !name.startsWith('.') && !name.endsWith('.md'));
if (hooks.length === 0) {
  console.error(`${HOOK_DIR}/ 里没有 hook 脚本。`);
  process.exit(1);
}

// Git for Windows 下 chmod 不生效，但仍设一次，Linux/macOS 上必需
for (const name of hooks) {
  try {
    chmodSync(path.join(hookDir, name), 0o755);
  } catch {
    /* Windows 上忽略 */
  }
}

const configured = git(['config', 'core.hooksPath', HOOK_DIR], { quiet: true });
if (configured.status !== 0) {
  console.error('设置 core.hooksPath 失败。');
  process.exit(1);
}

// 已跟踪的 hook 脚本补上可执行位（对 Linux/macOS 队友生效）
if (git(['ls-files', '--error-unmatch', `${HOOK_DIR}/pre-commit`], { quiet: true }).status === 0) {
  for (const name of hooks) git(['update-index', '--chmod=+x', `${HOOK_DIR}/${name}`], { quiet: true });
}

const current = (git(['config', '--get', 'core.hooksPath'], { quiet: true }).stdout || '').trim();

console.log('');
console.log(`已安装 git hooks：core.hooksPath = ${current}`);
console.log(`  ${hooks.join('、')}`);
console.log('');
console.log('行为：');
console.log('  git commit  类型检查 + 单元 + 接口（约 6 秒，仅文档改动会跳过）');
console.log('  git push    上面 + 构建 + 端到端（约 2.5 分钟）');
console.log('');
console.log('临时绕过：git commit --no-verify / git push --no-verify 或 SKIP_GATE=1');
console.log('自检 hook 是否真的会拦：GATE_FORCE_FAIL=1 git commit --allow-empty -m test');
console.log('');
