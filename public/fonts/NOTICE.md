# 自托管字体说明

本目录字体用于 UI 界面（不用于用户设计稿渲染），自托管以避免运行时依赖外网 CDN。

| 文件前缀 | 字体 | 字重 | 子集 | 许可 |
|---|---|---|---|---|
| `figtree-*` | Figtree | 400 / 500 / 600 / 700 | latin, latin-ext | SIL Open Font License 1.1 |
| `jakarta-*` | Plus Jakarta Sans | 500 / 600 / 700 | latin, latin-ext | SIL Open Font License 1.1 |

## 为什么用这两个

《Canva 风格 UI 设计文档》指定 Canva Sans 为品牌字体，但 Canva Sans 未开放授权。
文档给出的开源替代链是 `Figtree → Inter → system-ui`，因此正文用 **Figtree**、
标题层级用更圆润的 **Plus Jakarta Sans**。

OFL-1.1 允许自由使用、修改与再分发（包括自托管），要求保留版权与许可声明。
完整许可证文本与上游项目：

- Figtree — https://github.com/erikdkennedy/figtree （SIL OFL 1.1）
- Plus Jakarta Sans — https://github.com/tokotype/PlusJakartaSans （SIL OFL 1.1）
- 字体文件经 Google Fonts 的 css2 API 取得：https://fonts.google.com/

## 中文

两个字体均不含 CJK 字形。中文由系统字体承接（微软雅黑 / 苹方 / Noto Sans CJK），
浏览器按字符自动回退，无需额外配置。因此 UI 的中文观感取决于本机系统字体。
