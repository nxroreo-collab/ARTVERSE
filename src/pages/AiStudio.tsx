/** AI 设计工坊：支持「文生设计」与「参考图多模态复刻」双模式，产出 100% 矢量可编辑 DesignDocument */
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { DesignDocument } from '../shared/design-schema.ts';
import {
  createDesign,
  deleteDesign,
  generateAiDesign,
  getAiConfig,
  listBrands,
  replicateReferenceImage,
  saveAiConfig,
  saveDesign,
  testAiConnection,
  type AiConfigDto,
  type BrandKitDto,
} from '../api.ts';
import { analyzeImageBufferOffline, extractPixelBufferFromDataUrl } from '../ai/vision-offline.ts';
import type { ReplicaPlan } from '../ai/replicator.ts';
import { PageThumb } from '../components/SvgRenderer.tsx';
import { CustomSelect, Icon, Seg, useToast } from '../components/ui.tsx';

const QUICK_PROMPTS = [
  '做一张 350x120cm 5栏「社区党建文明新风」红蓝宣传栏',
  '1080x1440 电商双十一「年度焕新大促」活力橙红海报',
  '1920x720 科技感「绘界 ARTVERSE 2.0 发布会」宽屏主视觉横幅',
  '800x2000mm 轻奢黑金「品牌周年庆 VIP 邀请函」易拉宝',
];

export function AiStudio() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const toast = useToast();
  const refInputRef = useRef<HTMLInputElement>(null);

  const [mode, setMode] = useState<'text' | 'replicate'>(() =>
    searchParams.get('mode') === 'replicate' ? 'replicate' : 'text',
  );
  const [prompt, setPrompt] = useState(QUICK_PROMPTS[0]);
  const [brands, setBrands] = useState<BrandKitDto[]>([]);
  const [brandId, setBrandId] = useState('');
  const [config, setConfig] = useState<AiConfigDto | null>(null);
  const [configOpen, setConfigOpen] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [generating, setGenerating] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{
    document: DesignDocument;
    source: string;
    fallbackReason?: string;
    notes?: string[];
  } | null>(null);

  // 参考图多模态复刻状态
  const [refDataUrl, setRefDataUrl] = useState('');
  const [refMeta, setRefMeta] = useState<{ name: string; width: number; height: number } | null>(null);
  const [refPrompt, setRefPrompt] = useState('');
  const [refUnit, setRefUnit] = useState<'px' | 'mm'>('px');
  const [refWidth, setRefWidth] = useState('');
  const [refHeight, setRefHeight] = useState('');
  const [includeOverlay, setIncludeOverlay] = useState(true);

  function loadAiConfig() {
    setConfigError(null);
    getAiConfig()
      .then((cfg) => {
        setConfig(cfg);
        setConfigError(null);
      })
      .catch((err) => {
        setConfigError(err instanceof Error ? err.message : '加载 AI 网关配置失败');
      });
  }

  useEffect(() => {
    listBrands().then(setBrands).catch(() => {});
    loadAiConfig();
  }, []);

  useEffect(() => {
    if (searchParams.get('mode') === 'replicate') setMode('replicate');
  }, [searchParams]);

  // 参考图模式支持直接 Ctrl+V 粘贴剪贴板截图
  useEffect(() => {
    if (mode !== 'replicate') return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            void loadReferenceFile(file);
            break;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [mode]);

  async function loadReferenceFile(file: File) {
    if (!/^image\/(png|jpeg|jpg|webp)$/i.test(file.type)) {
      toast('仅支持 PNG / JPG / WebP 格式的参考图', 'error');
      return;
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('读取参考图失败'));
      reader.readAsDataURL(file);
    });
    try {
      const { naturalWidth, naturalHeight } = await extractPixelBufferFromDataUrl(dataUrl, 64);
      setRefDataUrl(dataUrl);
      setRefMeta({ name: file.name || '剪贴板截图.png', width: naturalWidth, height: naturalHeight });
      setResult(null);
      toast(`已载入参考图（${naturalWidth}×${naturalHeight}）`, 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : '参考图解析失败', 'error');
    }
  }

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

  async function handleReplicate(e?: React.FormEvent) {
    e?.preventDefault();
    if (!refDataUrl) {
      toast('请先上传或粘贴一张参考图', 'error');
      return;
    }
    setGenerating(true);
    try {
      const wNum = Number(refWidth);
      const hNum = Number(refHeight);
      const targetWidth = Number.isFinite(wNum) && wNum >= 50 ? Math.round(wNum) : undefined;
      const targetHeight = Number.isFinite(hNum) && hNum >= 50 ? Math.round(hNum) : undefined;

      // 先在浏览器端毫秒级提取真实主色板与分栏骨架，作为离线分析结果或外部视觉模型降级兜底
      let offlinePlan: ReplicaPlan | undefined;
      try {
        const { buf } = await extractPixelBufferFromDataUrl(refDataUrl, 160);
        offlinePlan = analyzeImageBufferOffline(buf, {
          prompt: refPrompt.trim(),
          width: targetWidth,
          height: targetHeight,
          unit: refUnit,
        });
      } catch {
        /* 忽略像素提取异常，交由后端兜底 */
      }

      const res = await replicateReferenceImage({
        imageDataUrl: refDataUrl,
        prompt: refPrompt.trim(),
        targetWidth,
        targetHeight,
        unit: refUnit,
        includeOverlay,
        offlinePlan: offlinePlan as unknown as Record<string, unknown>,
      });

      const notes = Array.isArray((res.plan as { notes?: unknown }).notes)
        ? ((res.plan as { notes: string[] }).notes)
        : undefined;
      setResult({
        document: res.document,
        source: res.source,
        fallbackReason: res.fallbackReason,
        notes,
      });
      if (res.fallbackReason) {
        toast(`已使用离线视觉分析兜底复刻：${res.fallbackReason}`, 'info');
      } else {
        toast('参考图复刻完成，可对照预览并进入编辑器精修', 'ok');
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : '参考图复刻失败', 'error');
    } finally {
      setGenerating(false);
    }
  }

  async function handleOpenInEditor() {
    if (!result) return;
    setSaving(true);
    try {
      const title = String(result.document.metadata.title || (mode === 'replicate' ? '参考图复刻稿' : 'AI 生成设计稿')).slice(0, 60);
      const created = await createDesign({
        name: title,
        width: result.document.canvas.width,
        height: result.document.canvas.height,
        unit: result.document.canvas.unit,
      });
      try {
        await saveDesign(created.id, {
          name: title,
          document: result.document,
          saveVersion: true,
          message: mode === 'replicate' ? 'AI 参考图多模态复刻初稿' : 'AI 设计初稿',
        });
      } catch (saveErr) {
        await deleteDesign(created.id).catch(() => {});
        throw saveErr;
      }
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
      setConfig({ ...config, provider: 'ollama', endpoint: 'http://127.0.0.1:11434/v1/chat/completions', model: 'qwen2.5vl' });
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">AI 设计工坊</h1>
          <p className="page-desc">
            支持「自然语言文生设计」与「参考图多模态复刻」，产出 100% 矢量可编辑的 DesignDocument，兼容离线视觉分析与外接多模态大模型双轨。
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <Seg
            value={mode}
            options={[
              { value: 'text' as const, label: '文生设计' },
              { value: 'replicate' as const, label: '参考图多模态复刻' },
            ]}
            onChange={(next) => {
              setMode(next);
              setSearchParams(next === 'replicate' ? { mode: 'replicate' } : {}, { replace: true });
            }}
          />
          <button className="btn" onClick={() => setConfigOpen((v) => !v)}>
            <Icon name="settings" size={15} /> 模型网关（{config?.provider ?? 'offline'}）
          </button>
        </div>
      </div>

      {configOpen && !config && (
        <div className="card card-pad" style={{ marginBottom: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <span className="hint" style={{ color: configError ? 'var(--c-danger)' : undefined }}>
            {configError ? `AI 网关配置加载失败：${configError}` : '正在加载 AI 网关配置…'}
          </span>
          {configError && (
            <button type="button" className="btn btn-sm" onClick={loadAiConfig}>
              重试
            </button>
          )}
        </div>
      )}

      {configOpen && config && (
        <div className="card card-pad" style={{ marginBottom: 16, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
          <div>
            <div className="hint" style={{ marginBottom: 4 }}>推理引擎</div>
            <CustomSelect
              ariaLabel="推理引擎"
              value={config.provider}
              options={[
                { value: 'offline', label: '纯本地离线引擎（零依赖）' },
                { value: 'gemini', label: 'Google Gemini API（推荐多模态复刻）' },
                { value: 'openai', label: 'OpenAI 兼容接口（GPT-4o / Qwen-VL / DeepSeek）' },
                { value: 'ollama', label: '本机 Ollama（127.0.0.1:11434）' },
              ]}
              onChange={(provider) => setConfig({ ...config, provider: provider as AiConfigDto['provider'] })}
            />
          </div>
          <div>
            <div className="hint" style={{ marginBottom: 4 }}>接口地址（可选）</div>
            <input
              className="input"
              placeholder="留空走默认官方地址，或填写代理地址"
              value={config.endpoint}
              onChange={(e) => setConfig({ ...config, endpoint: e.target.value })}
            />
          </div>
          <div>
            <div className="hint" style={{ marginBottom: 4 }}>模型名</div>
            <input
              className="input"
              placeholder="如 gemini-2.5-flash / gpt-4o / qwen2.5vl"
              value={config.model}
              onChange={(e) => setConfig({ ...config, model: e.target.value })}
            />
          </div>
          <div>
            <div className="hint" style={{ marginBottom: 4 }}>API Key（{config.hasApiKey ? '已配置，留空保持不变' : '未配置'}）</div>
            <input
              className="input"
              type="password"
              placeholder="sk-... 或 AIza..."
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
              离线引擎
            </button>
            <button type="button" className="chip" style={{ cursor: 'pointer' }} onClick={() => applyGatewayPreset('gemini')}>
              Gemini 2.5 Flash (视觉)
            </button>
            <button type="button" className="chip" style={{ cursor: 'pointer' }} onClick={() => applyGatewayPreset('deepseek')}>
              DeepSeek
            </button>
            <button type="button" className="chip" style={{ cursor: 'pointer' }} onClick={() => applyGatewayPreset('ollama')}>
              本机 Ollama (Qwen2.5-VL)
            </button>
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(300px, 420px) 1fr', gap: 18, alignItems: 'start' }}>
        {mode === 'text' ? (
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
              <CustomSelect
                ariaLabel="绑定品牌规范"
                value={brandId}
                options={[
                  { value: '', label: '按提示词语义自动配色' },
                  ...brands.map((b) => ({ value: b.id, label: b.name })),
                ]}
                onChange={(v) => setBrandId(v)}
              />
            </div>

            <button className="btn btn-primary" type="submit" disabled={generating || !prompt.trim()}>
              <Icon name="sparkles" size={16} /> {generating ? '正在编译版式…' : '生成可编辑设计稿'}
            </button>
          </form>
        ) : (
          <form className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 14 }} onSubmit={handleReplicate}>
            <input
              ref={refInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void loadReferenceFile(f);
              }}
            />

            <div>
              <label style={{ display: 'block', fontWeight: 600, fontSize: 13.5, marginBottom: 6 }}>上传或粘贴参考图</label>
              <div
                onClick={() => refInputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const f = e.dataTransfer.files?.[0];
                  if (f) void loadReferenceFile(f);
                }}
                style={{
                  cursor: 'pointer',
                  border: '1.5px dashed var(--c-line-strong)',
                  borderRadius: 'var(--r-md)',
                  background: 'var(--c-surface-2)',
                  padding: 12,
                  textAlign: 'center',
                }}
              >
                {refDataUrl ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center' }}>
                    <img
                      src={refDataUrl}
                      alt="参考原图"
                      style={{ maxHeight: 160, maxWidth: '100%', objectFit: 'contain', borderRadius: 6 }}
                    />
                    <span className="hint" style={{ fontSize: 11.5 }}>
                      {refMeta?.name}（{refMeta?.width}×{refMeta?.height}）· 点击更换或 Ctrl+V 重新粘贴
                    </span>
                  </div>
                ) : (
                  <div style={{ padding: '18px 8px' }}>
                    <Icon name="upload" size={24} />
                    <div style={{ fontWeight: 600, fontSize: 13, marginTop: 6 }}>点击选择、拖拽图片或直接 Ctrl+V 粘贴截图</div>
                    <div className="hint" style={{ fontSize: 11.5, marginTop: 4 }}>支持 PNG / JPG / WebP（海报、宣传栏、门牌、折页）</div>
                  </div>
                )}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 84px', gap: 8 }}>
              <label style={{ fontSize: 12 }}>
                目标宽（可选）
                <input
                  className="input"
                  type="number"
                  min={50}
                  placeholder={refMeta ? String(refMeta.width) : '自动'}
                  value={refWidth}
                  onChange={(e) => setRefWidth(e.target.value)}
                />
              </label>
              <label style={{ fontSize: 12 }}>
                目标高（可选）
                <input
                  className="input"
                  type="number"
                  min={50}
                  placeholder={refMeta ? String(refMeta.height) : '自动'}
                  value={refHeight}
                  onChange={(e) => setRefHeight(e.target.value)}
                />
              </label>
              <label style={{ fontSize: 12 }}>
                单位
                <CustomSelect
                  ariaLabel="目标单位"
                  value={refUnit}
                  options={[
                    { value: 'px', label: 'px' },
                    { value: 'mm', label: 'mm' },
                  ]}
                  onChange={(v) => setRefUnit(v as 'px' | 'mm')}
                />
              </label>
            </div>

            <div>
              <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>附加复刻说明（可选）</label>
              <textarea
                className="input"
                rows={3}
                value={refPrompt}
                onChange={(e) => setRefPrompt(e.target.value)}
                placeholder="例如：忠实保留 5 栏红蓝版式，把主标题改为「锦和社区文明公约」，落款改为「锦和社区居委会」…"
                style={{ height: 'auto', padding: 10, resize: 'vertical' }}
              />
            </div>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
              <input type="checkbox" checked={includeOverlay} onChange={(e) => setIncludeOverlay(e.target.checked)} />
              <span>附带 30% 透明锁定参考底图（进编辑器 1:1 对照精修，定稿前一键隐藏）</span>
            </label>

            <button className="btn btn-primary" type="submit" disabled={generating || !refDataUrl}>
              <Icon name="sparkles" size={16} /> {generating ? '正在多模态解析版式…' : '一键复刻为可编辑矢量稿'}
            </button>
          </form>
        )}

        <div className="card card-pad" style={{ minHeight: 420, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 14.5 }}>
              {mode === 'replicate' && refDataUrl ? '原图 vs 矢量复刻实时对比' : '实时矢量预览'}
            </strong>
            {result && (
              <>
                <span className="chip active">
                  {result.document.canvas.width} × {result.document.canvas.height} {result.document.canvas.unit}
                </span>
                <span className="chip">{result.document.pages[0]?.nodes.length ?? 0} 个可编辑图层</span>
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
            <>
              <div
                style={{
                  flex: 1,
                  display: 'grid',
                  gridTemplateColumns: mode === 'replicate' && refDataUrl ? '1fr 1fr' : '1fr',
                  gap: 12,
                  alignItems: 'center',
                }}
              >
                {mode === 'replicate' && refDataUrl && (
                  <div
                    style={{
                      background: 'var(--c-surface-2)',
                      borderRadius: 'var(--r-md)',
                      padding: 12,
                      border: '1px solid var(--c-line)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      alignItems: 'center',
                    }}
                  >
                    <span className="hint" style={{ fontSize: 11.5 }}>参考原图</span>
                    <img
                      src={refDataUrl}
                      alt="参考原图对比"
                      style={{ maxHeight: 400, maxWidth: '100%', objectFit: 'contain', borderRadius: 4 }}
                    />
                  </div>
                )}
                <div
                  style={{
                    background: 'var(--c-surface-2)',
                    borderRadius: 'var(--r-md)',
                    padding: 12,
                    border: '1px solid var(--c-line)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    alignItems: 'center',
                  }}
                >
                  {mode === 'replicate' && refDataUrl && <span className="hint" style={{ fontSize: 11.5 }}>100% 可编辑矢量复刻稿</span>}
                  <div
                    style={{
                      width: '100%',
                      maxHeight: 420,
                      aspectRatio: `${result.document.canvas.width} / ${result.document.canvas.height}`,
                    }}
                  >
                    <PageThumb doc={result.document} pageIndex={0} />
                  </div>
                </div>
              </div>

              {result.notes && result.notes.length > 0 && (
                <div className="hint" style={{ fontSize: 12 }}>
                  视觉拆解说明：{result.notes.join(' · ')}
                </div>
              )}
            </>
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
                <div style={{ marginTop: 8, fontWeight: 600 }}>
                  {mode === 'replicate'
                    ? '上传参考图后点击「一键复刻为可编辑矢量稿」'
                    : '输入设计需求后点击「生成可编辑设计稿」'}
                </div>
                <div className="hint" style={{ marginTop: 4 }}>
                  {mode === 'replicate'
                    ? '配置 Gemini / GPT-4o / Qwen-VL 可高精度识别文字与分栏结构；离线模式自动提取主色板与骨架并支持叠图精修。'
                    : '生成的标题、卡片、图形、色板均保留矢量图层，打开即可任意微调并导出印刷文件。'}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
