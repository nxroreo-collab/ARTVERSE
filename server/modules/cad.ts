/**
 * CAD 文件桥接模块（/api/cad）：
 * - GET  /api/cad/capabilities：检测本机 DXF 原生能力与 DWG 转换器（ODA File Converter）可用状态
 * - POST /api/cad/convert-dwg：接收二进制 .dwg 文件（限 50MB），校验文件头后调用本机 ODA File Converter 静默转 ASCII DXF 返回；
 *   若本机未安装转换器，返回结构化 501 指引，避免引入 C++ 原生编译依赖。
 */
import express, { Router } from 'express';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { TMP_DIR } from '../db.ts';
import { badRequest, handler, HttpError, ok } from '../lib/http.ts';

const execFileAsync = promisify(execFile);
const MAX_DWG_BYTES = 50 * 1024 * 1024;

function findOdaConverter(): string | null {
  const envPath = process.env.ODA_CONVERTER_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) return envPath;

  const candidates: string[] = [];
  if (process.platform === 'win32') {
    for (const root of ['C:\\Program Files\\ODA', 'C:\\Program Files (x86)\\ODA']) {
      if (!fs.existsSync(root)) continue;
      try {
        for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            const exe = path.join(root, entry.name, 'ODAFileConverter.exe');
            if (fs.existsSync(exe)) candidates.push(exe);
          }
        }
      } catch {
        /* 忽略无权限目录 */
      }
    }
  } else {
    for (const p of ['/usr/bin/ODAFileConverter', '/usr/local/bin/ODAFileConverter', '/Applications/ODAFileConverter.app/Contents/MacOS/ODAFileConverter']) {
      if (fs.existsSync(p)) candidates.push(p);
    }
  }
  return candidates[0] ?? null;
}

export const cadRouter = Router();

cadRouter.get(
  '/capabilities',
  handler((_req, res) => {
    const converterPath = findOdaConverter();
    ok(res, {
      dxfNative: true,
      dwgConverterAvailable: Boolean(converterPath),
      ...(converterPath ? { converterPath } : {}),
    });
  }),
);

cadRouter.post(
  '/convert-dwg',
  express.raw({ type: () => true, limit: MAX_DWG_BYTES }),
  handler(async (req, res) => {
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (buf.length < 16) throw badRequest('未收到有效的 DWG 文件内容');
    if (buf.length > MAX_DWG_BYTES) throw badRequest('DWG 文件超过 50MB 限制');

    const head = buf.subarray(0, 6).toString('ascii');
    if (!/^AC10\d{2}$/.test(head)) {
      throw badRequest('不是有效的 AutoCAD DWG 二进制文件头（如为 DXF 请直接导入）');
    }

    const converter = findOdaConverter();
    if (!converter) {
      throw new HttpError(
        501,
        'UNSUPPORTED_FORMAT',
        '当前机器未检测到 DWG 转换器（ODA File Converter）。请在 AutoCAD / 中望 CAD / 浩辰 CAD 中「另存为 DXF（R12~2018）」后直接导入，或安装免费 ODA File Converter 并设置环境变量 ODA_CONVERTER_PATH。',
      );
    }

    fs.mkdirSync(TMP_DIR, { recursive: true });
    const tmpRoot = fs.mkdtempSync(path.join(TMP_DIR, 'artverse-dwg-'));
    const inDir = path.join(tmpRoot, 'in');
    const outDir = path.join(tmpRoot, 'out');
    fs.mkdirSync(inDir, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });

    try {
      const dwgFile = path.join(inDir, 'drawing.dwg');
      fs.writeFileSync(dwgFile, buf);
      // ODAFileConverter CLI: <InputDir> <OutputDir> <OutputVersion> <OutputType> <Recurse> <Audit> [Filter]
      await execFileAsync(converter, [inDir, outDir, 'ACAD2018', 'DXF', '0', '1', '*.dwg'], {
        timeout: 45_000,
        windowsHide: true,
      });
      const outFile = path.join(outDir, 'drawing.dxf');
      if (!fs.existsSync(outFile)) {
        throw new HttpError(500, 'INTERNAL_ERROR', 'DWG 转换完成但未生成 DXF 输出文件');
      }
      const dxfBytes = fs.readFileSync(outFile);
      ok(res, {
        dxf: dxfBytes.toString('utf8'),
        dwgVersion: head,
        bytes: dxfBytes.length,
      });
    } finally {
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      } catch {
        /* 忽略临时目录清理错误 */
      }
    }
  }),
);
