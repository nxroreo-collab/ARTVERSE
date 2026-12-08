/**
 * 重置本地数据：删除仓库根目录 data/ 下的数据库与上传文件，下次启动会重新初始化内置模板与品牌规范。
 * 用法：
 *   node scripts/reset.mjs --yes   （或 npm run reset -- --yes）
 *   交互终端下不带 --yes 会提示确认。
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(ROOT, 'data');

if (!fs.existsSync(target)) {
  console.log('[reset] data/ 不存在，无需重置');
  process.exit(0);
}

const autoYes = process.argv.includes('--yes') || process.argv.includes('-y');
if (!autoYes) {
  if (!process.stdin.isTTY) {
    console.error('[reset] 非交互模式下请传入 --yes 或 -y 确认删除 data/ 目录');
    process.exit(1);
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`[reset] 即将永久删除 ${target}，输入 yes 或 y 确认: `)).trim().toLowerCase();
    if (answer !== 'yes' && answer !== 'y') {
      console.log('[reset] 已取消');
      process.exit(0);
    }
  } finally {
    rl.close();
  }
}

fs.rmSync(target, { recursive: true, force: true });
console.log(`[reset] 已删除 ${target}，下次启动将重新初始化`);
