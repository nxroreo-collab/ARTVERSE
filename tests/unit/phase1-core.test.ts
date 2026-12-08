/**
 * Phase 1 核心架构与安全单元测试：
 * 1. 严格白名单 SVG 清洗器（XSS / XXE / 实体编码 / animate / CSS @import 绕过防护 + 合法矢量保留）
 * 2. 版本快照透明 gzip 压缩编解码与里程碑优先清理策略
 * 3. 结构共享增量撤销栈（DocPatch：80 画板单节点修改只记录最小差异、undo/redo/jump 位级一致、未变画板引用共享）
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sanitizeSvg } from '../../server/lib/svg-sanitize.ts';
import {
  decodeVersionDocument,
  encodeVersionDocument,
  selectVersionsToPrune,
} from '../../server/lib/version-codec.ts';
import { applyDocPatch, computeDocPatch, editorReducer } from '../../src/editor/store.ts';
import { createEmptyDocument, type DesignDocument, type RectNode } from '../../src/shared/design-schema.ts';

test('白名单 SVG 清洗器：阻断 script/animate/foreignObject/实体编码绕过/CSS 注入，同时保留合法矢量', () => {
  const malicious = `<?xml version="1.0"?>
<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" onload="alert(1)">
  <defs>
    <linearGradient id="g1"><stop offset="0%" stop-color="#2563eb"/><stop offset="100%" stop-color="#7c3aed"/></linearGradient>
  </defs>
  <style>@import url('https://evil.test/x.css'); .box { fill: url(#g1); background: url(https://evil.test/track.png); }</style>
  <script>alert('xss')</script>
  <foreignObject width="50" height="50"><iframe src="https://evil.test"></iframe></foreignObject>
  <rect class="box" x="10" y="10" width="100" height="60" onclick="evil()" fill="url(#g1)">
    <animate attributeName="x" from="0" to="10" onbegin="alert(2)"/>
    <set attributeName="onmouseover" to="alert(3)"/>
  </rect>
  <use xlink:href="#g1"/>
  <use href="&#106;avascript:alert(4)"/>
  <image href="https://evil.test/leak.png" width="10" height="10"/>
  <image href="data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Lz48L3N2Zz4=" width="10" height="10"/>
  <text x="20" y="45">安全标牌</text>
</svg>`;

  const clean = sanitizeSvg(malicious);
  assert.doesNotMatch(clean, /<script/i);
  assert.doesNotMatch(clean, /<foreignObject/i);
  assert.doesNotMatch(clean, /<iframe/i);
  assert.doesNotMatch(clean, /<animate/i);
  assert.doesNotMatch(clean, /<set\b/i);
  assert.doesNotMatch(clean, /<!DOCTYPE|<!ENTITY/i);
  assert.doesNotMatch(clean, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(clean, /javascript:/i);
  assert.doesNotMatch(clean, /@import/i);
  assert.doesNotMatch(clean, /evil\.test/i);
  assert.doesNotMatch(clean, /data:image\/svg/i);

  // 合法矢量与内部片段引用保留
  assert.match(clean, /<linearGradient[^>]*id="g1"/);
  assert.match(clean, /url\(#g1\)/);
  assert.match(clean, /xlink:href="#g1"/);
  assert.match(clean, /<rect[^>]*width="100"/);
  assert.match(clean, /安全标牌/);
});

test('版本压缩编解码与里程碑保留策略：大文档高压缩比往返无损、小文档明文、自定义里程碑永不误删', () => {
  const small = JSON.stringify({ hello: 'world' });
  assert.equal(encodeVersionDocument(small), small, '小于 4KB 的文档保持明文');
  assert.equal(decodeVersionDocument(small), small);

  const bigDoc = createEmptyDocument({ width: 210, height: 297, unit: 'mm', title: '批量大稿' });
  bigDoc.pages = Array.from({ length: 40 }, (_, i) => ({
    id: `p_${i}`,
    name: `门牌 ${i + 1}`,
    x: i * 240,
    y: 0,
    width: 210,
    height: 297,
    background: { kind: 'solid' as const, color: '#ffffff' },
    nodes: [
      {
        id: `n_${i}`,
        type: 'rect',
        name: `底板 ${i + 1}`,
        x: 10,
        y: 10,
        width: 190,
        height: 277,
        fill: { kind: 'solid', color: '#f8fafc' },
      },
    ],
  }));
  const bigJson = JSON.stringify(bigDoc);
  const encoded = encodeVersionDocument(bigJson);
  assert.ok(encoded.startsWith('gz:'), '大于 4KB 的文档应自动启用 gzip 压缩');
  assert.ok(encoded.length < bigJson.length * 0.35, `大文档压缩比应显著（实际 ${encoded.length}/${bigJson.length}）`);
  assert.equal(decodeVersionDocument(encoded), bigJson, '解压后应逐字节还原');

  // 里程碑保留：60 个版本（最新 50 个保留，最老 10 个里有 2 个命名里程碑必须保留，仅清理 8 个例行「保存」）
  const rows = Array.from({ length: 60 }, (_, idx) => ({
    id: `v_${60 - idx}`,
    version_no: 60 - idx,
    message: idx === 52 ? '客户一审定稿' : idx === 57 ? '发印刷厂版' : '保存',
  }));
  const pruned = selectVersionsToPrune(rows, 50);
  assert.equal(pruned.length, 8);
  assert.ok(!pruned.includes('v_8'), '命名里程碑「客户一审定稿」不应被清理');
  assert.ok(!pruned.includes('v_3'), '命名里程碑「发印刷厂版」不应被清理');
});

test('结构共享增量撤销栈：80 画板文档单节点修改仅记录最小补丁，undo/redo/jump 精确往返', () => {
  const base = createEmptyDocument({ width: 200, height: 100, unit: 'mm', title: '80画板订单' });
  base.pages = Array.from({ length: 80 }, (_, i) => ({
    id: `page_${i}`,
    name: `板 ${i + 1}`,
    x: i * 220,
    y: 0,
    width: 200,
    height: 100,
    background: { kind: 'solid' as const, color: '#ffffff' },
    nodes: [
      {
        id: `r_${i}_a`,
        type: 'rect',
        name: '底板',
        x: 0,
        y: 0,
        width: 200,
        height: 100,
        fill: { kind: 'solid', color: '#ffffff' },
      },
      {
        id: `r_${i}_b`,
        type: 'rect',
        name: '装饰条',
        x: 10,
        y: 10,
        width: 50,
        height: 20,
        fill: { kind: 'solid', color: '#2563eb' },
      },
    ],
  }));

  const moveTarget = (doc: DesignDocument, dx: number): DesignDocument => ({
    ...doc,
    pages: doc.pages.map((p, idx) =>
      idx === 3
        ? {
            ...p,
            nodes: p.nodes.map((n, ni) => (ni === 1 ? { ...n, x: n.x + dx } : n)),
          }
        : p,
    ),
  });

  const moved = moveTarget(base, 25);
  const patch = computeDocPatch(base, moved);
  assert.equal(patch.pages?.changes.length, 1, '80 画板里改 1 页只应记录 1 个页面增量');
  const firstChange = patch.pages!.changes[0];
  assert.equal(firstChange.kind, 'patch');
  assert.equal(firstChange.nodes?.changes.length, 1, '该页 2 个节点改 1 个只应记录 1 个节点增量');
  const applied = applyDocPatch(base, patch);
  assert.deepStrictEqual(applied, moved);
  assert.equal(applied.pages[0], base.pages[0], '未修改画板应保持严格引用共享');
  assert.equal(applied.pages[3].nodes[0], base.pages[3].nodes[0], '同页未修改节点应保持严格引用共享');

  // 走完整 reducer：commit 3 次 → undo → redo → jump(0) → jump(3)
  let state: Parameters<typeof editorReducer>[0] = {
    doc: base,
    currentLabel: '打开文档',
    currentAt: 1000,
    past: [],
    future: [],
    saved: base,
  };
  state = editorReducer(state, { type: 'commit', fn: (d) => moveTarget(d, 10), label: '右移 10' });
  state = editorReducer(state, { type: 'commit', fn: (d) => moveTarget(d, 20), label: '右移 20' });
  state = editorReducer(state, { type: 'commit', fn: (d) => moveTarget(d, 30), label: '右移 30' });
  assert.equal((state.doc.pages[3].nodes[1] as RectNode).x, 70);
  assert.equal(state.past.length, 3);

  state = editorReducer(state, { type: 'undo' });
  assert.equal((state.doc.pages[3].nodes[1] as RectNode).x, 40);
  assert.equal(state.currentLabel, '右移 20');

  state = editorReducer(state, { type: 'redo' });
  assert.equal((state.doc.pages[3].nodes[1] as RectNode).x, 70);
  assert.equal(state.currentLabel, '右移 30');

  state = editorReducer(state, { type: 'jump', index: 0 });
  assert.equal((state.doc.pages[3].nodes[1] as RectNode).x, 10);
  assert.deepStrictEqual(state.doc, base);
  assert.equal(state.past.length, 0);
  assert.equal(state.future.length, 3);

  state = editorReducer(state, { type: 'jump', index: 2 });
  assert.equal((state.doc.pages[3].nodes[1] as RectNode).x, 40);
  assert.equal(state.currentLabel, '右移 20');
});
