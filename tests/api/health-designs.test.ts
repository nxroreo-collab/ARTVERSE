/**
 * 设计 / 工作台 / 版本历史 的接口集成测试。
 *
 * 覆盖点：
 * - 健康检查与工作台聚合（seed 之后的内容统计）
 * - 创建设计返回 DesignDocument v3
 * - 复杂文档（渐变 / 布尔 / 编组 / 组内 layout / 组件 family+variant / effects / runs / guides）
 *   存进 PATCH 再回读的**逐字段一致性**——这是 schema 校验最容易剥字段的回归点
 * - 非法文档（stroke.width: 0）必须 400 + SCHEMA_INVALID
 * - 连续保存的版本号递增、版本详情、恢复旧版本
 * - 缩略图字段（按实际实现：没有独立 /thumbnail 接口，缩略图随设计字段存）
 * - 不存在的 design id 一律 404
 *
 * 每个用例自己创建设计，不依赖其它用例留下的数据。
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { api, startServer, stopServer, type ServerHandle } from './harness.ts';

let server: ServerHandle;

before(async () => {
  server = await startServer();
});

after(async () => {
  await stopServer();
});

/* ------------------------------------------------------------------ 测试数据 */

async function createDesign(input: Record<string, unknown>): Promise<any> {
  const res = await api(server.base, 'POST', '/designs', input);
  assert.ok(
    res.status === 200 || res.status === 201,
    `POST /designs 应返回 200/201，实际 ${res.status}: ${JSON.stringify(res.body)}`,
  );
  assert.ok(res.body?.data?.id, 'POST /designs 响应缺少 data.id');
  return res.body.data;
}

/** 一份覆盖设计 schema 绝大多数字段的 v3 文档：渐变、布尔、编组、layout、组件 family+variant 都在里面 */
function complexDocument(): any {
  return {
    schema: 'artverse.design',
    schemaVersion: 3,
    canvas: { unit: 'mm', width: 600, height: 900, dpi: 300, bleed: 3, safeArea: 10, background: '#ffffff', showArtboard: true },
    pages: [
      {
        id: 'p1',
        name: '第 1 页',
        x: 0,
        y: 0,
        width: 600,
        height: 900,
        background: {
          kind: 'linear',
          angle: 45,
          stops: [
            { offset: 0, color: '#ff0000', opacity: 1 },
            { offset: 1, color: '#00ff00' },
          ],
        },
        nodes: [
          {
            id: 'n_rect',
            type: 'rect',
            name: '渐变矩形',
            x: 10,
            y: 20,
            width: 100,
            height: 50,
            rotation: 15,
            opacity: 0.9,
            locked: true,
            visible: true,
            blendMode: 'multiply',
            gridLock: true,
            note: '备注',
            fill: {
              kind: 'linear',
              angle: 90,
              stops: [
                { offset: 0, color: '#3b82f6', opacity: 0.8 },
                { offset: 1, color: '#f59e0b', opacity: 0.2 },
              ],
            },
            stroke: { color: '#0f172a', width: 2, dash: [4, 2], cap: 'round', join: 'bevel', align: 'inside' },
            cornerRadius: 8,
            effects: [{ kind: 'shadow', blur: 4, x: 1, y: 2, color: '#00000033', enabled: true }],
          },
          {
            id: 'n_group',
            type: 'group',
            name: '编组',
            x: 0,
            y: 0,
            width: 200,
            height: 200,
            clip: true,
            collapsed: false,
            componentId: 'cmp1',
            layout: { direction: 'row', gap: 8, padding: 4, align: 'center' },
            overrides: { n_child_rect: { width: 44, opacity: 0.5 } },
            children: [
              { id: 'n_child_rect', type: 'rect', x: 0, y: 0, width: 40, height: 40, fill: { kind: 'solid', color: '#111111', opacity: 1 } },
              {
                id: 'n_child_text',
                type: 'text',
                x: 50,
                y: 0,
                width: 120,
                height: 20,
                text: '文本',
                fontSize: 12,
                fontFamily: 'Arial',
                fontWeight: 400,
                color: '#000000',
                align: 'center',
                lineHeight: 1.4,
                letterSpacing: 0.5,
                paragraphSpacing: 2,
                italic: true,
                underline: true,
                wrap: true,
                runs: [{ start: 0, end: 1, style: { fontSize: 14, fontWeight: 700, color: '#ff0000', italic: true, underline: true } }],
                pathId: 'p1',
                pathOffset: 0.5,
                outlineOnly: false,
              },
            ],
          },
          {
            id: 'n_bool',
            type: 'bool',
            name: '布尔',
            x: 0,
            y: 300,
            width: 100,
            height: 100,
            op: 'subtract',
            fill: { kind: 'solid', color: '#22c55e' },
            stroke: { color: '#000000', width: 1 },
            children: [
              {
                id: 'n_bool_a',
                type: 'ellipse',
                x: 0,
                y: 0,
                width: 50,
                height: 50,
                fill: { kind: 'radial', stops: [{ offset: 0, color: '#ffffff' }, { offset: 1, color: '#000000' }] },
              },
              {
                id: 'n_bool_b',
                type: 'polygon',
                x: 10,
                y: 10,
                width: 30,
                height: 30,
                fill: { kind: 'pattern', assetId: 'a1', src: '/uploads/a1.png', scale: 2 },
                sides: 6,
                innerRatio: 0.5,
                cornerRadius: 2,
              },
            ],
          },
          {
            id: 'n_img',
            type: 'image',
            x: 0,
            y: 400,
            width: 100,
            height: 80,
            assetId: 'a1',
            src: '/uploads/a1.png',
            fit: 'contain',
            cornerRadius: 4,
            crop: { x: 0, y: 0, width: 1, height: 1 },
            adjustments: { brightness: 1.1, contrast: 0.9, saturation: 1, blur: 0 },
          },
          {
            id: 'n_path',
            type: 'path',
            x: 0,
            y: 500,
            width: 40,
            height: 30,
            d: 'M 0 0 L 10 10',
            fill: { kind: 'none' },
            stroke: { color: '#000000', width: 1 },
            closed: false,
          },
          { id: 'n_line', type: 'line', x: 0, y: 600, width: 100, height: 1, stroke: { color: '#000000', width: 1 }, dir: 'trbl' },
          { id: 'n_token', type: 'rect', x: 0, y: 700, width: 10, height: 10, fill: { kind: 'token', token: 'primary' } },
        ],
      },
    ],
    styles: { colors: { primary: '#2563eb' } },
    textStyles: { heading: { fontSize: 24, fontWeight: 900 } },
    assets: [{ id: 'a1', kind: 'image', src: '/uploads/a1.png', mimeType: 'image/png', name: '底图' }],
    guides: [{ id: 'g1', axis: 'x', position: 100, color: '#ff0000', locked: true, pageId: 'p1' }],
    components: [
      {
        id: 'cmp1',
        name: '按钮',
        family: 'button',
        variant: 'primary',
        createdAt: '2026-01-01T00:00:00.000Z',
        node: { id: 'cmp_node', type: 'rect', x: 0, y: 0, width: 80, height: 30, fill: { kind: 'solid', color: '#2563eb' } },
      },
    ],
    metadata: { title: '复杂文档', projectId: null, sizeLabel: '600x900', colorNames: { primary: '主色' }, ai: { foo: 'bar' } },
  };
}

/* ------------------------------------------------------------------ 用例 */

test('GET /api/health 返回 200 且 data.ok === true', async () => {
  const res = await api(server.base, 'GET', '/health');
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body.data).sort(), ['dataDir', 'ok', 'version']);
  assert.equal(res.body.data.ok, true);
  assert.equal(typeof res.body.data.version, 'string');
  assert.equal(typeof res.body.data.dataDir, 'string');
});

test('GET /api/workbench 返回齐全 stats，seed 之后有内置模板且统计字段齐全', async () => {
  const res = await api(server.base, 'GET', '/workbench');
  assert.equal(res.status, 200);
  const data = res.body.data;
  assert.deepEqual(Object.keys(data.stats).sort(), ['assets', 'designs', 'projects', 'templates']);
  for (const key of ['projects', 'designs', 'templates', 'assets']) {
    assert.equal(typeof data.stats[key], 'number', `stats.${key} 应为数字`);
    assert.ok(data.stats[key] >= 0, `stats.${key} 不应为负`);
  }
  assert.ok(data.stats.templates > 0, `seed 后模板数应 > 0，实际 ${data.stats.templates}`);
  assert.equal(data.stats.assets, 0, `清空旧素材种子后初始上传素材数应为 0，实际 ${data.stats.assets}`);
  assert.ok(Array.isArray(data.featuredTemplates) && data.featuredTemplates.length > 0, 'featuredTemplates 应为非空数组');
  assert.equal(data.featuredTemplates[0].document.schemaVersion, 3);
  assert.ok(Array.isArray(data.recentDesigns), 'recentDesigns 应为数组');
  assert.ok(Array.isArray(data.recentAssets), 'recentAssets 应为数组');
});

test('POST /api/designs 返回 schemaVersion=3 的设计文档', async () => {
  const design = await createDesign({ name: '接口测试-新建', width: 210, height: 297, unit: 'mm' });
  assert.match(design.id, /^d_/, 'design.id 应以 d_ 开头');
  assert.equal(design.name, '接口测试-新建');
  assert.equal(design.versionNo, 1);
  assert.equal(design.nodeCount, 0);
  assert.equal(design.thumbnail, null);
  assert.equal(design.unit, 'mm');
  assert.equal(design.document.schema, 'artverse.design');
  assert.equal(design.document.schemaVersion, 3);
  assert.ok(Array.isArray(design.document.pages) && design.document.pages.length >= 1, 'document.pages 至少 1 个');
  assert.equal(design.document.canvas.width, 210);
  assert.equal(design.document.canvas.height, 297);
  assert.deepEqual(design.document.pages[0].nodes, []);
});

test('PATCH /api/designs/:id 复杂文档回读逐字段一致（渐变/布尔/编组/layout/组件 family+variant）', async () => {
  const design = await createDesign({ name: '复杂文档回读' });
  const expected = complexDocument();

  const saved = await api(server.base, 'PATCH', `/designs/${design.id}`, {
    document: expected,
    saveVersion: true,
    message: '复杂文档',
  });
  assert.equal(saved.status, 200, `PATCH 应成功，实际 ${saved.status}: ${JSON.stringify(saved.body)}`);
  assert.equal(saved.body.data.versionNo, 2, 'saveVersion=true 时版本号应从 1 递增到 2');
  assert.equal(saved.body.data.nodeCount, 7, '顶层节点数应为 7');

  const reread = await api(server.base, 'GET', `/designs/${design.id}`);
  assert.equal(reread.status, 200);
  const doc = reread.body.data.document;

  // 先按“最容易剥字段”的点逐个断言，失败时定位更直接
  assert.equal(doc.pages[0].nodes[0].fill.kind, 'linear', '线性渐变 fill.kind 被改动');
  assert.deepEqual(doc.pages[0].nodes[0].fill.stops, [
    { offset: 0, color: '#3b82f6', opacity: 0.8 },
    { offset: 1, color: '#f59e0b', opacity: 0.2 },
  ]);
  assert.deepEqual(doc.pages[0].nodes[0].stroke.dash, [4, 2], 'stroke.dash 被剥掉');
  assert.deepEqual(doc.pages[0].nodes[0].effects, [{ kind: 'shadow', blur: 4, x: 1, y: 2, color: '#00000033', enabled: true }]);
  assert.equal(doc.pages[0].nodes[1].layout.direction, 'row', '组内 layout 被剥掉');
  assert.deepEqual(doc.pages[0].nodes[1].layout, { direction: 'row', gap: 8, padding: 4, align: 'center' });
  assert.deepEqual(doc.pages[0].nodes[1].overrides, { n_child_rect: { width: 44, opacity: 0.5 } }, '组件实例 overrides 被剥掉');
  assert.equal(doc.pages[0].nodes[1].componentId, 'cmp1');
  assert.equal(doc.pages[0].nodes[2].type, 'bool');
  assert.equal(doc.pages[0].nodes[2].op, 'subtract');
  assert.equal(doc.pages[0].nodes[2].children.length, 2);
  assert.equal(doc.pages[0].nodes[2].children[1].fill.kind, 'pattern');
  assert.equal(doc.pages[0].nodes[3].crop.width, 1);
  assert.equal(doc.pages[0].nodes[3].adjustments.brightness, 1.1);
  assert.equal(doc.pages[0].nodes[1].children[1].type, 'text');
  assert.deepEqual(doc.pages[0].nodes[1].children[1].runs, [
    { start: 0, end: 1, style: { fontSize: 14, fontWeight: 700, color: '#ff0000', italic: true, underline: true } },
  ]);
  assert.equal(doc.components[0].family, 'button', '组件 family 被剥掉');
  assert.equal(doc.components[0].variant, 'primary', '组件 variant 被剥掉');
  assert.equal(doc.guides[0].pageId, 'p1');
  assert.deepEqual(doc.textStyles, { heading: { fontSize: 24, fontWeight: 900 } });
  assert.deepEqual(doc.metadata.ai, { foo: 'bar' });
  assert.equal(doc.pages[0].background.kind, 'linear');

  // 最后整份 deepEqual：任何字段被 schema 剥掉/改写都会在这里失败
  assert.deepStrictEqual(doc, expected, '回读的文档与保存的文档不完全一致（字段被剥掉或改写）');
  assert.deepStrictEqual(saved.body.data.document, expected, 'PATCH 响应里的文档与提交的文档不完全一致');
});

test('PATCH 非法文档 stroke.width=0 → 400 SCHEMA_INVALID', async () => {
  const design = await createDesign({ name: '非法文档' });
  const bad = complexDocument();
  bad.pages[0].nodes[0].stroke.width = 0;

  const res = await api(server.base, 'PATCH', `/designs/${design.id}`, { document: bad, saveVersion: true });
  assert.equal(res.status, 400, `非法文档应返回 400，实际 ${res.status}: ${JSON.stringify(res.body)}`);
  assert.equal(res.body.error.code, 'SCHEMA_INVALID');
  assert.ok(Array.isArray(res.body.error.details) && res.body.error.details.length > 0, '400 应带 details 定位字段');
  assert.ok(
    res.body.error.details.some((detail: string) => detail.includes('stroke.width')),
    `details 应指出 stroke.width，实际 ${JSON.stringify(res.body.error.details)}`,
  );
  // 非法请求不能落库：文档与版本号保持创建时的状态
  const after = await api(server.base, 'GET', `/designs/${design.id}`);
  assert.equal(after.body.data.versionNo, 1);
  assert.equal(after.body.data.document.pages[0].nodes.length, 0);
});

test('连续保存两次（带文档）→ 版本数增加、versionNo 递增、版本详情可读', async () => {
  const base = await createDesign({ name: '版本递增' });
  const first = structuredClone(base.document);
  first.metadata.title = 'A';
  first.pages[0].nodes = [{ id: 'nA', type: 'rect', x: 1, y: 2, width: 10, height: 10, fill: { kind: 'solid', color: '#ff0000' } }];

  const saveA = await api(server.base, 'PATCH', `/designs/${base.id}`, { document: first, saveVersion: true, message: 'A' });
  assert.equal(saveA.status, 200);
  assert.equal(saveA.body.data.versionNo, 2);

  const second = structuredClone(first);
  second.metadata.title = 'B';
  second.pages[0].nodes.push({ id: 'nB', type: 'ellipse', x: 5, y: 5, width: 8, height: 8, fill: { kind: 'solid', color: '#00ff00' } });
  const saveB = await api(server.base, 'PATCH', `/designs/${base.id}`, { document: second, saveVersion: true, message: 'B' });
  assert.equal(saveB.status, 200);
  assert.equal(saveB.body.data.versionNo, 3, '第二次保存后 versionNo 应为 3');

  const versions = await api(server.base, 'GET', `/designs/${base.id}/versions`);
  assert.equal(versions.status, 200);
  assert.equal(versions.body.data.length, 3, '创建 + 两次保存应共 3 个版本');
  assert.deepEqual(versions.body.data.map((v: any) => v.versionNo), [3, 2, 1]);
  assert.deepEqual(versions.body.data.map((v: any) => v.message), ['B', 'A', '创建']);

  const versionA = versions.body.data.find((v: any) => v.versionNo === 2);
  const detail = await api(server.base, 'GET', `/designs/${base.id}/versions/${versionA.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.document.metadata.title, 'A');
  assert.equal(detail.body.data.document.pages[0].nodes.length, 1);
});

test('POST /api/designs/:id/versions/:vid/restore → 新增版本且 document 回到旧版', async () => {
  const base = await createDesign({ name: '恢复旧版本' });
  const docA = structuredClone(base.document);
  docA.metadata.title = 'A';
  docA.pages[0].nodes = [{ id: 'nA', type: 'rect', x: 1, y: 2, width: 10, height: 10, fill: { kind: 'solid', color: '#ff0000' } }];
  const docB = structuredClone(docA);
  docB.metadata.title = 'B';
  docB.pages[0].nodes.push({ id: 'nB', type: 'ellipse', x: 5, y: 5, width: 8, height: 8, fill: { kind: 'solid', color: '#00ff00' } });
  assert.equal((await api(server.base, 'PATCH', `/designs/${base.id}`, { document: docA, saveVersion: true, message: 'A' })).status, 200);
  assert.equal((await api(server.base, 'PATCH', `/designs/${base.id}`, { document: docB, saveVersion: true, message: 'B' })).status, 200);

  const versions = (await api(server.base, 'GET', `/designs/${base.id}/versions`)).body.data;
  const versionA = versions.find((v: any) => v.versionNo === 2);
  const oldDetail = await api(server.base, 'GET', `/designs/${base.id}/versions/${versionA.id}`);
  assert.equal(oldDetail.body.data.document.metadata.title, 'A');

  const restore = await api(server.base, 'POST', `/designs/${base.id}/versions/${versionA.id}/restore`, {});
  assert.equal(restore.status, 200, `restore 应成功，实际 ${restore.status}: ${JSON.stringify(restore.body)}`);
  assert.equal(restore.body.data.versionNo, 4, '恢复应生成新版本 v4');
  assert.match(restore.body.data.message, /恢复到 v2/);

  const design = await api(server.base, 'GET', `/designs/${base.id}`);
  assert.equal(design.body.data.versionNo, 4);
  assert.equal(design.body.data.document.metadata.title, 'A', '恢复后 document 应回到 v2 的内容');
  assert.equal(design.body.data.document.pages[0].nodes.length, 1);
  assert.deepStrictEqual(design.body.data.document, docA, '恢复后的 document 应与被恢复版本的文档逐字段一致');

  const versionsAfter = await api(server.base, 'GET', `/designs/${base.id}/versions`);
  assert.equal(versionsAfter.body.data.length, 4);
  assert.equal(versionsAfter.body.data[0].versionNo, 4);
});

test(
  'POST /api/designs/:id/autosave 更新文档、不新增版本，版本冲突返回 409',

  async () => {
    const design = await createDesign({ name: '自动保存' });
    const before = (await api(server.base, 'GET', `/designs/${design.id}`)).body.data;
    const versionsBefore = (await api(server.base, 'GET', `/designs/${design.id}/versions`)).body.data;

    const doc = JSON.parse(JSON.stringify(design.document));
    doc.pages[0].nodes = [{ id: 'auto_1', type: 'rect', x: 8, y: 8, width: 40, height: 30, fill: { kind: 'solid', color: '#3b82f6' } }];

    const res = await api(server.base, 'POST', `/designs/${design.id}/autosave`, {
      document: doc,
      base_version_id: String(before.versionNo),
      client_seq: 1,
    });
    assert.equal(res.status, 200, '自动保存应返回 200');

    const after = (await api(server.base, 'GET', `/designs/${design.id}`)).body.data;
    assert.equal(after.versionNo, before.versionNo, '自动保存不应推进版本号');
    assert.equal(after.draftRevision, before.draftRevision + 1);
    assert.equal(res.body.data.draftRevision, after.draftRevision);
    assert.equal(after.nodeCount, 1, '自动保存应写入文档内容');

    const staleWrite = { document: design.document, baseVersionNo: before.versionNo, baseDraftRevision: before.draftRevision };
    assert.equal((await api(server.base, 'POST', `/designs/${design.id}/autosave`, staleWrite)).status, 409);
    assert.equal((await api(server.base, 'PATCH', `/designs/${design.id}`, { ...staleWrite, saveVersion: true })).status, 409);
    const latest = (await api(server.base, 'GET', `/designs/${design.id}`)).body.data;
    assert.equal(latest.document.pages[0].nodes[0].id, 'auto_1');

    const versionsAfter = (await api(server.base, 'GET', `/designs/${design.id}/versions`)).body.data;
    assert.equal(versionsAfter.length, versionsBefore.length, '自动保存不应产生新的版本记录');
    assert.deepEqual(
      versionsAfter.map((v: any) => v.versionNo),
      versionsBefore.map((v: any) => v.versionNo),
      '版本号序列不应被自动保存改动',
    );

    // 客户端基于过期版本号自动保存 → 409，让它重新加载
    const conflict = await api(server.base, 'POST', `/designs/${design.id}/autosave`, {
      document: doc,
      base_version_id: String(before.versionNo + 99),
    });
    assert.equal(conflict.status, 409, '过期 base_version_id 应冲突');

    const next = await api(server.base, 'POST', `/designs/${design.id}/autosave`, {
      ...staleWrite, baseDraftRevision: after.draftRevision,
    });
    assert.equal(next.status, 200, '取得最新修订号后可继续自动保存');
    assert.equal(next.body.data.draftRevision, after.draftRevision + 1);
    const snapshot = await api(server.base, 'PATCH', `/designs/${design.id}`, {
      ...staleWrite, baseDraftRevision: next.body.data.draftRevision, saveVersion: true,
    });
    assert.equal(snapshot.status, 200);
    assert.equal(snapshot.body.data.versionNo, before.versionNo + 1);
  },
);

test('缩略图字段：PATCH 写入后详情与列表都能读到（当前没有独立 /thumbnail 接口）', async () => {
  const design = await createDesign({ name: '缩略图' });
  const thumbnail =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  const patched = await api(server.base, 'PATCH', `/designs/${design.id}`, { thumbnail });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.data.thumbnail, thumbnail);

  const detail = await api(server.base, 'GET', `/designs/${design.id}`);
  assert.equal(detail.body.data.thumbnail, thumbnail);

  const list = await api(server.base, 'GET', '/designs');
  const listed = list.body.data.find((item: any) => item.id === design.id);
  assert.ok(listed, '列表里应能找到刚创建的设计');
  assert.equal(listed.thumbnail, thumbnail, '列表接口的 thumbnail 字段应存在且一致');

  // 按实际实现：缩略图是 designs.thumbnail 字段，没有单独的 GET /designs/:id/thumbnail 接口
  const standalone = await api(server.base, 'GET', `/designs/${design.id}/thumbnail`);
  assert.equal(standalone.status, 404, '当前实现没有独立的缩略图接口');

  const cleared = await api(server.base, 'PATCH', `/designs/${design.id}`, { thumbnail: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.data.thumbnail, null, 'thumbnail=null 应清空缩略图');
});

test('不存在的 design id 一律 404 NOT_FOUND', async () => {
  const detail = await api(server.base, 'GET', '/designs/d_not_exists');
  assert.equal(detail.status, 404);
  assert.equal(detail.body.error.code, 'NOT_FOUND');

  const patch = await api(server.base, 'PATCH', '/designs/d_not_exists', { name: 'x' });
  assert.equal(patch.status, 404);
  assert.equal(patch.body.error.code, 'NOT_FOUND');

  const versions = await api(server.base, 'GET', '/designs/d_not_exists/versions');
  assert.equal(versions.status, 404);
  assert.equal(versions.body.error.code, 'NOT_FOUND');
});

test(
  'PATCH saveVersion=true 但不带 document 也递增版本号',

  async () => {
    const design = await createDesign({ name: '只有 saveVersion 的保存' });
    await api(server.base, 'PATCH', `/designs/${design.id}`, { saveVersion: true });
    await api(server.base, 'PATCH', `/designs/${design.id}`, { saveVersion: true });
    const versions = (await api(server.base, 'GET', `/designs/${design.id}/versions`)).body.data;
    const numbers = versions.map((v: any) => v.versionNo);
    assert.equal(new Set(numbers).size, numbers.length, `版本号不应重复，实际 ${JSON.stringify(numbers)}`);
    const d = await api(server.base, 'GET', `/designs/${design.id}`);
    assert.equal(d.body.data.versionNo, 3);
  },
);
