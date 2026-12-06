/**
 * 路线 C 架构与性能单元测试：
 * - 画板级视口剔除（80+ 画板剔除屏幕外画板、始终保留活动画板）
 * - 节点级视口剔除（千节点利用 SpatialIndex 过滤，始终保留选中节点）
 * - 动态历史栈上限保护（防止百画板订单内存膨胀）
 * - Web Worker 计算客户端在 Node 环境自动无缝降级
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterVisibleNodes, filterVisiblePages } from '../../src/editor/canvas/viewport.ts';
import { SpatialIndex } from '../../src/editor/spatial-index.ts';
import { maxHistoryForDoc } from '../../src/editor/store.ts';
import { runBgRemoveAsync, runNestingAsync } from '../../src/workers/client.ts';
import { createEmptyDocument, type Page, type RectNode } from '../../src/shared/design-schema.ts';

test('视口剔除：80 画板文档只渲染可视区与活动画板，屏幕外画板被高效剔除', () => {
  const pages: Page[] = Array.from({ length: 80 }, (_, i) => ({
    id: `p-${i}`,
    name: `画板 ${i}`,
    x: (i % 10) * 500,
    y: Math.floor(i / 10) * 300,
    width: 300,
    height: 120,
    background: { kind: 'solid', color: '#ffffff' },
    nodes: [],
  }));

  // 视口只聚焦左上角 (0,0) ~ (900, 640)，但活动画板故意选最远处的第 79 块
  const res = filterVisiblePages(pages, 79, { x: 0, y: 0, zoom: 1 }, { w: 900, h: 640 });
  assert.ok(res.culledCount > 50, `应剔除超过 50 个屏幕外画板，实际剔除 ${res.culledCount}`);
  assert.ok(res.visibleIds.has('p-0'), '视口内画板 p-0 必须保留');
  assert.ok(res.visibleIds.has('p-79'), '活动画板 p-79 即使在视口外也必须保留');

  // 少于 6 页的小文档不触发剔除
  const small = filterVisiblePages(pages.slice(0, 4), 0, { x: -9999, y: -9999, zoom: 1 }, { w: 900, h: 640 });
  assert.equal(small.culledCount, 0);
  assert.equal(small.visibleIds.size, 4);
});

test('节点级视口剔除：千节点过滤后仅保留可视节点与选中节点', () => {
  const nodes: RectNode[] = Array.from({ length: 500 }, (_, i) => ({
    id: `n-${i}`,
    type: 'rect',
    x: (i % 25) * 200,
    y: Math.floor(i / 25) * 200,
    width: 100,
    height: 80,
    fill: { kind: 'solid', color: '#3b82f6' },
  }));
  const index = new SpatialIndex(nodes);
  const kept = filterVisibleNodes(nodes, index, ['n-499'], { x: 0, y: 0, zoom: 1 }, { w: 800, h: 600 });

  assert.ok(kept.length < 80, `应大幅剔除屏幕外节点，实际保留 ${kept.length}`);
  assert.ok(kept.some((n) => n.id === 'n-0'), '视口内节点必须保留');
  assert.ok(kept.some((n) => n.id === 'n-499'), '已选中节点即使在视口外也必须保留');
});

test('动态历史栈上限：根据画板与节点规模自动收敛内存预算', () => {
  const smallDoc = createEmptyDocument({ width: 800, height: 600, unit: 'px' });
  assert.equal(maxHistoryForDoc(smallDoc), 100);

  const medDoc = createEmptyDocument({ width: 800, height: 600, unit: 'px' });
  medDoc.pages = Array.from({ length: 25 }, (_, i) => ({ ...smallDoc.pages[0], id: `m-${i}` }));
  assert.equal(maxHistoryForDoc(medDoc), 60);

  const bigDoc = createEmptyDocument({ width: 800, height: 600, unit: 'px' });
  bigDoc.pages = Array.from({ length: 83 }, (_, i) => ({ ...smallDoc.pages[0], id: `b-${i}` }));
  assert.equal(maxHistoryForDoc(bigDoc), 30);
});

test('Web Worker 客户端在 Node 环境无缝降级执行拼版与去背', async () => {
  const nesting = await runNestingAsync(
    [{ key: 'A1', name: '门牌 A1', widthMm: 300, heightMm: 120, quantity: 4, pageId: 'p1' }],
    { sheetWidthMm: 1220, sheetHeightMm: 2440, marginMm: 15, gapMm: 6 },
  );
  assert.equal(nesting.placedParts, 4);
  assert.equal(nesting.sheetCount, 1);

  const pixels = new Uint8ClampedArray(4 * 4 * 4).fill(255);
  const bg = await runBgRemoveAsync({ width: 4, height: 4, data: pixels });
  assert.equal(bg.removedPixels, 16);
});
