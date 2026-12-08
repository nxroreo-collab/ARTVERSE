/**
 * 纯函数单测：src/render/svg.ts（唯一 SVG 序列化器）
 *
 * 注意：本模块里的文字测量依赖 canvas。Node 下 `document` 不存在，
 * getMeasureCtx() 会走 catch 回落到「字数 × fontSize × 0.9」的近似宽度，
 * 因此文字换行断言按这个近似值计算，不依赖浏览器。
 * 运行：node --test tests/unit/render.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type {
  CanvasSettings,
  DesignDocument,
  ImageNode,
  Page,
  PathNode,
  SceneNode,
  TextNode,
  RectNode,
  EllipseNode,
  PolygonNode,
  GroupNode,
  BoolNode,
  Paint,
} from '../../src/shared/design-schema.ts';
import { unitToPxAtDpi } from '../../src/shared/design-schema.ts';
import {
  escapeXml,
  wrapLines,
  pageToSvgInner,
  pageToSvgString,
  pagePixelSize,
  measureTextBlock,
} from '../../src/render/svg.ts';

/* ------------------------------------------------------------------ 夹具 */

function makeDoc(
  nodes: SceneNode[],
  opts: { page?: Partial<Page>; canvas?: Partial<CanvasSettings>; extra?: Partial<DesignDocument> } = {},
): DesignDocument {
  const base = {
    schema: 'artverse.design' as const,
    schemaVersion: 3 as const,
    canvas: {
      unit: 'px' as const,
      width: 400,
      height: 300,
      dpi: 96,
      bleed: 0,
      safeArea: 0,
      background: '#ffffff',
      showArtboard: true,
      ...opts.canvas,
    },
    pages: [
      {
        id: 'p1',
        name: '画板 1',
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        background: { kind: 'none' as const },
        nodes,
        ...opts.page,
      },
    ],
    styles: { colors: { brand: '#10b981' } },
    textStyles: {},
    assets: [],
    guides: [],
    components: [],
    metadata: {},
    ...opts.extra,
  };
  return base as DesignDocument;
}

function rect(id: string, x = 10, y = 10, width = 100, height = 60, extra: Partial<RectNode> = {}): RectNode {
  return { id, type: 'rect', x, y, width, height, fill: { kind: 'solid', color: '#3b82f6' }, ...extra };
}

function text(id: string, extra: Partial<TextNode> = {}): TextNode {
  return {
    id,
    type: 'text',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    text: '文字',
    fontSize: 10,
    fontFamily: 'sans-serif',
    fontWeight: 400,
    color: '#0f172a',
    align: 'left',
    lineHeight: 1.2,
    ...extra,
  };
}

function path(id: string, extra: Partial<PathNode> = {}): PathNode {
  return {
    id,
    type: 'path',
    x: 0,
    y: 0,
    width: 100,
    height: 50,
    d: 'M 0 50 C 25 0 75 0 100 50',
    fill: { kind: 'none' },
    stroke: { color: '#0f172a', width: 2 },
    closed: false,
    ...extra,
  };
}

function image(id: string, extra: Partial<ImageNode> = {}): ImageNode {
  return {
    id,
    type: 'image',
    x: 10,
    y: 10,
    width: 80,
    height: 50,
    assetId: 'a1',
    src: 'data:image/png;base64,AAAA',
    fit: 'cover',
    ...extra,
  };
}

function group(id: string, children: SceneNode[], extra: Partial<GroupNode> = {}): GroupNode {
  return { id, type: 'group', x: 0, y: 0, width: 100, height: 100, children, ...extra };
}

const count = (s: string, re: RegExp): number => (s.match(re) ?? []).length;

/* ------------------------------------------------------------------ 基础输出 */

test('pageToSvgString：以 <svg 开头，含 xmlns / viewBox / defs', () => {
  const svg = pageToSvgString(makeDoc([rect('r1')]));
  assert.ok(svg.startsWith('<svg '), `开头不符：${svg.slice(0, 40)}`);
  assert.ok(svg.includes('xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg.includes('viewBox="0 0 400 300"'));
  assert.ok(svg.includes('<defs>'));
  assert.ok(svg.endsWith('</svg>'));
});

test('pageToSvgString：宽高与 pagePixelSize 一致（px + mm 两种单位）', () => {
  const pxDoc = makeDoc([rect('r1')]);
  const pxSize = pagePixelSize(pxDoc);
  assert.deepEqual(pxSize, { width: 400, height: 300 });
  assert.ok(pageToSvgString(pxDoc).includes(`width="${pxSize.width}" height="${pxSize.height}"`));

  const mmDoc = makeDoc([rect('r1')], {
    canvas: { unit: 'mm', dpi: 300, width: 60, height: 90 },
    page: { width: 60, height: 90 },
  });
  const mmSize = pagePixelSize(mmDoc);
  assert.deepEqual(mmSize, { width: 709, height: 1063 });
  const scale = unitToPxAtDpi(mmDoc.canvas.unit, mmDoc.canvas.dpi);
  assert.ok(
    pageToSvgString(mmDoc, { scale }).includes(`width="${mmSize.width}" height="${mmSize.height}"`),
    '按 dpi 换算后的输出像素应与 pagePixelSize 完全一致',
  );
});

test('pageToSvgString：withBleed / cropMarks 改变输出尺寸并绘制裁切线', () => {
  const doc = makeDoc([rect('r1')], { canvas: { bleed: 3 } });
  const bleedSvg = pageToSvgString(doc, { withBleed: true });
  assert.ok(bleedSvg.includes('viewBox="-3 -3 406 306"'));
  assert.ok(bleedSvg.includes('width="406" height="306"'));

  const markSvg = pageToSvgString(doc, { cropMarks: true });
  assert.equal(count(markSvg, /<line /g), 8, '4 个角 × 2 条线');
  assert.equal(count(pageToSvgString(doc), /<line /g), 0);
});

test('pageToSvgInner：空页面（无背景无节点）返回空 inner 与空 defs', () => {
  const doc = makeDoc([]);
  const result = pageToSvgInner(doc.pages[0], doc);
  assert.equal(result.inner, '');
  assert.deepEqual(result.defs, []);
});

test('pageToSvgString：pageIndex 决定渲染哪个画板与 viewBox', () => {
  const doc = makeDoc([], { page: { id: 'p1', width: 400, height: 300 } });
  doc.pages.push({
    id: 'p2',
    name: '画板 2',
    x: 500,
    y: 0,
    width: 400,
    height: 300,
    background: { kind: 'none' },
    nodes: [rect('r2', 0, 0, 20, 20, { fill: { kind: 'solid', color: '#ff0000' } })],
  });
  const second = pageToSvgString(doc, { pageIndex: 1 });
  assert.ok(second.includes('viewBox="500 0 400 300"'));
  assert.ok(second.includes('fill="#ff0000"'));
  assert.ok(!pageToSvgString(doc, { pageIndex: 0 }).includes('fill="#ff0000"'));
});

/* ------------------------------------------------------------------ 渐变（v0.3 色标被清空的回归） */

test('渐变：linear 产出 linearGradient，defs 内每个色标都有 <stop>', () => {
  const linear: Paint = {
    kind: 'linear',
    angle: 45,
    stops: [
      { offset: 0, color: '#ff0000' },
      { offset: 0.5, color: '#00ff00' },
      { offset: 1, color: '#0000ff', opacity: 0.25 },
    ],
  };
  const svg = pageToSvgString(makeDoc([rect('r1', 0, 0, 100, 100, { fill: linear })]));

  assert.match(svg, /<linearGradient id="xlg1"/);
  assert.equal(count(svg, /<stop /g), 3, '3 个色标必须都渲染出来（防止色标被清空回归）');
  assert.ok(svg.includes('stop-color="#00ff00"'));
  assert.ok(svg.includes('stop-opacity="0.25"'));
  assert.ok(svg.includes('fill="url(#xlg1)"'));
  // 不能是空的 <linearGradient></linearGradient>
  assert.equal(/<linearGradient[^>]*><\/linearGradient>/.test(svg), false);
});

test('渐变：radial 产出 radialGradient 且色标齐全', () => {
  const radial: Paint = {
    kind: 'radial',
    stops: [
      { offset: 0, color: '#ffffff' },
      { offset: 1, color: '#0f172a' },
    ],
  };
  const svg = pageToSvgString(makeDoc([rect('r1', 0, 0, 100, 100, { fill: radial })]));
  assert.match(svg, /<radialGradient id="xrg1"/);
  assert.equal(count(svg, /<stop /g), 2);
  assert.ok(svg.includes('fill="url(#xrg1)"'));
});

test('填充：token 会解析成 styles.colors 里的实际颜色', () => {
  const svg = pageToSvgString(makeDoc([rect('r1', 0, 0, 10, 10, { fill: { kind: 'token', token: 'brand' } })]));
  assert.ok(svg.includes('fill="#10b981"'));
  assert.ok(!svg.includes('url(#'));
});

/* ------------------------------------------------------------------ 布尔 */

function boolNode(id: string, op: BoolNode['op'], children: SceneNode[]): BoolNode {
  return { id, type: 'bool', op, x: 0, y: 0, width: 100, height: 100, fill: { kind: 'solid', color: '#000' }, children };
}

test('布尔：subtract 产出 mask，children 内容存在', () => {
  const svg = pageToSvgString(
    makeDoc([
      boolNode('b1', 'subtract', [
        rect('big', 0, 0, 100, 100, { fill: { kind: 'solid', color: '#ff0000' } }),
        rect('hole', 20, 20, 30, 30),
      ]),
    ]),
  );
  assert.match(svg, /<mask id="xbs1"/);
  assert.ok(svg.includes('mask="url(#xbs1)"'));
  assert.ok(svg.includes('fill="black"'), '遮罩里的挖洞形状应为黑色');
  assert.ok(count(svg, /<rect /g) >= 2, '大矩形 + 挖洞矩形都要渲染');
});

test('布尔：intersect 产出 clipPath，children 内容存在', () => {
  const svg = pageToSvgString(
    makeDoc([
      boolNode('b1', 'intersect', [
        rect('a', 0, 0, 100, 100),
        rect('b', 10, 10, 40, 40),
      ]),
    ]),
  );
  assert.match(svg, /<clipPath id="xbi1"/);
  assert.ok(svg.includes('clip-path="url(#xbi1)"'));
  assert.ok(count(svg, /<rect /g) >= 2);
});

test('布尔：union 直接渲染 children，exclude 生成双向遮罩 mask', () => {
  const mkBool = (op: 'union' | 'exclude') =>
    pageToSvgString(makeDoc([boolNode('b1', op, [rect('a', 0, 0, 50, 50), { id: 'e', type: 'ellipse', x: 20, y: 20, width: 30, height: 30, fill: { kind: 'solid', color: '#00ff00' } } as EllipseNode])]));

  const unionSvg = mkBool('union');
  assert.ok(unionSvg.includes('<rect '), 'union 应渲染子矩形');
  assert.ok(unionSvg.includes('<ellipse '), 'union 应渲染子椭圆');
  assert.equal(unionSvg.includes('<mask'), false, 'union 不产出 mask');
  assert.equal(unionSvg.includes('<clipPath'), false, 'union 不产出 clipPath');

  const excludeSvg = mkBool('exclude');
  assert.ok(excludeSvg.includes('<rect '), 'exclude 应渲染子矩形');
  assert.ok(excludeSvg.includes('<ellipse '), 'exclude 应渲染子椭圆');
  assert.equal(excludeSvg.includes('<mask'), true, 'exclude 应产出双向 mask');
});

/* ------------------------------------------------------------------ 混合模式 / 效果 */

test('混合模式：blendMode 非 normal 时输出 mix-blend-mode', () => {
  const svg = pageToSvgString(makeDoc([rect('r1', 0, 0, 10, 10, { blendMode: 'multiply' })]));
  assert.ok(svg.includes('style="mix-blend-mode:multiply"'));

  const normalSvg = pageToSvgString(makeDoc([rect('r1', 0, 0, 10, 10, { blendMode: 'normal' })]));
  assert.equal(normalSvg.includes('mix-blend-mode'), false);
});

test('效果：effects 产出 filter 且 defs 里存在对应 filter 定义', () => {
  const svg = pageToSvgString(
    makeDoc([rect('r1', 0, 0, 10, 10, { effects: [{ kind: 'shadow', blur: 8, x: 2, y: 4, color: '#000000' }] })]),
  );
  assert.match(svg, /<filter id="xfx1"/);
  assert.ok(svg.includes('filter="url(#xfx1)"'));
  assert.ok(svg.includes('feDropShadow'));
  assert.ok(svg.includes('dx="2" dy="4"'));
});

test('效果：enabled:false 的效果被跳过', () => {
  const svg = pageToSvgString(
    makeDoc([rect('r1', 0, 0, 10, 10, { effects: [{ kind: 'shadow', blur: 8, enabled: false }] })]),
  );
  assert.equal(svg.includes('<filter'), false);
  assert.equal(svg.includes('filter="url(#'), false);
});

/* ------------------------------------------------------------------ 文字 */

test('文字换行：窄宽度下长中文产生多个 <tspan>（数量与 wrapLines 一致）', () => {
  const content = '绘界艺术设计工具用于测试自动换行功能';
  const node = text('t1', { text: content, width: 60, fontSize: 10, lineHeight: 1.2 });
  const expectedLines = wrapLines(content, 60, 10, 400, 'sans-serif');
  assert.ok(expectedLines.length > 1, '近似测量下长中文应被折断');

  const svg = pageToSvgString(makeDoc([node]));
  assert.equal(count(svg, /<tspan /g), expectedLines.length);
  assert.equal(count(svg, /<tspan /g), 3);
});

test('文字换行：wrap:false 时只按 \\n 分行，不按宽度折行', () => {
  const node = text('t1', { text: '第一行\n第二行\n第三行', wrap: false, width: 20 });
  const svg = pageToSvgString(makeDoc([node]));
  assert.equal(count(svg, /<tspan /g), 3);
  assert.ok(svg.includes('>第一行</tspan>'));

  const longLine = text('t2', { text: '这是一段很长很长的单行文字不会被宽度折断', wrap: false, width: 20 });
  const longSvg = pageToSvgString(makeDoc([longLine]));
  assert.equal(count(longSvg, /<tspan /g), 1);
});

test('文字换行：默认 wrap 开启，窄宽度下会折行', () => {
  const node = text('t1', { text: '默认开启自动换行的中文文本内容', width: 30 });
  const svg = pageToSvgString(makeDoc([node]));
  assert.ok(count(svg, /<tspan /g) > 1);
});

test('文字沿路径：产出 <textPath> 且 href / startOffset 正确', () => {
  const svg = pageToSvgString(
    makeDoc([
      path('curve1'),
      text('t1', { text: '沿路径排字', pathId: 'curve1', pathOffset: 25, width: 100 }),
    ]),
  );
  assert.ok(svg.includes('<textPath'));
  assert.ok(svg.includes('href="#curve1"'));
  assert.ok(svg.includes('startOffset="25%"'));
  assert.ok(svg.includes('沿路径排字'));
});

/* ------------------------------------------------------------------ 图片 */

test('图片节点：产出 <image>，crop / cornerRadius 时附带 clipPath', () => {
  const cropped = image('img1', {
    src: 'https://example.test/pic.png?w=1&h=2',
    cornerRadius: 4,
    crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.6 },
  });
  const svg = pageToSvgString(makeDoc([cropped]));
  assert.ok(svg.includes('<image '));
  assert.ok(svg.includes('href="https://example.test/pic.png?w=1&amp;h=2"'), 'src 必须转义 &');
  assert.match(svg, /<clipPath id="xic1"/);
  assert.ok(svg.includes('clip-path="url(#xic1)"'));
});

test('图片填充：rect 用 image / pattern 填充时产出 pattern + <image>', () => {
  const imageFill: Paint = { kind: 'image', assetId: 'a1', src: 'data:image/png;base64,AA', fit: 'cover' };
  const patternFill: Paint = { kind: 'pattern', assetId: 'a1', src: 'data:image/png;base64,BB', scale: 2 };

  const imageSvg = pageToSvgString(makeDoc([rect('r1', 0, 0, 40, 20, { fill: imageFill })]));
  assert.ok(imageSvg.includes('<pattern '));
  assert.ok(imageSvg.includes('<image '));
  assert.match(imageSvg, /fill="url\(#xpt1\)"/);

  const patternSvg = pageToSvgString(makeDoc([rect('r1', 0, 0, 40, 20, { fill: patternFill })]));
  assert.ok(patternSvg.includes('<pattern '));
  assert.ok(patternSvg.includes('width="80" height="40"'), 'scale:2 时 pattern 尺寸应为节点尺寸 × 2');
});

/* ------------------------------------------------------------------ 转义 */

test('escapeXml：< & > " \' 全部转义', () => {
  assert.equal(escapeXml(`<&>"'`), '&lt;&amp;&gt;&quot;&apos;');
  assert.equal(escapeXml('普通中文'), '普通中文');
});

test('转义：text / fill / fontFamily 里的特殊字符不会破坏标签（防 XSS）', () => {
  const evilText = '<script>alert("x&y")</script>';
  const svg = pageToSvgString(
    makeDoc([
      text('t1', {
        text: evilText,
        color: '"><svg onload=1>',
        fontFamily: '"Evil" & <x>',
        width: 400,
        wrap: false,
      }),
    ]),
  );
  assert.equal(svg.includes('<script>'), false, 'text 内容不能原样注入标签');
  assert.ok(svg.includes('&lt;script&gt;alert(&quot;x&amp;y&quot;)&lt;/script&gt;'));
  assert.ok(svg.includes('fill="&quot;&gt;&lt;svg onload=1&gt;"'));
  assert.ok(svg.includes('font-family="&quot;Evil&quot; &amp; &lt;x&gt;"'));
});

test('转义：节点 name 不参与输出，不会把特殊字符带进 SVG', () => {
  const svg = pageToSvgString(makeDoc([rect('r1', 0, 0, 10, 10, { name: '<evil name="x">' })]));
  assert.equal(svg.includes('<evil'), false);
  assert.equal(svg.includes('name="x"'), false);
});

/* ------------------------------------------------------------------ 多画板 idPrefix */

test('idPrefix：同一文档两页上同 id 的节点，defs id 不冲突', () => {
  const gradient: Paint = { kind: 'linear', angle: 0, stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] };
  const page1: Page = {
    id: 'pageA',
    name: 'A',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    background: { kind: 'none' },
    nodes: [rect('same-node-id', 0, 0, 10, 10, { fill: gradient })],
  };
  const page2: Page = {
    ...page1,
    id: 'pageB',
    x: 200,
    nodes: [rect('same-node-id', 0, 0, 10, 10, { fill: gradient })],
  };
  assert.equal(page1.nodes[0].id, page2.nodes[0].id, '两页上的节点 id 故意相同');

  const doc = makeDoc([]);
  doc.pages = [page1, page2];

  const first = pageToSvgInner(page1, doc, 'screen', `${page1.id}_`);
  const second = pageToSvgInner(page2, doc, 'screen', `${page2.id}_`);
  const idsOf = (defs: string[]) =>
    [...defs.join('').matchAll(/id="([^"]+)"/g)].map((m) => m[1] as string);

  const ids1 = idsOf(first.defs);
  const ids2 = idsOf(second.defs);
  assert.ok(ids1.length > 0 && ids2.length > 0);
  assert.ok(ids1.every((id) => id.startsWith('pageA_')), `第一页 id 应带 pageA_ 前缀：${ids1.join(',')}`);
  assert.ok(ids2.every((id) => id.startsWith('pageB_')), `第二页 id 应带 pageB_ 前缀：${ids2.join(',')}`);
  assert.deepEqual(ids1.filter((id) => ids2.includes(id)), [], '两页 defs id 不能重合');
});

/* ------------------------------------------------------------------ 一致性 */

test('pageToSvgInner 与 pageToSvgString 一致（inner 和每个 def 都能在导出串里找到）', () => {
  const doc = makeDoc([
    rect('r1', 0, 0, 100, 60, {
      fill: { kind: 'linear', angle: 90, stops: [{ offset: 0, color: '#000' }, { offset: 1, color: '#fff' }] },
      effects: [{ kind: 'shadow', blur: 6 }],
    }),
  ]);
  const svg = pageToSvgString(doc);
  const { inner, defs } = pageToSvgInner(doc.pages[0], doc, 'export', 'x');

  assert.ok(inner.length > 0);
  assert.ok(svg.includes(inner), 'pageToSvgString 的 body 应等于 pageToSvgInner.inner');
  for (const def of defs) assert.ok(svg.includes(def), `defs 片段缺失：${def}`);
});

/* ------------------------------------------------------------------ 全类型冒烟 */

test('渲染冒烟：所有节点类型都能渲染出对应标签', () => {
  const ellipse: EllipseNode = { id: 'e1', type: 'ellipse', x: 0, y: 0, width: 20, height: 20, fill: { kind: 'solid', color: '#f59e0b' } };
  const polygon: PolygonNode = { id: 'pg1', type: 'polygon', x: 30, y: 0, width: 20, height: 20, sides: 6, fill: { kind: 'solid', color: '#8b5cf6' } };
  const doc = makeDoc([
    rect('r1'),
    ellipse,
    { id: 'l1', type: 'line', x: 0, y: 60, width: 40, height: 1, stroke: { color: '#000', width: 1 } },
    path('pa1'),
    text('t1'),
    image('im1'),
    group('g1', [rect('gr1', 0, 0, 5, 5)]),
    boolNode('b1', 'union', [rect('ba', 0, 0, 5, 5), rect('bb', 5, 5, 5, 5)]),
    polygon,
  ]);
  const svg = pageToSvgString(doc);
  for (const tag of ['<rect ', '<ellipse ', '<line ', '<polygon ', '<path ', '<text ', '<image ', '<g ']) {
    assert.ok(svg.includes(tag), `缺少标签 ${tag}`);
  }
});

/* ------------------------------------------------------------------ 已发现但未修复的源码问题（跳过，修好后放开） */

test(
  '文字沿路径：<textPath> 引用的 path 带 id，引用成立',

  () => {
    const svg = pageToSvgString(makeDoc([path('curve1'), text('t1', { text: '沿路径', pathId: 'curve1' })]));
    assert.match(svg, /<path [^>]*\bid="curve1"/);
  },
);

test(
  'path 节点输出 blendMode 与 effects',

  () => {
    const svg = pageToSvgString(
      makeDoc([path('pa1', { blendMode: 'multiply', effects: [{ kind: 'shadow', blur: 6 }] })]),
    );
    assert.ok(svg.includes('mix-blend-mode:multiply'));
    assert.equal(svg.includes('filter="url(#'), true);
  },
);

test(
  '多段落 paragraphSpacing 按段落累计',

  () => {
    const svg = pageToSvgString(
      makeDoc([text('t1', { text: 'a\nb\nc', fontSize: 10, lineHeight: 1, paragraphSpacing: 5, width: 100, wrap: false })]),
    );
    // 预期第三个 tspan 的 y = 8.6 + 2*10 + 2*5 = 38.6
    assert.ok(svg.includes('y="38.6"'));
  },
);

/* ------------------------------------------------------------------ 文字描边 / 溢出测量 */

test('文字描边：输出 stroke + paint-order（描边画在填充下层）', () => {
  const svg = pageToSvgString(
    makeDoc([text('t1', { text: '标题', fontSize: 40, color: '#d4141a', stroke: { color: '#ffffff', width: 6 } })]),
  );
  assert.ok(svg.includes('stroke="#ffffff"'), '应输出描边色');
  assert.ok(svg.includes('stroke-width="6"'), '应输出描边宽度');
  assert.ok(svg.includes('paint-order="stroke fill"'), '应设置 paint-order，避免描边吃掉字形');
});

test('文字无描边时不输出 stroke 属性', () => {
  const svg = pageToSvgString(makeDoc([text('t1', { text: '普通', fontSize: 20 })]));
  const textTag = svg.match(/<text[^>]*>/)?.[0] ?? '';
  assert.ok(!textTag.includes('paint-order'), '无描边不应有 paint-order');
});

test('measureTextBlock：行数与高度随宽度变化，段距计入总高', () => {
  const narrow = measureTextBlock(text('t1', { text: '这是一段用于测试换行的长文本', width: 80, fontSize: 20, lineHeight: 1.5 }));
  const wide = measureTextBlock(text('t1', { text: '这是一段用于测试换行的长文本', width: 400, fontSize: 20, lineHeight: 1.5 }));
  assert.ok(narrow.lines > wide.lines, `窄框应换更多行：${narrow.lines} vs ${wide.lines}`);
  assert.equal(wide.height, Math.ceil(wide.lines * 30), '高度 = 行数 × 字号 × 行高');

  const withPara = measureTextBlock(text('t1', { text: 'A\nB', wrap: false, fontSize: 20, lineHeight: 1.5, paragraphSpacing: 10, width: 200 }));
  assert.equal(withPara.height, Math.ceil(2 * 30 + 10), '段距应计入高度');
});

test('measureTextBlock：溢出量 = 内容高 - 框高', () => {
  const m = measureTextBlock(text('t1', { text: '一段足够长的文字用来撑高', width: 60, fontSize: 20, lineHeight: 1.5, height: 20 }));
  assert.ok(m.overflow > 0, `应检测到溢出，实际 ${m.overflow}`);
});

test('Word 富文本渲染：highlight / strikethrough / sup / sub 与 bullet / number 列表', () => {
  const richText = text('t_rich', {
    text: '第一行高亮删除线上标下标\n第二行列表',
    width: 400,
    height: 120,
    fontSize: 14,
    listStyle: 'bullet',
    runs: [
      { start: 3, end: 5, style: { highlight: '#fef08a' } },
      { start: 5, end: 8, style: { strikethrough: true } },
      { start: 8, end: 10, style: { script: 'sup' } },
      { start: 10, end: 12, style: { script: 'sub' } },
    ],
  });
  const svgBullet = pageToSvgString(makeDoc([richText]));
  assert.ok(svgBullet.includes('fill="#fef08a"'), '应渲染荧光高亮背景矩形');
  assert.ok(svgBullet.includes('text-decoration="line-through"') || svgBullet.includes('line-through'), '应渲染删除线');
  assert.ok(svgBullet.includes('•</tspan>'), 'bullet 列表应输出圆点前缀');

  const numList = text('t_num', {
    text: '甲\n乙',
    width: 200,
    height: 80,
    fontSize: 14,
    listStyle: 'number',
  });
  const svgNum = pageToSvgString(makeDoc([numList]));
  assert.ok(svgNum.includes('1.</tspan>'), 'number 列表第 1 项应为 1.');
  assert.ok(svgNum.includes('2.</tspan>'), 'number 列表第 2 项应为 2.');
});

test('表格 SVG 渲染：合并单元格跨度与单元格文本 XML 转义', () => {
  const tableNode: SceneNode = {
    id: 'tbl_render_1',
    type: 'table',
    x: 10,
    y: 10,
    width: 200,
    height: 80,
    colWidths: [100, 100],
    rowHeights: [40, 40],
    cells: [
      [
        { text: '标题 <A&B>', colSpan: 2, fill: '#e2e8f0' },
        { text: '', mergedInto: { r: 0, c: 0 } },
      ],
      [
        { text: '左' },
        { text: '右 "quoted"' },
      ],
    ],
  };
  const svg = pageToSvgString(makeDoc([tableNode]));
  assert.ok(svg.includes('width="200"'), '跨 2 列合并单元格背景宽度应为 200');
  assert.ok(svg.includes('标题 &lt;A&amp;B&gt;'), '单元格文本应正确 XML 转义');
  assert.equal(svg.includes('<A&B>'), false);
});
