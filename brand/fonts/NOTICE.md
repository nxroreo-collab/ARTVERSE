# LOGO 用字体说明

`brand/fonts/` 只放**生成字标轮廓**需要的字体文件，不进页面加载（页面字体在 `public/fonts/`）。

| 文件 | 字体 | 用途 | 许可 |
|---|---|---|---|
| `PlusJakartaSans-700-latin.ttf` | Plus Jakarta Sans 700（latin 子集） | 字标「ARTVERSE」 | SIL Open Font License 1.1 |

来源：`public/fonts/jakarta-700-latin.woff2` 经 `fontTools` 解压转 TTF（woff2 → ttf），
轮廓与页面里实际渲染的字形完全一致。重新生成：

```bash
python brand/tools/woff2ttf.py public/fonts/jakarta-700-latin.woff2 brand/fonts/PlusJakartaSans-700-latin.ttf
```

## 中文「绘界」

中文字标取自**系统字体 等线 Bold（`C:\Windows\Fonts\Dengb.ttf`）**，不随仓库分发。
`brand/lib/identity.mjs` 按 `等线粗 → 雅黑粗 → 黑体` 的顺序回退，找不到时用后两者并对字形做同样处理。

> **授权提醒**：等线 / 微软雅黑是随 Windows 授权的字体，其**字形轮廓**在对外商用分发上并不等同于 OFL。
> 当前仓库是个人本地项目、GitHub 为 public，风险低；若将来做商业发行，
> 建议把中文字标换成 OFL 字体（思源黑体 / Noto Sans SC）后重跑 `node brand/build.mjs`，
> 只需改 `brand/lib/identity.mjs` 里的 `CJK_FONTS` 一行。
