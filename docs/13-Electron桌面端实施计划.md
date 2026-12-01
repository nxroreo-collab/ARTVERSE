# 13 · Electron 桌面端实施计划

> 目标：把现有「本地 Web 版」打包成 Windows 桌面应用，**保留 Web 模式**，前端 16,385 行零重写。
> 基线版本：v0.7（commit `a7550e2`），226 个测试全绿。
> 估算口径：1 人 + AI 协作，含缓冲；不含证书采购等待与 macOS。

---

## 0. 结论

| 项 | 结论 |
|---|---|
| 总工期 | **4–6 周**（24 人日 + 缓冲），分 5 个里程碑 |
| 前端改动 | 约 0（只加一个 `HostAdapter` 与少量入口判断） |
| 后端改动 | 中等（导出启动函数 + 数据目录 + 静态路径），业务路由 0 改动 |
| 最大技术风险 | **Electron 内置 Node 能否直接跑 `node:sqlite` + 原生 TS** → 第 1 天必须验证，有 3 套备选 |
| 交付形态 | Windows 安装包（NSIS）+ 自动更新（GitHub Releases，仓库已就绪） |
| 不做 | macOS、自定义协议、原生 DB 重写、Rust 侧任何东西 |

---

## 1. 目标架构

```
┌─────────────────────── Electron 主进程（Node） ───────────────────────┐
│  main.ts                                                             │
│   ├─ app.getPath('userData')  → ARTVERSE_DATA_DIR                    │
│   ├─ startServer({ port: 0, distDir })  ← 由 server/index.ts 导出的函数 │
│   ├─ BrowserWindow.loadURL('http://127.0.0.1:<随机端口>')             │
│   ├─ IPC：文件对话框 / 打印 / 系统字体目录 / 打开外部链接               │
│   ├─ Menu + Tray + 单实例锁 + 文件关联(.artverse)                     │
│   └─ electron-updater（GitHub Releases）                              │
└──────────────────────────────┬───────────────────────────────────────┘
                               │ 同源 HTTP（复用现有 fetch/相对路径，前端零改动）
┌──────────────────────────────▼───────────────────────────────────────┐
│  渲染进程 = 现有 React 应用（dist/）                                  │
│   window.artverse.isDesktop === true 时启用桌面能力                    │
└──────────────────────────────────────────────────────────────────────┘

Web 模式（保留）：`npm start` → node server/index.ts → 浏览器访问 8787
```

**为什么用「本地 HTTP + 随机端口」而不是 `app://` 自定义协议**
前端全部走相对路径 `fetch('/api/...')`，同源 HTTP 下**一行都不用改**；
自定义协议要改 base URL、处理 CORS、重写 `<img src>` 与上传链路，纯增风险。
代价是端口暴露给本机其它进程 → 用「随机端口 + 每次启动生成的会话令牌」硬化（见 P2）。

---

## 2. 里程碑与验收标准

### P0 · 技术验证 spike（2 天）← **必须先做，决定后续方案**

| # | 验证项 | 通过标准 | 失败时的备选 |
|---|---|---|---|
| 0.1 | Electron 内置 Node 版本 | `npx electron -e "console.log(process.versions.node)"` | 记录版本，用于 0.2 |
| 0.2 | `node:sqlite` 可用性 | 新建库、建表、插入、查询全通 | **A**：改用 `better-sqlite3`（需 electron-rebuild）；**B**：sidecar 跑独立 Node 26；**C**：升级/降级 Electron 大版本 |
| 0.3 | 原生 TS 执行 | `electron server/index.ts` 能跑 | 必然要走 **esbuild 预编译**（见 0.4），这条基本预期不通过 |
| 0.4 | esbuild 打包后端 | `esbuild server/index.ts --bundle --platform=node --format=esm` 产物能在 Electron 里跑起来，`/api/health` 返回 ok | 改用 tsc 编译 + 保留 `node:` 前缀外部依赖 |
| 0.5 | 字体接口 | `/api/fonts` 在 Electron 内返回 151 个字体 | 改为 `fontdb`/系统 API（成本 +1 天） |
| 0.6 | 前端静态服务 | 打包后的 dist 能被 `express.static` 提供，SPA 回退正常 | — |

**P0 产出**：`docs/13a-spike结果.md`，记录 Node 版本、sqlite 是否可用、esbuild 产物大小与启动耗时。
**决策门**：0.2 通过 → 走「同进程 Express」；不通过 → 走 better-sqlite3 或 sidecar，工期 +2–3 天。

---

### P1 · 后端可嵌入（4 天）

| 任务 | 文件 | 验收 |
|---|---|---|
| 1.1 导出 `startServer(options)`，不再在模块顶层 `listen` | `server/index.ts` | CLI 模式行为不变（`npm start` 仍可用） |
| 1.2 静态路径不再依赖 `process.cwd()` | `server/index.ts` | `distDir` 由调用方传入；打包后仍能取到 |
| 1.3 数据目录接受外部注入 | `server/db.ts`（已有 `ARTVERSE_DATA_DIR`） | 传入临时目录时数据落在那 |
| 1.4 端口支持 0（随机）并回报实际端口 | `server/index.ts` | `startServer({port:0})` 返回 `{port}` |
| 1.5 esbuild 构建脚本 | 新增 `scripts/build-server.mjs` | 产出 `dist-server/index.mjs`，大小与依赖清单记录 |
| 1.6 现有 226 个测试仍全绿 | `npm run test:all` | 不变 |

---

### P2 · Electron 外壳 MVP（5 天）

| 任务 | 验收 |
|---|---|
| 2.1 `electron/main.ts`：起服务、开窗口、单实例锁 | 双击开发构建能打开工作台 |
| 2.2 数据目录 = `app.getPath('userData')/data` | 首启自动建库并 seed |
| 2.3 加载态与失败兜底（服务起不来显示错误页 + 日志路径） | 故意占用端口/删目录时给出可读错误 |
| 2.4 **本机访问硬化**：随机端口 + 启动时生成一次性令牌，注入 `localStorage` 并由 Express 中间件校验 | 用浏览器直接访问 `127.0.0.1:<port>` 无法调通 API |
| 2.5 菜单栏（文件/编辑/视图/帮助）+ 常用快捷键转发 | `Ctrl+S/N/O` 不触发浏览器默认行为 |
| 2.6 外部链接用系统浏览器打开 | 分享/审阅链接点开走默认浏览器 |

---

### P3 · 系统能力接入（5 天，这是"桌面端价值"的主体）

| 任务 | 实现 | 验收 |
|---|---|---|
| 3.1 `HostAdapter` 抽象层 | 新增 `src/platform/host.ts`：`dataDir/openFile/saveFileAs/exportToFolder/print/onOpenFile` | Web 模式回落为现有下载/上传；类型上两套实现 |
| 3.2 导出改"另存为" | IPC → 主进程 dialog → 写入用户选择的路径 | 导出 PNG/PDF/ZIP 能选目录，默认记忆上次目录 |
| 3.3 原生打印 | `webContents.print()` + `printToPDF()` | 能选打印机/纸张；PDF 与导出 PDF 尺寸一致 |
| 3.4 导入本地图片（拖拽/菜单） | dialog + `file://` → 上传到本机服务 | 拖 10 张图进画布不卡死 |
| 3.5 文件关联 `.artverse` | `app.setAsDefaultProtocolClient` + 单实例转发 | 双击文件打开对应设计稿 |
| 3.6 最近打开文件 | `app.addRecentDocument` + 菜单 | 菜单可见且能打开 |
| 3.7 托盘（最小化到托盘） | Tray + 菜单 | 关闭窗口不退出（可配置） |

---

### P4 · 打包与分发（5 天）

| 任务 | 验收 |
|---|---|
| 4.1 electron-builder 配置（NSIS、图标、版本号取 package.json） | 产出 `ARTVERSE-Setup-x.y.z.exe` |
| 4.2 打包体积与启动耗时基线记录 | 目标：安装包 < 130MB，冷启动 < 4s |
| 4.3 数据迁移向导：检测旧的 `data/artverse.db`（或备份 zip） | 首启可一键导入并校验条数 |
| 4.4 `electron-updater` + GitHub Releases 发布 | 旧版本能收到更新提示并完成升级 |
| 4.5 代码签名（Windows） | 安装与运行不出现 SmartScreen 未知发布者（**需采购证书**） |
| 4.6 崩溃日志（`crashReporter` 或本地日志文件）+ 帮助菜单"打开日志目录" | 崩溃后可取日志 |

---

### P5 · 桌面专项测试与收尾（3 天）

| 任务 | 验收 |
|---|---|
| 5.1 复用现有 CDP harness：Electron 启动时带 `--remote-debugging-port`，连到渲染进程跑 25 个 E2E | 桌面模式 25/25 通过（同一套断言，不改测试逻辑） |
| 5.2 新增桌面冒烟：启动→新建→画一笔→保存→重启→内容仍在 | 5 条端到端用例 |
| 5.3 视觉基线在 Electron 内重跑（Chromium 版本可能不同） | 差异 ≤0.5%，否则记录并决定是否分两套基线 |
| 5.4 文档：安装/卸载/数据位置/更新/回滚/已知限制 | `docs/14-桌面端使用与运维.md` |

---

## 3. 时间线（含缓冲）

| 周 | 内容 | 里程碑 |
|---|---|---|
| W1 | P0 spike + P1 后端可嵌入 | 后端能在 Electron 里跑通 `/api/health` |
| W2 | P2 外壳 MVP | 双击打开、能编辑、数据落 userData |
| W3 | P3 系统能力（文件/打印/导入/托盘） | "桌面感"成立，导出可另存为 |
| W4 | P4 打包分发（安装器/更新器/迁移） | 内测安装包 |
| W5 | P5 测试收尾 + 修复 + 签名 | 可对外分发 |
| W6 | 缓冲（签名等待、安装异常、真实机器验证） | —— |

**关键路径**：P0 的 `node:sqlite` 验证 → P1 的 `startServer` 导出 → P2 的端口/令牌硬化 → P4 的签名。

---

## 4. 风险与缓解

| 风险 | 概率 | 影响 | 缓解 |
|---|---|---|---|
| Electron 的 Node 不支持 `node:sqlite` | 中 | 工期 +2–3 天 | P0 首日验证；备选 better-sqlite3（需 electron-rebuild）或 sidecar |
| 打包后静态路径/字体路径错 | 高 | 首启白屏 | P1 就移除 `process.cwd()` 依赖；启动自检失败给可读错误页 |
| 本机端口被其它程序访问 API | 中 | 数据泄露（单人本机，风险有限） | 随机端口 + 一次性令牌中间件 |
| 更新器被中间人篡改 | 低 | 严重 | electron-updater 默认校验签名（依赖 4.5 签名到位） |
| Windows SmartScreen 拦截 | 高（无签名时） | 转化率 | 采购 EV 证书；未签名先做内测渠道 |
| 桌面与 Web 功能分叉 | 高 | 长期维护成本 | P3 的 `HostAdapter` 强制抽象；CI 同时跑 Web E2E |
| 视觉基线与 Electron Chromium 版本不一致 | 中 | 视觉测试失效 | 锁定 Electron 大版本；必要时分 `baselines/web` 与 `baselines/electron` |
| 安装包过大 | 中 | 下载体验 | NSIS 压缩 + 排除 devDeps + 不打包 `public/fonts` 重复项；目标 <130MB |

---

## 5. v1 明确不做

- macOS / Linux（签名与字体环境成本翻倍，等 Windows 稳定）
- 自定义协议 `app://`（收益低，改造面大）
- 把后端换成 Rust / better-sqlite3（除非 P0 验证失败）
- 多窗口（v1 单窗口，`Ctrl+N` 开新标签页功能保留在应用内）
- 自动更新灰度、崩溃上报服务（v1 只做本地日志）

---

## 6. 每个里程碑的"可交付物"（对外可演示）

| 里程碑 | 可演示的东西 |
|---|---|
| P0 | 一份 spike 报告 + 结论 |
| P1 | `node server/index.ts` 与 Electron 内嵌两种方式都能起服务 |
| P2 | 一个能打开的窗口，跑真实应用，数据在自己的目录 |
| P3 | "导出 → 选文件夹保存"、"打印 → 选打印机" 两个桌面专属动作 |
| P4 | 一个可安装的 exe + 更新提示 |
| P5 | 226 个测试在两种模式下都绿 |

---

## 7. 现在就能开始的第一步（P0 的具体命令）

```powershell
# 1) 装依赖（仅开发依赖）
npm i -D electron electron-builder esbuild

# 2) 验证 Electron 的 Node 与 sqlite
npx electron -e "console.log(process.versions.node); const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(':memory:'); db.exec('create table t(a)'); console.log('sqlite OK');"

# 3) 验证 esbuild 打包后端
npx esbuild server/index.ts --bundle --platform=node --format=esm --outfile=dist-server/index.mjs --external:node:* --packages=external
node dist-server/index.mjs   # 期望 /api/health 正常
```

三条命令跑完，就能确定 P1 是按"同进程 Express"走，还是切到 better-sqlite3 备选路径。
