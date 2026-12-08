/**
 * v1.0–v2.0 后端新生态模块集成测试：
 * - 品牌中心 CRUD（/api/brands，含内置默认品牌初始化与删除保护）
 * - AI 副驾网关（/api/ai/config + /api/ai/generate 离线编译并校验 Schema）
 * - 像素绘图层二进制落盘存储（/api/raster/:id + 防路径穿越）
 * - 开放平台 API Key 管理与 /api/v1 鉴权闭环（无 Key 401 → 有效 200 → 吊销后 401）
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { validateDocument } from '../../src/shared/design-schema.ts';
import { buildExternalLlmRequest, validateExternalEndpointUrl } from '../../server/lib/ai-request.ts';
import { readZip } from '../../server/lib/zip.ts';
import { api, apiRaw, pngBuffer, startServer, stopServer, type ServerHandle } from './harness.ts';

let server: ServerHandle;

before(async () => {
  server = await startServer();
});

after(async () => {
  await stopServer();
});

test('品牌中心 /api/brands：默认 seed 2 套品牌、支持新建/编辑/删除及内置保护', async () => {
  const list = await api(server.base, 'GET', '/brands');
  assert.equal(list.status, 200);
  assert.ok(list.body.data.length >= 2);

  const created = await api(server.base, 'POST', '/brands', {
    name: '测试茶饮品牌',
    description: '青春明亮风',
    colors: [{ name: '主色', hex: '#10b981', role: 'primary' }],
    fonts: ['sans-serif'],
    safeMargin: 16,
  });
  assert.equal(created.status, 201);
  const id = created.body.data.id;

  const updated = await api(server.base, 'PATCH', `/brands/${id}`, { name: '测试茶饮 2.0', safeMargin: 20 });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.name, '测试茶饮 2.0');
  assert.equal(updated.body.data.safeMargin, 20);

  const delBuiltin = await api(server.base, 'DELETE', '/brands/brand_artverse_default');
  assert.equal(delBuiltin.status, 400);

  const delCustom = await api(server.base, 'DELETE', `/brands/${id}`);
  assert.equal(delCustom.status, 200);
});

test('AI 副驾网关 /api/ai：读写配置并生成合法可编辑 DesignDocument', async () => {
  const cfg = await api(server.base, 'PUT', '/ai/config', {
    provider: 'offline',
    model: 'local-compiler',
    apiKey: 'secret-test-key',
  });
  assert.equal(cfg.status, 200);
  assert.equal(cfg.body.data.hasApiKey, true);
  assert.equal(cfg.body.data.apiKey, undefined); // 密钥绝不回传明文

  const gen = await api(server.base, 'POST', '/ai/generate', {
    prompt: '1080x1440 电商双十一「年度狂欢大促」海报',
  });
  assert.equal(gen.status, 200);
  const check = validateDocument(gen.body.data.document);
  assert.equal(check.ok, true);
  assert.ok(gen.body.data.document.pages[0].nodes.length >= 5);
});

test('像素图层存储 /api/raster/:id：上传 PNG 落盘、回读与路径穿越拦截', async () => {
  const b64 = `data:image/png;base64,${pngBuffer().toString('base64')}`;
  const put = await api(server.base, 'PUT', '/raster/tile_unit_01', { dataUrl: b64 });
  assert.equal(put.status, 200);
  assert.ok(put.body.data.src.includes('/api/raster/tile_unit_01'));

  const get = await apiRaw(server.base, 'GET', '/api/raster/tile_unit_01');
  assert.equal(get.status, 200);
  assert.equal(get.headers.get('content-type'), 'image/png');
  assert.ok(get.buffer.length > 20);

  const badId = await api(server.base, 'PUT', '/raster/..%2Fevil', { dataUrl: b64 });
  assert.equal(badId.status, 400);
});

test('开放平台 /api/openapi & /api/v1：密钥鉴权与吊销闭环', async () => {
  const unauth = await api(server.base, 'GET', '/v1/status');
  assert.equal(unauth.status, 401);

  const created = await api(server.base, 'POST', '/openapi/keys', { name: 'ERP 测试脚本' });
  assert.equal(created.status, 201);
  const { id, secret } = created.body.data;
  assert.ok(secret && secret.startsWith('avk_'));

  const res = await fetch(`${server.base}/api/v1/status`, { headers: { 'X-API-Key': secret } });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { data: { ok: boolean; apiVersion: string } };
  assert.equal(body.data.ok, true);
  assert.equal(body.data.apiVersion, 'v1');

  const revoked = await api(server.base, 'POST', `/openapi/keys/${id}/revoke`);
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.data.active, false);

  const afterRevoke = await fetch(`${server.base}/api/v1/status`, { headers: { 'X-API-Key': secret } });
  assert.equal(afterRevoke.status, 401);
});

test('路线 A：Gemini 网关请求构造、/api/ai/test 连通测试与 /api/ai/edit 多轮改稿', async () => {
  const built = buildExternalLlmRequest(
    { provider: 'gemini', endpoint: '', model: 'gemini-2.5-flash', api_key: 'test-gemini-key' },
    'system',
    'user prompt',
  );
  assert.ok(built.req);
  assert.equal(built.req.format, 'gemini');
  assert.ok(built.req.url.includes('generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'));
  assert.equal(built.req.headers['x-goog-api-key'], 'test-gemini-key');

  const noKey = buildExternalLlmRequest(
    { provider: 'gemini', endpoint: '', model: '', api_key: '' },
    'system',
    'user',
  );
  assert.equal(noKey.req, null);
  assert.ok(noKey.reason?.includes('Gemini'));

  const ping = await api(server.base, 'POST', '/ai/test', { provider: 'offline' });
  assert.equal(ping.status, 200);
  assert.equal(ping.body.data.ok, true);

  await api(server.base, 'PUT', '/ai/config', { provider: 'offline', endpoint: '', model: '' });
  const gen = await api(server.base, 'POST', '/ai/generate', { prompt: '1080x1440 春季活动海报' });
  assert.equal(gen.status, 200);

  const edited = await api(server.base, 'POST', '/ai/edit', {
    document: gen.body.data.document,
    pageIndex: 0,
    selectedIds: [],
    instruction: '大促红橙 + 阴影',
  });
  assert.equal(edited.status, 200);
  assert.equal(validateDocument(edited.body.data.document).ok, true);
  assert.ok(edited.body.data.summary.length > 0);
});

test('路线 A：OpenAPI /api/v1 Scope 权限隔离与写入自动化流水线', async () => {
  const readKey = (await api(server.base, 'POST', '/openapi/keys', { name: '只读密钥', scopes: ['read'] })).body.data.secret as string;
  const writeKey = (await api(server.base, 'POST', '/openapi/keys', { name: '全权密钥', scopes: ['read', 'write'] })).body.data.secret as string;

  const tplRes = await fetch(`${server.base}/api/v1/templates`, { headers: { 'X-API-Key': readKey } });
  assert.equal(tplRes.status, 200);
  const tplList = ((await tplRes.json()) as { data: { id: string }[] }).data;
  assert.ok(tplList.length > 0);
  const templateId = tplList[0].id;

  // 只读密钥调写接口必须 403
  const forbidden = await fetch(`${server.base}/api/v1/designs/from-template`, {
    method: 'POST',
    headers: { 'X-API-Key': readKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ templateId, name: '应被拒绝' }),
  });
  assert.equal(forbidden.status, 403);

  // 具备 write 权限的密钥可从模板派生与批量合并
  const createdRes = await fetch(`${server.base}/api/v1/designs/from-template`, {
    method: 'POST',
    headers: { 'X-API-Key': writeKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ templateId, name: 'API 自动生成稿' }),
  });
  assert.equal(createdRes.status, 201);
  const created = ((await createdRes.json()) as { data: { id: string; pageCount: number } }).data;
  assert.equal(created.pageCount, 1);

  const detailRes = await fetch(`${server.base}/api/v1/designs/${created.id}`, { headers: { 'X-API-Key': readKey } });
  assert.equal(detailRes.status, 200);

  const batchRes = await fetch(`${server.base}/api/v1/batch/merge`, {
    method: 'POST',
    headers: { 'X-API-Key': writeKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      templateId,
      name: 'API 批量 3 门店',
      rows: [
        { 门店: '城东店', 优惠: '8折' },
        { 门店: '科技园店', 优惠: '75折' },
        { 门店: '万象城店', 优惠: '立减50' },
      ],
    }),
  });
  assert.equal(batchRes.status, 201);
  const batch = ((await batchRes.json()) as { data: { pageCount: number } }).data;
  assert.equal(batch.pageCount, 3);
});

test('路线 A：备份包 /api/backup 完整包含 data/raster/ 像素图层', async () => {
  const b64 = `data:image/png;base64,${pngBuffer().toString('base64')}`;
  const put = await api(server.base, 'PUT', '/raster/backup_check_01', { dataUrl: b64 });
  assert.equal(put.status, 200);

  const bak = await apiRaw(server.base, 'GET', '/api/backup');
  assert.equal(bak.status, 200);
  const entries = readZip(bak.buffer);
  assert.ok(entries.some((e) => e.name === 'artverse.db'), '备份包应含 artverse.db');
  assert.ok(entries.some((e) => e.name === 'raster/backup_check_01.png'), '备份包应含 raster 像素图层');
});

test('CAD 桥接 /api/cad：能力探测、非法 DWG 头 400 拦截与缺失转换器友好响应', async () => {
  const caps = await api(server.base, 'GET', '/cad/capabilities');
  assert.equal(caps.status, 200);
  assert.equal(caps.body.data.dxfNative, true);
  assert.equal(typeof caps.body.data.dwgConverterAvailable, 'boolean');

  const badRes = await fetch(`${server.base}/api/cad/convert-dwg`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: Buffer.from('NOT_A_DWG_FILE_CONTENT_123456'),
  });
  assert.equal(badRes.status, 400);

  if (!caps.body.data.dwgConverterAvailable) {
    const fakeDwg = Buffer.concat([Buffer.from('AC1032'), Buffer.alloc(32)]);
    const missingRes = await fetch(`${server.base}/api/cad/convert-dwg`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: fakeDwg,
    });
    assert.equal(missingRes.status, 501);
  }
});

test('参考图多模态复刻 /api/ai/replicate：离线复刻生成合法文档并落库对照参考底图', async () => {
  await api(server.base, 'PUT', '/ai/config', { provider: 'offline', endpoint: '', model: '' });
  const b64 = `data:image/png;base64,${pngBuffer().toString('base64')}`;
  const rep = await api(server.base, 'POST', '/ai/replicate', {
    imageDataUrl: b64,
    prompt: '保留三栏结构，标题「测试复刻海报」',
    targetWidth: 1200,
    targetHeight: 800,
    unit: 'mm',
    includeOverlay: true,
  });
  assert.equal(rep.status, 200);
  assert.ok(rep.body.data.referenceAssetId, '勾选对照底图时应将参考图落库为素材');
  assert.ok(rep.body.data.referenceUrl?.startsWith('/uploads/'));

  const doc = rep.body.data.document;
  assert.equal(doc.canvas.width, 1200);
  assert.equal(doc.canvas.height, 800);
  assert.equal(doc.canvas.unit, 'mm');
  assert.equal(validateDocument(doc).ok, true);
});

test('Phase 0 安全与数据完整性：SSRF 拦截、cm/m 单位保留、备份快照脱敏 AI 密钥', async () => {
  // 1) SSRF 校验：云模型禁止内网/回环/元数据 IP；Ollama 允许本地回环但仍禁元数据 IP
  assert.equal(validateExternalEndpointUrl('http://169.254.169.254/latest/meta-data', 'openai', false).ok, false);
  assert.equal(validateExternalEndpointUrl('http://127.0.0.1:8787/api/health', 'openai', false).ok, false);
  assert.equal(validateExternalEndpointUrl('http://127.0.0.1:11434/v1/chat/completions', 'ollama', false).ok, true);
  assert.equal(validateExternalEndpointUrl('http://169.254.169.254/', 'ollama', false).ok, false);

  const badEndpoint = await api(server.base, 'PUT', '/ai/config', {
    provider: 'openai',
    endpoint: 'http://127.0.0.1:8787/api/health',
    apiKey: 'sk-test-secret-123456',
  });
  assert.equal(badEndpoint.status, 400);

  // 2) cm / m 单位新建与列表回读不被强转为 mm
  const cmDesign = await api(server.base, 'POST', '/designs', { name: '户外大牌cm', width: 300, height: 120, unit: 'cm' });
  assert.equal(cmDesign.status, 200);
  assert.equal(cmDesign.body.data.unit, 'cm');
  const mDesign = await api(server.base, 'POST', '/designs', { name: '巨幅看板m', width: 6, height: 3, unit: 'm' });
  assert.equal(mDesign.status, 200);
  assert.equal(mDesign.body.data.unit, 'm');

  // 3) 备份快照脱敏：运行中配置保留 API Key，但导出的备份库中不含明文密钥
  const secretMarker = 'sk-artverse-secret-should-not-leak-in-backup';
  const savedCfg = await api(server.base, 'PUT', '/ai/config', {
    provider: 'openai',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-4o-mini',
    apiKey: secretMarker,
  });
  assert.equal(savedCfg.status, 200);
  assert.equal(savedCfg.body.data.hasApiKey, true);

  const bak = await apiRaw(server.base, 'GET', '/api/backup');
  assert.equal(bak.status, 200);
  const dbEntry = readZip(bak.buffer).find((e) => e.name === 'artverse.db');
  assert.ok(dbEntry, '备份包应含 artverse.db');
  assert.equal(dbEntry.data.includes(Buffer.from(secretMarker, 'utf8')), false, '备份库中不应包含明文 AI API Key');

  // 运行中的服务配置本身不受影响
  const stillConfigured = await api(server.base, 'GET', '/ai/config');
  assert.equal(stillConfigured.body.data.hasApiKey, true);
  await api(server.base, 'PUT', '/ai/config', { provider: 'offline', endpoint: '', model: '', apiKey: '' });
});

test('Phase 1 架构与存储升级：轻量设计列表/素材分页、压缩版本往返与无重启热恢复', async () => {
  // 1) GET /api/designs 默认轻量摘要 + 分页元信息；?includeDocument=1 返回全量文档
  const summaryList = await api(server.base, 'GET', '/designs?page=1&limit=2');
  assert.equal(summaryList.status, 200);
  assert.ok(summaryList.body.data.length > 0 && summaryList.body.data.length <= 2);
  assert.equal('document' in summaryList.body.data[0], false, '默认设计列表不应携带全量 document JSON');
  assert.equal(typeof summaryList.body.meta.total, 'number');
  assert.equal(typeof summaryList.body.meta.hasMore, 'boolean');

  const fullList = await api(server.base, 'GET', '/designs?page=1&limit=1&includeDocument=1');
  assert.equal(fullList.status, 200);
  assert.ok(fullList.body.data[0]?.document?.pages, '?includeDocument=1 应返回完整文档');

  // 2) GET /api/assets 分页查询（先准备 6 条上传素材以验证分页与 hasMore）
  for (let i = 0; i < 6; i += 1) {
    const up = await apiRaw(server.base, 'POST', `/api/assets/upload?name=page-asset-${i}`, {
      body: pngBuffer(),
      contentType: 'image/png',
    });
    assert.equal(up.status, 201);
  }
  const assetPage = await api(server.base, 'GET', '/assets?page=1&limit=5');
  assert.equal(assetPage.status, 200);
  assert.equal(assetPage.body.data.length, 5);
  assert.equal(assetPage.body.meta.page, 1);
  assert.equal(assetPage.body.meta.limit, 5);
  assert.equal(assetPage.body.meta.hasMore, true);

  // 3) 大文档版本保存触发 gzip 压缩落库，详情与恢复透明解压往返无损
  const big = await api(server.base, 'POST', '/designs', { name: '压缩版本验证稿', width: 210, height: 297, unit: 'mm' });
  assert.equal(big.status, 200);
  const bigDoc = big.body.data.document;
  bigDoc.pages[0].nodes = Array.from({ length: 40 }, (_, i) => ({
    id: `n_gz_${i}`,
    type: 'rect',
    name: `色块节点_${i}_用于触发大于4KB版本透明压缩存储验证`,
    x: i * 5,
    y: i * 3,
    width: 40,
    height: 20,
    fill: { kind: 'solid', color: '#2563eb' },
  }));
  const savedBig = await api(server.base, 'PATCH', `/designs/${big.body.data.id}`, {
    document: bigDoc,
    saveVersion: true,
    message: '大文档压缩里程碑',
  });
  assert.equal(savedBig.status, 200);
  const vers = await api(server.base, 'GET', `/designs/${big.body.data.id}/versions`);
  const v2 = vers.body.data.find((v: { versionNo: number }) => v.versionNo === 2);
  assert.ok(v2, '应找到 v2 版本');
  const v2Detail = await api(server.base, 'GET', `/designs/${big.body.data.id}/versions/${v2.id}`);
  assert.equal(v2Detail.status, 200);
  assert.equal(v2Detail.body.data.document.pages[0].nodes.length, 40, '压缩存储的版本读取应透明解压完整还原');

  // 4) 备份 → 删除稿件 → 无重启热恢复 → 稿件立即重现
  const bakBefore = await apiRaw(server.base, 'GET', '/api/backup');
  assert.equal(bakBefore.status, 200);
  assert.equal((await api(server.base, 'DELETE', `/designs/${big.body.data.id}`)).status, 204);
  assert.equal((await api(server.base, 'GET', `/designs/${big.body.data.id}`)).status, 404);

  const restored = await apiRaw(server.base, 'POST', '/api/restore', {
    body: bakBefore.buffer,
    contentType: 'application/zip',
  });
  assert.equal(restored.status, 200, `热恢复失败：${restored.buffer.toString('utf8')}`);
  const restoredJson = JSON.parse(restored.buffer.toString('utf8')) as { data: { restored: boolean; needRestart: boolean } };
  assert.equal(restoredJson.data.restored, true);
  assert.equal(restoredJson.data.needRestart, false, '安全关闭并重连 SQLite 后应无需手动重启服务');

  const resurrected = await api(server.base, 'GET', `/designs/${big.body.data.id}`);
  assert.equal(resurrected.status, 200, '热恢复后无需重启服务即可立即读回已删除的稿件');
  assert.equal(resurrected.body.data.name, '压缩版本验证稿');
});
