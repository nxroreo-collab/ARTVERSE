/**
 * 局域网联机一键环境自检与自动配置脚本（npm run setup:lan）。
 *
 * 自动完成：
 * 1. 检查 Node.js 版本（>=22.6）与依赖安装情况；
 * 2. 初始化工作区本地 data/{uploads,raster,tmp,backups,logs} 目录；
 * 3. 自动生成/同步工作区根目录 .env（默认 HOST=0.0.0.0、PORT=8787）；
 * 4. 若缺少前端构建产物 dist/index.html（或传入 --build），自动构建前端；
 * 5. 探测真实局域网 IPv4 地址（排除虚拟代理网段）并检测 Windows 防火墙状态。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = path.join(ROOT, '.env');
const ENV_EXAMPLE = path.join(ROOT, '.env.example');
const DIST_INDEX = path.join(ROOT, 'dist', 'index.html');
const DATA_DIR = path.join(ROOT, 'data');

const forceBuild = process.argv.includes('--build');
const forceLanHost = !process.argv.includes('--keep-host');

function parseNodeVersion(v) {
  const [major = 0, minor = 0] = v.replace(/^v/, '').split('.').map(Number);
  return { major, minor };
}

function parseEnv(content) {
  const out = {};
  for (const line of content.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[m[1]] = val;
  }
  return out;
}

function detectLanAddresses(port) {
  const virtualRe = /(vethernet|wsl|hyper-v|vmware|virtualbox|vbox|docker|loopback|tailscale|zerotier|globalcloud|clash|mihomo|sing-box|wintun|utun|tun\d|tap\d|vpn|wireguard)/i;
  const list = [];
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.internal || info.family !== 'IPv4') continue;
      const parts = info.address.split('.').map(Number);
      if (parts.length !== 4) continue;
      const [a, b] = parts;
      if (a === 0 || a === 127 || (a === 169 && b === 254) || (a === 198 && (b === 18 || b === 19)) || a >= 224) continue;
      const virtual = virtualRe.test(name);
      const privateTier = a === 192 && b === 168 ? 3 : a === 10 ? 2 : a === 172 && b >= 16 && b <= 31 ? 1 : 0;
      const score = (virtual ? 0 : 10) + (/(以太网|ethernet|wi-?fi|wlan|en\d|eth\d)/i.test(name) ? 3 : 0) + privateTier;
      list.push({ name, address: info.address, url: `http://${info.address}:${port}`, virtual, score });
    }
  }
  list.sort((a, b) => b.score - a.score || a.address.localeCompare(b.address));
  return list;
}

function checkWindowsFirewall(port) {
  if (process.platform !== 'win32') return { supported: false, enabled: false, detail: '非 Windows 平台' };
  const ruleName = `ArtVerse-LAN-${port}`;
  const res = spawnSync('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${ruleName}`], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const ok = res.status === 0 && (res.stdout || '').includes(ruleName);
  return { supported: true, enabled: ok, ruleName };
}

console.log('\n==============================================================');
console.log('  绘界 ARTVERSE · 局域网联机环境自检与自动配置');
console.log('==============================================================\n');

// 1. Node 版本检查
const nv = parseNodeVersion(process.version);
if (nv.major < 22 || (nv.major === 22 && nv.minor < 6)) {
  console.error(`[FAIL] 当前 Node.js 版本 ${process.version} 过低，要求 >= 22.6（建议 >= 24）。`);
  process.exit(1);
}
console.log(`[OK]   Node.js 运行时：${process.version}`);

// 2. 依赖检查
const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
if (!fs.existsSync(viteBin)) {
  console.log('[INFO] 未检测到完整依赖，正在自动执行 npm install ...');
  let install;
  if (process.platform === 'win32') {
    const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (fs.existsSync(npmCli)) {
      install = spawnSync(process.execPath, [npmCli, 'install'], { cwd: ROOT, stdio: 'inherit' });
    } else {
      install = spawnSync('npm.cmd', ['install'], { cwd: ROOT, stdio: 'inherit', shell: true });
    }
  } else {
    install = spawnSync('npm', ['install'], { cwd: ROOT, stdio: 'inherit' });
  }
  if (install.status !== 0) {
    console.error('[FAIL] 依赖安装失败，请检查网络连接后重试。');
    process.exit(1);
  }
}
console.log('[OK]   Node 依赖完整（node_modules 已就绪）');

// 3. 工作区本地数据目录初始化
for (const sub of ['', 'uploads', 'raster', 'tmp', 'backups', 'logs']) {
  fs.mkdirSync(path.join(DATA_DIR, sub), { recursive: true });
}
console.log(`[OK]   工作区本地数据目录已就绪：${DATA_DIR}`);

// 4. 工作区 .env 生成/确认
if (!fs.existsSync(ENV_FILE)) {
  if (fs.existsSync(ENV_EXAMPLE)) {
    fs.copyFileSync(ENV_EXAMPLE, ENV_FILE);
  } else {
    fs.writeFileSync(ENV_FILE, 'HOST=0.0.0.0\nPORT=8787\nAUTH_MODE=off\n', 'utf8');
  }
  console.log(`[OK]   已生成工作区配置文件：${ENV_FILE}`);
} else {
  let content = fs.readFileSync(ENV_FILE, 'utf8');
  const parsed = parseEnv(content);
  if (forceLanHost && parsed.HOST === '127.0.0.1') {
    content = content.replace(/^\s*HOST\s*=\s*127\.0\.0\.1\s*$/m, 'HOST=0.0.0.0');
    fs.writeFileSync(ENV_FILE, content, 'utf8');
    console.log(`[OK]   已将工作区 .env 中的 HOST 更新为 0.0.0.0（局域网开放）`);
  } else {
    console.log(`[OK]   已保留现有工作区配置文件：${ENV_FILE}`);
  }
}

const envMap = parseEnv(fs.readFileSync(ENV_FILE, 'utf8'));
const host = envMap.HOST || '0.0.0.0';
const port = Number(envMap.PORT || 8787);

// 5. 构建前端产物 dist/
if (!fs.existsSync(DIST_INDEX) || forceBuild) {
  console.log('[INFO] 正在构建前端静态产物（dist/）...');
  const built = spawnSync(process.execPath, [viteBin, 'build'], { cwd: ROOT, stdio: 'inherit' });
  if (built.status !== 0) {
    console.error('[FAIL] 前端构建失败');
    process.exit(1);
  }
}
console.log(`[OK]   前端静态产物已就绪：${path.join(ROOT, 'dist')}`);

// 6. 探测局域网地址
const lans = detectLanAddresses(port);
console.log('\n---------------------- 访问地址预览 ----------------------');
console.log(`  本机访问：http://127.0.0.1:${port}`);
if (lans.length > 0) {
  for (let i = 0; i < lans.length; i += 1) {
    const item = lans[i];
    const tag = i === 0 ? '★ 推荐发给局域网同事' : item.virtual ? '虚拟网卡' : '备选';
    console.log(`  局域网  ：${item.url}  (${item.name} · ${tag})`);
  }
} else {
  console.log('  局域网  ：暂未检测到私有局域网 IPv4 地址（请检查网线或 Wi-Fi 连接）');
}
console.log(`  监听配置：HOST=${host}  PORT=${port}`);

// 7. Windows 防火墙状态检测
const fw = checkWindowsFirewall(port);
if (fw.supported) {
  console.log('\n---------------------- Windows 防火墙 ----------------------');
  if (fw.enabled) {
    console.log(`[OK]   已检测到专用网络放行规则：${fw.ruleName}（TCP ${port}）`);
  } else {
    console.log(`[提示] 尚未检测到局域网入站放行规则（${fw.ruleName}）。`);
    console.log('       若局域网其他电脑无法连接，请以管理员身份运行：');
    console.log(`       powershell -ExecutionPolicy Bypass -File scripts/lan-firewall.ps1 -Action enable -Port ${port}`);
  }
}

console.log('\n---------------------- 启动方式 ----------------------');
console.log('  局域网正式运行（推荐）：npm.cmd run start:lan');
console.log('  局域网开发热更新      ：npm.cmd run dev:lan');
console.log('  全部数据目录          ：' + DATA_DIR);
console.log('');
