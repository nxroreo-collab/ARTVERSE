import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const HOST = '127.0.0.1';
const PORT = 8787;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data');
const LOG_FILE = path.join(DATA_DIR, 'service.log');
const SERVER_ENTRY = path.join(ROOT, 'server', 'index.ts');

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

if (await isPortOpen(HOST, PORT, 500)) {
  process.exit(0);
}

fs.mkdirSync(DATA_DIR, { recursive: true });
const logFd = fs.openSync(LOG_FILE, 'a');
fs.writeSync(logFd, `[${new Date().toISOString()}] starting ArtVerse local service...\n`);

const child = spawn(process.execPath, [SERVER_ENTRY], {
  cwd: ROOT,
  detached: true,
  windowsHide: true,
  stdio: ['ignore', logFd, logFd],
});
child.unref();
fs.closeSync(logFd);

const healthUrl = `http://${HOST}:${PORT}/api/health`;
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
