/** AI 设计工坊：一句自然语言生成 100% 矢量可编辑的 DesignDocument，支持品牌绑定与多模型网关配置 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { DesignDocument } from '../shared/design-schema.ts';
import {
  createDesign,
  generateAiDesign,
  getAiConfig,
  listBrands,
  saveAiConfig,
  saveDesign,
  testAiConnection,
  type AiConfigDto,
  type BrandKitDto,
} from '../api.ts';
import { PageThumb } from '../components/SvgRenderer.tsx';
import { Icon, useToast } from '../components/ui.tsx';

const QUICK_PROMPTS = [
  '做一张 350x120cm 5栏「社区党建文明新风」红蓝宣传栏',
  '1080x1440 电商双十一「年度焕新大促」活力橙红海报',
  '1920x720 科技感「绘界 ARTVERSE 2.0 发布会」宽屏主视觉横幅',
  '800x2000mm 轻奢黑金「品牌周年庆 VIP 邀请函」易拉宝',
];

export function AiStudio() {
  const navigate = useNavigate();
  const toast = useToast();
  const [prompt, setPrompt] = useState(QUICK_PROMPTS[0]);
  const [brands, setBrands] = useState<BrandKitDto[]>([]);
  const [brandId, setBrandId] = useState('');
  const [config, setConfig] = useState<AiConfigDto | null>(null);
  const [configOpen, setConfigOpen] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [generating, setGenerating] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ document: DesignDocument; source: string; fallbackReason?: string } | null>(null);

  useEffect(() => {
    listBrands().then(setBrands).catch(() => {});
    getAiConfig().then(setConfig).catch(() => {});
  }, []);

  async function handleGenerate(e?: React.FormEvent) {
    e?.preventDefault();
    if (!prompt.trim()) return;
    setGenerating(true);
    try {
      const selectedBrand = brands.find((b) => b.id === brandId);
      const palette = selectedBrand
        ? {
            name: selectedBrand.name,
            primary: selectedBrand.colors.find((c) => c.role === 'primary')?.hex,
            secondary: selectedBrand.colors.find((c) => c.role === 'secondary')?.hex,
            accent: selectedBrand.colors.find((c) => c.role === 'accent')?.hex,
            bg: selectedBrand.colors.find((c) => c.role === 'bg')?.hex,
            ink: selectedBrand.colors.find((c) => c.role === 'ink')?.hex,
            fontFamily: selectedBrand.fonts[0],
          }
        : undefined;
      const res = await generateAiDesign({ prompt: prompt.trim(), palette });
      setResult({ document: res.document, source: res.source, fallbackReason: res.fallbackReason });
      if (res.fallbackReason) {
        toast(`已降级离线生成：${res.fallbackReason}`, 'info');
      } else {
        toast('已生成可编辑设计稿，可直接进入编辑器精修', 'ok');
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : '生成失败', 'error');
    } finally {
      setGenerating(false);
    }
  }

  async function handleOpenInEditor() {
    if (!result) return;
    setSaving(true);
    try {
      const title = String(result.document.metadata.title || 'AI 生成设计稿').slice(0, 60);
      const created = await createDesign({
        name: title,
        width: result.document.canvas.width,
        height: result.document.canvas.height,
        unit: result.document.canvas.unit,
      });
      await saveDesign(created.id, { name: title, document: result.document, saveVersion: true, message: 'AI 设计初稿' });
      navigate(`/editor/${created.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : '保存设计稿失败', 'error');
      setSaving(false);
    }
  }

  async function handleSaveConfig() {
    if (!config) return;
    try {
      const saved = await saveAiConfig({
        provider: config.provider,
        endpoint: config.endpoint,
        model: config.model,
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
      });
      setConfig(saved);
      setApiKeyInput('');
      setConfigOpen(false);
      toast('AI 网关配置已保存', 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : '保存配置失败', 'error');
    }
  }

  async function handleTestConnection() {
    if (!config) return;
    setTesting(true);
    try {
      const res = await testAiConnection({
        provider: config.provider,
        endpoint: config.endpoint,
        model: config.model,
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
      });
      if (res.ok) {
        toast(`${res.message || '连接成功'}（${res.model} · ${res.latencyMs}ms）`, 'ok');
      } else {
        toast(res.error || '连接失败，请检查地址与 API Key', 'error');
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : '连接测试失败', 'error');
    } finally {
      setTesting(false);
    }
  }

  function applyGatewayPreset(preset: 'offline' | 'gemini' | 'deepseek' | 'ollama') {
    if (!config) return;
    if (preset === 'offline') setConfig({ ...config, provider: 'offline', endpoint: '', model: '' });
    if (preset === 'gemini') setConfig({ ...config, provider: 'gemini', endpoint: '', model: 'gemini-2.5-flash' });
    if (preset === 'deepseek')
      setConfig({ ...config, provider: 'openai', endpoint: 'https://api.deepseek.com/v1/chat/completions', model: 'deepseek-chat' });
    if (preset === 'ollama')
      setConfig({ ...config, provider: 'ollama', endpoint: 'http://127.0.0.1:11434/v1/chat/completions', model: 'qwen2.5' });
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">AI 设计工坊</h1>
          <p className="page-desc">用一句自然语言直接编译 100% 矢量可编辑的 DesignDocument，支持离线极速引擎与外接大模型双轨。</p>
        </div>
        <button className="btn" onClick={() => setConfigOpen((v) => !v)}>
          <Icon name="settings" size={15} /> 模型网关（{config?.provider ?? 'offline'}）
        </button>
      </div>

      {configOpen && config && (
        <div className="card card-pad" style={{ marginBottom: 16, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
          <div>
            <div className="hint" style={{ marginBottom: 4 }}>推理引擎</div>
            <select
              className="select"
              value={config.provider}
              onChange={(e) => setConfig({ ...config, provider: e.target.value as AiConfigDto['provider'] })}
            >
              <option value="offline">纯本地离线版式编译器（零依赖）</option>
              <option value="openai">OpenAI 兼容接口（DeepSeek / GPT / 等）</option>
              <option value="ollama">本机 Ollama（127.0.0.1:11434）</option>
              <option value="gemini">Google Gemini API</option>
            </select>
          </div>
          <div>
            <div className="hint" style={{ marginBottom: 4 }}>接口地址（可选）</div>
            <input
              className="input"
              placeholder="如 https://api.openai.com/v1/chat/completions"
              value={config.endpoint}
              onChange={(e) => setConfig({ ...config, endpoint: e.target.value })}
            />
          </div>
          <div>
            <div className="hint" style={{ marginBottom: 4 }}>模型名</div>
            <input
              className="input"
              placeholder="如 gpt-4o-mini / qwen2.5"
              value={config.model}
              onChange={(e) => setConfig({ ...config, model: e.target.value })}
            />
          </div>
          <div>
            <div className="hint" style={{ marginBottom: 4 }}>API Key（{config.hasApiKey ? '已配置，留空保持不变' : '未配置'}）</div>
            <input
              className="input"
              type="password"
              placeholder="sk-..."
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn" type="button" disabled={testing} onClick={() => void handleTestConnection()}>
              {testing ? '测试中…' : '测试连接'}
            </button>
            <button className="btn btn-primary" type="button" onClick={() => void handleSaveConfig()}>
              保存配置
            </button>
          </div>
          <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="hint">快速预设：</span>
            <button type="button" className="chip" style={{ cursor: 'pointer' }} onClick={() => applyGatewayPreset('offline')}>
              离线编译
            </button>
            <button type="button" className="chip" style={{ cursor: 'pointer' }} onClick={() => applyGatewayPreset('gemini')}>
              Gemini 2.5 Flash
            </button>
            <button type="button" className="chip" style={{ cursor: 'pointer' }} onClick={() => applyGatewayPreset('deepseek')}>
              DeepSeek
            </button>
            <button type="button" className="chip" style={{ cursor: 'pointer' }} onClick={() => applyGatewayPreset('ollama')}>
              本机 Ollama (Qwen2.5)
            </button>
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(300px, 420px) 1fr', gap: 18, alignItems: 'start' }}>
        <form className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 14 }} onSubmit={handleGenerate}>
          <div>
            <label style={{ display: 'block', fontWeight: 600, fontSize: 13.5, marginBottom: 6 }}>描述你想要的设计稿</label>
            <textarea
              className="input"
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="描述尺寸、栏数、风格与核心标题，例如：做一张 350x120cm 5栏「社区文明公约」红蓝宣传栏…"
              style={{ height: 'auto', padding: 10, resize: 'vertical' }}
            />
          </div>

          <div>
            <div className="hint" style={{ marginBottom: 6 }}>快捷场景灵感</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {QUICK_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  className="btn btn-sm"
                  style={{ justifyContent: 'flex-start', textAlign: 'left', height: 'auto', padding: '6px 10px' }}
                  onClick={() => setPrompt(q)}
                >
                  {q}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>绑定品牌规范（可选）</label>
            <select className="select" value={brandId} onChange={(e) => setBrandId(e.target.value)}>
              <option value="">按提示词语义自动配色</option>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>

          <button className="btn btn-primary" type="submit" disabled={generating || !prompt.trim()}>
            <Icon name="sparkles" size={16} /> {generating ? '正在编译版式…' : '生成可编辑设计稿'}
          </button>
        </form>

        <div className="card card-pad" style={{ minHeight: 420, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <strong style={{ fontSize: 14.5 }}>实时矢量预览</strong>
            {result && (
              <>
                <span className="chip active">
                  {result.document.canvas.width} × {result.document.canvas.height} {result.document.canvas.unit}
                </span>
                <span className="chip">{result.document.pages[0].nodes.length} 个可编辑图层</span>
                <span className="hint" style={{ marginLeft: 'auto' }}>
                  来源：{result.source}
                  {result.fallbackReason ? `（${result.fallbackReason}）` : ''}
                </span>
                <button className="btn btn-primary btn-sm" disabled={saving} onClick={() => void handleOpenInEditor()}>
                  {saving ? '创建中…' : '进入编辑器精修 →'}
                </button>
              </>
            )}
          </div>

          {result ? (
            <div
              style={{
                flex: 1,
                background: 'var(--c-surface-2)',
                borderRadius: 'var(--r-md)',
                padding: 16,
                display: 'grid',
                placeItems: 'center',
                overflow: 'hidden',
                border: '1px solid var(--c-line)',
              }}
            >
              <div style={{ width: '100%', maxHeight: 460, aspectRatio: `${result.document.canvas.width} / ${result.document.canvas.height}` }}>
                <PageThumb doc={result.document} pageIndex={0} />
              </div>
            </div>
          ) : (
            <div
              style={{
                flex: 1,
                display: 'grid',
                placeItems: 'center',
                color: 'var(--c-muted)',
                border: '1px dashed var(--c-line-strong)',
                borderRadius: 'var(--r-md)',
                padding: 24,
                textAlign: 'center',
              }}
            >
              <div>
                <Icon name="sparkles" size={28} />
                <div style={{ marginTop: 8, fontWeight: 600 }}>输入设计需求后点击「生成可编辑设计稿」</div>
                <div className="hint" style={{ marginTop: 4 }}>生成的标题、卡片、图形、色板均保留矢量图层，打开即可任意微调并导出印刷文件。</div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
