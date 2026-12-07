/**
 * 后端接口集成测试的公共工具（tests/api 专用）。
 *
 * 设计目标：真起服务、真发 HTTP 请求、每个测试文件用完全独立的数据目录与端口。
 * - 子进程入口是 `server/index.ts`（与 npm start 同一条路径）；
 * - 子进程 cwd 指向本次测试专属的临时目录，于是 `server/db.ts` 里的 `ROOT = process.cwd()`、
 *   `DATA_DIR = <cwd>/data`、`UPLOAD_DIR = <cwd>/data/uploads` 全部落在临时目录内，
 *   绝不会写用户的 `data/artverse.db` 与 `data/uploads`；
 * - `ARTVERSE_DB` 显式指向临时目录里的独立 .db（WAL / SHM 也在同一目录）；
 * - 端口用 127.0.0.1:0 探测空闲端口，不碰用户正在用的 8787；
 * - `after()` 里 kill 进程 + 递归删除临时目录（含 -wal / -shm），不留垃圾。
 *
 * 用法（配合 node:test 的 before/after）：
 *   let server: ServerHandle;
 *   before(async () => { server = await startServer(); });
 *   after(async () => { await stopServer(); });
 *   test('...', async () => {
 *     const res = await api(server.base, 'GET', '/health');
 *   });
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const SERVER_ENTRY = path.join(REPO_ROOT, 'server', 'index.ts');
const HEALTH_PATH = '/api/health';
export const START_TIMEOUT_MS = 15_000;
const STOP_TIMEOUT_MS = 8_000;
const LOG_LIMIT = 20_000;

export interface ServerHandle {
  /** 形如 http://127.0.0.1:54321，不带结尾斜杠 */
  base: string;
  port: number;
  /** 本次测试专属临时目录（内含 data/ 与测试用 .db），after 里会被整个删掉 */
  tempDir: string;
}

interface RunningServer {
  handle: ServerHandle;
  child: ChildProcess;
}

let running: RunningServer | null = null;

/* ------------------------------------------------------------------ 起停 */

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function collectLog(child: ChildProcess): { text: () => string } {
  let buf = '';
  const append = (chunk: unknown): void => {
    buf += String(chunk);
    if (buf.length > LOG_LIMIT) buf = buf.slice(buf.length - LOG_LIMIT);
  };
  child.stdout?.on('data', append);
  child.stderr?.on('data', append);
  return { text: () => buf };
}

async function waitForHealth(base: string, child: ChildProcess, logs: () => string): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  let lastReason = '还没有收到 /api/health 响应';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`服务进程提前退出（exitCode=${child.exitCode}）\n--- 服务输出 ---\n${logs()}`);
    }
    try {
      const res = await fetch(`${base}${HEALTH_PATH}`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) {
        const payload = (await res.json()) as { data?: { ok?: unknown } };
        if (payload?.data?.ok === true) return;
        lastReason = 'GET /api/health 返回成功但 data.ok !== true';
      } else {
        lastReason = `GET /api/health 返回 ${res.status}`;
      }
    } catch (error) {
      lastReason = `请求未通：${error instanceof Error ? error.message : String(error)}`;
    }
    await sleep(100);
  }
  throw new Error(`服务在 ${START_TIMEOUT_MS}ms 内未就绪（最后原因：${lastReason}）\n--- 服务输出 ---\n${logs()}`);
}

/** 起一个独立服务实例；重复调用（未 stop 时）会报错，避免两个实例抢同一临时目录 */
export async function startServer(): Promise<ServerHandle> {
  if (running) throw new Error('startServer() 已有一个运行中的服务，请先 stopServer()');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'artverse-api-test-'));
  const dbFile = path.join(tempDir, `test-${process.pid}-${Math.random().toString(36).slice(2, 8)}.db`);
  let child: ChildProcess | null = null;
  try {
    const port = await getFreePort();
    // cwd 用临时目录：服务端 DATA_DIR / UPLOAD_DIR 都会落到这里，不碰仓库里的 data/
    child = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: tempDir,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        HOST: '127.0.0.1',
        PORT: String(port),
        ARTVERSE_DB: dbFile,
        AUTH_MODE: 'off',
        ACCESS_PASSCODE: '',
        PUBLIC_BASE_URL: '',
        CORS_ORIGINS: '',
        TRUST_PROXY: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const logs = collectLog(child);
    const base = `http://127.0.0.1:${port}`;
    await waitForHealth(base, child, logs.text);
    const handle: ServerHandle = { base, port, tempDir };
    running = { handle, child };
    return handle;
  } catch (error) {
    if (child && child.exitCode === null) {
      child.kill();
    }
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    throw error;
  }
}

async function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null) return true;
  return await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

/** 停服务并删除临时目录（含 .db / -wal / -shm / uploads），可重复调用 */
export async function stopServer(): Promise<void> {
  const current = running;
  running = null;
  if (!current) return;
  const { child, handle } = current;

  try {
    if (child.exitCode === null) {
      child.kill(); // Windows 上没有优雅信号，等价于强制结束
      const exited = await waitForExit(child, STOP_TIMEOUT_MS);
      if (!exited) {
        child.kill('SIGKILL');
        await waitForExit(child, 3000);
      }
    }
  } finally {
    // 进程退出后文件句柄释放；Windows 偶尔有短暂占用，用 maxRetries 重试
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        fs.rmSync(handle.tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        await sleep(200);
      }
    }
    if (lastError) {
      throw new Error(`临时数据目录清理失败：${handle.tempDir}\n${lastError instanceof Error ? lastError.message : String(lastError)}`);
    }
  }
}

/** 便利封装：起服务 → 跑回调 → 无论成功失败都停服务并清理 */
export async function withServer<T>(fn: (base: string) => Promise<T> | T): Promise<T> {
  const handle = await startServer();
  try {
    return await fn(handle.base);
  } finally {
    await stopServer();
  }
}

/* ------------------------------------------------------------------ HTTP 工具 */

export interface ApiResult {
  status: number;
  /** 已解析的 JSON（解析不了时是原始文本，空响应是 null） */
  body: any;
  headers: Headers;
}

/**
 * 发 JSON 请求。HTTP 4xx/5xx 不会抛错，直接返回 { status, body } 供断言。
 * body 为 undefined 时不发请求体（适合 POST /use 这类无参数接口）。
 */
export async function api(base: string, method: string, pathname: string, body?: unknown): Promise<ApiResult> {
  const init: RequestInit = { method, headers: {} };
  if (body !== undefined) {
    (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${base}/api${pathname}`, init);
  const text = await res.text();
  let parsed: any = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  return { status: res.status, body: parsed, headers: res.headers };
}

export interface RawResult {
  status: number;
  headers: Headers;
  buffer: Buffer;
}

/** 发二进制请求（上传素材、下载备份包/交付包用） */
export async function apiRaw(
  base: string,
  method: string,
  pathname: string,
  options: { body?: Buffer | Uint8Array | string; contentType?: string } = {},
): Promise<RawResult> {
  const headers: Record<string, string> = {};
  if (options.contentType) headers['Content-Type'] = options.contentType;
  const init: RequestInit = { method, headers };
  if (options.body !== undefined) init.body = options.body as BodyInit;
  const res = await fetch(`${base}${pathname}`, init);
  const buffer = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, buffer };
}

/** 1×1 透明 PNG：上传接口只按 Content-Type 分类，尺寸无所谓，用真 PNG 更接近真实调用 */
export function pngBuffer(): Buffer {
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
}

/* ------------------------------------------------------------------ ZIP 解析（测试侧独立实现） */

export interface ZipEntry {
  name: string;
  /** 0 = STORE，8 = DEFLATE */
  method: number;
  data: Buffer;
}

/**
 * 手写最小 zip 读取：从 EOCD 找中央目录，按中央目录里的 local header offset 取数据。
 * 用于断言交付包 / 备份包的“真实字节内容”，不依赖服务端实现。
 */
export function parseZipEntries(buf: Buffer): ZipEntry[] {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('不是有效的 zip：文件太小');
  if (buf.readUInt32LE(0) !== 0x04034b50) throw new Error('不是有效的 zip：缺少 local file header 签名');

  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是有效的 zip：找不到 EOCD');
  const total = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset + 46 > buf.length) throw new Error('不是有效的 zip：中央目录越界');

  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < total; i += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error(`zip 中央目录损坏（第 ${i} 项）`);
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`zip local header 损坏：${name}`);
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > buf.length) throw new Error(`zip 条目数据越界：${name}`);
    const raw = buf.subarray(dataStart, dataStart + compSize);
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? zlib.inflateRawSync(raw) : null;
    if (!data) throw new Error(`不支持的 zip 压缩方式 ${method}：${name}`);
    entries.push({ name, method, data });
  }
  return entries;
}

/** 在 zip 条目里按名字取一个（找不到直接抛错，失败信息带全部条目名） */
export function zipEntry(entries: ZipEntry[], name: string): ZipEntry {
  const hit = entries.find((entry) => entry.name === name);
  if (!hit) throw new Error(`zip 里没有 ${name}，实际条目：${entries.map((entry) => entry.name).join(', ')}`);
  return hit;
}
