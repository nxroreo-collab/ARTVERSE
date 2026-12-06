/**
 * 本地服务入口：同时提供 /api 接口与（构建后的）前端静态文件。
 * 开发态由 vite 单独跑前端并通过 proxy 转发 /api 到这里。
 */
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, UPLOAD_DIR } from './db.ts';
import { seedIfEmpty, seedIconsIfMissing } from './seed.ts';
import { errorMiddleware } from './lib/http.ts';
import { designsRouter } from './modules/designs.ts';
import { projectsRouter } from './modules/projects.ts';
import { templatesRouter } from './modules/templates.ts';
import { assetsRouter } from './modules/assets.ts';
import { workbenchRouter } from './modules/workbench.ts';
import { collabRouter } from './modules/collab.ts';
import { backupRouter } from './modules/backup.ts';
import { fontsRouter } from './modules/fonts.ts';
import { brandsRouter } from './modules/brands.ts';
import { aiRouter } from './modules/ai.ts';
import { rasterRouter } from './modules/raster.ts';
import { cadRouter } from './modules/cad.ts';
import { openapiManageRouter, v1Router } from './modules/openapi.ts';

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '127.0.0.1';
const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist');

const seeded = seedIfEmpty();
if (seeded.seededTemplates || seeded.seededAssets) {
  console.log(`[seed] 写入内置模板 ${seeded.seededTemplates} 个、示例素材 ${seeded.seededAssets} 个`);
}
// 内置图标/贴纸按 id 幂等补齐（老库升级后也能拿到内容库）
const icons = seedIconsIfMissing();
if (icons.seededIcons || icons.seededStickers) {
  console.log(`[seed] 补齐内置图标 ${icons.seededIcons} 个、贴纸 ${icons.seededStickers} 个`);
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '20mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ data: { ok: true, version: '2.0.0', dataDir: DATA_DIR } });
});

app.use('/api/workbench', workbenchRouter);
app.use('/api/projects', projectsRouter);
app.use('/api/templates', templatesRouter);
app.use('/api/assets', assetsRouter);
app.use('/api/designs', designsRouter);
app.use('/api/brands', brandsRouter);
app.use('/api/ai', aiRouter);
app.use('/api/raster', rasterRouter);
app.use('/api/cad', cadRouter);
app.use('/api/openapi', openapiManageRouter);
app.use('/api/v1', v1Router);
app.use('/api', collabRouter);
app.use('/api', backupRouter);
app.use('/api', fontsRouter);

// 上传文件：禁止内容嗅探，SVG 单独收紧 CSP，避免被当作脚本执行
app.use(
  '/uploads',
  express.static(UPLOAD_DIR, {
    fallthrough: true,
    maxAge: '7d',
    setHeaders(res, filePath) {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
      if (filePath.toLowerCase().endsWith('.svg')) {
        res.setHeader('Content-Type', 'image/svg+xml');
      }
    },
  }),
);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: '接口不存在' } });
});

if (fs.existsSync(DIST)) {
  app.use(express.static(DIST, { index: false, maxAge: '1h' }));
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/uploads')) return next();
    res.sendFile(path.join(DIST, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res
      .status(200)
      .type('html')
      .send(
        `<!doctype html><meta charset="utf-8"><title>绘界 ARTVERSE</title>
         <div style="font:15px/1.7 'Microsoft YaHei',sans-serif;max-width:640px;margin:80px auto;color:#0f172a">
           <h1 style="font-size:22px">绘界 ARTVERSE · 本地版</h1>
           <p>接口已就绪（<code>/api/health</code>），但还没有构建前端。</p>
           <p>开发模式：<code>npm run dev</code> 后访问 <b>http://127.0.0.1:5173</b></p>
           <p>生产模式：先 <code>npm run build</code>，再重启本服务并访问 <b>http://${HOST}:${PORT}</b></p>
         </div>`,
      );
  });
}

app.use(errorMiddleware);

const server = app.listen(PORT, HOST, () => {
  console.log('');
  console.log('  绘界 ARTVERSE · 本地设计工具');
  console.log(`  接口   http://${HOST}:${PORT}/api/health`);
  console.log(`  界面   ${fs.existsSync(DIST) ? `http://${HOST}:${PORT}` : '开发模式请用 npm run dev（http://127.0.0.1:5173）'}`);
  console.log(`  数据   ${DATA_DIR}`);
  console.log('');
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
  });
}
