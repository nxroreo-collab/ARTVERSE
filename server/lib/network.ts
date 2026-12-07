/**
 * 本机局域网网卡探测与对外分享地址解析。
 *
 * 设计要点：
 * - 自动排除 127.x 回环、169.254.x APIPA、以及常见代理/TUN 虚拟网卡段（如 198.18.0.0/15）；
 * - 按私有内网网段（192.168.x.x > 10.x.x.x > 172.16-31.x.x）与物理网卡优先级排序；
 * - 生成分享链接时：若配置了 PUBLIC_BASE_URL（未来外网域名）则优先使用；
 *   若本机以局域网模式运行且当前通过 127.0.0.1 访问，则自动切换为首选局域网地址，避免发出“打不开的 127.0.0.1 链接”。
 */
import os from 'node:os';
import type { Request } from 'express';

export interface LanAddressInfo {
  interfaceName: string;
  address: string;
  cidr: string | null;
  url: string;
  recommended: boolean;
  virtual: boolean;
}

const VIRTUAL_ADAPTER_RE = /(vethernet|wsl|hyper-v|vmware|virtualbox|vbox|docker|loopback|tailscale|zerotier|globalcloud|clash|mihomo|sing-box|wintun|utun|tun\d|tap\d|vpn|wireguard)/i;

function isPrivateLanIpv4(ip: string): number {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return 0;
  const [a, b] = parts;
  // 192.168.0.0/16：最常见办公/家庭局域网
  if (a === 192 && b === 168) return 3;
  // 10.0.0.0/8：企业内网
  if (a === 10) return 2;
  // 172.16.0.0/12：内网/VLAN
  if (a === 172 && b >= 16 && b <= 31) return 1;
  return 0;
}

function isIgnoredIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4) return true;
  const [a, b] = parts;
  if (a === 0 || a === 127) return true; // 未指定 / 回环
  if (a === 169 && b === 254) return true; // APIPA 链路本地
  if (a === 198 && (b === 18 || b === 19)) return true; // RFC2544 基准段，常被代理软件 TUN 占用
  if (a >= 224) return true; // 组播/保留
  return false;
}

export function isLanBindHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === '0.0.0.0' || normalized === '::' || normalized === '[::]';
}

export function isLoopbackHostname(hostOrOrigin: string): boolean {
  const clean = hostOrOrigin
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0];
  const hostname = clean.startsWith('[') ? clean.slice(1, clean.indexOf(']')) : clean.split(':')[0];
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '0.0.0.0';
}

/** 探测本机所有可用局域网 IPv4 地址（首选地址排在最前且 recommended=true） */
export function getLanAddresses(port: number): LanAddressInfo[] {
  const ifaces = os.networkInterfaces();
  const candidates: (LanAddressInfo & { score: number })[] = [];

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.internal) continue;
      if (info.family !== 'IPv4') continue;
      if (isIgnoredIpv4(info.address)) continue;

      const virtual = VIRTUAL_ADAPTER_RE.test(name);
      const privateTier = isPrivateLanIpv4(info.address);
      const physicalBonus = virtual ? 0 : 10;
      const ethernetWifiBonus = /(以太网|ethernet|wi-?fi|wlan|en\d|eth\d)/i.test(name) ? 3 : 0;
      const score = physicalBonus + ethernetWifiBonus + privateTier;

      candidates.push({
        interfaceName: name,
        address: info.address,
        cidr: info.cidr ?? null,
        url: `http://${info.address}:${port}`,
        recommended: false,
        virtual,
        score,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.address.localeCompare(b.address));

  return candidates.map(({ score: _score, ...item }, index) => ({
    ...item,
    recommended: index === 0,
  }));
}

/** 从当前 HTTP 请求还原客户端看到的 Origin（自动兼容反向代理 X-Forwarded-Proto/Host） */
export function resolveRequestOrigin(req: Request, fallbackPort: number): string {
  const host = req.get('host')?.trim();
  const proto = req.protocol || 'http';
  if (host) return `${proto}://${host}`;
  return `http://127.0.0.1:${fallbackPort}`;
}

/**
 * 解析分享链接与外部访问应使用的基础地址：
 * 1. 若显式配置了 PUBLIC_BASE_URL（例如未来上外网的 https://art.example.com），无条件优先使用；
 * 2. 若当前服务运行在局域网模式（0.0.0.0），且请求本身来自本机回环（127.0.0.1/localhost），自动替换为首选局域网地址；
 * 3. 否则使用当前请求 Origin（局域网其他机器或外网反代访问时天然正确）。
 */
export function resolveShareBaseUrl(
  req: Request,
  opts: { listenHost: string; port: number; publicBaseUrl: string; lanAddresses?: LanAddressInfo[] },
): string {
  if (opts.publicBaseUrl) return opts.publicBaseUrl;
  const reqOrigin = resolveRequestOrigin(req, opts.port);
  const reqHost = req.get('host') ?? '';
  if (isLanBindHost(opts.listenHost) && isLoopbackHostname(reqHost)) {
    const list = opts.lanAddresses ?? getLanAddresses(opts.port);
    if (list.length > 0) return list[0].url;
  }
  return reqOrigin;
}
