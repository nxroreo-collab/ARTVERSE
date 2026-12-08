/**
 * 本地与局域网服务入口：同时提供 /api 接口与（构建后的）前端静态文件。
 * 开发态由 vite 单独跑前端并通过 proxy 转发 /api 到这里。
 *
 * 注意：首行导入 env-bootstrap.ts 以便在所有业务模块读取 process.env 之前加载工作区 .env。
 */
import './lib/env-bootstrap.ts';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, UPLOAD_DIR, closeDatabase } from './db.ts';
import { seedIfEmpty } from './seed.ts';
import { HttpError, errorMiddleware } from './lib/http.ts';
import { parsePositiveInt } from './lib/config.ts';
import { getLanAddresses, isLanBindHost } from './lib/network.ts';
import { createCorsMiddleware, createRateLimiter, securityHeadersMiddleware } from './lib/security.ts';
import { authMiddleware, authRouter, bootstrapAuthFromEnv, getAuthMode, getAuthenticatedSession } from './lib/auth.ts';
import { createSystemRouter, getNetworkRuntimeSettings } from './modules/system.ts';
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

bootstrapAuthFromEnv();

const seeded = seedIfEmpty();
if (seeded.seededTemplates || seeded.seededAssets) {
  console.log(`[seed] 写入内置模板 ${seeded.seededTemplates} 个、示例素材 ${seeded.seededAssets} 个`);
}

const app = express();
app.disable('x-powered-by');
try {
  app.set('trust proxy', getNetworkRuntimeSettings().trustProxy);
} catch (err) {
  console.warn('[config] trust proxy 配置无效，已降级为 false:', err);
  app.set('trust proxy', false);
}
app.use(securityHeadersMiddleware);
app.use(createCorsMiddleware(() => getNetworkRuntimeSettings().corsOrigins));
app.use(express.json({ limit: '20mb' }));

// /api/health 严格保持 { ok, version, dataDir } 三字段契约，供探活与自动化测试使用
app.get('/api/health', (_req, res) => {
  res.json({ data: { ok: true, version: '2.0.0', dataDir: DATA_DIR } });
});

// 访客分享批注轻量限流（防止外网公开链接被刷）
const shareCommentLimiter = createRateLimiter({
  windowMs: 60_000,
  max: parsePositiveInt(process.env.RATE_LIMIT_SHARE_COMMENT_RPM, 30, 5, 500),
  message: '批注提交过于频繁，请稍后再试',
});
app.post('/api/shared/:token/comments', shareCommentLimiter);

// 认证中间件与鉴权路由（口令模式关闭时零拦截；开启时放行 /health /auth /shared /v1）
app.use('/api', authMiddleware);
app.use('/api/auth', authRouter);
app.use('/api/system', createSystemRouter({ app, listenHost: HOST, port: PORT, distDir: DIST }));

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

// 上传文件：开启口令保护时需校验会话；禁止内容嗅探，沙盒 CSP，非图片/字体强制附件下载
const INLINE_UPLOAD_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.svg',
  '.avif',
  '.bmp',
  '.ttf',
  '.otf',
  '.woff',
  '.woff2',
]);

app.use('/uploads', (req, _res, next) => {
  if (req.method === 'OPTIONS') {
    next();
    return;
  }
  if (getAuthMode() === 'passcode' && !getAuthenticatedSession(req)) {
    next(new HttpError(401, 'UNAUTHORIZED', '当前工作区已开启访问口令保护，请先验证登录'));
    return;
  }
  next();
});

app.use(
  '/uploads',
  express.static(UPLOAD_DIR, {
    fallthrough: true,
    maxAge: '7d',
    setHeaders(res, filePath) {
      const ext = path.extname(filePath).toLowerCase();
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
      if (ext === '.svg') {
        res.setHeader('Content-Type', 'image/svg+xml');
      }
      if (!INLINE_UPLOAD_EXTS.has(ext)) {
        res.setHeader('Content-Disposition', 'attachment');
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
    const displayHost = isLanBindHost(HOST) ? '127.0.0.1' : HOST;
    res
      .status(200)
      .type('html')
      .send(
        `<!doctype html><meta charset="utf-8"><title>绘界 ARTVERSE</title>
         <div style="font:15px/1.7 'Microsoft YaHei',sans-serif;max-width:640px;margin:80px auto;color:#0f172a">
           <h1 style="font-size:22px">绘界 ARTVERSE · 本地与局域网版</h1>
           <p>接口已就绪（<code>/api/health</code>），但还没有构建前端。</p>
           <p>开发模式：<code>npm run dev</code> 后访问 <b>http://127.0.0.1:5173</b></p>
           <p>生产模式：先 <code>npm run build</code>，再重启本服务并访问 <b>http://${displayHost}:${PORT}</b></p>
         </div>`,
      );
  });
}

app.use(errorMiddleware);

const server = app.listen(PORT, HOST, () => {
  const lanMode = isLanBindHost(HOST);
  const lanList = lanMode ? getLanAddresses(PORT) : [];
  const runtime = getNetworkRuntimeSettings();
  const authMode = getAuthMode();
  const hasDist = fs.existsSync(DIST);

  console.log('');
  console.log(`  绘界 ARTVERSE · ${lanMode ? '局域网协作服务（本地数据）' : '本机设计服务'}`);
  console.log(`  本机   ${hasDist ? `http://127.0.0.1:${PORT}` : `http://127.0.0.1:${PORT}/api/health（未构建 dist，开发模式请用 npm run dev）`}`);
  if (lanMode) {
    if (lanList.length > 0) {
      for (const item of lanList) {
        const tag = item.recommended ? '★ 推荐' : item.virtual ? '虚拟网卡' : '备选';
        console.log(`  局域网 ${item.url}  (${item.interfaceName} · ${tag})`);
      }
    } else {
      console.log(`  局域网 未检测到活跃的私有网段 IPv4 网卡（监听 ${HOST}:${PORT}）`);
    }
  }
  if (runtime.publicBaseUrl) {
    console.log(`  外网   ${runtime.publicBaseUrl}（已配置 PUBLIC_BASE_URL）`);
  }
  console.log(`  数据   ${DATA_DIR}`);
  console.log(`  保护   ${authMode === 'passcode' ? '已开启工作区口令保护' : '未开启口令（局域网/外网可在 设置 → 网络与访问 一键开启）'}`);
  console.log('');
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    server.close(() => {
      try {
        closeDatabase();
      } catch {
        /* 忽略关闭异常 */
      }
      process.exit(0);
    });
  });
}
