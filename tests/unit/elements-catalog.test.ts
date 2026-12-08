/**
 * 单元测试：Canva 元素库（src/editor/elements-catalog.ts）
 *
 * 覆盖：
 * 1) 全部分类（CANVA_CATEGORIES）都有元素、元素 id 全局唯一、category 合法；
 * 2) 行业标识标牌分类 signage ≥ 30 个元素，name / tags / previewSvg 结构完整（无 raster / 图片）；
 * 3) 每个 signage 元素在 px / mm / cm / m 下 build 后：以 center 居中、
 *    只含原生矢量节点、validateDocument 通过、pageToSvgString 不抛错；
 * 4) CANVA_HOT_TAGS 含「标识 / 箭头 / 出口 / 安全 / 导视 / 消防」，且每个热搜词都能搜到元素；
 * 5) findCanvaElement 能按 id 命中（元素库按 id 插入链路的兜底）。
 *
 * 运行：node --test tests/unit/elements-catalog.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { DesignDocument, SceneNode, Unit } from '../../src/shared/design-schema.ts';
import { createEmptyDocument, validateDocument } from '../../src/shared/design-schema.ts';
import { pageToSvgString } from '../../src/render/svg.ts';
import {
  CANVA_CATEGORIES,
  CANVA_ELEMENTS,
  CANVA_HOT_TAGS,
  findCanvaElement,
  type CanvaCategoryId,
  type CanvaElementDef,
} from '../../src/editor/elements-catalog.ts';

const UNITS: Unit[] = ['px', 'mm', 'cm', 'm'];
const SIGN_CATEGORY: CanvaCategoryId = 'signage';

/** 构造只含单个节点的文档，用于四单位 round-trip 校验 */
function makeDoc(unit: Unit, node: SceneNode): DesignDocument {
  const doc = createEmptyDocument({ width: unit === 'm' ? 2 : 200, height: unit === 'm' ? 2 : 200, unit });
  doc.pages[0].nodes = [node];
  return doc;
}

/** 断言子树里没有 raster / image 节点（标识符号必须全部为原生可编辑矢量） */
function assertNativeVectorTree(node: SceneNode, label: string): void {
  if (node.type === 'raster' || node.type === 'image') {
    assert.fail(`${label} 含非矢量节点（${node.type}），标识符号必须全部为原生矢量节点`);
  }
  if (node.type === 'group' || node.type === 'bool') {
    for (const child of node.children) assertNativeVectorTree(child, label);
  }
}

/** 元素预览 SVG 结构断言（与 CanvaElementsPanel 的 data-uri 缩略图约定一致） */
function assertPreviewSvg(el: CanvaElementDef): void {
  assert.equal(typeof el.previewSvg, 'string', `${el.id} 的 previewSvg 必须是字符串`);
  assert.ok(el.previewSvg.startsWith('<svg'), `${el.id} 的 previewSvg 必须以 <svg 开头`);
  assert.ok(el.previewSvg.includes('viewBox="0 0 80 80"'), `${el.id} 的 previewSvg 必须使用 viewBox 0 0 80 80`);
  assert.ok(el.previewSvg.trimEnd().endsWith('</svg>'), `${el.id} 的 previewSvg 必须闭合`);
  assert.ok(!el.previewSvg.includes('<image'), `${el.id} 的预览图不允许使用 <image>`);
  assert.ok(!el.previewSvg.includes('data:'), `${el.id} 的预览图不允许内嵌位图 data URI`);
}

test('elements-catalog：所有分类都至少有一个元素，且元素 id / category / name / tags 结构合法', () => {
  const categories = CANVA_CATEGORIES.map((c) => c.id);
  assert.equal(new Set(categories).size, categories.length, 'CANVA_CATEGORIES 分类 id 不可重复');

  for (const cat of CANVA_CATEGORIES) {
    assert.ok(
      CANVA_ELEMENTS.some((el) => el.category === cat.id),
      `分类 ${cat.id}（${cat.label}）没有任何元素，面板会渲染成空分区`,
    );
  }

  const seen = new Set<string>();
  for (const el of CANVA_ELEMENTS) {
    assert.ok(!seen.has(el.id), `元素 id 重复：${el.id}`);
    seen.add(el.id);
    assert.ok(categories.includes(el.category), `元素 ${el.id} 的 category ${el.category} 不在 CANVA_CATEGORIES 中`);
    assert.ok(el.name.trim().length > 0, `元素 ${el.id} 缺少 name`);
    assert.ok(Array.isArray(el.tags) && el.tags.length > 0, `元素 ${el.id} 缺少 tags`);
    for (const tag of el.tags) assert.ok(tag.trim().length > 0, `元素 ${el.id} 存在空 tag`);
    assertPreviewSvg(el);
  }
});

test('elements-catalog：signage 行业标识分类 ≥ 30 个元素，覆盖导视 / 安全 / 公共设施场景', () => {
  const signage = CANVA_ELEMENTS.filter((el) => el.category === SIGN_CATEGORY);
  assert.ok(signage.length >= 30, `signage 元素只有 ${signage.length} 个，要求 ≥ 30`);

  for (const el of signage) {
    assert.equal(el.category, SIGN_CATEGORY);
    assert.ok(el.name.trim().length > 0, `${el.id} 缺少中文名`);
    assert.ok(el.tags.some((tag) => tag.trim().length > 0), `${el.id} 缺少可搜索的中文 tags`);
    assertPreviewSvg(el);
  }

  // 关键词可检索性：标签必须能被 CanvaElementsPanel 的搜索逻辑命中
  const searchable = (q: string) => {
    // 与 CanvaElementsPanel 搜索逻辑保持一致：查询词与 name/tags 全部小写后做包含匹配
    const needle = q.trim().toLowerCase();
    return signage.some((el) => el.name.toLowerCase().includes(needle) || el.tags.some((t) => t.toLowerCase().includes(needle)));
  };
  for (const keyword of ['箭头', '出口', '卫生间', '停车', '禁烟', '消防', '急救', '电梯', '警告', '监控', '回收', '售票', '时钟', '电话', 'WIFI', '充电']) {
    assert.ok(searchable(keyword), `signage 分类中搜索不到关键词「${keyword}」`);
  }
});

test('elements-catalog：signage 元素在 px / mm / cm / m 下居中、原生矢量、validateDocument 与 pageToSvgString 全部通过', () => {
  const signage = CANVA_ELEMENTS.filter((el) => el.category === SIGN_CATEGORY);
  for (const unit of UNITS) {
    const pageSize = unit === 'm' ? 2 : 200;
    const center = { x: pageSize / 2, y: pageSize / 2 };
    for (const el of signage) {
      const node = el.build(center, unit);
      assert.equal(node.type, 'group', `${el.id} 在 ${unit} 下应返回编组节点`);

      // 插入坐标以 center 为基准居中（r2 四舍五入误差 ≤ 0.01）
      assert.ok(Math.abs(node.x + node.width / 2 - center.x) <= 0.011, `${el.id} 在 ${unit} 下横向未居中`);
      assert.ok(Math.abs(node.y + node.height / 2 - center.y) <= 0.011, `${el.id} 在 ${unit} 下纵向未居中`);
      assert.ok(node.width > 0 && node.height > 0, `${el.id} 在 ${unit} 下尺寸必须为正`);
      assert.ok(node.type === 'group' && node.children.length >= 2, `${el.id} 至少应包含底板与符号两个子节点`);

      assertNativeVectorTree(node, `${el.id}（${unit}）`);

      const doc = makeDoc(unit, node);
      const result = validateDocument(doc);
      assert.equal(result.ok, true, `${el.id} 在 ${unit} 下 validateDocument 失败：${result.ok ? '' : result.errors.join('; ')}`);

      let svg = '';
      try {
        svg = pageToSvgString(doc);
      } catch (err) {
        assert.fail(`${el.id} 在 ${unit} 下 pageToSvgString 抛错：${err instanceof Error ? err.message : String(err)}`);
      }
      assert.ok(svg.startsWith('<svg '), `${el.id} 在 ${unit} 下没有渲染出 SVG`);
      assert.ok(svg.includes('<path') || svg.includes('<rect') || svg.includes('<ellipse'), `${el.id} 在 ${unit} 下 SVG 无图形节点`);
    }
  }
});

test('elements-catalog：CANVA_HOT_TAGS 含「标识 / 箭头 / 出口 / 安全 / 导视 / 消防」，且每个热搜词都有可命中元素', () => {
  for (const keyword of ['标识', '箭头', '出口', '安全', '导视', '消防']) {
    assert.ok(CANVA_HOT_TAGS.includes(keyword), `CANVA_HOT_TAGS 缺少「${keyword}」`);
  }
  for (const tag of CANVA_HOT_TAGS) {
    const hit = CANVA_ELEMENTS.some((el) => el.name.toLowerCase().includes(tag.toLowerCase()) || el.tags.some((t) => t.toLowerCase() === tag.toLowerCase()));
    assert.ok(hit, `热搜词「${tag}」点开后会搜不到任何元素`);
  }
});

test('elements-catalog：findCanvaElement 能按 id 命中元素，未知 id 返回 undefined', () => {
  for (const el of CANVA_ELEMENTS) {
    assert.equal(findCanvaElement(el.id)?.id, el.id, `findCanvaElement 未能命中 ${el.id}`);
  }
  assert.equal(findCanvaElement('el_not_exists'), undefined);
  const signage = CANVA_ELEMENTS.filter((el) => el.category === SIGN_CATEGORY);
  assert.ok(signage.length > 0);
  assert.equal(findCanvaElement(signage[0].id)?.category, SIGN_CATEGORY);
});
