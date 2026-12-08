/**
 * 字体轮廓化与数据备份接口集成测试。
 *
 * 覆盖点：
 * - GET /api/fonts：数量 > 0，每条有 file / name / faceIndex / format / hasKerning / unitsPerEm / numGlyphs
 * - POST /api/fonts/outline：ASCII 与中文（.ttc）都能出 path，d 非空、advance > 0；支持 kerning 与 TTC 多字面
 * - POST /api/fonts/check：缺字探测与路径穿越拦截
 * - 路径穿越：file 传 ../、绝对路径、盘符 → 400；不存在的字体 → 404
 * - text 超过 2000 字符 → 400
 * - GET /api/backup：200 + application/zip + PK 开头，手写解析 zip 证明含 artverse.db（SQLite 头）与 uploads/
 *
 * 注意：本文件不测 POST /api/restore 与 POST /api/reset——它们会覆盖/清空数据，
 * 并具有“恢复后必须重启服务”的语义。
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { api, apiRaw, parseZipEntries, pngBuffer, startServer, stopServer, zipEntry, type ServerHandle } from './harness.ts';

let server: ServerHandle;

before(async () => {
  server = await startServer();
});

after(async () => {
  await stopServer();
});

/* ------------------------------------------------------------------ 字体列表 */

async function listFonts(): Promise<any[]> {
  const res = await api(server.base, 'GET', '/fonts');
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.body.data), 'GET /fonts 的 data 应为数组');
  return res.body.data;
}

function findFont(fonts: any[], predicate: (font: any) => boolean): any | undefined {
  return fonts.find(predicate);
}

test('GET /api/fonts 返回本机字体列表（数量 > 0，每条有 file/name）', async () => {
  const fonts = await listFonts();
  assert.ok(fonts.length > 0, '字体列表不应为空（本机 C:\\Windows\\Fonts 可读）');
  for (const font of fonts) {
    assert.equal(typeof font.file, 'string');
    assert.ok(font.file.length > 0);
    assert.match(font.file, /\.(ttf|ttc|otf)$/i, `字体文件名应是 .ttf/.ttc/.otf：${font.file}`);
    assert.equal(typeof font.name, 'string');
    assert.ok(font.name.length > 0, `字体 ${font.file} 缺少可读名称`);
    assert.equal(typeof font.faceIndex, 'number');
    assert.ok(['ttf', 'ttc', 'otf'].includes(font.format));
    assert.equal(typeof font.hasKerning, 'boolean');
    assert.equal(typeof font.unitsPerEm, 'number');
    assert.ok(font.unitsPerEm > 0);
    assert.equal(typeof font.numGlyphs, 'number');
    assert.ok(font.numGlyphs > 0);
  }
});

/* ------------------------------------------------------------------ 轮廓化：ASCII */

test('POST /api/fonts/outline {file:"arial.ttf", text:"A"} → d 非空、advance > 0', async () => {
  const fonts = await listFonts();
  const asciiFont =
    findFont(fonts, (font) => font.file.toLowerCase() === 'arial.ttf') ??
    findFont(fonts, (font) => /\.ttf$/i.test(font.file));
  if (!asciiFont) return; // 没有 .ttf 的环境（理论上不会）就交给中文用例
  const res = await api(server.base, 'POST', '/fonts/outline', { file: asciiFont.file, text: 'A' });
  assert.equal(res.status, 200, `轮廓化失败：${res.status} ${JSON.stringify(res.body)}`);
  const data = res.body.data;
  assert.equal(typeof data.d, 'string');
  assert.ok(data.d.length > 20, `path d 长度应 > 20，实际 ${data.d.length}`);
  assert.match(data.d, /^M\s/, 'path 应从 moveto 指令开始');
  assert.equal(typeof data.advance, 'number');
  assert.ok(data.advance > 0, `advance 应 > 0，实际 ${data.advance}`);
  assert.equal(data.lines, 1);
  assert.deepEqual(data.missing, [], 'Arial 的 A 字形不应缺失');
});

/* ------------------------------------------------------------------ 轮廓化：中文 .ttc */

test("POST /api/fonts/outline 中文：.ttc 字体 outline '开业大吉' → d 非空", async (t) => {
  const fonts = await listFonts();
  const cjkFont =
    findFont(fonts, (font) => font.file.toLowerCase() === 'msyh.ttc') ??
    findFont(fonts, (font) => /msyh|simsun|simhei|msjh|mingliu|yugoth/i.test(font.file)) ??
    findFont(fonts, (font) => /雅黑|宋体|黑体|明体|Gothic|YaHei|SimSun|MingLiU/i.test(font.name));
  if (!cjkFont) {
    t.skip('本机没有可用的中文字体（需要 msyh.ttc / simsun.ttc 等 CJK 字体）');
    return;
  }

  const res = await api(server.base, 'POST', '/fonts/outline', { file: cjkFont.file, text: '开业大吉' });
  assert.equal(res.status, 200, `中文轮廓化失败：${res.status} ${JSON.stringify(res.body)}（字体 ${cjkFont.file}）`);
  const data = res.body.data;
  assert.equal(typeof data.d, 'string');
  assert.ok(data.d.length > 20, `中文 path d 长度应 > 20，实际 ${data.d.length}`);
  assert.ok(data.d.includes('C') || data.d.includes('L'), 'path 里应有曲线/直线指令');
  assert.equal(typeof data.advance, 'number');
  assert.ok(data.advance > 0, `中文 advance 应 > 0，实际 ${data.advance}`);
  assert.ok(data.missing.length < 4, `不应整句都缺字形，实际 missing=${JSON.stringify(data.missing)}`);
  if (cjkFont.file.toLowerCase() === 'msyh.ttc') {
    assert.deepEqual(data.missing, [], 'Microsoft YaHei 应有“开业大吉”的全部字形');
  }
});

/* ------------------------------------------------------------------ 安全与校验 */

test('路径穿越：file 传 ../、绝对路径、盘符 → 400；不存在字体 → 404', async () => {
  const traversal = await api(server.base, 'POST', '/fonts/outline', { file: '..\\..\\windows\\win.ini', text: 'A' });
  assert.equal(traversal.status, 400, `含 .. 的 file 应 400，实际 ${traversal.status}: ${JSON.stringify(traversal.body)}`);
  assert.equal(traversal.body.error.code, 'VALIDATION_FAILED');

  const posixPath = await api(server.base, 'POST', '/fonts/outline', { file: '/etc/passwd', text: 'A' });
  assert.ok(
    posixPath.status === 400 || posixPath.status === 404,
    `绝对路径 file 应 400/404，实际 ${posixPath.status}`,
  );
  assert.ok(['VALIDATION_FAILED', 'NOT_FOUND'].includes(posixPath.body.error.code), `错误码应合理，实际 ${posixPath.body.error.code}`);

  const windowsPath = await api(server.base, 'POST', '/fonts/outline', { file: 'C:\\Windows\\win.ini', text: 'A' });
  assert.equal(windowsPath.status, 400, '带盘符的 file 应 400');
  assert.equal(windowsPath.body.error.code, 'VALIDATION_FAILED');

  const embeddedSlash = await api(server.base, 'POST', '/fonts/outline', { file: 'arial.ttf/../win.ini', text: 'A' });
  assert.equal(embeddedSlash.status, 400, '含斜杠的 file 应 400');

  const nonFont = await api(server.base, 'POST', '/fonts/outline', { file: 'win.ini', text: 'A' });
  assert.equal(nonFont.status, 400, '非 .ttf/.ttc 后缀应 400');
  assert.equal(nonFont.body.error.code, 'VALIDATION_FAILED');

  const missingFont = await api(server.base, 'POST', '/fonts/outline', { file: 'no-such-font-12345.ttf', text: 'A' });
  assert.equal(missingFont.status, 404, '不存在的字体文件应 404');
  assert.equal(missingFont.body.error.code, 'NOT_FOUND');
});

test('text 超过 2000 字符 → 400 VALIDATION_FAILED', async () => {
  const fonts = await listFonts();
  const font = findFont(fonts, (item) => /\.ttf$/i.test(item.file)) ?? fonts[0];
  const res = await api(server.base, 'POST', '/fonts/outline', { file: font.file, text: 'x'.repeat(2001) });
  assert.equal(res.status, 400, `超长 text 应 400，实际 ${res.status}: ${JSON.stringify(res.body)}`);
  assert.equal(res.body.error.code, 'VALIDATION_FAILED');
  assert.match(String(res.body.error.message), /2000/, '错误信息应说明 2000 字符上限');
});

/* ------------------------------------------------------------------ 备份 */

test('GET /api/backup → 200、application/zip、PK 开头，zip 内含 artverse.db 与 uploads/', async () => {
  // 上传一张真实素材，确保 uploads/ 目录存在可备份的素材文件
  const uploaded = await apiRaw(server.base, 'POST', '/api/assets/upload?name=backup-probe', {
    body: pngBuffer(),
    contentType: 'image/png',
  });
  assert.equal(uploaded.status, 201, `上传备份测试素材应 201，实际 ${uploaded.status}`);

  const res = await apiRaw(server.base, 'GET', '/api/backup');
  assert.equal(res.status, 200, `备份应 200，实际 ${res.status}: ${res.buffer.toString('utf8').slice(0, 300)}`);
  assert.match(res.headers.get('content-type') ?? '', /^application\/zip/);
  assert.match(res.headers.get('content-disposition') ?? '', /artverse-backup-.*\.zip/, '应带下载文件名');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.buffer.subarray(0, 2).toString('latin1'), 'PK', 'zip 字节应以 PK 开头');

  const entries = parseZipEntries(res.buffer);
  const names = entries.map((entry) => entry.name);
  assert.ok(names.includes('artverse.db'), `备份包应含 artverse.db，实际条目 ${JSON.stringify(names.slice(0, 10))}`);

  // 数据库文件是真 SQLite：文件头是 "SQLite format 3\0"
  const dbData = zipEntry(entries, 'artverse.db').data;
  assert.equal(dbData.subarray(0, 15).toString('latin1'), 'SQLite format 3', 'artverse.db 应是 SQLite 文件');
  assert.ok(dbData.length > 0);

  // 上传的素材文件应被打进 uploads/
  const uploadEntries = names.filter((name) => name.startsWith('uploads/'));
  assert.ok(uploadEntries.length > 0, '备份包应包含 uploads/ 下的素材文件');
  assert.ok(
    entries.every((entry) => !entry.name.startsWith('/') && !entry.name.includes('..')),
    'zip 条目名不应是绝对路径或含 ..',
  );
  const firstUpload = zipEntry(entries, uploadEntries[0]);
  assert.ok(firstUpload.data.length > 0, '素材文件内容不应为空');
});

test('Phase 2 字体补强：POST /api/fonts/check 缺字探测、Kerning 字距生效与 TTC 多字面支持', async () => {
  const fonts = await listFonts();
  const asciiFont =
    findFont(fonts, (font) => font.file.toLowerCase() === 'arial.ttf') ??
    findFont(fonts, (font) => font.hasKerning && /\.ttf$/i.test(font.file)) ??
    fonts[0];
  assert.ok(asciiFont, '应能找到可用字体');

  // 1) 缺字探测接口
  const cov = await api(server.base, 'POST', '/fonts/check', {
    file: asciiFont.file,
    faceIndex: asciiFont.faceIndex,
    text: 'ARTVERSE',
  });
  assert.equal(cov.status, 200);
  assert.equal(cov.body.data.missing.length, 0);
  assert.equal(cov.body.data.supported, cov.body.data.totalUnique);

  // 路径穿越同样拦截
  const badCov = await api(server.base, 'POST', '/fonts/check', { file: '..\\win.ini', text: 'A' });
  assert.equal(badCov.status, 400);

  // 2) Kerning 字距对比
  const kernOn = await api(server.base, 'POST', '/fonts/outline', {
    file: asciiFont.file,
    faceIndex: asciiFont.faceIndex,
    text: 'AVATAR WA To',
    kerning: true,
  });
  const kernOff = await api(server.base, 'POST', '/fonts/outline', {
    file: asciiFont.file,
    faceIndex: asciiFont.faceIndex,
    text: 'AVATAR WA To',
    kerning: false,
  });
  assert.equal(kernOn.status, 200);
  assert.equal(kernOff.status, 200);
  if (asciiFont.hasKerning && kernOn.body.data.kerningApplied) {
    assert.ok(
      kernOn.body.data.advance < kernOff.body.data.advance,
      `开启 kerning 后宽度应更紧凑（${kernOn.body.data.advance} vs ${kernOff.body.data.advance}）`,
    );
  }

  // 3) 若本机存在多字面 TTC（如 Windows 的 msyh.ttc / simsun.ttc），验证 faceIndex > 0 也能正常枚举并转曲
  const subFace = findFont(fonts, (font) => font.format === 'ttc' && font.faceIndex > 0);
  if (subFace) {
    const subOutline = await api(server.base, 'POST', '/fonts/outline', {
      file: subFace.file,
      faceIndex: subFace.faceIndex,
      text: '标牌A',
    });
    assert.equal(subOutline.status, 200, `TTC 字面 #${subFace.faceIndex} 转曲失败`);
    assert.ok(subOutline.body.data.d.length > 20);
  }
});
