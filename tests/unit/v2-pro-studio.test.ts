/**
 * v0.8 → v2.0 专业设计、自由绘图、AI 副驾与工业生产全链路单元测试。
 * 覆盖：
 * - 真矢量工坊（布尔展平 / 路径外扩内缩偏移 / 描边轮廓化 / 曲线简化 / 形状生成器合并与扣除）
 * - 阵列复制（线性递增 / 二维网格 / 环形放射）
 * - 外部 SVG 双向导入解析（基础形状 + 路径 + 文本 + 编组缩放居中）
 * - 工业 DXF R12 导出（毫米换算 + CUTCONTOUR 刀版分层）
 * - 绘图引擎（绳索防抖 / 速度模拟压感 / 自由铅笔 / 压感变宽画笔 / 对称与透视等距尺）
 * - 位图自动描摹转矢量 & 离线洪泛去背抠图
 * - Affinity 式稀疏图块像素绘画层（涂绘 / 橡皮 / Dirty Tile 增量撤销）
 * - AI 设计副驾（自然语言编排 / 局部指令改稿 / 离线 Design Lint 体检修复 / Magic Resize 智能延展）
 * - 万能模板变量数据合并（CSV → 多画板）
 * - 高性能空间哈希索引（千节点查询加速）
 * - Schema v4 扩展节点（BrushPathNode / RasterNode / TableNode / skewX）校验与 SVG 渲染
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createEmptyDocument,
  createNode,
  validateDocument,
  type RectNode,
  type SceneNode,
  type TextNode,
} from '../../src/shared/design-schema.ts';
import { pageToSvgString } from '../../src/render/svg.ts';
import {
  applyShapeBuilder,
  flattenBooleanToPath,
  offsetNodeToPath,
  outlineStrokeToPath,
  simplifyPathD,
} from '../../src/editor/vector-engine.ts';
import { createGridArray, createLinearArray, createRadialArray } from '../../src/editor/array-ops.ts';
import { importSvgToNodes } from '../../src/import/svg-importer.ts';
import { buildDxfFromDocument } from '../../src/export/dxf.ts';
import { normalizeStrokePressures, RopeStabilizer, type StrokeSample } from '../../src/drawing/stroke-stabilizer.ts';
import { samplesToBrushPathNode, samplesToPencilPathNode } from '../../src/drawing/vector-brush.ts';
import { buildRulerOverlaySegments, expandSymmetricSamples, snapPointToRuler } from '../../src/drawing/rulers.ts';
import { tracePixelBufferToPaths } from '../../src/drawing/image-trace.ts';
import { removeBackgroundBuffer } from '../../src/drawing/bg-remove.ts';
import { SparseTileCanvas } from '../../src/drawing/pixel-layer.ts';
import {
  applyAiInstructionToDoc,
  autoFixDesignLint,
  compileDesignSpecToDocument,
  parsePromptToDesignSpec,
  runDesignLint,
} from '../../src/ai/compiler.ts';
import { applyMagicResize } from '../../src/ai/magic-resize.ts';
import { extractTemplateVariables, mergeTemplateWithRows, parseMergeCsv } from '../../src/batch/data-merge.ts';
import { SpatialIndex } from '../../src/editor/spatial-index.ts';

/* ------------------------------------------------------------------ 1. 真矢量工坊 */

test('vector-engine：真布尔展平（union & subtract）生成闭合实体 PathNode', () => {
  const a: RectNode = { id: 'r1', type: 'rect', x: 0, y: 0, width: 100, height: 100, fill: { kind: 'solid', color: '#2563eb' } };
  const b: RectNode = { id: 'r2', type: 'rect', x: 50, y: 0, width: 100, height: 100, fill: { kind: 'solid', color: '#ef4444' } };

  const merged = flattenBooleanToPath([a, b], 'union');
  assert.ok(merged);
  assert.equal(merged.type, 'path');
  assert.ok(Math.abs(merged.width - 150) < 1);
  assert.ok(Math.abs(merged.height - 100) < 1);

  const sub = flattenBooleanToPath([a, b], 'subtract');
  assert.ok(sub);
  assert.ok(Math.abs(sub.width - 50) < 1);
});

test('vector-engine：路径偏移外扩/内缩尺寸精确', () => {
  const rect: RectNode = { id: 'r1', type: 'rect', x: 100, y: 100, width: 100, height: 60, fill: { kind: 'solid', color: '#000' } };
  const expanded = offsetNodeToPath(rect, 10, 'miter');
  assert.ok(expanded);
  assert.ok(Math.abs(expanded.width - 120) < 1.5);
  assert.ok(Math.abs(expanded.height - 80) < 1.5);

  const shrunk = offsetNodeToPath(rect, -10, 'miter');
  assert.ok(shrunk);
  assert.ok(Math.abs(shrunk.width - 80) < 1.5);
  assert.ok(Math.abs(shrunk.height - 40) < 1.5);
});

test('vector-engine：轮廓化描边、路径简化与形状生成器合并/扣除', () => {
  const line = createNode('line', { x: 0, y: 0, width: 100, height: 0, unit: 'px' });
  const outlined = outlineStrokeToPath({ ...line, stroke: { color: '#111', width: 10 } } as SceneNode);
  assert.ok(outlined);
  assert.ok(outlined.height >= 9);

  const noisy = 'M 0 0 L 10 0.2 L 20 -0.1 L 30 0.3 L 40 0 L 100 0';
  const simplified = simplifyPathD(noisy, 2);
  assert.ok(simplified.length < noisy.length);

  const r1: RectNode = { id: 's1', type: 'rect', x: 0, y: 0, width: 80, height: 80, fill: { kind: 'solid', color: '#111' } };
  const r2: RectNode = { id: 's2', type: 'rect', x: 40, y: 0, width: 80, height: 80, fill: { kind: 'solid', color: '#222' } };
  const merged = applyShapeBuilder([r1, r2], [{ x: 20, y: 40 }, { x: 100, y: 40 }], false);
  assert.deepEqual(merged.matchedIds, ['s1', 's2']);
  assert.ok(merged.created && Math.abs(merged.created.width - 120) < 1.5);

  const subtracted = applyShapeBuilder([r1, r2], [{ x: 20, y: 40 }, { x: 100, y: 40 }], true);
  assert.ok(subtracted.created && Math.abs(subtracted.created.width - 40) < 1.5);
});

/* ------------------------------------------------------------------ 2. 阵列复制 */

test('array-ops：线性、网格与环形阵列复制数量与坐标准确', () => {
  const base: RectNode = { id: 'a1', type: 'rect', x: 10, y: 20, width: 40, height: 30, fill: { kind: 'solid', color: '#000' } };

  const lin = createLinearArray([base], ['a1'], { count: 3, dx: 50, dy: 0, rotateStep: 15 });
  assert.equal(lin.newIds.length, 3);
  assert.equal(lin.nodes.length, 4);
  assert.equal(lin.nodes[3].x, 160);
  assert.equal(lin.nodes[3].rotation, 45);

  const grid = createGridArray([base], ['a1'], { cols: 3, rows: 2, gapX: 10, gapY: 10 });
  assert.equal(grid.nodes.length, 6);
  assert.equal(grid.newIds.length, 5);

  const rad = createRadialArray([base], ['a1'], { count: 4, radius: 100, rotateItems: true });
  assert.equal(rad.nodes.length, 4);
  assert.equal(rad.nodes[2].rotation, 180);
});

/* ------------------------------------------------------------------ 3. SVG 导入 & DXF 导出 */

test('svg-importer：解析外部 SVG 形状/路径/文本为可编辑 SceneNode[]', () => {
  const svg = `<svg viewBox="0 0 200 100">
    <g transform="translate(10, 10)">
      <rect x="0" y="0" width="60" height="40" fill="#ff0000" rx="6" />
      <circle cx="120" cy="30" r="20" fill="#00ff00" />
      <path d="M 0 60 L 100 60 L 50 90 Z" fill="#0000ff" />
      <text x="10" y="80" font-size="16" fill="#111111">Hello SVG</text>
    </g>
  </svg>`;
  const res = importSvgToNodes(svg, { x: 0, y: 0, width: 800, height: 600 });
  assert.ok(res.nodes.length >= 1);
  assert.equal(res.nodes[0].type, 'group');
  if (res.nodes[0].type === 'group') {
    assert.equal(res.nodes[0].children.length, 4);
  }
});

test('dxf：导出标准 AC1009 毫米轮廓并自动分离 CutContour 刀版层', () => {
  const doc = createEmptyDocument({ width: 200, height: 100, unit: 'mm' });
  doc.pages[0].nodes = [
    { id: 'n1', type: 'rect', name: '主体框', x: 10, y: 10, width: 80, height: 50, fill: { kind: 'solid', color: '#000' } },
    { id: 'n2', type: 'rect', name: '外圈刀线', spotColor: 'CutContour', x: 5, y: 5, width: 90, height: 60, fill: { kind: 'none' }, stroke: { color: '#f00', width: 1 } },
  ];
  const out = buildDxfFromDocument(doc);
  assert.ok(out.dxf.includes('AC1009'));
  assert.ok(out.dxf.includes('POLYLINE'));
  assert.ok(out.layers.includes('CUTCONTOUR'));
  assert.equal(out.entityCount, 2);

  const cutOnly = buildDxfFromDocument(doc, { cutOnly: true });
  assert.equal(cutOnly.entityCount, 1);
});

/* ------------------------------------------------------------------ 4. 矢量绘图引擎与辅助尺 */

test('drawing：绳索防抖、自由铅笔、压感变宽矢量笔与对称透视尺', () => {
  const stab = new RopeStabilizer(50, 1);
  const raw: StrokeSample[] = Array.from({ length: 12 }, (_, i) => ({
    x: i * 15,
    y: Math.sin(i * 0.6) * 20 + 50,
    pressure: 0.5,
    t: i * 16,
  }));
  const smoothed = raw.map((s) => stab.push(s));
  const normed = normalizeStrokePressures(smoothed, 'velocity');
  assert.equal(normed.length, 12);
  assert.ok(normed[0].pressure < normed[5].pressure); // 起笔收锋

  const pencil = samplesToPencilPathNode(smoothed, { color: '#111', strokeWidth: 3 });
  assert.ok(pencil && pencil.type === 'path' && pencil.d.includes('C '));

  const brush = samplesToBrushPathNode(smoothed, { color: '#7c3aed', baseWidth: 14, preset: 'calligraphy' });
  assert.ok(brush && brush.type === 'brushPath' && brush.outlineD.includes('Z'));

  const radial = expandSymmetricSamples(raw, 'radial', { x: 100, y: 100 }, 6);
  assert.equal(radial.length, 6);

  const isoSnap = snapPointToRuler({ x: 0, y: 0 }, { x: 86, y: 51 }, 'isometric', { x: 0, y: 0, width: 500, height: 500 });
  const angleDeg = (Math.atan2(isoSnap.y, isoSnap.x) * 180) / Math.PI;
  assert.ok(Math.abs(angleDeg - 30) < 0.5);

  const overlay = buildRulerOverlaySegments('perspective-2', { x: 0, y: 0, width: 400, height: 300 });
  assert.equal(overlay.points.length, 2);
  assert.ok(overlay.lines.length > 10);
});

/* ------------------------------------------------------------------ 5. 位图描摹、离线抠图与像素图块层 */

test('image-trace & bg-remove：位图描摹产出可编辑矢量路径，去背仅剔除白底不伤主体', () => {
  const w = 32;
  const h = 32;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const inSquare = x >= 8 && x < 24 && y >= 8 && y < 24;
      data[o] = inSquare ? 220 : 255;
      data[o + 1] = inSquare ? 30 : 255;
      data[o + 2] = inSquare ? 30 : 255;
      data[o + 3] = 255;
    }
  }
  const traced = tracePixelBufferToPaths({ width: w, height: h, data }, { x: 0, y: 0, width: 320, height: 320 }, { colorCount: 2, minPixels: 10 });
  assert.ok(traced.length >= 1);
  assert.equal(traced[0].type, 'path');

  const cutout = removeBackgroundBuffer({ width: w, height: h, data }, { tolerance: 30 });
  assert.ok(cutout.removedPixels > 500);
  // 左上角背景透明，正中央主体保持不透明
  assert.equal(cutout.data[3], 0);
  assert.equal(cutout.data[(16 * w + 16) * 4 + 3], 255);
});

test('pixel-layer：稀疏图块按需分配、涂绘、擦除与 Dirty Tile 撤销', () => {
  const canvas = new SparseTileCanvas(1024, 1024);
  assert.equal(canvas.allocatedTileCount, 0);

  canvas.drawStroke(
    [
      { x: 30, y: 30, pressure: 1, t: 0 },
      { x: 60, y: 30, pressure: 1, t: 20 },
    ],
    { color: '#2563eb', size: 12, hardness: 1, opacity: 1 },
  );
  assert.equal(canvas.allocatedTileCount, 1); // 仅分配左上角 1 个图块，不占 16 块全内存
  assert.ok(canvas.getPixel(45, 30)[3] > 200);

  // 橡皮擦除中段
  canvas.drawStroke([{ x: 45, y: 30, pressure: 1, t: 40 }], { color: '#000', size: 16, hardness: 1, opacity: 1, eraser: true });
  assert.equal(canvas.getPixel(45, 30)[3], 0);

  // 撤销橡皮 → 像素恢复
  assert.equal(canvas.undo(), true);
  assert.ok(canvas.getPixel(45, 30)[3] > 200);
  // 撤销涂绘 → 回归空白 0 图块
  assert.equal(canvas.undo(), true);
  assert.equal(canvas.allocatedTileCount, 0);
});

/* ------------------------------------------------------------------ 6. AI 副驾、体检、Magic Resize 与万能数据合并 */

test('ai & magic-resize：自然语言生成合法可编辑稿件、局部改稿、版式体检修复与多尺寸延展', () => {
  const spec = parsePromptToDesignSpec('做一张 350x120cm 5栏「党建文明宣传栏」红蓝');
  assert.equal(spec.unit, 'mm');
  assert.equal(spec.width, 3500);
  assert.equal(spec.height, 1200);
  assert.equal(spec.layout, 'columns');
  assert.equal(spec.columns?.length, 5);

  const doc = compileDesignSpecToDocument(spec);
  const check = validateDocument(doc);
  assert.equal(check.ok, true);

  const edited = applyAiInstructionToDoc(doc, 0, [doc.pages[0].nodes[1].id], '放大张力 + 阴影 + 居中');
  assert.ok(edited.summary.includes('放大字号'));

  // 故意制造低对比度与贴边，测试离线体检与一键修复
  const badDoc = createEmptyDocument({ width: 800, height: 600, unit: 'px', background: '#ffffff' });
  const badText: TextNode = {
    ...(createNode('text', { x: 2, y: 20, width: 200, height: 10, unit: 'px' }) as TextNode),
    color: '#eeeeee',
    text: '这是一段非常长必定溢出十像素高度文本框的正文内容测试',
  };
  badDoc.pages[0].nodes = [badText];
  const issues = runDesignLint(badDoc, 0);
  assert.ok(issues.length >= 2);
  const fixed = autoFixDesignLint(badDoc, 0);
  assert.ok(fixed.fixedCount >= 2);

  // Magic Resize 派生 2 套新画板
  const resized = applyMagicResize(doc, 0, [
    { name: '方图', width: 1080, height: 1080 },
    { name: '竖版', width: 1080, height: 1920 },
  ]);
  assert.equal(resized.doc.pages.length, 3);
  assert.equal(resized.doc.pages[1].width, 1080);
  assert.equal(resized.doc.pages[2].height, 1920);
});

test('data-merge：自动扫描 {{变量}} 与 CSV 合并生成多画板文档', () => {
  const tpl = createEmptyDocument({ width: 800, height: 600, unit: 'px' });
  tpl.pages[0].nodes = [
    { ...(createNode('text', { x: 40, y: 40, unit: 'px' }) as TextNode), text: '欢迎来到 {{门店}}，立减 {{金额}}' },
    { ...(createNode('text', { x: 40, y: 120, unit: 'px' }) as TextNode), text: '占位', bindingKey: '活动日期' },
  ];
  const vars = extractTemplateVariables(tpl);
  assert.deepEqual(vars.sort(), ['活动日期', '金额', '门店'].sort());

  const csv = parseMergeCsv('门店,金额,活动日期\n万象城店,50元,5月1日\n软件园店,80元,5月2日');
  const merged = mergeTemplateWithRows(tpl, csv.rows);
  assert.equal(merged.pages.length, 2);
  assert.equal((merged.pages[0].nodes[0] as TextNode).text, '欢迎来到 万象城店，立减 50元');
  assert.equal((merged.pages[1].nodes[1] as TextNode).text, '5月2日');
});

/* ------------------------------------------------------------------ 7. 空间索引与新节点 Schema/渲染 */

test('spatial-index & schema v4：千节点索引命中准确，BrushPath/Raster/Table 校验并渲染出 SVG', () => {
  const many: SceneNode[] = Array.from({ length: 1000 }, (_, i) => ({
    id: `n_${i}`,
    type: 'rect',
    x: (i % 50) * 40,
    y: Math.floor(i / 50) * 40,
    width: 30,
    height: 30,
    fill: { kind: 'solid', color: '#3b82f6' },
  }));
  const index = new SpatialIndex(many, 160);
  const hit = index.hitPoint(45, 45);
  assert.equal(hit?.id, 'n_51');
  const inBox = index.queryRect({ x: 0, y: 0, width: 75, height: 75 });
  assert.equal(inBox.length, 4);

  const doc = createEmptyDocument({ width: 800, height: 600, unit: 'px' });
  doc.pages[0].nodes = [
    { ...createNode('brushPath', { x: 20, y: 20, unit: 'px' }), skewX: 12 },
    createNode('table', { x: 20, y: 140, unit: 'px' }),
    createNode('raster', { x: 420, y: 20, unit: 'px' }),
  ];
  const valid = validateDocument(doc);
  assert.equal(valid.ok, true);
  const svg = pageToSvgString(doc);
  assert.ok(svg.includes('skewX(12)'));
  assert.ok(svg.includes('示例 A'));
});
