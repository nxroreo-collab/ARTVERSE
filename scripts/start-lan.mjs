/**
 * 局域网正式启动入口（npm run start:lan）：
 * - 先检测 127.0.0.1:<PORT> 是否已有旧进程在跑（防止 Windows 下 127.0.0.1 与 0.0.0.0 双进程同绑争抢 SQLite）；
 * - 确保前端 dist/ 已构建（缺失时自动构建）；
 * - 以工作区根目录为 cwd、默认 HOST=0.0.0.0 启动单进程服务；
 * - 所有数据与配置均保存在当前工作区内。
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = path.join(ROOT, '.env');
const DIST_INDEX = path.join(ROOT, 'dist', 'index.html');
const VITE_BIN = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const SERVER_ENTRY = path.join(ROOT, 'server', 'index.ts');

function parsePort(raw, fallback = 8787) {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
}

function readEnvPort() {
  if (process.env.PORT) return parsePort(process.env.PORT, 8787);
  if (!fs.existsSync(ENV_FILE)) return 8787;
  const match = fs.readFileSync(ENV_FILE, 'utf8').match(/^\s*PORT\s*=\s*(\S+)\s*$/m);
  return match ? parsePort(match[1], 8787) : 8787;
}

function isPortListening(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(v);
    };
    sock.setTimeout(400);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
  });
}

const port = readEnvPort();
if (await isPortListening(port, '127.0.0.1')) {
  console.error(`\n[start:lan] 检测到本机 127.0.0.1:${port} 已有服务在运行。`);
  console.error('            为避免 Windows 下 127.0.0.1 与 0.0.0.0 双进程同时写同一个 SQLite 数据库，请先停止旧进程后再启动。');
  console.error(`            排查占用命令：netstat -ano | findstr :${port}\n`);
  process.exit(1);
}

if (!fs.existsSync(DIST_INDEX)) {
  console.log('[start:lan] 未检测到 dist/index.html，正在自动构建前端...');
  const build = spawnSync(process.execPath, [VITE_BIN, 'build'], { cwd: ROOT, stdio: 'inherit' });
  if (build.status !== 0) {
    process.exit(build.status ?? 1);
  }
}

const child = spawn(process.execPath, [SERVER_ENTRY], {
  cwd: ROOT,
  stdio: 'inherit',
  env: {
    ...process.env,
    HOST: process.env.HOST || '0.0.0.0',
    PORT: String(port),
  },
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    try {
      child.kill(sig);
    } catch {
      /* ignore */
    }
  });
}

child.on('exit', (code) => process.exit(code ?? 0));
