/**
 * 外部 LLM 请求构造与安全校验（纯函数，无数据库与环境变量副作用）。
 *
 * 设计目的：
 * - 供 server/modules/ai.ts 与单元测试/集成测试共同引用，避免测试文件误触发 server/db.ts 顶层副作用；
 * - 内置 SSRF 基础防护：禁止非 http(s) 协议，默认拦截云元数据地址与内网/回环地址（ollama 本地推理或显式配置 ALLOW_PRIVATE_AI_ENDPOINTS=1 除外）。
 */

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export interface ExternalLlmConfig {
  provider: string;
  endpoint: string;
  model: string;
  api_key: string;
}

export interface ExternalLlmRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  model: string;
  format: 'openai' | 'gemini';
}

export interface ExternalLlmImage {
  mimeType: string;
  base64: string;
  dataUrl: string;
}

function isIpv4PrivateOrSpecial(host: string): 'metadata' | 'loopback' | 'private' | null {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const [a, b, c, d] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if ([a, b, c, d].some((n) => n < 0 || n > 255)) return 'private';
  if (a === 169 && b === 254) return 'metadata';
  if (a === 127 || a === 0) return 'loopback';
  if (a === 10) return 'private';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 168) return 'private';
  if (a === 100 && b >= 64 && b <= 127) return 'private'; // CGNAT
  return null;
}

function ipv4FromMappedHex(mapped: string): string | null {
  const m = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (!m) return null;
  const hi = Number.parseInt(m[1], 16);
  const lo = Number.parseInt(m[2], 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function classifyHost(rawHostname: string): 'metadata' | 'loopback' | 'private' | 'public' {
  const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return 'private';
  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback';
  if (host === 'metadata.google.internal' || host === 'metadata.goog') return 'metadata';

  if (host.includes(':')) {
    if (host === '::1' || host === '::') return 'loopback';
    if (/^fe[89ab][0-9a-f]:/i.test(host) || /^f[cd][0-9a-f]{2}:/i.test(host)) return 'private';
    if (host.startsWith('::ffff:')) {
      const mapped = host.slice(7);
      const v4Direct = isIpv4PrivateOrSpecial(mapped);
      if (v4Direct) return v4Direct;
      const ipv4FromHex = ipv4FromMappedHex(mapped);
      if (ipv4FromHex) {
        const v4Hex = isIpv4PrivateOrSpecial(ipv4FromHex);
        if (v4Hex) return v4Hex;
      }
    }
    return 'public';
  }

  const v4 = isIpv4PrivateOrSpecial(host);
  if (v4) return v4;
  if (host.endsWith('.local') || host.endsWith('.internal')) return 'private';
  return 'public';
}

function checkHostClassification(
  kind: 'metadata' | 'loopback' | 'private' | 'public',
  provider: string,
  allowPrivate: boolean,
): { ok: true } | { ok: false; reason: string } {
  if (kind === 'metadata') {
    return { ok: false, reason: '安全策略拦截：禁止访问链路本地/云元数据地址' };
  }
  if ((kind === 'loopback' || kind === 'private') && provider !== 'ollama' && !allowPrivate) {
    return {
      ok: false,
      reason: '安全策略拦截：云模型自定义地址禁止指向本机或内网 IP（如需接入内网网关请使用 Ollama 模式或设置 ALLOW_PRIVATE_AI_ENDPOINTS=1）',
    };
  }
  return { ok: true };
}

/**
 * 解析域名并校验所有返回 IP（防 DNS Rebinding / 内网域名绕过）；
 * 主机为 IP 字面量时跳过 DNS 查询直接校验。
 */
export async function resolveAndCheckHost(
  hostname: string,
  provider: string,
  allowPrivate = process.env.ALLOW_PRIVATE_AI_ENDPOINTS === '1',
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return { ok: false, reason: '外部模型接口主机名不能为空' };

  if (isIP(host) !== 0) {
    return checkHostClassification(classifyHost(host), provider, allowPrivate);
  }

  let records: { address: string }[];
  try {
    records = await lookup(host, { all: true });
  } catch {
    return { ok: false, reason: '外部模型接口域名解析失败，已降级为离线引擎' };
  }
  if (!records || records.length === 0) {
    return { ok: false, reason: '外部模型接口域名未解析到有效地址，已降级为离线引擎' };
  }

  for (const rec of records) {
    const check = checkHostClassification(classifyHost(rec.address), provider, allowPrivate);
    if (!check.ok) return check;
  }
  return { ok: true };
}

/**
 * 校验外部 AI 网关地址，防 SSRF 探测内网与云元数据服务。
 * - 始终拒绝非 http/https 协议与云元数据地址（169.254.0.0/16 等）；
 * - provider === 'ollama' 或设置 ALLOW_PRIVATE_AI_ENDPOINTS=1 时允许回环/内网地址；
 * - 其余云模型（openai / gemini）默认禁止自定义指向回环或内网地址。
 */
export function validateExternalEndpointUrl(
  rawUrl: string,
  provider: string,
  allowPrivate = process.env.ALLOW_PRIVATE_AI_ENDPOINTS === '1',
): { ok: true; url: string } | { ok: false; reason: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { ok: false, reason: '外部模型接口地址不能为空' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: '外部模型接口地址格式不合法' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: `不支持的接口协议 ${parsed.protocol}，仅允许 http:// 或 https://` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: '外部模型接口地址不允许内嵌账号密码' };
  }
  const check = checkHostClassification(classifyHost(parsed.hostname), provider, allowPrivate);
  if (!check.ok) return check;
  return { ok: true, url: parsed.toString() };
}

/** 根据网关配置构建外部 LLM 请求（支持纯文本与多模态参考图输入：Gemini inlineData / OpenAI·Ollama image_url） */
export function buildExternalLlmRequest(
  cfg: ExternalLlmConfig,
  systemPrompt: string,
  userPrompt: string,
  image?: ExternalLlmImage,
): { req: ExternalLlmRequest | null; reason?: string } {
  if (cfg.provider === 'offline') return { req: null };

  if (cfg.provider === 'gemini') {
    const model = cfg.model?.trim() || 'gemini-2.5-flash';
    if (!cfg.api_key?.trim() && !cfg.endpoint?.trim()) {
      return { req: null, reason: 'Gemini 未配置 API Key，已降级为离线引擎' };
    }
    const baseEndpoint = cfg.endpoint?.trim();
    const rawUrl = baseEndpoint
      ? baseEndpoint.includes('{model}')
        ? baseEndpoint.replace('{model}', encodeURIComponent(model))
        : baseEndpoint
      : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const checkedUrl = validateExternalEndpointUrl(rawUrl, cfg.provider);
    if (!checkedUrl.ok) return { req: null, reason: checkedUrl.reason };

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (cfg.api_key?.trim()) headers['x-goog-api-key'] = cfg.api_key.trim();
    const userParts: Record<string, unknown>[] = [{ text: userPrompt }];
    if (image) {
      userParts.push({ inlineData: { mimeType: image.mimeType, data: image.base64 } });
    }
    return {
      req: {
        url: checkedUrl.url,
        headers,
        model,
        format: 'gemini',
        body: {
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: userParts }],
          generationConfig: { temperature: 0.3, responseMimeType: 'application/json' },
        },
      },
    };
  }

  const model = cfg.model?.trim() || (cfg.provider === 'ollama' ? 'qwen2.5' : 'gpt-4o-mini');
  const rawUrl =
    cfg.endpoint?.trim() ||
    (cfg.provider === 'ollama'
      ? 'http://127.0.0.1:11434/v1/chat/completions'
      : cfg.provider === 'openai'
        ? 'https://api.openai.com/v1/chat/completions'
        : '');
  if (!rawUrl) return { req: null, reason: `未配置 ${cfg.provider} 接口地址，已降级为离线引擎` };
  if (cfg.provider === 'openai' && !cfg.api_key?.trim()) {
    return { req: null, reason: 'OpenAI 兼容网关未配置 API Key，已降级为离线引擎' };
  }
  const checkedUrl = validateExternalEndpointUrl(rawUrl, cfg.provider);
  if (!checkedUrl.ok) return { req: null, reason: checkedUrl.reason };

  const userContent = image
    ? [
        { type: 'text', text: userPrompt },
        { type: 'image_url', image_url: { url: image.dataUrl } },
      ]
    : userPrompt;

  return {
    req: {
      url: checkedUrl.url,
      model,
      format: 'openai',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.api_key?.trim() ? { Authorization: `Bearer ${cfg.api_key.trim()}` } : {}),
      },
      body: {
        model,
        temperature: 0.3,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent },
        ],
      },
    },
  };
}

export function extractTextFromLlmJson(format: 'openai' | 'gemini', payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  if (format === 'gemini') {
    const candidates = (payload as { candidates?: { content?: { parts?: { text?: string }[] } }[] }).candidates;
    return candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  }
  const choices = (payload as { choices?: { message?: { content?: string } }[] }).choices;
  return choices?.[0]?.message?.content ?? '';
}
