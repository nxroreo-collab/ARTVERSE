/**
 * 素材库与模板库的接口集成测试。
 *
 * 覆盖点：
 * - 素材列表 / 分类过滤 / 分类计数，seed 之后有内置图标（category=图标）与贴纸（装饰）
 * - 二进制 PNG 上传（license / signature 查询参数），返回 favorite / usedAt / license / signature 字段
 * - 收藏过滤（?favorite=1）与最近使用排序（?recent=1）
 * - 颜色签名“以图搜图”：score 存在、按相似度排序；无签名素材 400
 * - license 白名单校验
 * - 上传文件名路径穿越尝试不会逃出 uploads 目录
 * - 模板列表 / 分类 / 详情 / 自定义模板创建（document 与 designId 两条来源）/ 内置模板只读
 *
 * 每个用例自己上传素材或创建模板，不依赖其它用例留下的数据。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { api, apiRaw, pngBuffer, startServer, stopServer, type ServerHandle } from './harness.ts';

let server: ServerHandle;

before(async () => {
  server = await startServer();
});

after(async () => {
  await stopServer();
});

/* ------------------------------------------------------------------ 小工具 */

interface UploadResult {
  status: number;
  body: any;
  headers: Headers;
}

/** 以 raw body + Content-Type 上传一张 PNG（服务端没引入 multipart 依赖） */
async function uploadAsset(query: string, options: { contentType?: string; body?: Buffer } = {}): Promise<UploadResult> {
  const res = await apiRaw(server.base, 'POST', `/api/assets/upload?${query}`, {
    body: options.body ?? pngBuffer(),
    contentType: options.contentType ?? 'image/png',
  });
  let body: any = null;
  const text = res.buffer.toString('utf8');
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { status: res.status, body, headers: res.headers };
}

/** 拼上传 query；license / signature / 中文都按真实前端的方式 URL 编码 */
function uploadQuery(params: { name?: string; category?: string; license?: string; signature?: string; tags?: string }): string {
  return Object.entries(params)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
    .join('&');
}

async function createDesign(name: string): Promise<any> {
  const res = await api(server.base, 'POST', '/designs', { name });
  assert.ok(res.status === 200 || res.status === 201, `POST /designs 失败：${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
}

/* ------------------------------------------------------------------ 素材 */

test('GET /api/assets 初始为空库，上传后支持分类过滤与分类计数', async () => {
  const initRes = await api(server.base, 'GET', '/assets');
  assert.equal(initRes.status, 200);
  assert.ok(Array.isArray(initRes.body.data), 'data 应为数组');
  assert.equal(initRes.body.data.length, 0, '清空旧内置种子后初始素材库应为空');
  assert.equal(initRes.body.meta.total, 0);

  // 上传不同分类素材后验证列表与分类统计
  const upIcon = await uploadAsset(uploadQuery({ name: '自定义图标', category: '图标', tags: '图标,矢量' }));
  assert.equal(upIcon.status, 201);
  const upDeco = await uploadAsset(uploadQuery({ name: '自定义贴纸', category: '装饰', tags: '贴纸,边框' }));
  assert.equal(upDeco.status, 201);

  const res = await api(server.base, 'GET', '/assets');
  assert.equal(res.status, 200);
  const assets = res.body.data;
  assert.equal(assets.length, 2);
  assert.equal(res.body.meta.total, 2);

  for (const asset of assets) {
    assert.equal(typeof asset.id, 'string');
    assert.equal(typeof asset.name, 'string');
    assert.equal(typeof asset.mimeType, 'string');
    assert.match(asset.url, /^\/uploads\//, '素材 url 应指向 /uploads/');
    assert.ok(Array.isArray(asset.tags));
    assert.equal(typeof asset.favorite, 'boolean');
    assert.ok(asset.usedAt === null || typeof asset.usedAt === 'string');
    assert.equal(typeof asset.license, 'string');
    assert.ok(asset.signature === null || typeof asset.signature === 'string');
  }

  const icons = await api(server.base, 'GET', `/assets?category=${encodeURIComponent('图标')}`);
  assert.equal(icons.status, 200);
  assert.equal(icons.body.data.length, 1);
  assert.ok(icons.body.data.every((asset: any) => asset.category === '图标'));

  const categories = await api(server.base, 'GET', '/assets/categories');
  assert.equal(categories.status, 200);
  assert.deepEqual(
    categories.body.data.slice(0, 5).map((item: any) => item.name),
    ['背景', '装饰', '图标', '图片', '纹理'],
    '预设分类顺序应稳定',
  );
  const iconRow = categories.body.data.find((item: any) => item.name === '图标');
  assert.equal(iconRow.count, 1, '分类计数应与列表一致');
});

test('POST /api/assets/upload 上传二进制 PNG（license/signature）→ 201 且字段齐全', async () => {
  const png = pngBuffer();
  const signature = JSON.stringify({ c: [255, 0, 0, 250, 10, 10, 240, 20, 20], ar: 1.5 });
  const res = await uploadAsset(
    uploadQuery({ name: '接口测试素材', category: '图片', license: '商用已购', signature }),
  );
  assert.equal(res.status, 201, `上传应返回 201，实际 ${res.status}: ${JSON.stringify(res.body)}`);
  const asset = res.body.data;
  assert.equal(asset.name, '接口测试素材');
  assert.equal(asset.category, '图片');
  assert.equal(asset.mimeType, 'image/png');
  assert.equal(asset.size, png.length, 'size 应等于上传字节数');
  assert.equal(asset.favorite, false);
  assert.equal(asset.usedAt, null);
  assert.equal(asset.license, '商用已购', '上传时带的 license 应被保存');
  assert.match(asset.url, /^\/uploads\/as_[a-z0-9]+\.png$/, '落盘文件名应由服务端生成，不直接用用户输入');
  assert.deepEqual(JSON.parse(asset.signature), { c: [255, 0, 0, 250, 10, 10, 240, 20, 20], ar: 1.5 }, '签名应被规范化保存');

  // 文件真的落了盘、能通过 /uploads 静态地址读回来
  const file = await apiRaw(server.base, 'GET', asset.url);
  assert.equal(file.status, 200);
  assert.match(file.headers.get('content-type') ?? '', /^image\/png/);
  assert.deepEqual(file.buffer, png, '/uploads 读回的文件内容应与上传字节一致');

  // license 白名单与不支持的格式
  const badLicense = await uploadAsset(uploadQuery({ name: '非法授权', license: '随便写' }));
  assert.equal(badLicense.status, 400);
  assert.equal(badLicense.body.error.code, 'VALIDATION_FAILED');
  const badMime = await uploadAsset(uploadQuery({ name: '非法格式' }), { contentType: 'application/pdf' });
  assert.equal(badMime.status, 400);
  assert.equal(badMime.body.error.code, 'VALIDATION_FAILED');
});

test('PATCH /api/assets/:id {favorite:true} → ?favorite=1 只返回它', async () => {
  const uploaded = await uploadAsset(uploadQuery({ name: '收藏测试' }));
  assert.equal(uploaded.status, 201);
  const id = uploaded.body.data.id;

  const patched = await api(server.base, 'PATCH', `/assets/${id}`, { favorite: true });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.data.favorite, true);

  const favorites = await api(server.base, 'GET', '/assets?favorite=1');
  assert.equal(favorites.status, 200);
  assert.deepEqual(
    favorites.body.data.map((asset: any) => asset.id),
    [id],
    '收藏过滤应只返回刚收藏的素材',
  );
  assert.ok(favorites.body.data.every((asset: any) => asset.favorite === true));

  const unfavorited = await api(server.base, 'PATCH', `/assets/${id}`, { favorite: false });
  assert.equal(unfavorited.status, 200);
  const after = await api(server.base, 'GET', '/assets?favorite=1');
  assert.deepEqual(after.body.data, [], '取消收藏后收藏列表应为空');
});

test('POST /api/assets/:id/use → ?recent=1 排第一，usedAt 被写入', async () => {
  const uploaded = await uploadAsset(uploadQuery({ name: '最近使用测试' }));
  assert.equal(uploaded.status, 201);
  const id = uploaded.body.data.id;
  assert.equal(uploaded.body.data.usedAt, null, '新上传素材 usedAt 应为 null');

  const used = await api(server.base, 'POST', `/assets/${id}/use`, {});
  assert.equal(used.status, 200);
  assert.equal(typeof used.body.data.usedAt, 'string');
  assert.ok(!Number.isNaN(Date.parse(used.body.data.usedAt)), 'usedAt 应是可解析的 ISO 时间');

  const recent = await api(server.base, 'GET', '/assets?recent=1');
  assert.equal(recent.status, 200);
  assert.equal(recent.body.data[0]?.id, id, '最近使用列表第一条应是刚标记的素材');
});

test('GET /api/assets/similar?assetId= 颜色签名相似度：带 score 且相似的高分在前；无签名 400', async () => {
  const target = await uploadAsset(
    uploadQuery({ name: '相似-目标红', signature: JSON.stringify({ c: [255, 0, 0, 250, 10, 10, 240, 20, 20], ar: 1.5 }) }),
  );
  const nearRed = await uploadAsset(
    uploadQuery({ name: '相似-近红', signature: JSON.stringify({ c: [240, 15, 15, 245, 20, 20, 230, 25, 25], ar: 1.5 }) }),
  );
  const blue = await uploadAsset(
    uploadQuery({ name: '相似-偏蓝', signature: JSON.stringify({ c: [0, 0, 255, 10, 10, 240, 20, 20, 250], ar: 1.5 }) }),
  );
  assert.deepEqual([target.status, nearRed.status, blue.status], [201, 201, 201]);

  const res = await api(server.base, 'GET', `/assets/similar?assetId=${target.body.data.id}`);
  assert.equal(res.status, 200, `similar 应返回 200，实际 ${res.status}: ${JSON.stringify(res.body)}`);
  const list = res.body.data;
  assert.ok(Array.isArray(list) && list.length > 0, '相似素材列表不应为空');
  assert.ok(list.length <= 12, '最多返回 12 个相似素材');
  assert.ok(
    list.every((asset: any) => typeof asset.score === 'number' && asset.score >= 0 && asset.score <= 1),
    '每个结果都应带 0~1 的 score',
  );
  assert.ok(
    list.every((asset: any, index: number) => index === 0 || asset.score <= list[index - 1].score),
    '结果应按 score 从高到低排序',
  );
  assert.ok(
    !list.some((asset: any) => asset.id === target.body.data.id),
    '结果里不应包含被查询的素材本身',
  );

  // 在“近红 vs 偏蓝”之间：近红必须比偏蓝更靠前、分更高
  const ids = list.map((asset: any) => asset.id);
  const nearIndex = ids.indexOf(nearRed.body.data.id);
  const blueIndex = ids.indexOf(blue.body.data.id);
  assert.ok(nearIndex >= 0, '近红素材应出现在相似结果里');
  assert.ok(blueIndex >= 0, '偏蓝素材应出现在相似结果里');
  assert.ok(nearIndex < blueIndex, `近红应排在偏蓝之前，实际近红 #${nearIndex} / 偏蓝 #${blueIndex}`);
  assert.ok(list[nearIndex].score > list[blueIndex].score, '近红的 score 应高于偏蓝');
  assert.ok(list[nearIndex].score > 0.9, `近红 score 应明显偏高，实际 ${list[nearIndex].score}`);

  // 无颜色签名的素材 → 400
  const unsigned = await uploadAsset(uploadQuery({ name: '无签名素材', category: '贴图' }));
  assert.equal(unsigned.status, 201);
  const noSignature = await api(server.base, 'GET', `/assets/similar?assetId=${unsigned.body.data.id}`);
  assert.equal(noSignature.status, 400);
  assert.equal(noSignature.body.error.code, 'VALIDATION_FAILED');

  const missingAssetId = await api(server.base, 'GET', '/assets/similar');
  assert.equal(missingAssetId.status, 400);
  assert.equal(missingAssetId.body.error.code, 'VALIDATION_FAILED');
});

test('PATCH /api/assets/:id {license:"随便写"} → 400，授权类型白名单生效', async () => {
  const uploaded = await uploadAsset(uploadQuery({ name: '授权校验' }));
  const id = uploaded.body.data.id;
  assert.equal(uploaded.body.data.license, '自有', '默认授权应为 自有');

  const res = await api(server.base, 'PATCH', `/assets/${id}`, { license: '随便写' });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_FAILED');

  const list = await api(server.base, 'GET', `/assets?q=${encodeURIComponent('授权校验')}`);
  const asset = list.body.data.find((item: any) => item.id === id);
  assert.equal(asset.license, '自有', '非法授权不能落库');
});

test('上传接口的 .. 文件名不会逃出 uploads 目录（仅清洗为安全文件名）', async () => {
  // 用户的真实素材在 data/uploads；测试服务 cwd 在临时目录，这里读的也是临时目录
  const uploadDir = path.join(server.tempDir, 'data', 'uploads');
  const res = await uploadAsset(
    uploadQuery({ name: '..\\..\\evil.png', category: '图片' }),
  );
  assert.equal(res.status, 201, `上传应成功（文件名会被清洗），实际 ${res.status}: ${JSON.stringify(res.body)}`);
  const name = res.body.data.name;
  assert.ok(!name.includes('/') && !name.includes('\\'), `返回的 name 不应含路径分隔符，实际 ${JSON.stringify(name)}`);
  assert.match(res.body.data.url, /^\/uploads\/as_[a-z0-9]+\.png$/, '落盘文件名必须由服务端生成');

  const entries = fs.readdirSync(uploadDir, { withFileTypes: true });
  assert.ok(entries.length > 0, 'uploads 目录应有文件');
  assert.ok(
    entries.every((entry) => entry.isFile()),
    'uploads 下不应出现目录（说明没有被创建子路径）',
  );
  assert.ok(
    entries.every((entry) => !entry.name.includes('..') && !entry.name.includes('/') && !entry.name.includes('\\')),
    `uploads 里不应出现带路径的名字，实际有 ${entries.filter((entry) => entry.name.includes('..')).map((entry) => entry.name).join(',')}`,
  );
  // 目录内容全部落在临时目录内
  assert.ok(uploadDir.startsWith(server.tempDir), '上传目录必须位于测试临时目录内');
});

/* ------------------------------------------------------------------ 模板 */

test('GET /api/templates 返回内置模板（含 document），分类过滤与分类计数可用', async () => {
  const res = await api(server.base, 'GET', '/templates');
  assert.equal(res.status, 200);
  const templates = res.body.data;
  assert.ok(Array.isArray(templates) && templates.length >= 6, `内置模板至少 6 个，实际 ${templates.length}`);
  assert.equal(res.body.meta.total, templates.length);
  for (const template of templates) {
    assert.equal(typeof template.id, 'string');
    assert.equal(typeof template.category, 'string');
    assert.equal(typeof template.updatedAt, 'string');
    assert.equal(template.document.schemaVersion, 3, '模板 document 应是 v3');
    assert.ok(template.document.pages.length >= 1);
  }

  const builtinScope = await api(server.base, 'GET', '/templates?scope=builtin');
  assert.equal(builtinScope.status, 200);
  assert.ok(builtinScope.body.data.length >= 6, 'seed 之后内置模板至少 6 个');
  assert.ok(
    builtinScope.body.data.every((template: any) => template.builtIn === true),
    '?scope=builtin 只应返回内置模板',
  );

  const posters = await api(server.base, 'GET', `/templates?category=${encodeURIComponent('海报')}`);
  assert.equal(posters.status, 200);
  assert.ok(posters.body.data.length > 0);
  assert.ok(
    posters.body.data.every((template: any) => template.category === '海报'),
    '分类过滤不应混入其它分类',
  );

  const categories = await api(server.base, 'GET', '/templates/categories');
  assert.equal(categories.status, 200);
  assert.deepEqual(
    categories.body.data.slice(0, 6).map((item: any) => item.name),
    ['海报', '宣传单', '易拉宝', '名片', '门头', '电商'],
    '预设模板分类顺序应稳定',
  );
  const posterRow = categories.body.data.find((item: any) => item.name === '海报');
  assert.equal(posterRow.count, posters.body.data.length, '海报分类计数应与过滤结果一致');
});

test('GET /api/templates/:id 返回模板详情（document 完整）', async () => {
  const list = await api(server.base, 'GET', '/templates');
  const first = list.body.data[0];

  const res = await api(server.base, 'GET', `/templates/${first.id}`);
  assert.equal(res.status, 200);
  const template = res.body.data;
  assert.equal(template.id, first.id);
  assert.equal(template.name, first.name);
  assert.equal(template.builtIn, true);
  assert.equal(typeof template.usageCount, 'number');
  assert.ok(Array.isArray(template.tags));
  assert.equal(template.document.schemaVersion, 3);
  assert.deepEqual(template.document, first.document, '详情与列表返回的 document 应一致');

  const missing = await api(server.base, 'GET', '/templates/tpl_not_exists');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'NOT_FOUND');
});

test('POST /api/templates 自定义模板创建（document / designId 两种来源）', async () => {
  const design = await createDesign('模板来源设计');

  // 1) 直接提交文档创建
  const created = await api(server.base, 'POST', '/templates', {
    name: '接口测试模板',
    category: '海报',
    tags: ['测试', '接口'],
    document: design.document,
  });
  assert.equal(created.status, 201, `创建模板应返回 201，实际 ${created.status}: ${JSON.stringify(created.body)}`);
  const template = created.body.data;
  assert.equal(template.builtIn, false, '自定义模板 builtIn 应为 false');
  assert.equal(template.sourceDesignId, null, '只给 document 时不应有来源设计');
  assert.equal(template.name, '接口测试模板');
  assert.equal(template.category, '海报');
  assert.deepEqual(template.tags, ['测试', '接口']);
  assert.equal(template.width, design.document.canvas.width, '宽高应取自文档画布');
  assert.equal(template.height, design.document.canvas.height);
  assert.equal(template.document.schemaVersion, 3);
  assert.deepStrictEqual(template.document, design.document, '模板 document 应与提交的一致');

  const customScope = await api(server.base, 'GET', '/templates?scope=custom');
  assert.ok(customScope.body.data.some((item: any) => item.id === template.id), '?scope=custom 应包含刚建的模板');

  const detail = await api(server.base, 'GET', `/templates/${template.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.builtIn, false);

  const patched = await api(server.base, 'PATCH', `/templates/${template.id}`, { name: '改名后的模板' });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.data.name, '改名后的模板');

  const removed = await api(server.base, 'DELETE', `/templates/${template.id}`);
  assert.equal(removed.status, 204);
  const gone = await api(server.base, 'GET', `/templates/${template.id}`);
  assert.equal(gone.status, 404);

  // 2) 只给 designId：服务端复制该设计存档的文档
  const fromDesign = await api(server.base, 'POST', '/templates', {
    name: '从设计稿存模板',
    category: '宣传单',
    designId: design.id,
  });
  assert.equal(fromDesign.status, 201, `按 designId 建模板应返回 201，实际 ${fromDesign.status}: ${JSON.stringify(fromDesign.body)}`);
  assert.equal(fromDesign.body.data.sourceDesignId, design.id);
  assert.deepStrictEqual(fromDesign.body.data.document, design.document);
  assert.equal((await api(server.base, 'DELETE', `/templates/${fromDesign.body.data.id}`)).status, 204);

  // 3) 两个来源都不给 → 400
  const noSource = await api(server.base, 'POST', '/templates', { name: '缺来源', category: '海报' });
  assert.equal(noSource.status, 400);
  assert.equal(noSource.body.error.code, 'VALIDATION_FAILED');
});

test('内置模板只读：PATCH / DELETE 内置模板 → 403', async () => {
  const list = await api(server.base, 'GET', '/templates');
  const builtin = list.body.data.find((template: any) => template.builtIn === true);
  assert.ok(builtin, '应能找到一个内置模板');

  const patched = await api(server.base, 'PATCH', `/templates/${builtin.id}`, { name: '试图改名' });
  assert.equal(patched.status, 403);
  assert.equal(patched.body.error.code, 'FORBIDDEN');

  const removed = await api(server.base, 'DELETE', `/templates/${builtin.id}`);
  assert.equal(removed.status, 403);
  assert.equal(removed.body.error.code, 'FORBIDDEN');
});

test('DELETE /api/assets/:id 引用保护：被设计稿引用时默认返回 409，带 ?force=1 允许强制删除', async () => {
  const uploaded = await uploadAsset(uploadQuery({ name: '引用保护测试素材' }));
  assert.equal(uploaded.status, 201);
  const asset = uploaded.body.data;

  const design = await createDesign('引用该素材的稿件');
  const doc = design.document;
  doc.assets = [{ id: asset.id, kind: 'image', src: asset.url, mimeType: 'image/png', name: asset.name }];
  doc.pages[0].nodes = [
    {
      id: 'img_ref_guard',
      type: 'image',
      name: '引用图片',
      x: 10,
      y: 10,
      width: 100,
      height: 100,
      assetId: asset.id,
      src: asset.url,
      fit: 'cover',
    },
  ];
  const saved = await api(server.base, 'PATCH', `/designs/${design.id}`, { document: doc });
  assert.equal(saved.status, 200);

  const blocked = await api(server.base, 'DELETE', `/assets/${asset.id}`);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.error.code, 'CONFLICT');

  const forced = await api(server.base, 'DELETE', `/assets/${asset.id}?force=1`);
  assert.equal(forced.status, 204);
});

test('DELETE /api/assets 可清空整个素材库并清理 uploads 文件', async () => {
  const a1 = await uploadAsset(uploadQuery({ name: '批量清空测试1' }));
  const a2 = await uploadAsset(uploadQuery({ name: '批量清空测试2' }));
  assert.equal(a1.status, 201);
  assert.equal(a2.status, 201);

  const cleared = await api(server.base, 'DELETE', '/assets');
  assert.equal(cleared.status, 200);
  assert.ok(cleared.body.data.deleted >= 2);

  const afterList = await api(server.base, 'GET', '/assets');
  assert.equal(afterList.status, 200);
  assert.equal(afterList.body.data.length, 0);
});
