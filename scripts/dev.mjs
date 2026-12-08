/**
 * 开发模式：同时启动 API（热重启）与 Vite 前端。
 * 支持 `--lan` 参数或工作区 .env 中的 HOST=0.0.0.0 开放局域网访问。
 *
 * 注意：这里不能用 shell:true —— 本机 Node 装在 "C:\Program Files\nodejs"，
 * 工作区路径 "H:\绘界 ARTVERSE" 也含空格，shell 拼接参数会按空格截断。
 * 因此统一用 node 直接执行 JS 入口，完全不经过 shell。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lanFlag = process.argv.includes('--lan');

function readWorkspaceEnv() {
  const envFile = path.join(ROOT, '.env');
  const out = {};
  if (!fs.existsSync(envFile)) return out;
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

function firstLanIp() {
  const virtualRe = /(vethernet|wsl|hyper-v|vmware|virtualbox|vbox|docker|loopback|tailscale|zerotier|globalcloud|clash|mihomo|wintun|vpn)/i;
  const list = [];
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.internal || info.family !== 'IPv4') continue;
      const [a, b] = info.address.split('.').map(Number);
      if (a === 0 || a === 127 || (a === 169 && b === 254) || (a === 198 && (b === 18 || b === 19)) || a >= 224) continue;
      const score = (virtualRe.test(name) ? 0 : 10) + (a === 192 && b === 168 ? 3 : a === 10 ? 2 : 1);
      list.push({ address: info.address, score });
    }
  }
  list.sort((a, b) => b.score - a.score);
  return list[0]?.address ?? null;
}

function parsePort(raw, fallback = 8787) {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
}

const fileEnv = readWorkspaceEnv();
const host = lanFlag ? '0.0.0.0' : process.env.HOST || fileEnv.HOST || '127.0.0.1';
const apiPort = parsePort(process.env.PORT ?? fileEnv.PORT, 8787);
const lanMode = host === '0.0.0.0' || host === '::';

const children = [];
let closing = false;

function shutdown() {
  if (closing) return;
  closing = true;
  for (const c of children) {
    try {
      c.kill();
    } catch {
      /* ignore */
    }
  }
  setTimeout(() => process.exit(0), 150);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

function run(name, scriptArgs, color, extraEnv) {
  const child = spawn(process.execPath, scriptArgs, {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  });
  child.on('exit', (code) => {
    if (!closing) console.log(`\x1b[${color}m[${name}] 已退出（code=${code}）\x1b[0m`);
    shutdown();
  });
  child.on('error', (err) => {
    console.log(`\x1b[${color}m[${name}] 启动失败：${err.message}\x1b[0m`);
    shutdown();
  });
  children.push(child);
}

function portBusy(port) {
  return new Promise((resolve) => {
    const srv = net
      .createServer()
      .once('error', (err) => resolve(err.code === 'EADDRINUSE'))
      .once('listening', () => srv.close(() => resolve(false)))
      .listen(port, '127.0.0.1');
  });
}

const apiBusy = await portBusy(apiPort);
if (apiBusy) {
  console.log(`\x1b[33m[dev] ${apiPort} 端口已被占用 —— 可能已经有一个服务在跑。\x1b[0m`);
  console.log(`      如需重开，请先结束占用进程，或直接访问 http://127.0.0.1:${apiPort}`);
  process.exit(1);
}

const lanIp = lanMode ? firstLanIp() : null;
console.log(`\x1b[36m[dev] 本机接口 http://127.0.0.1:${apiPort}　本机前端 http://127.0.0.1:5173\x1b[0m`);
if (lanMode && lanIp) {
  console.log(`\x1b[32m[dev] 局域网前端 http://${lanIp}:5173　局域网接口 http://${lanIp}:${apiPort}\x1b[0m`);
}
const sharedEnv = { HOST: host, PORT: String(apiPort), VITE_HOST: host };
run('api', ['--watch', 'server/index.ts'], '33', sharedEnv);
run('web', ['node_modules/vite/bin/vite.js'], '35', sharedEnv);
