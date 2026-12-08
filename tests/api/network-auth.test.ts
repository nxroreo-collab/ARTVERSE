/**
 * 局域网网络配置、安全响应头、访问口令会话与多端保存乐观锁接口集成测试。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { api, apiRaw, startServer, stopServer, type ServerHandle } from './harness.ts';

let server: ServerHandle;

before(async () => {
  server = await startServer();
});

after(async () => {
  await stopServer();
});

function extractCookie(setCookieHeader: string | null): string {
  assert.ok(setCookieHeader, '登录响应应包含 Set-Cookie');
  const first = setCookieHeader.split(';')[0];
  assert.match(first, /^artverse_session=.+/, `Cookie 名应为 artverse_session，实际 ${first}`);
  return first;
}

test('恢复本机备份后仍需使用当前工作区口令重新登录', async () => {
  const backup = await apiRaw(server.base, 'GET', '/api/backup');
  assert.equal(backup.status, 200);
  const passcode = 'restore-current-2026';
  const enable = await api(server.base, 'PUT', '/system/auth', { mode: 'passcode', passcode });
  assert.equal(enable.status, 200);
  let cookie = extractCookie((await api(server.base, 'POST', '/auth/login', { passcode })).headers.get('set-cookie'));
  try {
    const restore = await fetch(`${server.base}/api/restore`, {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/zip' }, body: new Uint8Array(backup.buffer),
    });
    assert.equal(restore.status, 200);
    const status = await api(server.base, 'GET', '/auth/status');
    assert.equal(status.body.data.mode, 'passcode');
    assert.equal((await fetch(`${server.base}/api/designs`, { headers: { Cookie: cookie } })).status, 401);
    const relogin = await api(server.base, 'POST', '/auth/login', { passcode });
    assert.equal(relogin.status, 200);
    cookie = extractCookie(relogin.headers.get('set-cookie'));
    assert.equal((await fetch(`${server.base}/api/designs`, { headers: { Cookie: cookie } })).status, 200);
  } finally {
    await fetch(`${server.base}/api/system/auth`, {
      method: 'PUT',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'off', currentPasscode: passcode }),
    });
  }
});

test('GET /api/system/network 返回网络信息、安全响应头与工作区数据目录', async () => {
  const res = await api(server.base, 'GET', '/system/network');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');

  const d = res.body.data;
  assert.equal(d.port, server.port);
  assert.equal(d.localUrl, `http://127.0.0.1:${server.port}`);
  assert.ok(Array.isArray(d.lanAddresses), 'lanAddresses 应为数组');
  assert.equal(d.auth.mode, 'off');
  // 全部运行目录均收敛在当前测试临时工作区内
  const dataDir = path.resolve(d.workspace.dataDir);
  assert.ok(path.resolve(d.workspace.uploadDir).startsWith(dataDir));
  assert.ok(path.resolve(d.workspace.rasterDir).startsWith(dataDir));
  assert.ok(path.resolve(d.workspace.tmpDir).startsWith(dataDir));
  assert.ok(path.resolve(d.workspace.backupDir).startsWith(dataDir));
  assert.ok(path.resolve(d.workspace.logDir).startsWith(dataDir));
});

test('PUT /api/system/network 支持热更新外网基础地址、反代信任与 CORS 白名单', async () => {
  const updated = await api(server.base, 'PUT', '/system/network', {
    publicBaseUrl: 'https://art.example.com/',
    trustProxy: 'loopback',
    corsOrigins: 'https://art.example.com, https://admin.example.com',
  });
  assert.equal(updated.status, 200, `更新网络配置失败：${JSON.stringify(updated.body)}`);
  assert.equal(updated.body.data.publicBaseUrl, 'https://art.example.com');
  assert.equal(updated.body.data.trustProxy, 'loopback');
  assert.deepEqual(updated.body.data.corsOrigins, ['https://art.example.com', 'https://admin.example.com']);

  const net = await api(server.base, 'GET', '/system/network');
  assert.equal(net.body.data.shareBaseUrl, 'https://art.example.com');

  // 白名单 Origin 触发正确 CORS 回显
  const corsRes = await fetch(`${server.base}/api/health`, {
    headers: { Origin: 'https://art.example.com' },
  });
  assert.equal(corsRes.status, 200);
  assert.equal(corsRes.headers.get('access-control-allow-origin'), 'https://art.example.com');

  // 非白名单 Origin 不回显
  const blockedCors = await fetch(`${server.base}/api/health`, {
    headers: { Origin: 'https://evil.example.net' },
  });
  assert.equal(blockedCors.headers.get('access-control-allow-origin'), null);

  // 清理还原，避免影响后续测试
  await api(server.base, 'PUT', '/system/network', { publicBaseUrl: '', trustProxy: 'false', corsOrigins: '' });
});

test('PATCH /api/designs/:id 携带过期 baseVersionNo 返回 409 CONFLICT 防多端覆盖', async () => {
  const created = await api(server.base, 'POST', '/designs', { name: '局域网并发测试稿', width: 200, height: 100, unit: 'mm' });
  assert.equal(created.status, 200);
  const design = created.body.data;

  // 设备 A 正常保存：v1 -> v2
  const saveA = await api(server.base, 'PATCH', `/designs/${design.id}`, {
    name: '设备 A 已修改',
    saveVersion: true,
    baseVersionNo: 1,
  });
  assert.equal(saveA.status, 200);
  assert.equal(saveA.body.data.versionNo, 2);

  // 设备 B 仍基于 v1 保存 → 必须拦截返回 409
  const saveB = await api(server.base, 'PATCH', `/designs/${design.id}`, {
    name: '设备 B 旧版覆盖',
    saveVersion: true,
    baseVersionNo: 1,
  });
  assert.equal(saveB.status, 409);
  assert.equal(saveB.body.error.code, 'CONFLICT');
  assert.equal(saveB.body.error.details.serverVersionNo, 2);
});

test('工作区访问口令保护：鉴权拦截、白名单放行、Cookie 登录与会话注销完整闭环', async () => {
  // 准备：先创建一个设计稿、分享链接与开放平台 API Key，验证开启口令后白名单不受阻断
  const designRes = await api(server.base, 'POST', '/designs', { name: '口令保护测试稿' });
  const designId = designRes.body.data.id;
  const shareRes = await api(server.base, 'POST', '/share-links', { designId, permissions: ['view', 'comment'] });
  const shareToken = shareRes.body.data.token;
  const keyRes = await api(server.base, 'POST', '/openapi/keys', { name: '测试脚本', scopes: ['read'] });
  const apiKey = keyRes.body.data.secret;

  // 开启口令保护（同时自动给操作者签发管理员会话 Cookie）
  const enable = await api(server.base, 'PUT', '/system/auth', { mode: 'passcode', passcode: 'artverse-2026' });
  assert.equal(enable.status, 200, `开启口令保护失败：${JSON.stringify(enable.body)}`);
  assert.equal(enable.body.data.mode, 'passcode');
  assert.equal(enable.body.data.hasPasscode, true);
  const adminCookie = extractCookie(enable.headers.get('set-cookie'));

  // 1) 未带 Cookie 访问常规业务接口 → 401 UNAUTHORIZED
  const unauth = await api(server.base, 'GET', '/workbench');
  assert.equal(unauth.status, 401);
  assert.equal(unauth.body.error.code, 'UNAUTHORIZED');

  // 2) 白名单接口不受阻断：/api/health、/api/shared/:token、/api/v1/status
  const health = await api(server.base, 'GET', '/health');
  assert.equal(health.status, 200);
  assert.deepEqual(Object.keys(health.body.data).sort(), ['dataDir', 'ok', 'version']);

  const shared = await api(server.base, 'GET', `/shared/${shareToken}`);
  assert.equal(shared.status, 200);
  assert.equal(shared.body.data.design.id, designId);

  const v1Res = await fetch(`${server.base}/api/v1/status`, { headers: { 'X-API-Key': apiKey } });
  assert.equal(v1Res.status, 200);

  // 3) 错误口令登录 → 401
  const badLogin = await api(server.base, 'POST', '/auth/login', { passcode: 'wrong-pass' });
  assert.equal(badLogin.status, 401);

  // 4) 正确口令登录 → 200 + 下发 HttpOnly Cookie
  const goodLogin = await api(server.base, 'POST', '/auth/login', { passcode: 'artverse-2026', label: '设计部 2 号机' });
  assert.equal(goodLogin.status, 200);
  assert.equal(goodLogin.body.data.authenticated, true);
  assert.equal(goodLogin.body.data.session.label, '设计部 2 号机');
  const setCookie = goodLogin.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /HttpOnly/i);
  const userCookie = extractCookie(setCookie);

  // 5) 携带 Cookie 正常访问受保护接口与会话列表
  const authedWb = await fetch(`${server.base}/api/workbench`, { headers: { Cookie: userCookie } });
  assert.equal(authedWb.status, 200);

  const sessionsRes = await fetch(`${server.base}/api/auth/sessions`, { headers: { Cookie: userCookie } });
  assert.equal(sessionsRes.status, 200);
  const sessionsBody = (await sessionsRes.json()) as { data: { label: string; current: boolean }[] };
  assert.ok(sessionsBody.data.length >= 2, '应记录管理员与设计部 2 号机两个会话');
  assert.ok(sessionsBody.data.some((s) => s.label === '设计部 2 号机' && s.current === true));

  // 6) 注销后原 Cookie 立即失效
  const logoutRes = await fetch(`${server.base}/api/auth/logout`, { method: 'POST', headers: { Cookie: userCookie } });
  assert.equal(logoutRes.status, 200);
  const afterLogout = await fetch(`${server.base}/api/workbench`, { headers: { Cookie: userCookie } });
  assert.equal(afterLogout.status, 401);

  // 7) 管理员关闭口令保护：未传 currentPasscode 返回 403，传入正确 currentPasscode 后恢复免密访问
  const missingCurrentRes = await fetch(`${server.base}/api/system/auth`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ mode: 'off' }),
  });
  assert.equal(missingCurrentRes.status, 403);

  const disableRes = await fetch(`${server.base}/api/system/auth`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ mode: 'off', currentPasscode: 'artverse-2026' }),
  });
  assert.equal(disableRes.status, 200);
  const openAgain = await api(server.base, 'GET', '/workbench');
  assert.equal(openAgain.status, 200);
});

test('口令保护下免登录分享页可正常加载像素图层，未引用图层与直连接口仍受拦截', async () => {
  const pngB64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const putOwned = await api(server.base, 'PUT', '/raster/share_owned_01', { dataUrl: pngB64 });
  assert.equal(putOwned.status, 200);
  const putOther = await api(server.base, 'PUT', '/raster/share_other_02', { dataUrl: pngB64 });
  assert.equal(putOther.status, 200);

  const created = await api(server.base, 'POST', '/designs', { name: '含像素图层分享稿', width: 800, height: 600, unit: 'px' });
  assert.equal(created.status, 200);
  const design = created.body.data;
  design.document.pages[0].nodes = [
    {
      id: 'rst_1',
      type: 'raster',
      name: '手绘层',
      x: 0,
      y: 0,
      width: 200,
      height: 200,
      rasterId: 'share_owned_01',
      src: '/api/raster/share_owned_01?v=1',
      pixelWidth: 200,
      pixelHeight: 200,
    },
  ];
  assert.equal((await api(server.base, 'PATCH', `/designs/${design.id}`, { document: design.document })).status, 200);

  const shareRes = await api(server.base, 'POST', '/share-links', { designId: design.id, permissions: ['view'] });
  assert.equal(shareRes.status, 200);
  const token = shareRes.body.data.token as string;

  // 开启口令保护
  const enableRes = await api(server.base, 'PUT', '/system/auth', { mode: 'passcode', passcode: 'share-test-2026' });
  assert.equal(enableRes.status, 200);
  const adminCookie = extractCookie(enableRes.headers.get('set-cookie'));

  try {
    // 直接访问 /api/raster 未登录被 401 拦截
    const directRaster = await fetch(`${server.base}/api/raster/share_owned_01`);
    assert.equal(directRaster.status, 401);

    // 分享视图返回改写后的安全代理 URL
    const shared = await api(server.base, 'GET', `/shared/${token}`);
    assert.equal(shared.status, 200);
    const rasterSrc = shared.body.data.design.document.pages[0].nodes[0].src as string;
    assert.ok(rasterSrc.startsWith(`/api/shared/${token}/raster/share_owned_01`), `实际 src=${rasterSrc}`);

    // 免登录读取本稿引用的像素图层 → 200 PNG
    const sharedImg = await fetch(`${server.base}${rasterSrc}`);
    assert.equal(sharedImg.status, 200);
    assert.match(sharedImg.headers.get('content-type') ?? '', /^image\/png/);

    // 尝试通过同一分享链接越权探测未引用的像素图层 → 404
    const forbiddenOther = await fetch(`${server.base}/api/shared/${token}/raster/share_other_02`);
    assert.equal(forbiddenOther.status, 404);
  } finally {
    await fetch(`${server.base}/api/system/auth`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ mode: 'off', currentPasscode: 'share-test-2026' }),
    });
  }
});
