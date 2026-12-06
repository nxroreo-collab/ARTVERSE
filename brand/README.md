# 绘界 ARTVERSE · 品牌标识资产

标记：**渐变圆角方块 + 白色 A**。A 取 ARTVERSE 首字母，方块是「界」（画布边界），渐变是项目的品牌紫→青。

- 设计说明（为什么这么做、几何与留白规则）：[docs/15-品牌标识（LOGO）设计说明.md](../docs/15-品牌标识（LOGO）设计说明.md)
- 一张图看全：[preview.png](preview.png)（由 [board.svg](board.svg) 渲染）

## 目录

| 路径 | 内容 |
|---|---|
| `svg/` | 全部矢量成品，可直接用于印刷 / 网页 / 设计稿 |
| `png/` | 多尺寸位图（16–512）与 `favicon.ico` |
| `preview.png` | 品牌画板（尺寸阶梯、深色底、单色、应用示意） |
| `lib/identity.mjs` | **唯一真相**：色彩、A 的几何、字标字体与度量 |
| `build.mjs` | 由 `lib/` 生成 `svg/*.svg` |
| `board.mjs` | 由 `lib/` 生成品牌画板 `board.svg` |
| `tools/render.py` `tools/export.py` | SVG → PNG / ICO（resvg，不依赖浏览器） |
| `tools/woff2ttf.py` | 把 `public/fonts/*.woff2` 解成 TTF，供出字标轮廓 |
| `fonts/` | 出轮廓用的 Jakarta 700（OFL），说明见 `fonts/NOTICE.md` |
| `out/` | 临时目录（已 gitignore） |

## 资产清单

| 文件 | 用途 | 说明 |
|---|---|---|
| `svg/artverse-mark.svg` | **主标记** | 512 画布、64 网格；界面/物料通用 |
| `svg/artverse-mark-small.svg` | 小尺寸标记 | A 加粗（8/6.8）、圆角 14，用于 ≤32px |
| `svg/artverse-mark-mono.svg` | 单色 | 整块跟随 `currentColor`，A 镂空；丝印/单色印刷 |
| `svg/artverse-mark-flat.svg` | 无底色 A | 渐变 A，用于白底、水印、角标 |
| `svg/artverse-favicon.svg` | favicon | 32 画布光学版本 |
| `svg/artverse-app-icon.svg` | 应用图标 | 满版方形，A 内缩 18% 安全边距 |
| `svg/artverse-logo-h.svg` / `-dark.svg` | 横向锁定 | 标记 + 绘界 + ARTVERSE，浅底/深底 |
| `svg/artverse-logo-v.svg` / `-dark.svg` | 竖排锁定 | 同上，上下结构 |

`png/` 里是上述文件的导出：`artverse-mark-{512,256,128,64,48,32,16}.png`、
`artverse-logo-h@2x.png`、`artverse-logo-v@2x.png`、`favicon-{16,32,48}.png`、`favicon.ico`、
`apple-touch-icon-180.png`。

## 怎么用

**网页**：`index.html` 已挂 `favicon.svg` / `favicon.ico` / `apple-touch-icon.png`（文件在 `public/`）。
应用内需要渲染标记时用 `src/components/Logo.tsx`：

```tsx
import { LogoMark, LogoLockup } from './components/Logo.tsx';

<LogoMark size={36} />                 // 36px 标记
<LogoLockup size={40} dark />          // 标记 + 绘界 + ARTVERSE，深色底
```

**印刷 / 设计稿**：用 `svg/` 里的文件。字标已转曲，不依赖本机字体。

## 硬规则

1. **最小尺寸**：≤32px 一律用 `artverse-mark-small.svg`（或 `LogoMark` 的自动加粗），不要用主标记缩到 16px。
2. **留白**：标记四周至少留「标记宽度 × 0.4」的空；不要往这个范围里塞其他元素。
3. **不要**改渐变方向、改 A 的角度、加描边/投影、拉伸变形、或在花哨背景上直接放标记（用反白或加纯色底板）。
4. 深色底用 `-dark` 版（字标反白、副行灰），单色场景用 `mark-mono`（A 镂空，底色决定观感）。

## 重新生成

```bash
npm run brand:build        # 生成 brand/svg/*.svg 与 brand/board.svg（纯 Node，无额外依赖）
python brand/tools/render.py brand/board.svg brand/preview.png --zoom 1.15   # 画板 PNG
python brand/tools/export.py                                                 # PNG 家族 + ICO
```

`render.py` / `export.py` 依赖 Python 的 `resvg-py`（Rust 版 SVG 渲染器）。
本机已装在 `brand/out/pylib`（gitignore），换机器先：

```bash
python -m pip install --target brand/out/pylib resvg-py fonttools brotli
```

> 为什么不用浏览器截图：本仓库的 headless Chrome 跑在受限沙箱里拿不到命名管道（`mojo platform_channel` 直接 FATAL），
> 所以栅格化走 resvg，纯离屏、无进程间通信。

改颜色 / 改几何 / 改字距，只改 `lib/identity.mjs`，然后重跑上面三步，**不要手改 `svg/` 里的文件**——会被覆盖。
