# 测试说明

零依赖：全部用 Node 内置的 `node:test` + `node:assert/strict`，没有引入任何新包。

## 目录

```
tests/
├─ unit/                  纯函数单元测试（不起服务、不开浏览器，毫秒级）
├─ api/                   后端接口集成测试（真起 Express + 临时 SQLite，秒级）
├─ baselines/             视觉基线，按平台分目录：win32/（本机）· linux/（CI）
└─ e2e/                   端到端测试（真起服务 + 真开 headless Chrome，分钟级）
   ├─ harness.mjs         E2E 基础设施（隔离环境 / CDP 封装 / 失败截图 / 临时目录清理）
   ├─ editor.test.mjs     编辑器核心 + 转曲 + 智能布局 + 组件变体 + 批量导入文案
   ├─ editor-pro.test.mjs 专业矢量工具（标尺/参考线/网格/线框/钢笔/CAD 数值输入）
   ├─ nested-group.test.mjs 嵌套节点编组与坐标校验
   ├─ design-search.test.mjs 跨画板设计搜索与定位
   ├─ studio.test.mjs     首页多画板制作稿、模板入口与规格导出
   ├─ export.test.mjs     导出对话框 / 格式 / CMYK / 转曲开关 / 真实下载
   ├─ pages.test.mjs      工作台 / 项目 / 模板 / 素材 / 设置 / 分享 / 审阅
   └─ visual.test.mjs     视觉回归（按平台基线的像素对比，CI 由独立 visual job 跑）
```

## 命令

| 命令 | 内容 | 耗时 | 依赖 |
|---|---|---|---|
| `npm test` | 单元 + 接口 | 秒级 | 无 |
| `npm run test:unit` | 只跑单元 | < 1s | 无 |
| `npm run test:api` | 只跑接口 | 数秒 | 无 |
| `npm run test:e2e` | 只跑端到端 | 1–2 分钟 | **需先 `npm run build`** + 本机 Chrome |
| `npm run test:all` | 类型检查 → 单元 → 接口 → 构建 → E2E | 数分钟 | 同上 |

单个文件：

```powershell
node --test tests/unit/schema.test.ts
node --test tests/api/health-designs.test.ts
node --test tests/e2e/editor.test.mjs
```

E2E 必须串行（每个文件各起一套服务与浏览器，避免端口互抢）：

```powershell
node --test --test-concurrency=1 tests/e2e/
```

## 隔离原则

**测试绝不碰你的真实数据。** 三层都遵守：

- 接口测试与 E2E 都用 `ARTVERSE_DB` 指向操作系统临时目录里的独立 `.db`，跑完连 `-wal`/`-shm` 一起删。
- 端口用 `net.listen(0)` 动态取空闲端口，不占用 8787。
- Chrome 用独立 `--user-data-dir` 临时 profile，跑完删除。
- 下载目录也是临时的，断言完就清理。

因此**边跑测试边开着 dev 服务不会互相干扰**。

## 失败时怎么排查

E2E 的每个步骤都包了 `step()`：失败会自动截图到 `docs/screenshots/tests/<tag>-fail-<步骤>.png`，并把页面控制台错误一起拼进报错信息。报错长这样：

```
步骤失败：智能布局
原因：服务端文档里应存在带 layout 的编组（验证 schema 不剥字段）
截图：H:\绘界 ARTVERSE\docs\screenshots\tests\editor-fail-智能布局.png
控制台错误：TypeError: ... | ...
```

看到截图 + 控制台错误，基本能直接定位是 UI 没渲染还是数据没落库。

## 环境变量

| 变量 | 用途 |
|---|---|
| `CHROME_PATH` | 指定浏览器可执行文件；不设则按常见路径自动找 |
| `PORT` / `ARTVERSE_DB` / `ARTVERSE_DATA_DIR` | 由 harness 自动注入临时目录与随机端口，无需手动设置 |
| `AUTH_MODE` / `TRUST_PROXY` 等 | 由 harness 显式覆写为 `AUTH_MODE=off`、`TRUST_PROXY=false` 等隔离值，防止受外部环境影响 |

## 当前结果与门禁

- 运行 `npm run typecheck` 会同时校验业务代码（`tsconfig.json`）与测试代码（`tsconfig.test.json`）。
- 运行 `npm run gate:fast` / `npm run gate:full` 执行本地测试闸门（由 `scripts/test-gate.mjs` 驱动，缺少 `tsc` 或 `vite` 时会直接阻断）。
- CI（`.github/workflows/ci.yml`）会在 Node 22 与 24 上执行类型检查、单元测试、接口测试与前端构建；`e2e` job 在 headless Chrome 中执行功能 E2E 测试（排除 `visual.test.mjs`）；独立的 `visual` job 用固定版本 Chrome 与本仓库的 Linux 基线做像素对比（见下文「视觉回归基线」）。

## 测试反过来抓到并已修复的 bug

这套测试不是"补个门面"，写完就抓出 11 个真问题，全部修复并解除跳过：

| # | 位置 | 问题 |
|---|---|---|
| 1 | `src/render/svg.ts` path 分支 | 从不输出 `id`，导致沿路径文字 `<textPath href="#...">` 引用断链，**沿路径文字实际不生效** |
| 2 | `src/render/svg.ts` path 分支 | 未走 `nodeCommonAttrs`，**path 上的混合模式与效果全部丢失**（rect/text/image 正常） |
| 3 | `src/render/svg.ts` renderText | 段距用「有没有换行」判断，3 段以上只加一次，**多段落间距算错** |
| 4 | `src/editor/ops.ts` alignSelection | 只从顶层找节点，**从图层面板选中的嵌套节点对齐是 no-op** |
| 5 | `src/editor/ops.ts` distributeSelection | 同上，嵌套节点不参与分布 |
| 6 | `src/shared/design-schema.ts` scaleNode | 编组缩放时 `width/height` 不跟着变，字段与内容不一致 |
| 7 | `src/lib/prefs.ts` parseBinding | `Num+`（小键盘加号）被拆成 `Num`，**捕获后永远无法回放** |
| 8 | `server/modules/designs.ts` | `saveVersion:true` 不带 document 时版本号不递增，**写出重复版本号** |
| 9 | `server/modules/designs.ts` | `POST /designs/:id/autosave` 路由根本不存在（契约里有），前端自动保存一直 404 |
| 10 | `server/modules/collab.ts` | 审阅「驳回」不带意见也能通过，业务规则未在接口层强制 |
| 11 | `tests/e2e/harness.mjs`（测试自身） | 起服务时 cwd 指向仓库根，导致 E2E 的 seed/上传**写进用户真实 `data/uploads`** —— 已改为 `ARTVERSE_DATA_DIR` 指向临时目录 |

第 11 条最值得警惕：**测试污染了真实数据目录**。现在跑测试前后 `data/` 的 mtime 与文件数完全不变，临时目录用完即删。

## 视觉回归基线

`tests/e2e/visual.test.mjs` 把一份确定性文档渲染两次并做**像素级对比**：

| 用例 | 渲染路径 | 覆盖 |
|---|---|---|
| `share-doc.png` | 分享页 → 纯 SVG 序列化器 | 渐变/径向渐变/投影/混合模式/星形多边形/贝塞尔路径/非破坏布尔/编组/自动换行文字 |
| `editor-canvas.png` | 编辑器画布 | 缩放定位、画板背景、控件叠加层（选区框不影响裁剪区） |

```powershell
npm run test:visual     # 与「本平台」基线对比（差异 > 0.5% 判失败）
npm run test:baseline   # 有意改外观后重新生成本平台基线
```

### 两套基线（按平台分目录）

像素结果由 **Chrome 版本 + 系统字体** 共同决定，所以基线按 `process.platform` 分目录，互不覆盖：

| 平台 | 基线目录 | 由谁生成 | 用途 |
|---|---|---|---|
| Windows（本地） | `tests/baselines/win32/` | 本机 `npm run test:baseline` | 日常开发回归 |
| Linux（CI） | `tests/baselines/linux/` | GitHub Actions `Visual Baseline` 工作流 | CI 门禁 |

仓库不提交 darwin 基线；macOS 上首次运行会按「本平台基线缺失」报错，到 macOS 本机跑一次 `npm run test:baseline` 生成即可。

### 基线刷新流程

**Windows 本地基线**：确认 `dist/` 是最新构建 → `npm run test:baseline` → 提交 `tests/baselines/win32/*.png`。

**Linux CI 基线**（**不要**在本机硬造，也不要把 win32 基线拷到 linux 目录）：

1. GitHub → Actions → `Visual Baseline` → Run workflow（`chrome-version` 默认 `158.0.8127.107`，正常情况下不用改）。
2. 该工作流只生成不比较，跑完从 run 页面下载 artifact `visual-baselines-linux`（保留 90 天）。
3. 解压后把两张 png 放进 `tests/baselines/linux/` 并提交。
4. 之后 `CI` 的 `visual` job 就会用这套 Linux 基线做像素对比。

CI 视觉失败时，`visual` job 会自动把实际渲染图 `docs/screenshots/tests/<用例>-linux-actual.png` 作为 artifact `visual-diff-screenshots` 上传，下载后与基线并排对比即可定位。

### Chrome 版本固定策略

- CI 用 `browser-actions/setup-chrome@v1` 安装**固定版本** Chrome：`158.0.8127.107`，并通过 `CHROME_PATH` 交给 `tests/e2e/harness.mjs`。
- 版本号写在两处：`.github/workflows/ci.yml` 的 `visual` job 与 `.github/workflows/visual-baseline.yml`，**必须保持一致**——Linux 基线由哪版 Chrome 渲染，CI 就必须用同一版去对比，否则像素差异没有意义。
- 若 `setup-chrome` 安装失败，工作流会回退到 runner 自带 `/usr/bin/google-chrome` 并打 warning；回退浏览器版本通常与基线不一致，**不要把回退跑出来的基线提交**，应先修复固定版本安装。
- **升级 Chrome**：同时改 `ci.yml`、`visual-baseline.yml`（以及本 README 里的版本号）→ 重跑 `Visual Baseline` → 提交新的 Linux 基线；Windows 基线用本机同版本 Chrome 跑 `npm run test:baseline` 重新生成。两边一起提交，避免 CI 与本地互相打架。
- 字体同理：CI 安装 `fonts-dejavu-core` + `fonts-noto-cjk`（CJK 回退），Windows 用系统 Microsoft YaHei；字体变化会让对应平台基线失效，需在该平台重生成。

实现细节：

- **零依赖**：`tests/e2e/png.mjs` 自己解 PNG（IHDR/IDAT + 5 种行过滤器 + colorType 0/2/4/6），用 `node:zlib` inflate，再逐像素比较；不支持隔行/16bit 时直接报错而不是假通过。
- 阈值 **0.5%** 像素差异，容忍抗锯齿抖动。
- 基线缺失时**直接失败**，错误信息写明当前平台、基线目录与生成方式（CI 用 visual-baseline / 本机用 `npm run test:baseline`），不会「第一次自动生成所以永远绿」。
- 已实测确定性：同一环境连跑两次均为 **0.000%**；把渐变起始色改一个值，差异升到 **0.86%（分享页）/ 2.01%（编辑器）** 并被拦下——证明不是空测试。
- 基线依赖 Chrome 版本与系统字体，**换机器/升级浏览器需重新生成**，不追求跨机可移植；平台之间只共享测试代码，不共享基线图片。

## 覆盖了什么（当前）

- **单元**：文档 schema 校验与补全、几何计算、SVG 渲染（渐变/布尔/效果/换行/转义/多画板 id 前缀）、编辑器 ops（布局排布/对齐/分布/编组/重排/替换颜色/组件族）、路径解析、导出纯函数、快捷键匹配。
- **接口**：健康检查、设计稿 CRUD 与版本回滚、**含 layout/family 的文档往返不被 schema 剥字段**、非法文档 400、素材上传/收藏/最近/以图搜图/非法授权 400、模板自定义、批注/分享/审阅/活动/交付包 ZIP、字体列表与轮廓、备份下载。
- **E2E**：画布渲染与选择、文字转曲全链路（DOM → 存库 → 服务端无 text 节点）、新建/编组/撤销、智能布局落库且间距正确、组件变体同族两个变体、导出对话框格式与 CMYK/转曲选项、**真实下载 PNG/ZIP 并校验字节头**、印前检查、各业务页面渲染与主题切换、分享页免登录可看。

## 没覆盖的地方（如实说明）

- **多人实时协作 / 成员权限**：功能本身未实现，自然没有测试。
- **破坏性接口** `POST /api/restore`、`POST /api/reset`：会在临时库上跑但验证价值低且风险高，暂未纳入。
- **真实 PDF 解析**：只校验魔数与前缀，没有做 PDF 结构级解析（渲染正确性靠导出模块自测的 Chrome 截图）。
- **字体渲染差异**：转曲依赖本机字体；测试选的是 Windows 常见字体，换系统可能需调整断言。
- **性能**：没有基准测试。
