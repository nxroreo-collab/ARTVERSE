/**
 * 协作域接口集成测试：批注 / 分享链接 / 审阅 / 活动流 / 交付包。
 *
 * 覆盖点：
 * - 批注：创建 → PATCH 改状态 → ?status=resolved 过滤生效，非法 status 400
 * - 分享：创建拿明文 token → /shared/:token 免登录可读；错 token 404；撤销后 404；列表不回传 token
 * - 审阅：送审 → 通过 / 驳回；重复决策 409；非法 decision 400；驳回缺意见（已知问题，见 skip 用例）
 * - 活动日志：保存/批注/审阅/分享动作都写进 activity
 * - 交付包：真 zip（PK 开头），手写解析中央目录，证明里面有 design.json 且是 v3 文档
 *
 * 每个用例自己创建设计，不依赖其它用例留下的数据。
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { api, apiRaw, parseZipEntries, startServer, stopServer, zipEntry, type ServerHandle } from './harness.ts';

let server: ServerHandle;

before(async () => {
  server = await startServer();
});

after(async () => {
  await stopServer();
});

/* ------------------------------------------------------------------ 小工具 */

async function createDesign(name: string): Promise<any> {
  const res = await api(server.base, 'POST', '/designs', { name });
  assert.ok(res.status === 200 || res.status === 201, `POST /designs 失败：${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
}

async function createComment(designId: string, body: Record<string, unknown>): Promise<any> {
  const res = await api(server.base, 'POST', `/designs/${designId}/comments`, body);
  assert.equal(res.status, 200, `POST 批注失败：${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data;
}

/* ------------------------------------------------------------------ 批注 */

test('批注：创建 → PATCH 状态 resolved → ?status=resolved 过滤生效', async () => {
  const design = await createDesign('批注测试');
  const created = await createComment(design.id, {
    content: '这里需要改颜色',
    author: '客户A',
    role: 'client',
    pageId: design.document.pages[0].id,
    nodeId: 'n_1',
    x: 12.5,
    y: 18,
  });
  assert.match(created.id, /^cm_/);
  assert.equal(created.designId, design.id);
  assert.equal(created.content, '这里需要改颜色');
  assert.equal(created.status, 'open');
  assert.equal(created.author, '客户A');
  assert.equal(created.role, 'client');
  assert.equal(created.x, 12.5);
  assert.equal(created.y, 18);
  assert.equal(created.pageId, design.document.pages[0].id);
  assert.equal(created.nodeId, 'n_1');

  const patched = await api(server.base, 'PATCH', `/comments/${created.id}`, { status: 'resolved' });
  assert.equal(patched.status, 200, `PATCH 批注失败：${patched.status} ${JSON.stringify(patched.body)}`);
  assert.equal(patched.body.data.status, 'resolved');
  assert.ok(patched.body.data.updatedAt >= created.updatedAt, 'updatedAt 应被刷新');

  const resolved = await api(server.base, 'GET', `/designs/${design.id}/comments?status=resolved`);
  assert.equal(resolved.status, 200);
  assert.deepEqual(resolved.body.data.map((comment: any) => comment.id), [created.id], '?status=resolved 应只返回已解决批注');
  const open = await api(server.base, 'GET', `/designs/${design.id}/comments?status=open`);
  assert.deepEqual(open.body.data, [], '?status=open 不应返回已解决的批注');

  const badStatus = await api(server.base, 'GET', `/designs/${design.id}/comments?status=weird`);
  assert.equal(badStatus.status, 400);
  assert.equal(badStatus.body.error.code, 'VALIDATION_FAILED');

  const emptyPatch = await api(server.base, 'PATCH', `/comments/${created.id}`, {});
  assert.equal(emptyPatch.status, 400, '没有 content/status 时 PATCH 应 400');
  assert.equal(emptyPatch.body.error.code, 'VALIDATION_FAILED');

  const missing = await api(server.base, 'PATCH', '/comments/cm_not_exists', { status: 'resolved' });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'NOT_FOUND');
});

/* ------------------------------------------------------------------ 分享链接 */

test('分享：创建 → /shared/:token 免登录可读；错 token 404；撤销后再访问 404', async () => {
  const design = await createDesign('分享测试');
  const created = await api(server.base, 'POST', '/share-links', {
    designId: design.id,
    permissions: ['view', 'comment'],
    expiresInHours: 2,
  });
  assert.equal(created.status, 200, `创建分享链接失败：${created.status} ${JSON.stringify(created.body)}`);
  const link = created.body.data;
  assert.match(link.id, /^sh_/);
  assert.match(link.token, /^[A-Za-z0-9_-]{40,}$/, 'token 应是足够长的随机串');
  assert.equal(link.url, `/share/${link.token}`);
  assert.deepEqual(link.permissions, ['view', 'comment']);
  assert.equal(link.revokedAt, null);
  assert.ok(link.expiresAt && Date.parse(link.expiresAt) > Date.now(), 'expiresInHours 应算出未来时间');

  // 免登录读取：不要求任何鉴权头
  const shared = await api(server.base, 'GET', `/shared/${link.token}`);
  assert.equal(shared.status, 200);
  assert.equal(shared.body.data.design.id, design.id);
  assert.equal(shared.body.data.design.document.schemaVersion, 3);
  assert.deepEqual(shared.body.data.permissions, ['view', 'comment']);
  assert.equal(shared.body.data.linkId, link.id);
  assert.ok(Array.isArray(shared.body.data.comments));

  // 错误 token → 404（不泄漏存在性）
  const wrongToken = await api(server.base, 'GET', '/shared/not-a-real-token');
  assert.equal(wrongToken.status, 404);
  assert.equal(wrongToken.body.error.code, 'NOT_FOUND');

  // 分享链接列表不回传明文 token
  const list = await api(server.base, 'GET', `/share-links?designId=${design.id}`);
  assert.equal(list.status, 200);
  const listed = list.body.data.find((item: any) => item.id === link.id);
  assert.ok(listed, '分享列表应包含刚创建的链接');
  assert.equal(listed.token, undefined, '列表接口不应回传 token');
  assert.equal(listed.tokenHash, undefined, '列表接口不应回传 token 的 hash');

  // 带 comment 权限的分享链接可让访客批注
  const guestComment = await api(server.base, 'POST', `/shared/${link.token}/comments`, { content: '访客批注', author: '访客甲' });
  assert.equal(guestComment.status, 200);
  assert.equal(guestComment.body.data.author, '访客甲');
  assert.equal(guestComment.body.data.role, 'guest');

  // 撤销 → 204，之后访问 404
  const revoked = await api(server.base, 'DELETE', `/share-links/${link.id}`);
  assert.equal(revoked.status, 204);
  const afterRevoke = await api(server.base, 'GET', `/shared/${link.token}`);
  assert.equal(afterRevoke.status, 404, `撤销后分享页应 404/410，实际 ${afterRevoke.status}`);
  const listAfter = await api(server.base, 'GET', `/share-links?designId=${design.id}`);
  assert.ok(listAfter.body.data.find((item: any) => item.id === link.id)?.revokedAt, '撤销后列表里 revokedAt 应有值');

  // 参数校验
  const viewOnly = await api(server.base, 'POST', '/share-links', { designId: design.id, permissions: ['view'] });
  assert.equal(viewOnly.status, 200);
  const forbiddenComment = await api(server.base, 'POST', `/shared/${viewOnly.body.data.token}/comments`, { content: '不该成功' });
  assert.equal(forbiddenComment.status, 403, '只给 view 权限时访客批注应 403');
  assert.equal(forbiddenComment.body.error.code, 'FORBIDDEN');

  const badPermission = await api(server.base, 'POST', '/share-links', { designId: design.id, permissions: ['admin'] });
  assert.equal(badPermission.status, 400);
  assert.equal(badPermission.body.error.code, 'VALIDATION_FAILED');
  const noDesignId = await api(server.base, 'GET', '/share-links');
  assert.equal(noDesignId.status, 400);
  const missingDesign = await api(server.base, 'POST', '/share-links', { designId: 'd_not_exists' });
  assert.equal(missingDesign.status, 404);
});

/* ------------------------------------------------------------------ 审阅 */

test('审阅：送审 → 驳回（带意见）→ 通过；重复决策 409、非法 decision 400', async () => {
  const design = await createDesign('审阅测试');

  const created = await api(server.base, 'POST', `/designs/${design.id}/reviews`, { comment: '请审阅这版' });
  assert.equal(created.status, 200, `送审失败：${created.status} ${JSON.stringify(created.body)}`);
  const review = created.body.data;
  assert.match(review.id, /^rv_/);
  assert.equal(review.status, 'pending');
  assert.equal(review.versionNo, design.versionNo);
  assert.ok(review.versionId, '送审应带上当前最新版本 id');
  assert.equal(review.comment, '请审阅这版');
  assert.equal(review.decidedAt, null);

  // 带意见驳回
  const rejected = await api(server.base, 'POST', `/reviews/${review.id}/decision`, {
    decision: 'rejected',
    comment: '配色需要调整',
    reviewer: '客户A',
  });
  assert.equal(rejected.status, 200, `驳回失败：${rejected.status} ${JSON.stringify(rejected.body)}`);
  assert.equal(rejected.body.data.status, 'rejected');
  assert.equal(rejected.body.data.reviewer, '客户A');
  assert.equal(rejected.body.data.comment, '配色需要调整');
  assert.ok(rejected.body.data.decidedAt, '驳回后 decidedAt 应有值');

  // 重复决策 → 409
  const again = await api(server.base, 'POST', `/reviews/${review.id}/decision`, { decision: 'approved' });
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'CONFLICT');

  // 另一条送审 → 通过
  const second = (await api(server.base, 'POST', `/designs/${design.id}/reviews`, { requester: '设计师B' })).body.data;
  const approved = await api(server.base, 'POST', `/reviews/${second.id}/decision`, { decision: 'approved', comment: '可以交付' });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.data.status, 'approved');
  assert.equal(approved.body.data.comment, '可以交付');

  const list = await api(server.base, 'GET', `/designs/${design.id}/reviews`);
  assert.equal(list.status, 200);
  assert.deepEqual(
    list.body.data.map((item: any) => item.status).sort(),
    ['approved', 'rejected'],
    '审阅列表应包含通过与驳回两条记录',
  );

  // 非法 decision / 不存在的审阅
  const third = (await api(server.base, 'POST', `/designs/${design.id}/reviews`, {})).body.data;
  const badDecision = await api(server.base, 'POST', `/reviews/${third.id}/decision`, { decision: 'maybe' });
  assert.equal(badDecision.status, 400);
  assert.equal(badDecision.body.error.code, 'VALIDATION_FAILED');
  const missingReview = await api(server.base, 'POST', '/reviews/rv_not_exists/decision', { decision: 'approved' });
  assert.equal(missingReview.status, 404);
  const missingDesign = await api(server.base, 'POST', '/designs/d_not_exists/reviews', {});
  assert.equal(missingDesign.status, 404);
});

test(
  '审阅：驳回必须带意见，缺意见返回 400（已知问题：服务端未校验）',

  async () => {
    const design = await createDesign('驳回缺意见');
    const review = (await api(server.base, 'POST', `/designs/${design.id}/reviews`, {})).body.data;
    const res = await api(server.base, 'POST', `/reviews/${review.id}/decision`, { decision: 'rejected' });
    assert.equal(res.status, 400, '驳回缺意见应 400');
    assert.equal(res.body.error.code, 'VALIDATION_FAILED');
  },
);

/* ------------------------------------------------------------------ 活动流 */

test('活动日志：保存/批注/审阅/分享动作都进 /designs/:id/activity', async () => {
  const design = await createDesign('活动日志测试');

  const doc = structuredClone(design.document);
  doc.metadata.title = '活动日志-改';
  const saved = await api(server.base, 'PATCH', `/designs/${design.id}`, { document: doc, saveVersion: true, message: '改稿' });
  assert.equal(saved.status, 200);
  await createComment(design.id, { content: '活动日志批注' });
  const share = await api(server.base, 'POST', '/share-links', { designId: design.id, permissions: ['view'] });
  assert.equal(share.status, 200);
  const review = await api(server.base, 'POST', `/designs/${design.id}/reviews`, { comment: '看下' });
  assert.equal(review.status, 200);
  const decided = await api(server.base, 'POST', `/reviews/${review.body.data.id}/decision`, { decision: 'approved' });
  assert.equal(decided.status, 200);

  const res = await api(server.base, 'GET', `/designs/${design.id}/activity`);
  assert.equal(res.status, 200);
  const entries = res.body.data;
  assert.ok(Array.isArray(entries) && entries.length >= 4, `活动日志应至少 4 条，实际 ${entries.length}`);
  for (const entry of entries) {
    assert.match(entry.id, /^act_/);
    assert.equal(entry.designId, design.id);
    assert.equal(typeof entry.action, 'string');
    assert.ok(!Number.isNaN(Date.parse(entry.createdAt)), 'createdAt 应是 ISO 时间');
  }
  const actions = entries.map((entry: any) => entry.action);
  for (const expected of ['version.created', 'comment.created', 'share.created', 'review.requested', 'review.approved']) {
    assert.ok(actions.includes(expected), `活动日志应包含 ${expected}，实际 ${JSON.stringify(actions)}`);
  }

  const limited = await api(server.base, 'GET', `/designs/${design.id}/activity?limit=1`);
  assert.equal(limited.body.data.length, 1, 'limit=1 应只返回 1 条');

  const missing = await api(server.base, 'GET', '/designs/d_not_exists/activity');
  assert.equal(missing.status, 404);
});

/* ------------------------------------------------------------------ 交付包 */

test('交付包：GET /designs/:id/package → application/zip，PK 开头，zip 内含 design.json', async () => {
  const design = await createDesign('交付包测试');
  const doc = structuredClone(design.document);
  doc.metadata.title = '交付包-改';
  doc.pages[0].nodes = [{ id: 'n_deliver', type: 'rect', x: 0, y: 0, width: 10, height: 10, fill: { kind: 'solid', color: '#3366ff' } }];
  assert.equal((await api(server.base, 'PATCH', `/designs/${design.id}`, { document: doc, saveVersion: true, message: '交付版' })).status, 200);

  const res = await apiRaw(server.base, 'GET', `/api/designs/${design.id}/package`);
  assert.equal(res.status, 200, `交付包应 200，实际 ${res.status}: ${res.buffer.toString('utf8').slice(0, 300)}`);
  assert.match(res.headers.get('content-type') ?? '', /^application\/zip/);
  assert.equal(res.buffer.subarray(0, 2).toString('latin1'), 'PK', 'zip 字节应以 PK 开头');
  assert.equal(Number(res.headers.get('content-length')), res.buffer.length, 'Content-Length 应等于实际字节数');

  // 手写解析中央目录，证明包内容真实存在
  const entries = parseZipEntries(res.buffer);
  const names = entries.map((entry) => entry.name);
  for (const expected of ['design.json', 'versions/v1.json', 'comments.json', 'activity.json', 'README.txt']) {
    assert.ok(names.includes(expected), `交付包应含 ${expected}，实际条目 ${JSON.stringify(names)}`);
  }

  const designJson = JSON.parse(zipEntry(entries, 'design.json').data.toString('utf8'));
  assert.equal(designJson.id, design.id);
  assert.equal(designJson.document.schemaVersion, 3);
  assert.ok(designJson.document.pages.length >= 1);
  assert.equal(designJson.document.pages[0].nodes[0].id, 'n_deliver', '交付包里的 design.json 应是当前文档');

  const versionJson = JSON.parse(zipEntry(entries, 'versions/v1.json').data.toString('utf8'));
  assert.equal(versionJson.versionNo, 1);
  assert.equal(versionJson.document.schemaVersion, 3);
  assert.ok(zipEntry(entries, 'README.txt').data.length > 0, 'README.txt 不应为空');

  const missing = await api(server.base, 'GET', '/designs/d_not_exists/package');
  assert.equal(missing.status, 404);

  // 导出动作本身也应写活动日志
  const activity = await api(server.base, 'GET', `/designs/${design.id}/activity`);
  assert.ok(activity.body.data.some((entry: any) => entry.action === 'package.export'), '导出交付包应记一条 package.export');
});
