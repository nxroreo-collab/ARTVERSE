/**
 * ESM 启动引导模块：必须在 server/index.ts 与 server/db.ts 的最顶部引入，
 * 确保任意业务模块读取 process.env 之前，工作区根目录的 .env 已完成加载。
 */
import { loadWorkspaceEnv } from './config.ts';

export const WORKSPACE_ENV = loadWorkspaceEnv();
