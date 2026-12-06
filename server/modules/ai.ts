/**
 * AI 设计副驾后端网关：
 * - 配置持久化：支持 'offline'（纯本地规则引擎） / 'openai'（OpenAI 兼容接口） / 'gemini' / 'ollama'
 * - POST /api/ai/generate：优先按配置调用大模型生成 DesignSpec；无 Key、离线模式或超时则自动安全降级至本地版式编译器，保证 100% 可用。
 */
import { Router } from 'express';
import { db, nowIso } from '../db.ts';
import { asRecord, handler, ok, optionalString, requireString } from '../lib/http.ts';
import {
  compileDesignSpecToDocument,
  parsePromptToDesignSpec,
  type AiBrandPalette,
  type DesignSpec,
} from '../../src/ai/compiler.ts';

interface AiSettingRow {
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

/** 尝试通过配置的外部 OpenAI 兼容或 Ollama 接口生成结构化 JSON DesignSpec */
async function tryExternalLlmSpec(cfg: AiSettingRow, prompt: string, fallback: DesignSpec): Promise<{ spec: DesignSpec; source: string }> {
  if (cfg.provider === 'offline') return { spec: fallback, source: 'offline-compiler' };
  const endpoint =
    cfg.endpoint ||
    (cfg.provider === 'ollama'
      ? 'http://127.0.0.1:11434/v1/chat/completions'
      : cfg.provider === 'openai'
        ? 'https://api.openai.com/v1/chat/completions'
        : '');
  if (!endpoint) return { spec: fallback, source: 'offline-compiler' };
  if (cfg.provider === 'openai' && !cfg.api_key) return { spec: fallback, source: 'offline-compiler' };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const res = await fetch(endpoint, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.api_key ? { Authorization: `Bearer ${cfg.api_key}` } : {}),
      },
      body: JSON.stringify({
        model: cfg.model || (cfg.provider === 'ollama' ? 'qwen2.5' : 'gpt-4o-mini'),
        temperature: 0.4,
        messages: [
          {
            role: 'system',
            content:
              '你是平面广告排版助手。请严格返回一个 JSON 对象（无 markdown 包裹），包含字段：title, subtitle, footer, layout ("poster"|"columns"|"banner"|"card"|"minimal"), cta, columns (可选数组 [{heading, body}])。',
          },
          { role: 'user', content: prompt },
        ],
      }),
    });
    clearTimeout(timer);
    if (!res.ok) return { spec: fallback, source: 'offline-fallback' };
    const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const text = json.choices?.[0]?.message?.content ?? '';
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return { spec: fallback, source: 'offline-fallback' };
    const parsed = JSON.parse(match[0]) as Partial<DesignSpec>;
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
      source: cfg.provider,
    };
  } catch {
    return { spec: fallback, source: 'offline-fallback' };
  }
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
  '/generate',
  handler(async (req, res) => {
    const body = asRecord(req.body);
    const prompt = requireString(body, 'prompt', 2000);
    const brandPalette =
      body.palette && typeof body.palette === 'object' ? (body.palette as Partial<AiBrandPalette>) : undefined;

    const baseSpec = parsePromptToDesignSpec(prompt, brandPalette);
    const cfg = getAiRow();
    const { spec, source } = await tryExternalLlmSpec(cfg, prompt, baseSpec);
    const document = compileDesignSpecToDocument(spec);
    ok(res, { spec, document, source });
  }),
);
