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

    const filename = `${id}.${ext}`;
    const full = path.join(RASTER_DIR, filename);
    fs.writeFileSync(full, buf);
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
