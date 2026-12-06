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
