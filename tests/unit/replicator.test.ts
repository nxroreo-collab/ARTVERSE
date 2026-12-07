/**
 * 参考图多模态复刻单元测试：
 * - ReplicaPlan 清洗越界防护、编译成合法 DesignDocument（含真文字描边、竖排、渐变、防溢出自动缩字、参考底图）
 * - 离线视觉分析器：提取真实主色板与多栏布局骨架
 * - 多模态外部 LLM 请求构造：验证 Gemini inlineData 与 OpenAI image_url 格式
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  compileReplicaPlanToDocument,
  sanitizeReplicaPlan,
  type ReplicaPlan,
} from '../../src/ai/replicator.ts';
import { analyzeImageBufferOffline } from '../../src/ai/vision-offline.ts';
import { buildExternalLlmRequest } from '../../server/lib/ai-request.ts';
import { validateDocument, type ImageNode, type TextNode } from '../../src/shared/design-schema.ts';

test('ReplicaPlan 清洗与编译：支持真文字描边、渐变、自动防溢出缩字与锁定参考底图', () => {
  const fallback: ReplicaPlan = {
    title: '兜底稿',
    aspectRatio: 2,
    suggestedWidth: 1600,
    suggestedHeight: 800,
    unit: 'px',
    background: '#ffffff',
    palette: { primary: '#c8161d', secondary: '#12559c', accent: '#f5b700', bg: '#ffffff', ink: '#0f172a' },
    elements: [],
  };

  const dirtyRaw = {
    title: '佳平村宣传栏复刻',
    aspectRatio: 2.92,
    suggestedWidth: 3500,
    suggestedHeight: 1200,
    unit: 'mm',
    background: '#fffaf5',
    palette: { primary: '#c8161d', secondary: '#12559c', accent: 'NOT_A_COLOR', bg: '#fffaf5', ink: '#1e293b' },
    elements: [
      { kind: 'rect', name: '顶部蓝带', x: -0.2, y: 0, w: 1.5, h: 0.25, gradient: { angle: 90, from: '#12559c', to: '#1e40af' } },
      {
        kind: 'text',
        name: '红字白边主标题',
        x: 0.05,
        y: 0.04,
        w: 0.2,
        h: 0.08,
        text: '这是一段非常非常长的主标题文案用于触发自动防溢出缩字拟合',
        fontSizeRatio: 0.12,
        fontWeight: 800,
        align: 'center',
        color: '#c8161d',
        textStroke: { color: '#ffffff', widthPx: 4 },
      },
      { kind: 'text', name: '竖排装饰字', x: 0.92, y: 0.3, w: 0.05, h: 0.5, text: '文明新风', fontSizeRatio: 0.04, vertical: true, color: '#12559c' },
      { kind: 'imageSlot', name: '党徽装饰占位', x: 0.02, y: 0.02, w: 0.08, h: 0.16 },
      { kind: 'invalidKind', x: 0, y: 0, w: 0.1, h: 0.1 },
    ],
  };

  const clean = sanitizeReplicaPlan(dirtyRaw, fallback);
  assert.equal(clean.palette.accent, '#f5b700', '非法色值应安全回落兜底色板');
  assert.equal(clean.elements.length, 4, '非法 kind 图元应被过滤');
  assert.equal(clean.elements[0].x, 0);
  assert.ok(clean.elements[0].w <= 1);

  const doc = compileReplicaPlanToDocument(clean, {
    width: 3500,
    height: 1200,
    unit: 'mm',
    autoFitText: true,
    referenceImage: { src: '/uploads/ref_01.png', assetId: 'ast_ref_01', opacity: 0.3 },
  });

  const checked = validateDocument(doc);
  assert.equal(checked.ok, true, `编译文档应通过 Schema 校验：${checked.ok ? '' : checked.errors.join('; ')}`);
  assert.equal(doc.pages[0].nodes[0].type, 'image');
  const refLayer = doc.pages[0].nodes[0] as ImageNode;
  assert.equal(refLayer.locked, true);
  assert.equal(refLayer.opacity, 0.3);

  const titleNode = doc.pages[0].nodes.find((n) => n.name === '红字白边主标题') as TextNode;
  assert.ok(titleNode.stroke && titleNode.stroke.color === '#ffffff', '应保留真文字描边');
  assert.ok(titleNode.fontSize < 0.12 * 1200, `超长标题应自动缩小字号防止溢出，实际 ${titleNode.fontSize}`);

  const vertNode = doc.pages[0].nodes.find((n) => n.name === '竖排装饰字') as TextNode;
  assert.equal(vertNode.writingMode, 'vertical-rl');
});

test('离线视觉分析器：提取真实主色并检测三栏横幅结构', () => {
  // 合成一张 150x60 模拟三栏红蓝宣传栏像素图：白底 + 顶部深蓝带 + 中部 3 块红框卡片
  const w = 150;
  const h = 60;
  const data = new Uint8ClampedArray(w * h * 4);
  const fillRect = (x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number) => {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const o = (y * w + x) * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = 255;
      }
    }
  };
  fillRect(0, 0, w, h, 250, 250, 250); // 白底
  fillRect(0, 0, w, 12, 18, 85, 156); // 顶部蓝带
  fillRect(8, 18, 46, 50, 200, 22, 29); // 第 1 栏红块
  fillRect(56, 18, 94, 50, 200, 22, 29); // 第 2 栏红块
  fillRect(104, 18, 142, 50, 200, 22, 29); // 第 3 栏红块

  const plan = analyzeImageBufferOffline({ width: w, height: h, data }, { prompt: '「社区文明新风」', unit: 'mm', width: 3000, height: 1200 });
  assert.equal(plan.title, '社区文明新风');
  assert.equal(plan.unit, 'mm');
  assert.ok(plan.elements.filter((e) => e.name?.includes('栏卡片')).length === 3, '应识别出 3 栏结构');

  const doc = compileReplicaPlanToDocument(plan);
  assert.equal(validateDocument(doc).ok, true);
});

test('多模态外部模型请求构造：Gemini inlineData 与 OpenAI image_url 格式精准无误', () => {
  const sampleImg = { mimeType: 'image/png', base64: 'AAAA', dataUrl: 'data:image/png;base64,AAAA' };

  const gem = buildExternalLlmRequest(
    { provider: 'gemini', endpoint: '', model: 'gemini-2.5-flash', api_key: 'g-key' },
    'sys',
    'replicate this',
    sampleImg,
  );
  assert.ok(gem.req);
  const parts = (gem.req.body.contents as { parts: Record<string, unknown>[] }[])[0].parts;
  assert.equal(parts.length, 2);
  assert.deepEqual(parts[1], { inlineData: { mimeType: 'image/png', data: 'AAAA' } });

  const oai = buildExternalLlmRequest(
    { provider: 'openai', endpoint: '', model: 'gpt-4o', api_key: 'sk-key' },
    'sys',
    'replicate this',
    sampleImg,
  );
  assert.ok(oai.req);
  const content = (oai.req.body.messages as { content: unknown }[])[1].content as Record<string, unknown>[];
  assert.equal(content.length, 2);
  assert.deepEqual(content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } });
});
