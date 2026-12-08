/**
 * AI 设计副驾后端网关：
 * - 配置持久化：支持 'offline'（纯本地规则引擎） / 'openai'（OpenAI 兼容接口） / 'gemini'（Google Gemini API） / 'ollama'
 * - POST /api/ai/generate：优先按配置调用大模型生成 DesignSpec；无 Key、离线模式或失败时安全降级至本地版式编译器并返回 fallbackReason
 * - POST /api/ai/test：测试当前或临时模型网关连通性与耗时
 * - POST /api/ai/edit：多轮自然语言局部改稿（外接模型结构化补丁 + 本地编译器兜底，结果经 DesignDocument 校验保证合法）
 */
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { UPLOAD_DIR, db, nowIso } from '../db.ts';
import { asRecord, badRequest, handler, ok, optionalString, requireString } from '../lib/http.ts';
import {
  buildExternalLlmRequest,
  extractTextFromLlmJson,
  resolveAndCheckHost,
  validateExternalEndpointUrl,
  type ExternalLlmImage,
  type ExternalLlmRequest,
} from '../lib/ai-request.ts';
export {
  buildExternalLlmRequest,
  resolveAndCheckHost,
  validateExternalEndpointUrl,
  type ExternalLlmImage,
  type ExternalLlmRequest,
};
import {
  applyAiInstructionToDoc,
  compileDesignSpecToDocument,
  parsePromptToDesignSpec,
  type AiBrandPalette,
  type DesignSpec,
} from '../../src/ai/compiler.ts';
import {
  compileReplicaPlanToDocument,
  sanitizeReplicaPlan,
  type ReplicaPlan,
} from '../../src/ai/replicator.ts';
import { ensureDocumentDefaults, validateDocument, type DesignDocument, type SceneNode } from '../../src/shared/design-schema.ts';

export interface AiSettingRow {
  id: string;
  provider: string;
  endpoint: string;
  model: string;
  api_key: string;
  updated_at: string;
}

export interface AiConfigDto {
  provider: 'offline' | 'openai' | 'gemini' | 'ollama';
  endpoint: string;
  model: string;
  hasApiKey: boolean;
  updatedAt: string;
}

function getAiRow(): AiSettingRow {
  const row = db.prepare("SELECT * FROM ai_settings WHERE id = 'default'").get() as AiSettingRow | undefined;
  if (row) return row;
  const now = nowIso();
  db.prepare(
    "INSERT OR IGNORE INTO ai_settings (id, provider, endpoint, model, api_key, updated_at) VALUES ('default', 'offline', '', '', '', ?)",
  ).run(now);
  return db.prepare("SELECT * FROM ai_settings WHERE id = 'default'").get() as AiSettingRow;
}

function toDto(row: AiSettingRow): AiConfigDto {
  const provider = (['offline', 'openai', 'gemini', 'ollama'].includes(row.provider) ? row.provider : 'offline') as AiConfigDto['provider'];
  return {
    provider,
    endpoint: row.endpoint,
    model: row.model,
    hasApiKey: Boolean(row.api_key),
    updatedAt: row.updated_at,
  };
}

const MAX_LLM_RESPONSE_BYTES = 2 * 1024 * 1024;

async function readResponseJsonWithLimit(res: Response, maxBytes: number): Promise<unknown> {
  const contentLength = res.headers.get('content-length');
  if (contentLength) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel();
      throw new Error('外部模型响应体超过 2MB 上限');
    }
  }
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('外部模型响应体超过 2MB 上限');
    }
    return JSON.parse(text);
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('外部模型响应体超过 2MB 上限');
      }
      chunks.push(Buffer.from(value));
    }
  }
  return JSON.parse(Buffer.concat(chunks, total).toString('utf8'));
}

async function callExternalLlmJson(
  cfg: Pick<AiSettingRow, 'provider' | 'endpoint' | 'model' | 'api_key'>,
  systemPrompt: string,
  userPrompt: string,
  timeoutMs = 15000,
  image?: ExternalLlmImage,
): Promise<{ parsed: Record<string, unknown> | null; source: string; fallbackReason?: string; latencyMs: number; model: string }> {
  const started = Date.now();
  const built = buildExternalLlmRequest(cfg, systemPrompt, userPrompt, image);
  if (!built.req) {
    return {
      parsed: null,
      source: cfg.provider === 'offline' ? 'offline-compiler' : 'offline-fallback',
      fallbackReason: built.reason,
      latencyMs: Date.now() - started,
      model: cfg.model || 'offline-compiler',
    };
  }

  const { req } = built;
  const parsedUrl = new URL(req.url);
  const dnsCheck = await resolveAndCheckHost(parsedUrl.hostname, cfg.provider);
  if (!dnsCheck.ok) {
    return {
      parsed: null,
      source: 'offline-fallback',
      fallbackReason: dnsCheck.reason,
      latencyMs: Date.now() - started,
      model: req.model,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(req.url, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: req.headers,
      body: JSON.stringify(req.body),
    });
    if (!res.ok) {
      return {
        parsed: null,
        source: 'offline-fallback',
        fallbackReason: `外部模型接口返回 HTTP ${res.status}`,
        latencyMs: Date.now() - started,
        model: req.model,
      };
    }
    const payload = await readResponseJsonWithLimit(res, MAX_LLM_RESPONSE_BYTES);
    const text = extractTextFromLlmJson(req.format, payload);
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) {
      return {
        parsed: null,
        source: 'offline-fallback',
        fallbackReason: '外部模型未返回合法 JSON 结构',
        latencyMs: Date.now() - started,
        model: req.model,
      };
    }
    const parsed = JSON.parse(match[0]) as Record<string, unknown>;
    return { parsed, source: cfg.provider, latencyMs: Date.now() - started, model: req.model };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      parsed: null,
      source: 'offline-fallback',
      fallbackReason: `外部模型调用失败：${msg}`,
      latencyMs: Date.now() - started,
      model: req.model,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** 尝试通过配置的外部接口生成结构化 JSON DesignSpec */
async function tryExternalLlmSpec(
  cfg: AiSettingRow,
  prompt: string,
  fallback: DesignSpec,
): Promise<{ spec: DesignSpec; source: string; fallbackReason?: string }> {
  const systemPrompt =
    '你是平面广告排版助手。请严格返回一个 JSON 对象（无 markdown 包裹），包含字段：title, subtitle, footer, layout ("poster"|"columns"|"banner"|"card"|"minimal"), cta, columns (可选数组 [{heading, body}])。';
  const res = await callExternalLlmJson(cfg, systemPrompt, prompt, 14000);
  if (!res.parsed) {
    return { spec: fallback, source: res.source, ...(res.fallbackReason ? { fallbackReason: res.fallbackReason } : {}) };
  }
  const parsed = res.parsed as Partial<DesignSpec>;
  return {
    spec: {
      ...fallback,
      title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : fallback.title,
      subtitle: typeof parsed.subtitle === 'string' ? parsed.subtitle : fallback.subtitle,
      footer: typeof parsed.footer === 'string' ? parsed.footer : fallback.footer,
      cta: typeof parsed.cta === 'string' ? parsed.cta : fallback.cta,
      layout: parsed.layout && ['poster', 'columns', 'banner', 'card', 'minimal'].includes(parsed.layout) ? parsed.layout : fallback.layout,
      columns: Array.isArray(parsed.columns) && parsed.columns.length ? parsed.columns : fallback.columns,
    },
    source: res.source,
  };
}

interface AiNodePatch {
  id: string;
  text?: string;
  fontSize?: number;
  color?: string;
  fillColor?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

function summarizeNodesForLlm(nodes: SceneNode[], selectedSet: Set<string>): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const visit = (list: SceneNode[]) => {
    for (const n of list) {
      if (out.length >= 40) return;
      if (selectedSet.size === 0 || selectedSet.has(n.id)) {
        out.push({
          id: n.id,
          type: n.type,
          name: n.name ?? '',
          x: Math.round(n.x),
          y: Math.round(n.y),
          width: Math.round(n.width),
          height: Math.round(n.height),
          ...(n.type === 'text' ? { text: n.text.slice(0, 120), fontSize: n.fontSize, color: n.color } : {}),
          ...('fill' in n && n.fill.kind === 'solid' ? { fillColor: n.fill.color } : {}),
        });
      }
      if ('children' in n && Array.isArray(n.children)) visit(n.children);
    }
  };
  visit(nodes);
  return out;
}

function applyStructuredPatches(nodes: SceneNode[], patches: Map<string, AiNodePatch>): { nodes: SceneNode[]; applied: number } {
  let applied = 0;
  const walk = (list: SceneNode[]): SceneNode[] =>
    list.map((n): SceneNode => {
      let cur = n;
      if ('children' in cur && Array.isArray(cur.children)) {
        cur = { ...cur, children: walk(cur.children) } as SceneNode;
      }
      const p = patches.get(cur.id);
      if (!p) return cur;
      applied += 1;
      const next: Record<string, unknown> = { ...cur };
      if (typeof p.x === 'number' && Number.isFinite(p.x)) next.x = p.x;
      if (typeof p.y === 'number' && Number.isFinite(p.y)) next.y = p.y;
      if (typeof p.width === 'number' && Number.isFinite(p.width) && p.width >= 1) next.width = p.width;
      if (typeof p.height === 'number' && Number.isFinite(p.height) && p.height >= 1) next.height = p.height;
      if (cur.type === 'text') {
        if (typeof p.text === 'string') next.text = p.text;
        if (typeof p.fontSize === 'number' && p.fontSize >= 4 && p.fontSize <= 1000) next.fontSize = p.fontSize;
        if (typeof p.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(p.color)) next.color = p.color;
      } else if ('fill' in cur && typeof p.fillColor === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(p.fillColor)) {
        next.fill = { kind: 'solid', color: p.fillColor };
      }
      return next as unknown as SceneNode;
    });
  return { nodes: walk(nodes), applied };
}

export const aiRouter = Router();

aiRouter.get(
  '/config',
  handler((_req, res) => {
    ok(res, toDto(getAiRow()));
  }),
);

aiRouter.put(
  '/config',
  handler((req, res) => {
    const cur = getAiRow();
    const body = asRecord(req.body);
    const provider = body.provider !== undefined ? (optionalString(body, 'provider', 32) ?? '') : cur.provider;
    if (!['offline', 'openai', 'gemini', 'ollama'].includes(provider)) {
      throw badRequest('provider 必须为 offline / openai / gemini / ollama');
    }
    const endpoint = body.endpoint !== undefined ? (optionalString(body, 'endpoint', 500) ?? '') : cur.endpoint;
    const model = body.model !== undefined ? (optionalString(body, 'model', 120) ?? '') : cur.model;
    const apiKey = body.apiKey !== undefined ? (optionalString(body, 'apiKey', 500) ?? '') : cur.api_key;
    if (provider !== 'offline' && endpoint.trim()) {
      const probe = endpoint.trim().replace('{model}', encodeURIComponent(model.trim() || 'gemini-2.5-flash'));
      const check = validateExternalEndpointUrl(probe, provider);
      if (!check.ok) throw badRequest(check.reason);
    }
    const now = nowIso();
    db.prepare(
      "UPDATE ai_settings SET provider=?, endpoint=?, model=?, api_key=?, updated_at=? WHERE id='default'",
    ).run(provider, endpoint, model, apiKey, now);
    ok(res, toDto(getAiRow()));
  }),
);

function defaultOriginForProvider(provider: string): string {
  if (provider === 'openai') return 'https://api.openai.com';
  if (provider === 'gemini') return 'https://generativelanguage.googleapis.com';
  if (provider === 'ollama') return 'http://127.0.0.1:11434';
  return '';
}

function extractUrlOrigin(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed.replace('{model}', 'model')).origin.toLowerCase();
  } catch {
    return null;
  }
}

aiRouter.post(
  '/test',
  handler(async (req, res) => {
    const cur = getAiRow();
    const body = req.body && typeof req.body === 'object' ? asRecord(req.body) : {};
    const nextProvider = optionalString(body, 'provider', 32) ?? cur.provider;
    const nextEndpoint = body.endpoint !== undefined ? (optionalString(body, 'endpoint', 500) ?? '') : cur.endpoint;
    const nextModel = body.model !== undefined ? (optionalString(body, 'model', 120) ?? '') : cur.model;
    const bodyApiKey = body.apiKey !== undefined ? (optionalString(body, 'apiKey', 500) ?? '').trim() : '';

    if (nextProvider !== 'offline' && !bodyApiKey && Boolean(cur.api_key)) {
      const providerChanged = body.provider !== undefined && nextProvider !== cur.provider;
      let endpointOriginChanged = false;
      if (body.endpoint !== undefined && nextEndpoint.trim()) {
        const nextOrigin = extractUrlOrigin(nextEndpoint);
        if (!nextOrigin) {
          throw badRequest('外部模型接口地址格式不合法');
        }
        const baseRaw = cur.endpoint.trim() || defaultOriginForProvider(cur.provider);
        const baseOrigin = baseRaw ? extractUrlOrigin(baseRaw) : null;
        endpointOriginChanged = nextOrigin !== baseOrigin;
      }
      if (providerChanged || endpointOriginChanged) {
        throw badRequest('变更服务商或接口域名时请提供新的 API Key，禁止复用已保存密钥');
      }
    }

    const cfg: AiSettingRow = {
      ...cur,
      provider: nextProvider,
      endpoint: nextEndpoint,
      model: nextModel,
      api_key: bodyApiKey || cur.api_key,
    };

    if (cfg.provider === 'offline') {
      ok(res, { ok: true, provider: 'offline', model: 'offline-compiler', latencyMs: 0, message: '本地离线版式编译器就绪' });
      return;
    }

    const r = await callExternalLlmJson(
      cfg,
      '请严格返回 JSON：{"ok":true}',
      'ping',
      10000,
    );
    ok(res, {
      ok: Boolean(r.parsed),
      provider: cfg.provider,
      model: r.model,
      latencyMs: r.latencyMs,
      ...(r.fallbackReason ? { error: r.fallbackReason } : { message: '外部模型网关连接成功' }),
    });
  }),
);

aiRouter.post(
  '/generate',
  handler(async (req, res) => {
    const body = asRecord(req.body);
    const prompt = requireString(body, 'prompt', 2000);
    const brandPalette =
      body.palette && typeof body.palette === 'object' ? (body.palette as Partial<AiBrandPalette>) : undefined;

    const baseSpec = parsePromptToDesignSpec(prompt, brandPalette);
    const cfg = getAiRow();
    const { spec, source, fallbackReason } = await tryExternalLlmSpec(cfg, prompt, baseSpec);
    const document = compileDesignSpecToDocument(spec);
    ok(res, { spec, document, source, ...(fallbackReason ? { fallbackReason } : {}) });
  }),
);

aiRouter.post(
  '/edit',
  handler(async (req, res) => {
    const body = asRecord(req.body);
    const instruction = requireString(body, 'instruction', 2000);
    const pageIndex = typeof body.pageIndex === 'number' && Number.isFinite(body.pageIndex) ? Math.max(0, Math.floor(body.pageIndex)) : 0;
    const selectedIds = Array.isArray(body.selectedIds) ? body.selectedIds.map(String) : [];
    if (!body.document || typeof body.document !== 'object') {
      throw badRequest('缺少待编辑的 document 对象');
    }

    const normalized = ensureDocumentDefaults(body.document as DesignDocument);
    const checked = validateDocument(normalized);
    if (!checked.ok) {
      throw badRequest('设计文档校验失败：' + checked.errors.slice(0, 3).join('；'));
    }
    const baseDoc: DesignDocument = checked.document;
    const cfg = getAiRow();

    if (cfg.provider !== 'offline') {
      const page = baseDoc.pages[pageIndex] ?? baseDoc.pages[0];
      const summary = summarizeNodesForLlm(page.nodes, new Set(selectedIds));
      const systemPrompt =
        '你是专业平面设计局部改稿助手。根据用户指令和当前画板节点列表，返回严格 JSON：{"summary":"简短中文修改说明","patches":[{"id":"节点id","text?":"新文案","fontSize?":24,"color?":"#111111","fillColor?":"#ff0000","x?":0,"y?":0,"width?":100,"height?":40}]}。仅修改需要调整的字段。';
      const userPrompt = `指令：${instruction}\n画板尺寸：${page.width}x${page.height} ${baseDoc.canvas.unit}\n节点列表：${JSON.stringify(summary)}`;
      const llm = await callExternalLlmJson(cfg, systemPrompt, userPrompt, 14000);
      if (llm.parsed && Array.isArray(llm.parsed.patches) && llm.parsed.patches.length > 0) {
        const map = new Map<string, AiNodePatch>();
        for (const item of llm.parsed.patches as AiNodePatch[]) {
          if (item && typeof item.id === 'string') map.set(item.id, item);
        }
        const patched = applyStructuredPatches(page.nodes, map);
        if (patched.applied > 0) {
          const nextDoc: DesignDocument = {
            ...baseDoc,
            pages: baseDoc.pages.map((p, idx) => (idx === pageIndex ? { ...p, nodes: patched.nodes } : p)),
          };
          const validated = validateDocument(nextDoc);
          if (validated.ok) {
            ok(res, {
              document: validated.document,
              summary: typeof llm.parsed.summary === 'string' && llm.parsed.summary.trim() ? llm.parsed.summary.trim() : `AI 已修改 ${patched.applied} 个图层`,
              changes: patched.applied,
              source: llm.source,
            });
            return;
          }
        }
      }
      const fallback = applyAiInstructionToDoc(baseDoc, pageIndex, selectedIds, instruction);
      ok(res, {
        document: fallback.doc,
        summary: fallback.summary,
        changes: fallback.doc === baseDoc ? 0 : 1,
        source: 'offline-fallback',
        ...(llm.fallbackReason ? { fallbackReason: llm.fallbackReason } : {}),
      });
      return;
    }

    const local = applyAiInstructionToDoc(baseDoc, pageIndex, selectedIds, instruction);
    ok(res, {
      document: local.doc,
      summary: local.summary,
      changes: local.doc === baseDoc ? 0 : 1,
      source: 'offline-compiler',
    });
  }),
);

function buildDefaultReplicaFallback(prompt: string, width: number, height: number, unit: 'px' | 'mm'): ReplicaPlan {
  const title = prompt.trim().slice(0, 24) || '参考图复刻设计稿';
  return {
    title,
    aspectRatio: Math.round((width / Math.max(1, height)) * 100) / 100,
    suggestedWidth: width,
    suggestedHeight: height,
    unit,
    background: '#f8fafc',
    palette: { primary: '#2563eb', secondary: '#1e40af', accent: '#f59e0b', bg: '#f8fafc', ink: '#0f172a' },
    elements: [
      { kind: 'rect', name: '顶部横幅', x: 0, y: 0, w: 1, h: 0.22, gradient: { angle: 120, from: '#2563eb', to: '#1e40af' } },
      { kind: 'text', name: '主标题', x: 0.06, y: 0.05, w: 0.88, h: 0.12, text: title, fontSizeRatio: 0.075, fontWeight: 800, align: 'center', color: '#ffffff' },
      { kind: 'imageSlot', name: '核心视觉区', x: 0.08, y: 0.28, w: 0.84, h: 0.42 },
      { kind: 'text', name: '补充文案', x: 0.08, y: 0.74, w: 0.84, h: 0.12, text: '双击编辑复刻文案，可在图层面板隐藏参考底图。', fontSizeRatio: 0.032, fontWeight: 500 as 400, align: 'center', color: '#0f172a' },
    ],
    notes: ['已生成可编辑骨架稿，可结合参考底图在编辑器内精细还原。'],
  };
}

aiRouter.post(
  '/replicate',
  handler(async (req, res) => {
    const body = asRecord(req.body);
    const imageDataUrl = requireString(body, 'imageDataUrl', 18 * 1024 * 1024);
    const match = imageDataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/);
    if (!match) {
      throw badRequest('仅支持 base64 PNG / JPG / WebP 格式的参考图');
    }

    const mimeType = match[1] === 'image/jpg' ? 'image/jpeg' : match[1];
    const base64 = match[2].replace(/\s+/g, '');
    const buf = Buffer.from(base64, 'base64');
    if (buf.length > 12 * 1024 * 1024) {
      throw badRequest('单张参考图大小不能超过 12MB');
    }

    const prompt = optionalString(body, 'prompt', 2000) ?? '';
    const unit: 'px' | 'mm' = body.unit === 'mm' ? 'mm' : 'px';
    const targetWidth =
      typeof body.targetWidth === 'number' && Number.isFinite(body.targetWidth) && body.targetWidth >= 50
        ? Math.round(body.targetWidth)
        : undefined;
    const targetHeight =
      typeof body.targetHeight === 'number' && Number.isFinite(body.targetHeight) && body.targetHeight >= 50
        ? Math.round(body.targetHeight)
        : undefined;
    const includeOverlay = body.includeOverlay !== false;

    let referenceAssetId: string | undefined;
    let referenceUrl: string | undefined;
    let referenceFilePath: string | undefined;
    if (includeOverlay) {
      const ext = mimeType === 'image/webp' ? 'webp' : mimeType === 'image/jpeg' ? 'jpg' : 'png';
      const id = `ast_ref_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const filename = `${id}.${ext}`;
      referenceFilePath = path.join(UPLOAD_DIR, filename);
      fs.writeFileSync(referenceFilePath, buf);
      try {
        const cols = db.prepare('PRAGMA table_info(assets)').all() as { name: string }[];
        const hasScope = cols.some((c) => c.name === 'scope');
        const now = nowIso();
        if (hasScope) {
          db.prepare(
            `INSERT INTO assets (id, name, category, tags, mime_type, size, filename, created_at, scope)
             VALUES (?, ?, '参考图', '["ai-reference"]', ?, ?, ?, ?, 'reference')`,
          ).run(id, `AI参考图_${id}`, mimeType, buf.length, filename, now);
        } else {
          db.prepare(
            `INSERT INTO assets (id, name, category, tags, mime_type, size, filename, created_at)
             VALUES (?, ?, '参考图', '["ai-reference"]', ?, ?, ?, ?)`,
          ).run(id, `AI参考图_${id}`, mimeType, buf.length, filename, now);
        }
      } catch (err) {
        try {
          if (fs.existsSync(referenceFilePath)) fs.unlinkSync(referenceFilePath);
        } catch {
          // 忽略回滚删盘错误
        }
        throw err;
      }
      referenceAssetId = id;
      referenceUrl = `/uploads/${filename}`;
    }

    try {
      const fallbackBase = buildDefaultReplicaFallback(prompt, targetWidth ?? 1080, targetHeight ?? 1440, unit);
      const offlinePlan =
        body.offlinePlan && typeof body.offlinePlan === 'object'
          ? sanitizeReplicaPlan(body.offlinePlan, fallbackBase)
          : fallbackBase;

      const cfg = getAiRow();
      let finalPlan = offlinePlan;
      let source = 'offline-vision';
      let fallbackReason: string | undefined;

      if (cfg.provider !== 'offline') {
        const systemPrompt =
          '你是专业平面广告视觉拆解专家。请仔细观察用户上传的参考图，将其拆解为 100% 可编辑的矢量分层 JSON（严格 JSON 无 markdown）：' +
          '{"title":"稿件名","aspectRatio":1.5,"suggestedWidth":1080,"suggestedHeight":720,"unit":"px","background":"#ffffff",' +
          '"palette":{"primary":"#...","secondary":"#...","accent":"#...","bg":"#...","ink":"#..."},' +
          '"elements":[{"kind":"rect|ellipse|line|text|imageSlot","name":"图层名","x":0.05,"y":0.05,"w":0.9,"h":0.15,' +
          '"fill":"#...","gradient":{"angle":135,"from":"#...","to":"#..."},"stroke":{"color":"#...","widthPx":2},"cornerRadiusPx":8,' +
          '"text":"完整识别出的文字","fontSizeRatio":0.06,"fontWeight":700,"align":"center","color":"#...","textStroke":{"color":"#ffffff","widthPx":3}}],' +
          '"notes":["版式分析说明"]}。要求：所有坐标 x/y/w/h 必须归一化在 0~1 之间，从背景色块到前景文字按绘制顺序排列，尽量忠实还原多栏结构、配色与文字内容。';
        const userPrompt = prompt
          ? `请复刻这张参考图的版式、配色与全部文字层次，并满足用户附加要求：${prompt}`
          : '请忠实复刻这张参考图的版式、配色、分栏卡片与全部文字内容，输出结构化矢量分层 JSON。';

        const llm = await callExternalLlmJson(cfg, systemPrompt, userPrompt, 28_000, {
          mimeType,
          base64,
          dataUrl: `data:${mimeType};base64,${base64}`,
        });
        if (llm.parsed) {
          finalPlan = sanitizeReplicaPlan(llm.parsed, offlinePlan);
          source = `${llm.source}-vision`;
        } else {
          source = 'offline-vision-fallback';
          fallbackReason = llm.fallbackReason;
        }
      }

      const compiled = compileReplicaPlanToDocument(finalPlan, {
        width: targetWidth,
        height: targetHeight,
        unit,
        autoFitText: true,
        ...(includeOverlay && referenceAssetId && referenceUrl
          ? { referenceImage: { src: referenceUrl, assetId: referenceAssetId, mimeType, opacity: 0.3 } }
          : {}),
      });

      const checked = validateDocument(compiled);
      if (!checked.ok) {
        throw badRequest('复刻生成的文档未通过 Schema 校验：' + checked.errors.slice(0, 3).join('；'));
      }

      ok(res, {
        plan: finalPlan,
        document: checked.document,
        source,
        ...(fallbackReason ? { fallbackReason } : {}),
        ...(referenceAssetId ? { referenceAssetId, referenceUrl } : {}),
      });
    } catch (err) {
      if (referenceAssetId) {
        try {
          db.prepare('DELETE FROM assets WHERE id = ?').run(referenceAssetId);
        } catch {
          // 忽略回滚删库错误
        }
      }
      if (referenceFilePath) {
        try {
          if (fs.existsSync(referenceFilePath)) fs.unlinkSync(referenceFilePath);
        } catch {
          // 忽略回滚删盘错误
        }
      }
      throw err;
    }
  }),
);
