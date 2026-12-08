/**
 * 静默后台启动服务（供 start-service.vbs 或开机自启调用）。
 * 自动读取工作区 .env 的 HOST/PORT，日志统一保存在工作区 data/logs/service.log。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = path.join(ROOT, '.env');
const DATA_DIR = path.join(ROOT, 'data');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'service.log');
const SERVER_ENTRY = path.join(ROOT, 'server', 'index.ts');

function readWorkspaceEnv() {
  const out = {};
  if (!fs.existsSync(ENV_FILE)) return out;
  for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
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

function parsePort(raw, fallback = 8787) {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
}

const fileEnv = readWorkspaceEnv();
const BIND_HOST = process.env.HOST || fileEnv.HOST || '0.0.0.0';
const PORT = parsePort(process.env.PORT ?? fileEnv.PORT, 8787);
const CHECK_HOST = '127.0.0.1';

function isPortOpen(host, port, timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function checkHealth(url, timeoutMs = 400) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

if (await isPortOpen(CHECK_HOST, PORT, 500)) {
  process.exit(0);
}

fs.mkdirSync(LOG_DIR, { recursive: true });
const logFd = fs.openSync(LOG_FILE, 'a');
fs.writeSync(logFd, `[${new Date().toISOString()}] starting ArtVerse service on ${BIND_HOST}:${PORT}...\n`);

const child = spawn(process.execPath, [SERVER_ENTRY], {
  cwd: ROOT,
  detached: true,
  windowsHide: true,
  env: {
    ...process.env,
    HOST: BIND_HOST,
    PORT: String(PORT),
  },
  stdio: ['ignore', logFd, logFd],
});
child.unref();
fs.closeSync(logFd);

const healthUrl = `http://${CHECK_HOST}:${PORT}/api/health`;
const deadline = Date.now() + 5000;
while (Date.now() < deadline) {
  if (await checkHealth(healthUrl)) {
    process.exit(0);
  }
  await sleep(250);
}

fs.appendFileSync(
  LOG_FILE,
  `[${new Date().toISOString()}] failed to become ready on ${healthUrl} within 5000ms\n`,
);
process.exit(1);
