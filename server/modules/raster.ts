/**
 * 像素绘图层持久化接口（Raster Layer Storage）：
 * - PUT /api/raster/:id：接收 DataURL（PNG/WebP）并落盘到 data/uploads/raster/<id>.png
 * - GET /api/raster/:id：直接返回二进制像素图像，带严格文件名校验防路径穿越
 */
import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { RASTER_DIR } from '../db.ts';
import { asRecord, badRequest, handler, notFound, ok } from '../lib/http.ts';

const SAFE_ID = /^[a-zA-Z0-9_-]{3,80}$/;

export const rasterRouter = Router();

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function isValidRasterMagic(buf: Buffer, ext: 'png' | 'webp'): boolean {
  if (ext === 'png') {
    return buf.length >= 8 && buf.subarray(0, 8).equals(PNG_MAGIC);
  }
  return (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  );
}

rasterRouter.put(
  '/:id',
  handler((req, res) => {
    const id = req.params.id;
    if (!SAFE_ID.test(id)) throw badRequest('非法的像素图层 ID');
    const body = asRecord(req.body);
    const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
    const match = dataUrl.match(/^data:image\/(png|webp);base64,([A-Za-z0-9+/=\s]+)$/);
    if (!match) throw badRequest('仅支持 base64 PNG/WebP 像素图层数据');

    const ext = match[1] === 'webp' ? 'webp' : 'png';
    const buf = Buffer.from(match[2], 'base64');
    if (buf.length > 15 * 1024 * 1024) throw badRequest('单个像素图层不能超过 15MB');
    if (!isValidRasterMagic(buf, ext)) {
      throw badRequest(`文件内容与声明的 ${ext.toUpperCase()} 格式不匹配`);
    }

    const filename = `${id}.${ext}`;
    const full = path.join(RASTER_DIR, filename);
    const tmpFull = `${full}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpFull, buf);
    try {
      fs.renameSync(tmpFull, full);
    } catch (err) {
      try {
        if (fs.existsSync(tmpFull)) fs.unlinkSync(tmpFull);
      } catch {
        // 忽略临时文件清理失败
      }
      throw err;
    }

    // 清理另一扩展名的旧文件，防止 GET 时优先命中过期图层
    const otherExt = ext === 'png' ? 'webp' : 'png';
    const otherFull = path.join(RASTER_DIR, `${id}.${otherExt}`);
    try {
      if (fs.existsSync(otherFull)) fs.unlinkSync(otherFull);
    } catch {
      // 忽略旧文件清理失败
    }

    ok(res, { id, src: `/api/raster/${encodeURIComponent(id)}?v=${Date.now()}`, bytes: buf.length });
  }),
);

rasterRouter.get(
  '/:id',
  handler((req, res) => {
    const id = req.params.id;
    if (!SAFE_ID.test(id)) throw badRequest('非法的像素图层 ID');
    for (const ext of ['png', 'webp']) {
      const full = path.join(RASTER_DIR, `${id}.${ext}`);
      if (fs.existsSync(full)) {
        res.setHeader('Content-Type', ext === 'webp' ? 'image/webp' : 'image/png');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.sendFile(full);
        return;
      }
    }
    throw notFound('像素图层');
  }),
);
