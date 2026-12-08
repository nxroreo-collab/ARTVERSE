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
const MAX_DXF_OUTPUT_BYTES = 80 * 1024 * 1024;
const MAX_CONCURRENT_DWG = 2;
let activeDwgJobs = 0;

/** 启动时清理上次异常退出遗留的临时目录 */
function cleanupStaleDwgTempDirs(): void {
  try {
    if (!fs.existsSync(TMP_DIR)) return;
    for (const entry of fs.readdirSync(TMP_DIR, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith('artverse-dwg-')) {
        fs.rmSync(path.join(TMP_DIR, entry.name), { recursive: true, force: true });
      }
    }
  } catch {
    /* 忽略启动清理错误 */
  }
}

cleanupStaleDwgTempDirs();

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
      supportedFormats: ['dxf', 'dwg'],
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

    if (activeDwgJobs >= MAX_CONCURRENT_DWG) {
      throw new HttpError(429, 'TOO_MANY_REQUESTS', '当前 DWG 转换任务较多，请稍后再试');
    }

    activeDwgJobs += 1;
    let tmpRoot = '';
    try {
      await fs.promises.mkdir(TMP_DIR, { recursive: true });
      tmpRoot = await fs.promises.mkdtemp(path.join(TMP_DIR, 'artverse-dwg-'));
      const inDir = path.join(tmpRoot, 'in');
      const outDir = path.join(tmpRoot, 'out');
      await fs.promises.mkdir(inDir, { recursive: true });
      await fs.promises.mkdir(outDir, { recursive: true });

      const dwgFile = path.join(inDir, 'drawing.dwg');
      await fs.promises.writeFile(dwgFile, buf);
      try {
        // ODAFileConverter CLI: <InputDir> <OutputDir> <OutputVersion> <OutputType> <Recurse> <Audit> [Filter]
        await execFileAsync(converter, [inDir, outDir, 'ACAD2018', 'DXF', '0', '1', '*.dwg'], {
          timeout: 45_000,
          windowsHide: true,
        });
      } catch (err) {
        console.error('[cad] DWG 转换子进程失败:', err);
        throw new HttpError(500, 'INTERNAL_ERROR', 'DWG 转换失败，请确认文件未损坏或改用 DXF 格式导入');
      }

      const outFile = path.join(outDir, 'drawing.dxf');
      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(outFile);
      } catch {
        throw new HttpError(500, 'INTERNAL_ERROR', 'DWG 转换完成但未生成 DXF 输出文件');
      }
      if (stat.size > MAX_DXF_OUTPUT_BYTES) {
        throw new HttpError(413, 'PAYLOAD_TOO_LARGE', '转换生成的 DXF 文件超过 80MB 上限，请拆分图纸后重试');
      }
      const dxfBytes = await fs.promises.readFile(outFile);
      ok(res, {
        dxf: dxfBytes.toString('utf8'),
        dwgVersion: head,
        bytes: dxfBytes.length,
      });
    } finally {
      activeDwgJobs = Math.max(0, activeDwgJobs - 1);
      if (tmpRoot) {
        try {
          await fs.promises.rm(tmpRoot, { recursive: true, force: true });
        } catch {
          /* 忽略临时目录清理错误 */
        }
      }
    }
  }),
);
