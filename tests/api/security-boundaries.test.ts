/**
 * 后端安全边界与回归测试（T-02）：
 * - 备份恢复路径穿越与损坏库回滚保护
 * - AI SSRF（IPv6 映射/链路本地/域名放行）与 /api/ai/test 跨源密钥隔离
 * - 口令认证：/uploads/* 鉴权、分享代理白名单、未传 currentPasscode 403、连续错密 429 限流
 * - OpenAPI Scope 双向越权（read vs write）
 * - PUT /api/system/network 非法 trustProxy 拦截
 * - POST /api/assets/upload?library=0 与 DELETE /api/assets 引用保护
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { api, apiRaw, pngBuffer, startServer, stopServer, withServer, type ServerHandle } from './harness.ts';
import { createZip } from '../../server/lib/zip.ts';
import { validateExternalEndpointUrl } from '../../server/lib/ai-request.ts';

let server: ServerHandle;

before(async () => {
  server = await startServer();
});

after(async () => {
  await stopServer();
});

function extractCookie(setCookieHeader: string | null): string {
  assert.ok(setCookieHeader, '响应应包含 Set-Cookie');
  return setCookieHeader.split(';')[0];
}

test('POST /api/restore：拦截 uploads/../../evil.txt 路径穿越与损坏 SQLite 库且不破坏现有数据', async () => {
  const created = await api(server.base, 'POST', '/designs', { name: '恢复保护测试稿' });
  assert.equal(created.status, 200);
  const designId = created.body.data.id as string;

  // 1) 路径穿越 ZIP
  const traversalZip = createZip([
    { name: 'artverse.db', data: Buffer.from('SQLite format 3\0invalid') },
    { name: 'uploads/../../evil.txt', data: Buffer.from('pwn') },
  ]);
  const resTraversal = await apiRaw(server.base, 'POST', '/api/restore', {
    body: traversalZip,
    contentType: 'application/zip',
  });
  assert.equal(resTraversal.status, 400);

  // 2) 损坏的非 SQLite artverse.db
  const corruptZip = createZip([
    { name: 'artverse.db', data: Buffer.from('NOT_A_SQLITE_DATABASE_AT_ALL') },
  ]);
  const resCorrupt = await apiRaw(server.base, 'POST', '/api/restore', {
    body: corruptZip,
    contentType: 'application/zip',
  });
  assert.equal(resCorrupt.status, 400);

  // 3) 已有设计稿数据完整不受破坏
  const check = await api(server.base, 'GET', `/designs/${designId}`);
  assert.equal(check.status, 200);
  assert.equal(check.body.data.name, '恢复保护测试稿');
});

test('AI SSRF 与密钥隔离：validateExternalEndpointUrl 拦截 IPv6 映射/链路本地并放行 fc-api.example.com；/ai/test 禁止跨 origin 复用密钥', async () => {
  assert.equal(validateExternalEndpointUrl('http://[::ffff:127.0.0.1]/v1', 'openai', false).ok, false);
  assert.equal(validateExternalEndpointUrl('http://[::ffff:169.254.169.254]/latest', 'openai', false).ok, false);
  assert.equal(validateExternalEndpointUrl('http://[fe90::1]/v1', 'openai', false).ok, false);
  assert.equal(validateExternalEndpointUrl('https://fc-api.example.com/v1', 'openai', false).ok, true);

  // 保存一个合法配置含 apiKey
  const saveCfg = await api(server.base, 'PUT', '/ai/config', {
    provider: 'openai',
    endpoint: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKey: 'sk-test-secret-key',
  });
  assert.equal(saveCfg.status, 200);

  // 更换不同 origin 的 endpoint 且不传 apiKey -> 拒绝复用已保存密钥（返回 400）
  const testRes = await api(server.base, 'POST', '/ai/test', {
    provider: 'openai',
    endpoint: 'https://evil-hook.example.com/steal',
  });
  assert.equal(testRes.status, 400);

  // 还原 AI 配置
  await api(server.base, 'PUT', '/ai/config', { provider: 'offline', endpoint: '', apiKey: '' });
});

test('口令认证边界：修改/关闭口令校验 currentPasscode、/uploads 鉴权与分享链接上传文件白名单', async () => {
  const png = pngBuffer();
  const up1 = await apiRaw(server.base, 'POST', '/api/assets/upload?name=shared-img&library=1', {
    body: png,
    contentType: 'image/png',
  });
  assert.equal(up1.status, 201);
  const ownedAsset = JSON.parse(up1.buffer.toString('utf8')).data as { id: string; url: string; filename: string };

  const up2 = await apiRaw(server.base, 'POST', '/api/assets/upload?name=private-img&library=1', {
    body: png,
    contentType: 'image/png',
  });
  assert.equal(up2.status, 201);
  const unrefAsset = JSON.parse(up2.buffer.toString('utf8')).data as { id: string; url: string; filename: string };

  // 创建引用 ownedAsset 的设计稿与分享链接
  const created = await api(server.base, 'POST', '/designs', { name: '上传图鉴权测试稿' });
  assert.equal(created.status, 200);
  const design = created.body.data;
  design.document.assets.push({ id: ownedAsset.id, kind: 'image', src: ownedAsset.url, mimeType: 'image/png', name: 'shared-img' });
  design.document.pages[0].nodes = [
    {
      id: 'img_owned',
      type: 'image',
      x: 0,
      y: 0,
      width: 50,
      height: 50,
      assetId: ownedAsset.id,
      src: ownedAsset.url,
      fit: 'cover',
    },
  ];
  assert.equal((await api(server.base, 'PATCH', `/designs/${design.id}`, { document: design.document })).status, 200);
  const shareRes = await api(server.base, 'POST', '/share-links', { designId: design.id, permissions: ['view'] });
  assert.equal(shareRes.status, 200);
  const token = shareRes.body.data.token as string;

  // 开启口令
  const enable = await api(server.base, 'PUT', '/system/auth', { mode: 'passcode', passcode: 'sec-pass-2026' });
  assert.equal(enable.status, 200);
  const adminCookie = extractCookie(enable.headers.get('set-cookie'));

  try {
    // 1) 修改/关闭口令不传 currentPasscode -> 403
    const modNoCur = await fetch(`${server.base}/api/system/auth`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ mode: 'passcode', passcode: 'new-pass-2026' }),
    });
    assert.equal(modNoCur.status, 403);

    const offNoCur = await fetch(`${server.base}/api/system/auth`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ mode: 'off' }),
    });
    assert.equal(offNoCur.status, 403);

    // 2) /uploads/* 未登录 -> 401，携带 Cookie -> 200
    const unauthUpload = await fetch(`${server.base}${ownedAsset.url}`);
    assert.equal(unauthUpload.status, 401);

    const authedUpload = await fetch(`${server.base}${ownedAsset.url}`, { headers: { Cookie: adminCookie } });
    assert.equal(authedUpload.status, 200);

    // 3) 分享链接改写后的 /api/shared/:token/uploads/:filename 免登录可读，未引用文件 404/403
    const sharedDoc = await api(server.base, 'GET', `/shared/${token}`);
    assert.equal(sharedDoc.status, 200);
    const rewrittenSrc = sharedDoc.body.data.design.document.pages[0].nodes[0].src as string;
    assert.ok(rewrittenSrc.startsWith(`/api/shared/${token}/uploads/`), `实际 src=${rewrittenSrc}`);

    const sharedUploadOk = await fetch(`${server.base}${rewrittenSrc}`);
    assert.equal(sharedUploadOk.status, 200);

    const sharedUploadForbidden = await fetch(
      `${server.base}/api/shared/${token}/uploads/${encodeURIComponent(unrefAsset.filename)}`,
    );
    assert.ok(sharedUploadForbidden.status === 404 || sharedUploadForbidden.status === 403);
  } finally {
    await fetch(`${server.base}/api/system/auth`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ mode: 'off', currentPasscode: 'sec-pass-2026' }),
    });
  }
});

test('OpenAPI Scope 双向越权：read 调 write 接口 403，write 调 read 接口 403', async () => {
  const designRes = await api(server.base, 'POST', '/designs', { name: 'Scope测试稿' });
  assert.equal(designRes.status, 200);
  const designId = designRes.body.data.id as string;

  const readKeyRes = await api(server.base, 'POST', '/openapi/keys', { name: '仅读密钥', scopes: ['read'] });
  assert.ok(readKeyRes.status === 200 || readKeyRes.status === 201, `创建 readKey 失败: ${readKeyRes.status}`);
  const readKey = readKeyRes.body.data.secret as string;

  const writeKeyRes = await api(server.base, 'POST', '/openapi/keys', { name: '仅写密钥', scopes: ['write'] });
  assert.ok(writeKeyRes.status === 200 || writeKeyRes.status === 201, `创建 writeKey 失败: ${writeKeyRes.status}`);
  const writeKey = writeKeyRes.body.data.secret as string;

  const readCallsWrite = await fetch(`${server.base}/api/v1/batch/merge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': readKey },
    body: JSON.stringify({ designId, rows: [{ name: 'A' }] }),
  });
  assert.equal(readCallsWrite.status, 403);

  const writeCallsRead = await fetch(`${server.base}/api/v1/designs/${designId}`, {
    headers: { 'X-API-Key': writeKey },
  });
  assert.equal(writeCallsRead.status, 403);
});

test('PUT /api/system/network：非法 trustProxy 返回 400 且不破坏健康检查', async () => {
  const res1 = await api(server.base, 'PUT', '/system/network', { trustProxy: 'local' });
  assert.equal(res1.status, 400);

  const res2 = await api(server.base, 'PUT', '/system/network', { trustProxy: 'loopback,\nAUTH_MODE=off' });
  assert.equal(res2.status, 400);

  const health = await api(server.base, 'GET', '/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.data.ok, true);
});

test('素材上传与批量删除边界：library=0 仅可读不入库列表；DELETE /api/assets 引用保护 409 与 force=1 强制删除 200', async () => {
  // 清理前期残留素材
  await api(server.base, 'DELETE', '/assets?force=1');

  const png = pngBuffer();
  const hiddenUp = await apiRaw(server.base, 'POST', '/api/assets/upload?name=canvas-only&library=0', {
    body: png,
    contentType: 'image/png',
  });
  assert.equal(hiddenUp.status, 201);
  const hiddenAsset = JSON.parse(hiddenUp.buffer.toString('utf8')).data as { id: string; url: string };

  // /uploads/ 可读
  const readHidden = await fetch(`${server.base}${hiddenAsset.url}`);
  assert.equal(readHidden.status, 200);

  // 默认 /api/assets 不列出 library=0 的素材
  const listDefault = await api(server.base, 'GET', '/assets');
  assert.equal(listDefault.status, 200);
  assert.equal(
    (listDefault.body.data as { id: string }[]).some((a) => a.id === hiddenAsset.id),
    false,
  );

  // 上传一个入库素材并被设计稿引用
  const libUp = await apiRaw(server.base, 'POST', '/api/assets/upload?name=referenced&library=1', {
    body: png,
    contentType: 'image/png',
  });
  assert.equal(libUp.status, 201);
  const libAsset = JSON.parse(libUp.buffer.toString('utf8')).data as { id: string; url: string };

  const dRes = await api(server.base, 'POST', '/designs', { name: '引用素材稿' });
  const design = dRes.body.data;
  design.document.assets.push({ id: libAsset.id, kind: 'image', src: libAsset.url, mimeType: 'image/png', name: 'referenced' });
  design.document.pages[0].nodes = [
    {
      id: 'img_ref',
      type: 'image',
      x: 0,
      y: 0,
      width: 50,
      height: 50,
      assetId: libAsset.id,
      src: libAsset.url,
      fit: 'cover',
    },
  ];
  const patchRef = await api(server.base, 'PATCH', `/designs/${design.id}`, { document: design.document });
  assert.equal(patchRef.status, 200);

  // DELETE /api/assets 有引用时返回 409
  const delBlocked = await api(server.base, 'DELETE', '/assets');
  assert.equal(delBlocked.status, 409);

  // 传 ?force=1 返回 200
  const delForced = await api(server.base, 'DELETE', '/assets?force=1');
  assert.equal(delForced.status, 200);
});

test('独立服务实例：连续错误登录触发 429 限流', async () => {
  await stopServer();
  await withServer(async (base) => {
    const enable = await api(base, 'PUT', '/system/auth', { mode: 'passcode', passcode: 'rate-limit-pass' });
    assert.equal(enable.status, 200);

    let got429 = false;
    for (let i = 0; i < 30; i++) {
      const res = await api(base, 'POST', '/auth/login', { passcode: `wrong-${i}` });
      if (res.status === 429) {
        got429 = true;
        break;
      }
      assert.equal(res.status, 401);
    }
    assert.ok(got429, '连续多次错误登录应触发 429 限流');
  });
});
