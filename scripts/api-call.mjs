#!/usr/bin/env node
/**
 * 手工调本地 API 的安全方式（始终按 UTF-8 发送，避免中文被写坏）。
 *
 *   node scripts/api-call.mjs GET  /api/workbench
 *   node scripts/api-call.mjs GET  /api/designs/d_x
 *   node scripts/api-call.mjs PATCH /api/designs/d_x --json ./payload.json
 *   node scripts/api-call.mjs PATCH /api/designs/d_x --data '{"name":"中文标题"}'
 *   node scripts/api-call.mjs POST  /api/assets/upload --file ./a.png --query license=自有
 *
 * 为什么需要它：Windows PowerShell 5.1 的 `Invoke-RestMethod -Body` 传字符串时
 * 不按 UTF-8 编码，中文字符会被替换成 `?` 并**真的写进数据库**（本项目踩过）。
 * 用这个脚本或 `curl.exe`，不要用 PowerShell 拼 JSON body。
 */
import fs from 'node:fs';
import path from 'node:path';

const EXT_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.zip': 'application/zip',
  '.dxf': 'application/dxf',
};

const args = process.argv.slice(2);
const [method, pathArg] = args;
if (!method || !pathArg) {
  console.error('用法: node scripts/api-call.mjs <METHOD> <PATH> [--json 文件 | --data 字符串 | --file 文件] [--query k=v ...]');
  process.exit(1);
}

const BASE = process.env.ARTVERSE_API ?? `http://127.0.0.1:${process.env.PORT ?? 8787}`;

function flag(name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

const queries = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--query' && args[i + 1]) queries.push(args[i + 1]);
}

let url = `${BASE}${pathArg}`;
if (queries.length) url += (url.includes('?') ? '&' : '?') + queries.join('&');

let body;
const headers = {};
const jsonFile = flag('json');
const inlineData = flag('data');
const filePath = flag('file');
const explicitContentType = flag('content-type');

if (jsonFile) {
  body = fs.readFileSync(jsonFile);
  headers['Content-Type'] = explicitContentType || 'application/json; charset=utf-8';
} else if (inlineData !== undefined) {
  // 关键：显式 UTF-8 编码，绝不依赖 shell 的默认编码
  const parsed = JSON.parse(inlineData);
  body = Buffer.from(JSON.stringify(parsed), 'utf8');
  headers['Content-Type'] = explicitContentType || 'application/json; charset=utf-8';
} else if (filePath) {
  body = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  headers['Content-Type'] = explicitContentType || EXT_MIME[ext] || 'application/octet-stream';
}

const response = await fetch(url, { method: method.toUpperCase(), headers, body });
const text = await response.text();
let pretty = text;
try {
  pretty = JSON.stringify(JSON.parse(text), null, 2);
} catch {
  /* 非 JSON 原样输出 */
}

console.log(`${response.status} ${response.statusText}  ${method.toUpperCase()} ${url}`);
console.log(pretty.length > 8000 ? `${pretty.slice(0, 8000)}\n…（已截断，共 ${pretty.length} 字符）` : pretty);
process.exit(response.ok ? 0 : 1);
