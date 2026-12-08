import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { sanitizeSvg } from '../../server/lib/svg-sanitize.ts';
import { crc32, createZip, readZip } from '../../server/lib/zip.ts';
import { parseCffTable } from '../../server/lib/cff.ts';
import { clearFontCaches, outlineText } from '../../server/lib/ttf.ts';
import {
  createEmptyDocument,
  validateDocument,
  type DesignDocument,
  type GroupNode,
  type ImageNode,
  type PathNode,
  type RectNode,
  type TextNode,
} from '../../src/shared/design-schema.ts';
import { pageToSvgInner, pageToSvgString, wrapLines } from '../../src/render/svg.ts';
import { importDxfToNodes } from '../../src/import/dxf-importer.ts';

function baseDoc(): DesignDocument {
  return createEmptyDocument({ width: 400, height: 300, unit: 'px' });
}

/* ------------------------------------------------------------------ 1. sanitizeSvg */

test('sanitizeSvg：拦截 4 类畸形/实体/注释拼接与 CSS 转义绕过，同时保留正常 SVG', () => {
  const vectors = [
    '<svg/onload=alert(1)>',
    '<svg><sc<foo>ript>alert(1)</sc<foo>ript></svg>',
    '<!<!---->DOCTYPE svg [<!<!---->ENTITY a "b">]><svg/>',
    '<svg><style>&lt;/style&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;style&gt;</style></svg>',
    '<svg><style>rect { fill: \\75 rl(https://evil.example/x); } @\\69 mport "https://evil.example/a.css";</style><rect width="10" height="10"/></svg>',
  ];

  for (const vec of vectors) {
    const cleaned = sanitizeSvg(vec);
    const lower = cleaned.toLowerCase();
    assert.equal(lower.includes('<script'), false, `不应保留可执行 <script：${cleaned}`);
    assert.equal(lower.includes('onload='), false, `不应保留 onload=：${cleaned}`);
    assert.equal(lower.includes('<!doctype'), false, `不应保留 <!DOCTYPE：${cleaned}`);
    assert.equal(lower.includes('<!entity'), false, `不应保留 <!ENTITY：${cleaned}`);
    assert.equal(lower.includes('url('), false, `不应保留 url(：${cleaned}`);
    assert.equal(lower.includes('@import'), false, `不应保留 @import：${cleaned}`);
  }

  const normalSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g1"><stop offset="0%" stop-color="#3b82f6"/></linearGradient></defs><rect x="10" y="10" width="80" height="80" fill="url(#g1)"/><text x="20" y="50">绘界</text></svg>';
  const cleanedNormal = sanitizeSvg(normalSvg);
  assert.ok(cleanedNormal.includes('<linearGradient id="g1">'));
  assert.ok(cleanedNormal.includes('fill="url(#g1)"'));
  assert.ok(cleanedNormal.includes('<text x="20" y="50">绘界</text>'));
});

/* ------------------------------------------------------------------ 2. SVG 渲染与 Schema 安全边界 */

test('Schema 与 SVG 渲染：拒绝恶意 blendMode，清洗危险属性与 URL 协议', () => {
  const maliciousDoc = baseDoc();
  const badRect: RectNode = {
    id: 'r_bad',
    type: 'rect',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    fill: { kind: 'solid', color: '#000000' },
    blendMode: 'normal"><img src=x onerror=alert(1)><g x="' as unknown as RectNode['blendMode'],
  };
  maliciousDoc.pages[0].nodes = [badRect];
  const res = validateDocument(maliciousDoc);
  assert.equal(res.ok, false, '恶意 blendMode 必须被 validateDocument 拒绝');

  // 绕过 Schema 直接调用渲染器时的纵深防御校验
  const renderDoc = baseDoc();
  const pathNode: PathNode = {
    id: 'p_bad',
    type: 'path',
    x: 0,
    y: 0,
    width: 50,
    height: 50,
    d: 'M 0 0 L 50 50',
    fill: { kind: 'none' },
    stroke: {
      color: '#111111',
      width: 2,
      cap: 'round" onload="alert(1)' as unknown as 'round',
      join: 'miter" onclick="alert(1)' as unknown as 'miter',
    },
    blendMode: 'multiply" onmouseover="alert(1)' as unknown as RectNode['blendMode'],
  };
  const textNode: TextNode = {
    id: 't_bad',
    type: 'text',
    x: 0,
    y: 0,
    width: 100,
    height: 40,
    text: 'Test',
    fontSize: 12,
    fontFamily: 'sans-serif',
    fontWeight: '700" onload="alert(1)' as unknown as number,
    color: '#000000',
    align: 'left',
    lineHeight: 1.2,
  };
  const imgNode: ImageNode = {
    id: 'img_bad',
    type: 'image',
    x: 0,
    y: 0,
    width: 80,
    height: 80,
    assetId: 'a1',
    src: 'javascript:alert(1)',
    fit: 'cover',
  };
  renderDoc.pages[0].nodes = [pathNode, textNode, imgNode];

  const svg = pageToSvgString(renderDoc);
  const inner = pageToSvgInner(renderDoc.pages[0], renderDoc, 'screen', 'p1" onclick="alert(1)');
  assert.equal(inner.inner.includes('onclick='), false);
  assert.equal(inner.defs.includes('onclick='), false);
  assert.equal(svg.includes('onload='), false);
  assert.equal(svg.includes('onclick='), false);
  assert.equal(svg.includes('onmouseover='), false);
  assert.equal(svg.includes('mix-blend-mode'), false);
  assert.equal(svg.toLowerCase().includes('javascript:'), false);
  assert.ok(svg.includes('font-weight="400"'), '非法 fontWeight 应安全回落为 400');
});

test('SVG 文本换行：hello world 窄框换行不吞字且输出精确', () => {
  // Node 下 getMeasureCtx() 回落为 charWidth = fontSize * 0.9 = 9px（fontSize=10）
  // "hello" 约 45px，"hello " 约 54px，"hello w" 约 63px -> maxWidth=56 时必须在空格处断为 ["hello", "world"]
  const lines = wrapLines('hello world', 56, 10, 400, 'sans-serif');
  assert.deepEqual(lines, ['hello', 'world']);

  const doc = baseDoc();
  doc.pages[0].nodes = [
    {
      id: 't_wrap',
      type: 'text',
      x: 0,
      y: 0,
      width: 56,
      height: 100,
      text: 'hello world',
      fontSize: 10,
      fontFamily: 'sans-serif',
      fontWeight: 400,
      color: '#000000',
      align: 'left',
      lineHeight: 1.2,
    },
  ];
  const svg = pageToSvgString(doc);
  assert.ok(svg.includes('>hello</tspan>'), `第 1 行应为 hello：${svg}`);
  assert.ok(svg.includes('>world</tspan>'), `第 2 行应完整保留 world 不吞字：${svg}`);
});

test('Schema 防 DoS：22 层深层嵌套在 <50ms 内拒绝、超 20000 节点拒绝、components 内空 group 拒绝', () => {
  // 22 层嵌套 group
  let inner: GroupNode = {
    id: 'g_leaf_host',
    type: 'group',
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    children: [
      { id: 'r_leaf', type: 'rect', x: 0, y: 0, width: 10, height: 10, fill: { kind: 'solid', color: '#000' } },
    ],
  };
  for (let i = 0; i < 21; i++) {
    inner = { id: `g_${i}`, type: 'group', x: 0, y: 0, width: 10, height: 10, children: [inner] };
  }
  const deepDoc = baseDoc();
  deepDoc.pages[0].nodes = [inner];

  const t0 = performance.now();
  const deepRes = validateDocument(deepDoc);
  const elapsed = performance.now() - t0;
  assert.equal(deepRes.ok, false, '22 层嵌套必须被拒绝');
  assert.ok(elapsed < 50, `22 层嵌套拒绝耗时应 < 50ms，实际 ${elapsed.toFixed(2)}ms`);

  // 超过 20,000 节点
  const bigDoc = baseDoc();
  const nodes: RectNode[] = [];
  for (let i = 0; i < 20_005; i++) {
    nodes.push({ id: `n_${i}`, type: 'rect', x: 0, y: 0, width: 1, height: 1, fill: { kind: 'none' } });
  }
  bigDoc.pages[0].nodes = nodes;
  const bigRes = validateDocument(bigDoc);
  assert.equal(bigRes.ok, false, '超过 20,000 节点必须被拒绝');

  // components 内空 group
  const compDoc = baseDoc();
  compDoc.components = [
    {
      id: 'comp_1',
      name: '空组组件',
      node: { id: 'empty_g', type: 'group', x: 0, y: 0, width: 100, height: 100, children: [] },
    },
  ];
  const compRes = validateDocument(compDoc);
  assert.equal(compRes.ok, false, 'components 内空 group 必须被拒绝');
});

/* ------------------------------------------------------------------ 3. DXF 导入防循环块与扇出截断 */

function buildDxf(blocksSection: string, entitiesSection: string): string {
  return [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'BLOCKS', blocksSection, '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES', entitiesSection, '0', 'ENDSEC',
    '0', 'EOF',
  ].join('\n');
}

test('DXF 导入：自递归与互递归 BLOCK 触发保护不崩溃且输出 warning', () => {
  const cyclicDxf = buildDxf(
    [
      '0', 'BLOCK', '2', 'A', '10', '0', '20', '0',
      '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '10', '21', '0',
      '0', 'INSERT', '2', 'B', '10', '0', '20', '0',
      '0', 'ENDBLK',
      '0', 'BLOCK', '2', 'B', '10', '0', '20', '0',
      '0', 'INSERT', '2', 'A', '10', '0', '20', '0',
      '0', 'INSERT', '2', 'B', '10', '0', '20', '0',
      '0', 'ENDBLK',
    ].join('\n'),
    ['0', 'INSERT', '2', 'A', '10', '0', '20', '0'].join('\n'),
  );

  const res = importDxfToNodes(cyclicDxf, {
    targetRect: { x: 0, y: 0, width: 400, height: 300 },
    docUnit: 'mm',
  });
  assert.ok(res.nodes.length >= 1);
  assert.ok(
    res.warnings.some((w) => w.includes('循环') || w.includes('递归') || w.includes('跳过')),
    `应输出循环引用 warning，实际：${JSON.stringify(res.warnings)}`,
  );
});

test('DXF 导入：扇出块超出 MAX_PRIMITIVES 安全截断不 OOM', () => {
  // 构造 6 层扇出：每层 8 个 INSERT -> 8^6 = 262,144 > 50,000，应在 50,000 处安全截断
  const blockDefs: string[] = [];
  for (let lvl = 0; lvl < 6; lvl++) {
    const children: string[] = [];
    if (lvl === 5) {
      for (let k = 0; k < 10; k++) {
        children.push('0', 'LINE', '8', '0', '10', '0', '20', String(k), '11', '10', '21', String(k));
      }
    } else {
      for (let k = 0; k < 8; k++) {
        children.push('0', 'INSERT', '2', `L${lvl + 1}`, '10', String(k), '20', '0');
      }
    }
    blockDefs.push('0', 'BLOCK', '2', `L${lvl}`, '10', '0', '20', '0', ...children, '0', 'ENDBLK');
  }
  const bombDxf = buildDxf(blockDefs.join('\n'), ['0', 'INSERT', '2', 'L0', '10', '0', '20', '0'].join('\n'));

  const res = importDxfToNodes(bombDxf, {
    targetRect: { x: 0, y: 0, width: 400, height: 300 },
    docUnit: 'mm',
  });
  assert.ok(
    res.warnings.some((w) => w.includes('50000') || w.includes('上限') || w.includes('截断')),
    `应输出图元上限截断 warning，实际：${JSON.stringify(res.warnings)}`,
  );
});

/* ------------------------------------------------------------------ 4. ZIP Bomb & 字体二进制边界 */

function buildRawDeflateZip(entryName: string, rawDeflate: Buffer, uncompSize: number, crc: number, extAttr = 0): Buffer {
  const nameBytes = Buffer.from(entryName, 'utf8');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(8, 8); // DEFLATE
  local.writeUInt32LE(crc >>> 0, 14);
  local.writeUInt32LE(rawDeflate.length, 18);
  local.writeUInt32LE(uncompSize >>> 0, 22);
  local.writeUInt16LE(nameBytes.length, 26);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc >>> 0, 16);
  central.writeUInt32LE(rawDeflate.length, 20);
  central.writeUInt32LE(uncompSize >>> 0, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  central.writeUInt32LE(extAttr >>> 0, 38);
  central.writeUInt32LE(0, 42);

  const localTotal = local.length + nameBytes.length + rawDeflate.length;
  const centralTotal = central.length + nameBytes.length;

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralTotal, 12);
  eocd.writeUInt32LE(localTotal, 16);

  return Buffer.concat([local, nameBytes, rawDeflate, central, nameBytes, eocd]);
}

test('readZip：拦截 300MB 高压缩比 Zip Bomb 且跳过 Unix 符号链接', () => {
  // 1) 300MB 全零 deflate（压缩后仅约 ~290KB）
  const size = 300 * 1024 * 1024;
  const zeros = Buffer.alloc(size);
  const deflated = zlib.deflateRawSync(zeros, { level: 9 });
  assert.ok(deflated.length < 512 * 1024, '全零 300MB 压缩后应小于 512KB');

  // 即使攻击者伪造 uncompSize=100 企图绕过头部检查，inflateRawSync(maxOutputLength) 也会拦截
  const bombZip = buildRawDeflateZip('bomb.bin', deflated, 100, crc32(zeros));
  assert.throws(() => readZip(bombZip), /上限|超过|失败/);

  // 2) 符号链接条目（S_IFLNK = 0o120000 << 16）应被安全跳过，普通条目保留
  const normalZip = createZip([{ name: 'safe.txt', data: 'ok' }]);
  // 将 central directory 中的第一个条目 extAttr 改为 S_IFLNK，同时测试跳过逻辑
  const linkData = Buffer.from('/etc/passwd', 'utf8');
  const linkDeflate = zlib.deflateRawSync(linkData);
  const symlinkZip = buildRawDeflateZip('evil_link', linkDeflate, linkData.length, crc32(linkData), 0o120777 << 16);
  const entries = readZip(symlinkZip);
  assert.equal(entries.length, 0, '符号链接条目应被跳过');
  assert.equal(readZip(normalZip)[0].data.toString('utf8'), 'ok');
});

test('CFF 与 TTF 解析器：截断 CFF INDEX offSize 与截断 TTF maxp 均抛出受控错误', () => {
  // 1) CFF header(4B) + Name INDEX count=1(2B)，截断缺失 offSize
  const truncatedCff = Buffer.from([1, 0, 4, 1, 0, 1]);
  assert.throws(() => parseCffTable(truncatedCff), /CFF INDEX/);

  // 2) 最小 SFNT TTF：含 head(54B), cmap(4B), hmtx(4B), maxp(仅 4 字节，不足 6 字节)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'artverse-ttf-fuzz-'));
  const ttfPath = path.join(tmpDir, 'truncated-maxp.ttf');
  try {
    const tables = [
      { tag: 'cmap', data: Buffer.alloc(16) },
      { tag: 'head', data: Buffer.alloc(54) },
      { tag: 'hmtx', data: Buffer.alloc(8) },
      { tag: 'maxp', data: Buffer.alloc(4) }, // 截断 maxp（要求 >= 6）
    ];
    tables[1].data.writeUInt16BE(1000, 18); // unitsPerEm = 1000

    const numTables = tables.length;
    const header = Buffer.alloc(12 + numTables * 16);
    header.writeUInt32BE(0x00010000, 0);
    header.writeUInt16BE(numTables, 4);

    let offset = header.length;
    const chunks = [header];
    tables.forEach((t, i) => {
      const recOff = 12 + i * 16;
      header.write(t.tag, recOff, 4, 'ascii');
      header.writeUInt32BE(offset, recOff + 8);
      header.writeUInt32BE(t.data.length, recOff + 12);
      chunks.push(t.data);
      offset += t.data.length;
    });

    fs.writeFileSync(ttfPath, Buffer.concat(chunks));
    clearFontCaches();
    assert.throws(() => outlineText({ file: ttfPath, text: 'A' }), /maxp 表长度不足/);
  } finally {
    clearFontCaches();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
