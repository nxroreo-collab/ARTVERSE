/**
 * 系统网络与外网准备配置接口（/api/system）：
 * - GET /api/system/network：返回当前监听状态、真实局域网地址、推荐分享基础地址、工作区数据目录与安全配置
 * - PUT /api/system/network：热更新对外基础地址 / 反代信任 / CORS 白名单，或将监听模式与端口写入工作区 .env
 * - PUT /api/system/auth：开启/关闭工作区访问口令或修改口令（开启时自动为当前操作者签发会话，避免自锁）
 */
import { Router, type Express } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {
  BACKUP_DIR,
  DATA_DIR,
  DB_FILE,
  LOG_DIR,
  RASTER_DIR,
  TMP_DIR,
  UPLOAD_DIR,
  getSystemSetting,
  setSystemSetting,
} from '../db.ts';
import {
  countActiveSessions,
  createAuthSession,
  getAuthMode,
  getAuthenticatedSession,
  hasPasscodeConfigured,
  revokeAllSessions,
  setAuthMode,
  setAuthPasscode,
  setSessionCookie,
  verifyPasscodeHashAsync,
  type AuthMode,
} from '../lib/auth.ts';
import {
  normalizeBaseUrl,
  parseCorsOrigins,
  parseEnvContent,
  parseTrustProxy,
  serializeTrustProxy,
  upsertWorkspaceEnv,
  validateTrustProxyInput,
  type TrustProxyValue,
} from '../lib/config.ts';
import { WORKSPACE_ENV } from '../lib/env-bootstrap.ts';
import { HttpError, asRecord, badRequest, handler, ok, optionalString } from '../lib/http.ts';
import { getLanAddresses, isLanBindHost, resolveShareBaseUrl } from '../lib/network.ts';

const KEY_PUBLIC_BASE_URL = 'network.public_base_url';
const KEY_TRUST_PROXY = 'network.trust_proxy';
const KEY_CORS_ORIGINS = 'network.cors_origins';

export interface NetworkRuntimeSettings {
  publicBaseUrl: string;
  trustProxy: TrustProxyValue;
  corsOrigins: string[];
}

export function getNetworkRuntimeSettings(): NetworkRuntimeSettings {
  const dbBase = getSystemSetting(KEY_PUBLIC_BASE_URL);
  const dbProxy = getSystemSetting(KEY_TRUST_PROXY);
  const dbCors = getSystemSetting(KEY_CORS_ORIGINS);

  let publicBaseUrl = '';
  try {
    publicBaseUrl = normalizeBaseUrl(dbBase !== null ? dbBase : process.env.PUBLIC_BASE_URL);
  } catch {
    publicBaseUrl = '';
  }

  const trustProxy = parseTrustProxy(dbProxy !== null ? dbProxy : process.env.TRUST_PROXY);
  const corsOrigins = parseCorsOrigins(dbCors !== null ? dbCors : process.env.CORS_ORIGINS);
  return { publicBaseUrl, trustProxy, corsOrigins };
}

function readPendingEnvBind(currentHost: string, currentPort: number): { host: string; port: number } {
  const envFile = path.join(process.cwd(), '.env');
  if (!fs.existsSync(envFile)) return { host: currentHost, port: currentPort };
  try {
    const parsed = parseEnvContent(fs.readFileSync(envFile, 'utf8'));
    const host = parsed.HOST?.trim() || currentHost;
    const portNum = Number(parsed.PORT);
    const port = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : currentPort;
    return { host, port };
  } catch {
    return { host: currentHost, port: currentPort };
  }
}

export function createSystemRouter(opts: { app: Express; listenHost: string; port: number; distDir: string }): Router {
  const router = Router();

  router.get(
    '/network',
    handler((req, res) => {
      const runtime = getNetworkRuntimeSettings();
      const lanAddresses = getLanAddresses(opts.port);
      const shareBaseUrl = resolveShareBaseUrl(req, {
        listenHost: opts.listenHost,
        port: opts.port,
        publicBaseUrl: runtime.publicBaseUrl,
        lanAddresses,
      });
      const mode = isLanBindHost(opts.listenHost) ? 'lan' : 'local';
      const pending = readPendingEnvBind(opts.listenHost, opts.port);
      const needRestart = pending.host !== opts.listenHost || pending.port !== opts.port;

      ok(res, {
        listenHost: opts.listenHost,
        port: opts.port,
        mode,
        localUrl: `http://127.0.0.1:${opts.port}`,
        lanAddresses,
        recommendedLanUrl: lanAddresses[0]?.url ?? null,
        shareBaseUrl,
        publicBaseUrl: runtime.publicBaseUrl,
        trustProxy: serializeTrustProxy(runtime.trustProxy),
        corsOrigins: runtime.corsOrigins,
        pendingHost: pending.host,
        pendingPort: pending.port,
        needRestart,
        auth: {
          mode: getAuthMode(),
          hasPasscode: hasPasscodeConfigured(),
          activeSessions: countActiveSessions(),
        },
        workspace: {
          root: process.cwd(),
          dataDir: DATA_DIR,
          dbFile: DB_FILE,
          uploadDir: UPLOAD_DIR,
          rasterDir: RASTER_DIR,
          tmpDir: TMP_DIR,
          backupDir: BACKUP_DIR,
          logDir: LOG_DIR,
          distBuilt: fs.existsSync(path.join(opts.distDir, 'index.html')),
          envFile: WORKSPACE_ENV.file,
          envLoaded: WORKSPACE_ENV.loaded,
        },
        client: {
          ip: (req.ip || req.socket.remoteAddress || '').replace(/^::ffff:/, ''),
          protocol: req.protocol,
          secure: req.secure,
          host: req.get('host') ?? '',
        },
      });
    }),
  );

  router.put(
    '/network',
    handler((req, res) => {
      const body = asRecord(req.body);
      const envUpdates: Record<string, string> = {};

      if (body.publicBaseUrl !== undefined) {
        const raw = optionalString(body, 'publicBaseUrl', 300) ?? '';
        let normalized = '';
        try {
          normalized = normalizeBaseUrl(raw);
        } catch (err) {
          throw badRequest(err instanceof Error ? err.message : '对外基础地址格式不正确');
        }
        setSystemSetting(KEY_PUBLIC_BASE_URL, normalized);
        envUpdates.PUBLIC_BASE_URL = normalized;
      }

      if (body.trustProxy !== undefined) {
        const checked = validateTrustProxyInput(body.trustProxy);
        if (!checked.ok) {
          throw badRequest(checked.reason);
        }
        try {
          opts.app.set('trust proxy', checked.value);
        } catch (err) {
          throw badRequest(err instanceof Error ? err.message : 'trustProxy 配置不被 Express 接受');
        }
        const serialized = serializeTrustProxy(checked.value);
        setSystemSetting(KEY_TRUST_PROXY, serialized);
        envUpdates.TRUST_PROXY = serialized;
      }

      if (body.corsOrigins !== undefined) {
        const origins = parseCorsOrigins(body.corsOrigins as string | string[]);
        setSystemSetting(KEY_CORS_ORIGINS, origins.join(','));
        envUpdates.CORS_ORIGINS = origins.join(',');
      }

      let envSaved = false;
      if (body.accessMode !== undefined) {
        if (body.accessMode !== 'lan' && body.accessMode !== 'local') {
          throw badRequest('accessMode 只能是 lan 或 local');
        }
        envUpdates.HOST = body.accessMode === 'lan' ? '0.0.0.0' : '127.0.0.1';
      }

      if (body.port !== undefined) {
        const portNum = Number(body.port);
        if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
          throw badRequest('端口必须是 1024 ~ 65535 之间的整数');
        }
        envUpdates.PORT = String(portNum);
      }

      if (Object.keys(envUpdates).length > 0 && process.env.NODE_ENV !== 'test') {
        upsertWorkspaceEnv(envUpdates);
        envSaved = true;
      }

      const runtime = getNetworkRuntimeSettings();
      const pending = readPendingEnvBind(opts.listenHost, opts.port);
      const needRestart = pending.host !== opts.listenHost || pending.port !== opts.port;

      ok(res, {
        saved: true,
        envSaved,
        needRestart,
        publicBaseUrl: runtime.publicBaseUrl,
        trustProxy: serializeTrustProxy(runtime.trustProxy),
        corsOrigins: runtime.corsOrigins,
        pendingHost: pending.host,
        pendingPort: pending.port,
      });
    }),
  );

  router.put(
    '/auth',
    handler(async (req, res) => {
      const body = asRecord(req.body);
      const modeRaw = optionalString(body, 'mode', 20);
      const passcode = optionalString(body, 'passcode', 128);
      const currentPasscode = optionalString(body, 'currentPasscode', 128);
      const revokeOthers = body.revokeOthers !== false;

      const currentMode = getAuthMode();
      const isChangingPasscode = passcode !== undefined && passcode !== '';
      const isDisablingPasscode = modeRaw === 'off';
      if (currentMode === 'passcode' && (isChangingPasscode || isDisablingPasscode)) {
        const storedHash = getSystemSetting('auth.passcode_hash');
        if (!currentPasscode || !storedHash || !(await verifyPasscodeHashAsync(currentPasscode, storedHash))) {
          throw new HttpError(403, 'FORBIDDEN', '修改或关闭口令保护需先验证当前口令');
        }
      }

      if (isChangingPasscode) {
        setAuthPasscode(passcode);
      }

      let nextMode: AuthMode = getAuthMode();
      if (modeRaw !== undefined) {
        if (modeRaw !== 'off' && modeRaw !== 'passcode') {
          throw badRequest('mode 只能是 off 或 passcode');
        }
        setAuthMode(modeRaw);
        nextMode = modeRaw;
      }

      // 启用口令或改密时，确保当前操作者持有有效会话，防止把自己踢出管理页
      let currentSession = getAuthenticatedSession(req);
      if (nextMode === 'passcode' && !currentSession) {
        const created = createAuthSession(req, '管理员会话');
        setSessionCookie(res, req, created.token);
        currentSession = created.row;
      }

      if (passcode && revokeOthers) {
        revokeAllSessions(currentSession?.id ?? null);
      }

      if (process.env.NODE_ENV !== 'test') {
        upsertWorkspaceEnv({ AUTH_MODE: nextMode });
      }

      ok(res, {
        mode: nextMode,
        hasPasscode: hasPasscodeConfigured(),
        activeSessions: countActiveSessions(),
      });
    }),
  );

  return router;
}
