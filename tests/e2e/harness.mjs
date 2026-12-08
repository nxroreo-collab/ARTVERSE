/**
 * E2E 测试基础设施（零依赖）
 *
 * 提供三件事：
 *  1. 起一个隔离的后端（随机端口 + 临时数据库，绝不碰 data/artverse.db 与 8787）
 *  2. 起一个隔离的 headless Chrome（随机调试端口 + 临时 profile）
 *  3. 一个够用的 CDP 页面封装（eval / click / key / type / drag / 等待 / 截图）
 *
 * 用法（在 tests/e2e/*.test.mjs 里）：
 *   const env = await createEnv({ tag: 'editor' });
 *   const page = await env.open(`/editor/${designId}`);
 *   await page.clickText('保存');
 *   await env.close();
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '../..');
const SCREENSHOT_DIR = path.join(ROOT, 'docs', 'screenshots', 'tests');

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

export function findChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      /* 忽略 */
    }
  }
  throw new Error('找不到 Chrome。设置环境变量 CHROME_PATH 指向浏览器可执行文件。');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 取一个空闲端口（监听 0 后立刻释放，够用） */
export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(fn, { timeout = 20000, interval = 150, label = '条件' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`等待超时：${label}${lastError ? `（最后错误：${lastError.message}）` : ''}`);
}

/* ------------------------------------------------------------------ CDP 连接 */

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.events = [];
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject, timer } = this.pending.get(message.id);
        clearTimeout(timer);
        this.pending.delete(message.id);
        message.error ? reject(new Error(`CDP ${message.method ?? ''} ${JSON.stringify(message.error)}`)) : resolve(message.result);
        return;
      }
      if (message.method) this.events.push(message);
    });
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 超时：${method}`));
      }, 30000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  close() {
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error('CDP 连接已关闭'));
    }
    this.pending.clear();
    try {
      this.ws.close();
    } catch {
      /* 忽略 */
    }
  }
}

/* ------------------------------------------------------------------ 页面封装 */

class Page {
  constructor(cdp, cdpPort, tag, onDownloadDir) {
    this.cdp = cdp;
    this.cdpPort = cdpPort;
    this.tag = tag;
    this.onDownloadDir = onDownloadDir;
    this.consoleErrors = [];
  }

  async attach() {
    this.cdp.events.length = 0;
    await this.cdp.send('Page.enable');
    await this.cdp.send('Runtime.enable');
    await this.cdp.send('Log.enable');
    return this;
  }

  /** 收集控制台错误（页面异常看得见） */
  collectConsoleErrors() {
    const errors = [];
    for (const event of this.cdp.events) {
      if (event.method === 'Runtime.exceptionThrown') {
        errors.push(event.params.exceptionDetails?.exception?.description ?? 'unknown exception');
      }
      if (event.method === 'Runtime.consoleAPICalled' && event.params.type === 'error') {
        errors.push(event.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
      }
      if (event.method === 'Log.entryAdded' && event.params.entry.level === 'error') {
        errors.push(event.params.entry.text);
      }
    }
    this.cdp.events.length = 0;
    this.consoleErrors.push(...errors);
    return errors;
  }

  async goto(url) {
    await this.cdp.send('Page.navigate', { url });
    await sleep(300);
    await this.waitFor(`document.readyState === 'complete'`, { label: `页面加载 ${url}` });
    return this;
  }

  async eval(expression) {
    const result = await this.cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(`页面脚本异常：${result.exceptionDetails.exception?.description ?? expression}`);
    }
    return result.result?.value;
  }

  /** 轮询直到表达式返回真值 */
  async waitFor(expression, opts = {}) {
    return waitFor(() => this.eval(expression), { label: opts.label ?? expression, ...opts });
  }

  async text() {
    return this.eval('document.body.innerText');
  }

  async hasText(needle) {
    return (await this.text()).includes(needle);
  }

  async count(selector) {
    return this.eval(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
  }

  async clickText(label, { scope = 'button' } = {}) {
    const ok = await this.eval(`(() => {
      const nodes = [...document.querySelectorAll(${JSON.stringify(scope)})];
      const target = nodes.find((el) => el.textContent.trim() === ${JSON.stringify(label)})
        ?? nodes.find((el) => el.textContent.includes(${JSON.stringify(label)}));
      if (!target) return false;
      target.click();
      return true;
    })()`);
    if (!ok) throw new Error(`找不到可点击元素：${label}`);
    await sleep(150);
    return ok;
  }

  async clickSelector(selector, index = 0) {
    const ok = await this.eval(`(() => {
      const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
      if (!el) return false;
      el.click();
      return true;
    })()`);
    if (!ok) throw new Error(`找不到选择器：${selector}[${index}]`);
    await sleep(150);
    return ok;
  }

  /** 元素中心点（视口坐标） */
  async centerOf(selector, index = 0) {
    return this.eval(`(() => {
      const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width, height: r.height };
    })()`);
  }

  async mouse(type, x, y, extra = {}) {
    await this.cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });
  }

  async click(x, y, { modifiers = 0 } = {}) {
    await this.mouse('mousePressed', x, y, { modifiers });
    await this.mouse('mouseReleased', x, y, { modifiers });
    await sleep(120);
  }

  /** 拖拽（用于框选、移动、缩放、拖参考线） */
  async drag(from, to, { steps = 8, modifiers = 0 } = {}) {
    await this.mouse('mousePressed', from.x, from.y, { modifiers });
    for (let i = 1; i <= steps; i += 1) {
      await this.mouse('mouseMoved', from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps, { modifiers });
      await sleep(16);
    }
    await this.mouse('mouseReleased', to.x, to.y, { modifiers });
    await sleep(150);
  }

  async key(key, { modifiers = 0, code, keyCode } = {}) {
    const base = {
      modifiers,
      key,
      code: code ?? (key.length === 1 ? `Key${key.toUpperCase()}` : key),
      windowsVirtualKeyCode: keyCode ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0),
    };
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base });
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await sleep(140);
  }

  /** 组合键：ctrl+shift+z / ctrl+0 / escape ... */
  async shortcut(combo) {
    const parts = combo.toLowerCase().split('+');
    const keyName = parts.pop();
    let modifiers = 0;
    if (parts.includes('alt')) modifiers |= 1;
    if (parts.includes('ctrl') || parts.includes('meta')) modifiers |= 2;
    if (parts.includes('shift')) modifiers |= 8;
    const specials = { escape: ['Escape', 'Escape', 27], enter: ['Enter', 'Enter', 13], delete: ['Delete', 'Delete', 46], backspace: ['Backspace', 'Backspace', 8] };
    const special = specials[keyName];
    if (special) return this.key(special[0], { modifiers, code: special[1], keyCode: special[2] });
    return this.key(keyName, { modifiers });
  }

  /** 往 input/textarea 里写字（兼容 React 受控组件） */
  async fill(selector, value, index = 0) {
    const ok = await this.eval(`(() => {
      const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
      if (!el) return false;
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    if (!ok) throw new Error(`找不到输入框：${selector}[${index}]`);
    await sleep(120);
  }

  async screenshot(name) {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const result = await this.cdp.send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(SCREENSHOT_DIR, `${this.tag}-${name}.png`);
    fs.writeFileSync(file, Buffer.from(result.data, 'base64'));
    return file;
  }

  /** 允许下载到指定目录，返回该目录 */
  async enableDownloads() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artverse-dl-'));
    this.onDownloadDir?.(dir);
    await this.cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, eventsEnabled: true });
    return dir;
  }

  async waitForDownload(dir, { timeout = 40000, extension = '.png' } = {}) {
    return waitFor(
      () => {
        const files = fs.readdirSync(dir).filter((name) => name.endsWith(extension) && !name.endsWith('.crdownload'));
        return files.length ? path.join(dir, files[0]) : null;
      },
      { timeout, label: `下载 ${extension}` },
    );
  }
}

/* ------------------------------------------------------------------ 环境 */

/**
 * 起一套隔离环境：临时后端 + 一个 headless Chrome。
 * @param {{ tag?: string, withChrome?: boolean }} options
 */
export async function createEnv({ tag = 'e2e', withChrome = true } = {}) {
  const port = await freePort();
  // 数据目录必须隔离：否则 seed 的 SVG 与上传会写进用户真实的 data/uploads
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `artverse-data-${tag}-`));
  const dbFile = path.join(dataDir, 'artverse.db');
  const base = `http://127.0.0.1:${port}`;

  const distEntry = path.join(ROOT, 'dist', 'index.html');
  if (!fs.existsSync(distEntry)) {
    throw new Error('缺少 dist/：E2E 需要先构建前端。请先运行 `npm run build`。');
  }

  const serverLog = [];
  const downloadDirs = new Set();
  const server = spawn(process.execPath, [path.join(ROOT, 'server', 'index.ts')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      ARTVERSE_DB: dbFile,
      ARTVERSE_DATA_DIR: dataDir,
      NODE_ENV: 'test',
      AUTH_MODE: 'off',
      ACCESS_PASSCODE: '',
      PUBLIC_BASE_URL: '',
      CORS_ORIGINS: '',
      TRUST_PROXY: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (chunk) => serverLog.push(String(chunk)));
  server.stderr.on('data', (chunk) => serverLog.push(String(chunk)));

  await waitFor(
    async () => {
      try {
        const res = await fetch(`${base}/api/health`);
        return res.ok;
      } catch {
        return false;
      }
    },
    { timeout: 20000, label: '后端启动' },
  );

  const env = {
    base,
    tag,
    port,
    dbFile,
    dataDir,
    serverLog,
    chrome: null,
    async api(method, apiPath, body) {
      const res = await fetch(`${base}${apiPath}`, {
        method,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        /* 非 JSON */
      }
      return { status: res.status, body: json, text };
    },
    /**
     * 造一套确定的测试数据：项目 + 设计稿 + 含 2 矩形 1 文字的文档。
     * 种子数据只有模板和素材（seedIfEmpty 不建项目），所以 E2E 自己造。
     */
    async bootstrapDesign({ name = 'E2E 设计稿', width = 1200, height = 800 } = {}) {
      const project = await env.api('POST', '/api/projects', { name: 'E2E 项目', client: 'E2E', status: 'in_progress' });
      if (![200, 201].includes(project.status)) throw new Error(`建项目失败：${project.status} ${project.text}`);
      const projectId = project.body.data.id;

      const design = await env.api('POST', '/api/designs', { name, projectId, width, height, unit: 'px' });
      if (![200, 201].includes(design.status)) throw new Error(`建设计稿失败：${design.status} ${design.text}`);
      const designId = design.body.data.id;
      const doc = design.body.data.document;

      doc.pages[0].nodes = [
        { id: 'n_rect_a', type: 'rect', name: '矩形 A', x: 80, y: 80, width: 240, height: 160, fill: { kind: 'solid', color: '#3b82f6' }, cornerRadius: 12 },
        { id: 'n_rect_b', type: 'ellipse', name: '圆形 B', x: 380, y: 80, width: 180, height: 180, fill: { kind: 'solid', color: '#f59e0b' } },
        {
          id: 'n_text_c',
          type: 'text',
          name: '文字 C',
          x: 80,
          y: 320,
          width: 460,
          height: 96,
          text: '开业大吉 ARTVERSE 设计稿',
          fontSize: 28,
          fontFamily: '"Microsoft YaHei", sans-serif',
          fontWeight: 700,
          color: '#0f172a',
          align: 'left',
          lineHeight: 1.4,
          wrap: true,
        },
        { id: 'n_grad_d', type: 'rect', name: '渐变 D', x: 640, y: 80, width: 320, height: 180, fill: { kind: 'linear', angle: 45, stops: [{ offset: 0, color: '#3b82f6' }, { offset: 1, color: '#a855f7' }] }, cornerRadius: 14 },
      ];

      const saved = await env.api('PATCH', `/api/designs/${designId}`, { document: doc, saveVersion: true, message: 'E2E 初始化' });
      if (saved.status !== 200) throw new Error(`写入测试文档失败：${saved.status} ${saved.text}`);

      // 再加一个画板：批量导出/多画板相关断言需要 >1 页
      const page0 = doc.pages[0];
      doc.pages.push({
        id: 'page_e2e_2',
        name: '画板 2',
        x: page0.x + page0.width + 80,
        y: page0.y,
        width: page0.width,
        height: page0.height,
        background: page0.background,
        nodes: [
          { id: 'n_rect_e2', type: 'rect', name: '第二页矩形', x: 100, y: 100, width: 300, height: 200, fill: { kind: 'solid', color: '#10b981' }, cornerRadius: 16 },
        ],
      });
      const saved2 = await env.api('PATCH', `/api/designs/${designId}`, { document: doc, saveVersion: false });
      if (saved2.status !== 200) throw new Error(`添加第二画板失败：${saved2.status} ${saved2.text}`);
      return { projectId, designId, design: saved2.body.data };
    },
    async open(pathname) {
      if (!env.chrome) throw new Error('未启用 Chrome');
      const page = await env.chrome.newPage(`${base}${pathname}`);
      return page;
    },
    async close() {
      try {
        await env.chrome?.close();
      } catch {
        /* 忽略 */
      }
      try {
        server.kill();
      } catch {
        /* 忽略 */
      }
      await sleep(200);
      for (const dir of downloadDirs) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          /* 忽略 */
        }
      }
      downloadDirs.clear();
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* 忽略 */
      }
    },
  };

  if (withChrome) {
    env.chrome = await launchChrome(tag, (dir) => downloadDirs.add(dir));
    env.open = async (pathname) => {
      const page = await env.chrome.newPage(`${base}${pathname}`);
      return page;
    };
  }

  return env;
}

async function launchChrome(tag, onDownloadDir) {
  const exe = findChrome();
  const debugPort = await freePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), `artverse-chrome-${tag}-`));
  const child = spawn(
    exe,
    [
      '--headless=new',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profileDir}`,
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--hide-scrollbars',
      '--mute-audio',
      '--window-size=1680,1000',
      // Linux CI（容器/非 root 无 user namespace）默认沙箱起不来；只关沙箱，不改渲染参数。
      // --disable-dev-shm-usage 规避 CI 上 /dev/shm 过小导致的偶发崩溃。
      ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  await waitFor(
    async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
        return res.ok;
      } catch {
        return false;
      }
    },
    { timeout: 20000, label: 'Chrome 启动' },
  );

  const chrome = {
    port: debugPort,
    async newPage(url) {
      const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
      const ws = new WebSocket(target.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', reject, { once: true });
      });
      const page = new Page(new Cdp(ws), debugPort, tag, onDownloadDir);
      await page.attach();
      await page.waitFor(`document.readyState === 'complete'`, { label: `页面就绪 ${url}` });
      return page;
    },
    async close() {
      const exited = child.exitCode !== null || child.signalCode !== null
        ? Promise.resolve()
        : new Promise((resolve) => {
            child.once('exit', resolve);
            setTimeout(resolve, 2000);
          });
      try {
        child.kill();
      } catch {
        /* 忽略 */
      }
      await exited;
      for (let i = 0; i < 3; i += 1) {
        try {
          fs.rmSync(profileDir, { recursive: true, force: true });
          break;
        } catch {
          await sleep(100);
        }
      }
    },
  };
  return chrome;
}

/**
 * 等待编辑器真正就绪：`env.open()` 只等到 document 加载完，
 * React 挂载与文档拉取都在之后，直接断言会间歇性踩空。
 */
export async function waitForEditor(page, { nodes = 0, timeout = 30000 } = {}) {
  await page.waitFor(`!!document.querySelector('.board-dock nav [aria-current=page]')`, { label: '编辑器面板就绪', timeout });
  await page.waitFor(`!!document.querySelector('.canvas-area svg')`, { label: '画布就绪', timeout });
  if (nodes > 0) {
    await page.waitFor(`document.querySelectorAll('[data-node-id]').length >= ${nodes}`, { label: '节点渲染完成', timeout });
  }
}

/**
 * 跑一个步骤：失败时自动截图并带上现场信息。
 */
export function step(pageOrGetter, label, fn) {
  if (pageOrGetter === undefined) {
    throw new Error(`step("${label}") 收到 undefined：请改用 step(() => page, ...) 延迟获取页面对象`);
  }
  return async () => {
    try {
      await fn();
    } catch (error) {
      const page = typeof pageOrGetter === 'function' ? pageOrGetter() : pageOrGetter;
      const file = page
        ? await page.screenshot(`fail-${label.replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 40)}`).catch(() => null)
        : null;
      const consoleErrors = page ? page.collectConsoleErrors() : [];
      const detail = [`步骤失败：${label}`, `原因：${error.message}`];
      if (file) detail.push(`截图：${file}`);
      if (consoleErrors.length) detail.push(`控制台错误：${consoleErrors.slice(0, 5).join(' | ')}`);
      throw new Error(detail.join('\n'));
    }
  };
}
