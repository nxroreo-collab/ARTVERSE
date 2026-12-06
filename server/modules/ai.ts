/**
 * AI 设计副驾后端网关：
 * - 配置持久化：支持 'offline'（纯本地规则引擎） / 'openai'（OpenAI 兼容接口） / 'gemini'（Google Gemini API） / 'ollama'
 * - POST /api/ai/generate：优先按配置调用大模型生成 DesignSpec；无 Key、离线模式或失败时安全降级至本地版式编译器并返回 fallbackReason
 * - POST /api/ai/test：测试当前或临时模型网关连通性与耗时
 * - POST /api/ai/edit：多轮自然语言局部改稿（外接模型结构化补丁 + 本地编译器兜底，结果经 DesignDocument 校验保证合法）
 */
import { Router } from 'express';
import { db, nowIso } from '../db.ts';
import { asRecord, badRequest, handler, ok, optionalString, requireString } from '../lib/http.ts';
import {
  applyAiInstructionToDoc,
  compileDesignSpecToDocument,
  parsePromptToDesignSpec,
  type AiBrandPalette,
  type DesignSpec,
} from '../../src/ai/compiler.ts';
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

export interface ExternalLlmRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  model: string;
  format: 'openai' | 'gemini';
}

/** 根据网关配置构建外部 LLM 请求（支持 OpenAI 兼容、Ollama、Google Gemini 原生 REST） */
export function buildExternalLlmRequest(
  cfg: Pick<AiSettingRow, 'provider' | 'endpoint' | 'model' | 'api_key'>,
  systemPrompt: string,
  userPrompt: string,
): { req: ExternalLlmRequest | null; reason?: string } {
  if (cfg.provider === 'offline') return { req: null };

  if (cfg.provider === 'gemini') {
    const model = cfg.model?.trim() || 'gemini-2.5-flash';
    if (!cfg.api_key?.trim() && !cfg.endpoint?.trim()) {
      return { req: null, reason: 'Gemini 未配置 API Key，已降级为离线引擎' };
    }
    const baseEndpoint = cfg.endpoint?.trim();
    const url = baseEndpoint
      ? baseEndpoint.includes('{model}')
        ? baseEndpoint.replace('{model}', encodeURIComponent(model))
        : baseEndpoint
      : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (cfg.api_key?.trim()) headers['x-goog-api-key'] = cfg.api_key.trim();
    return {
      req: {
        url,
        headers,
        model,
        format: 'gemini',
        body: {
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: { temperature: 0.35, responseMimeType: 'application/json' },
        },
      },
    };
  }

  const model = cfg.model?.trim() || (cfg.provider === 'ollama' ? 'qwen2.5' : 'gpt-4o-mini');
  const url =
    cfg.endpoint?.trim() ||
    (cfg.provider === 'ollama'
      ? 'http://127.0.0.1:11434/v1/chat/completions'
      : cfg.provider === 'openai'
        ? 'https://api.openai.com/v1/chat/completions'
        : '');
  if (!url) return { req: null, reason: `未配置 ${cfg.provider} 接口地址，已降级为离线引擎` };
  if (cfg.provider === 'openai' && !cfg.api_key?.trim()) {
    return { req: null, reason: 'OpenAI 兼容网关未配置 API Key，已降级为离线引擎' };
  }

  return {
    req: {
      url,
      model,
      format: 'openai',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.api_key?.trim() ? { Authorization: `Bearer ${cfg.api_key.trim()}` } : {}),
      },
      body: {
        model,
        temperature: 0.35,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      },
    },
  };
}

function extractTextFromLlmJson(format: 'openai' | 'gemini', payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  if (format === 'gemini') {
    const candidates = (payload as { candidates?: { content?: { parts?: { text?: string }[] } }[] }).candidates;
    return candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  }
  const choices = (payload as { choices?: { message?: { content?: string } }[] }).choices;
  return choices?.[0]?.message?.content ?? '';
}

async function callExternalLlmJson(
  cfg: Pick<AiSettingRow, 'provider' | 'endpoint' | 'model' | 'api_key'>,
  systemPrompt: string,
  userPrompt: string,
  timeoutMs = 15000,
): Promise<{ parsed: Record<string, unknown> | null; source: string; fallbackReason?: string; latencyMs: number; model: string }> {
  const started = Date.now();
  const built = buildExternalLlmRequest(cfg, systemPrompt, userPrompt);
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
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(req.url, {
      method: 'POST',
      signal: controller.signal,
      headers: req.headers,
      body: JSON.stringify(req.body),
    });
    clearTimeout(timer);
    if (!res.ok) {
      return {
        parsed: null,
        source: 'offline-fallback',
        fallbackReason: `外部模型接口返回 HTTP ${res.status}`,
        latencyMs: Date.now() - started,
        model: req.model,
      };
    }
    const payload = await res.json();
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
    clearTimeout(timer);
    const msg = err instanceof Error ? err.message : String(err);
    return {
      parsed: null,
      source: 'offline-fallback',
      fallbackReason: `外部模型调用失败：${msg}`,
      latencyMs: Date.now() - started,
      model: req.model,
    };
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
    const provider = optionalString(body, 'provider', 32) ?? cur.provider;
    const endpoint = body.endpoint !== undefined ? (optionalString(body, 'endpoint', 500) ?? '') : cur.endpoint;
    const model = body.model !== undefined ? (optionalString(body, 'model', 120) ?? '') : cur.model;
    const apiKey = body.apiKey !== undefined ? (optionalString(body, 'apiKey', 500) ?? '') : cur.api_key;
    const now = nowIso();
    db.prepare(
      "UPDATE ai_settings SET provider=?, endpoint=?, model=?, api_key=?, updated_at=? WHERE id='default'",
    ).run(provider, endpoint, model, apiKey, now);
    ok(res, toDto(getAiRow()));
  }),
);

aiRouter.post(
  '/test',
  handler(async (req, res) => {
    const cur = getAiRow();
    const body = req.body && typeof req.body === 'object' ? asRecord(req.body) : {};
    const cfg: AiSettingRow = {
      ...cur,
      provider: optionalString(body, 'provider', 32) ?? cur.provider,
      endpoint: body.endpoint !== undefined ? (optionalString(body, 'endpoint', 500) ?? '') : cur.endpoint,
      model: body.model !== undefined ? (optionalString(body, 'model', 120) ?? '') : cur.model,
      api_key: body.apiKey !== undefined && String(body.apiKey).trim() ? String(body.apiKey).trim() : cur.api_key,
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
