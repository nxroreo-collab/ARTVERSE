# 04 · 设计文档与 Schema 契约

> 基线版本 `BASELINE-2026.12.01-v1`｜对应方案：《AI广告设计平台建设方案》3.3、3.4、6.3
> **本文是整个平台的技术地基。** 编辑器、AI 中枢、模板库、批量设计、导出管线、开放 API 全部依赖这一份契约。
> 契约一旦上线，改动成本 = 全链路回归。所以它必须先于编辑器冻结。

---

## 1. 为什么它是最重要的东西

方案 6.3 只给了结构示意图：

```
DesignDocument
 ├── Canvas
 ├── Pages
 ├── Layers
 ├── Elements（Text / Shape / Image / Path / Group）
 ├── Assets
 ├── Styles
 └── Metadata
```

方向对，但**示意图不能当契约用**。真实工程里必须回答：

1. 坐标是绝对还是相对？单位是 mm 还是 px？层级顺序怎么表达？
2. 文字的自动换行谁负责——浏览器还是文档模型？
3. 图片引用的是 URL 还是资产 ID？迁移时怎么重写？
4. 渐变、蒙版、阴影、混合模式怎么存才不丢信息？
5. 模板变量（`{{店名}}`）挂在文档里还是模板表里？
6. AI 出的 spec 和最终的 document 是什么关系？
7. schema 升版后，库里 10 万份旧文档怎么办？

本文逐一给出答案。

---

## 2. 三个对象，各司其职

| 对象 | 是什么 | 谁产生 | 谁消费 |
|---|---|---|---|
| **`DesignBrief`** | 需求的结构化理解（尺寸、行业、卖点、风格、禁忌） | LLM | 模板检索、素材检索、布局规划 |
| **`DesignSpec`** | **声明式布局意图**，不含任何绝对坐标 | LLM | 布局编译器 |
| **`DesignDocument`** | **完整几何的 scene graph**，唯一可存储、可渲染、可导出的形态 | 布局编译器 / 编辑器 | 渲染器、导出器、编辑器、API |

```
自然语言 ──LLM──> DesignBrief ──检索──> 候选模板/素材
                        │
                        └────LLM────> DesignSpec ──编译器──> DesignDocument ──> 编辑器/PDF
```

**铁律**：`DesignDocument` 是唯一的可存储形态。`DesignSpec` 从不入库、从不直接渲染、不进编辑器。它是"中间语言"，用完即弃（仅存 hash 用于复盘）。

这条铁律带来的好处：**AI 改了生成策略，不需要迁移任何历史数据。**

---

## 3. `DesignDocument` 契约（v1）

### 3.1 顶层结构

```ts
export interface DesignDocument {
  /** 固定标识，用于类型判断与分发 */
  schema: 'artverse.design';
  /** 文档结构版本，与数据库迁移解耦 */
  schemaVersion: 1;

  /** 画布级设置（多页共享） */
  canvas: CanvasSettings;
  /** 页面数组，打印类设计通常 1 页，画册可达 30+ 页 */
  pages: Page[];

  /** 设计 token（颜色/文字样式/效果），元素通过引用名使用 */
  styles: StyleTokens;

  /** 文档引用的所有外部资产（图片、字体、矢量图） */
  assets: AssetRef[];

  metadata: DocumentMetadata;
}
```

### 3.2 画布与页面

```ts
export type Unit = 'mm' | 'cm' | 'in' | 'pt' | 'px';

export interface CanvasSettings {
  /** 文档内部计算的基准单位。写入时固定为 mm，读取时按需换算 */
  unit: Unit;
  /** 编辑期色彩空间恒为 rgb；cmyk 为导出目标，不改变文档数据 */
  colorSpace: 'rgb';
  /** 目标导出色彩空间 */
  exportColorSpace: 'rgb' | 'cmyk';
  /** 位图基准分辨率，用于 PDF 导出时的重采样判断 */
  dpi: number;

  /** 出血值（各边，正整数，单位同 unit） */
  bleed: { top: number; right: number; bottom: number; left: number };
  /** 安全区内边距（各边） */
  safeArea: { top: number; right: number; bottom: number; left: number };
  /** 是否在导出时绘制裁切线 */
  cropMarks: boolean;
  /** 是否显示出血框（仅编辑期） */
  showBleed: boolean;
}

export interface Page {
  id: string;
  name: string;
  /** 成品尺寸（不含出血） */
  width: number;
  height: number;
  background: Paint | null;
  /** 根级节点，数组顺序即 z-index（后者在上） */
  nodes: SceneNode[];
  /** 可选的显式图层分组元信息，用于图层面板展示；不参与渲染 */
  layerMeta?: Array<{ id: string; name: string; collapsed: boolean }>;
  /** 辅助线，仅编辑期 */
  guides?: Guide[];
}

export interface Guide {
  id: string;
  axis: 'x' | 'y';
  position: number;
  color?: string;
  locked?: boolean;
}
```

**关键决策 1：单位统一用 `mm`。**
广告行业的核心场景（喷绘、写真、门头、展架）全部以毫米/厘米沟通。内部统一 mm，`px`/`pt` 只在边界换算。
`1in = 25.4mm`，`1pt = 25.4/72 mm`，`1px @96dpi = 25.4/96 mm`。换算集中在一个模块，**不允许散落在业务代码里**。

**关键决策 2：`colorSpace` 恒为 `'rgb'`。**
文档数据永远是 RGB。CMYK 是导出阶段的目标，由 PDF 管线处理。**在文档里存 CMYK 数值会导致每次编辑都发生色域往返损失。** 编辑器内显示的 CMYK 数字是"参考值"（由 ICC 查表得出，只读）。

### 3.3 节点（SceneNode）

所有节点共享一个基类，用 `type` 判别。

```ts
export interface BaseNode {
  /** 全局唯一，格式 `n_` + ULID，创建后永不改变 */
  id: string;
  type: NodeType;
  /** 面板显示名，用户可改 */
  name?: string;

  /** 包围盒左上角（相对父容器，父为页面时相对页面左上角） */
  x: number;
  y: number;
  width: number;
  height: number;
  /** 绕自身中心旋转，角度制，正值为顺时针 */
  rotation?: number;
  /** 翻转（镜像），与 rotation 组合成最终变换矩阵 */
  flipX?: boolean;
  flipY?: boolean;

  /** 不透明度 0~1，默认 1 */
  opacity?: number;
  visible?: boolean;
  locked?: boolean;
  /** 混合模式，映射到 SVG / PDF 的对应语义 */
  blendMode?: BlendMode;

  /** 作为父级时裁剪子节点到本节点包围盒 */
  clipContent?: boolean;

  effects?: Effect[];
  /** 自由扩展位：AI 溯源、模板来源、业务标记。不参与渲染 */
  metadata?: Record<string, unknown>;
}

export type NodeType =
  | 'group' | 'rect' | 'ellipse' | 'polygon' | 'line' | 'path'
  | 'text' | 'image' | 'qr' | 'barcode';
```

**关键决策 3：用 `x/y/width/height/rotation` 而不是裸 matrix。**
- 属性面板直接可编辑，用户能看懂；
- 对齐/吸附计算只需 bbox 运算，不用矩阵分解；
- 负缩放（翻转）用 `flipX/flipY` 显式表达，避免矩阵分解的正负歧义；
- 导入外部 SVG 时若遇到非正交变换（斜切），退化为保留 `matrix` 字段（见 3.7）。

### 3.4 具体节点类型

```ts
export interface GroupNode extends BaseNode {
  type: 'group';
  children: SceneNode[];
}

export interface ShapeNode extends BaseNode {
  type: 'rect' | 'ellipse' | 'polygon' | 'line';
  fill: Paint | null;
  stroke: Stroke | null;
  /** rect 专用：四角圆角，单位同文档 */
  cornerRadius?: [number, number, number, number];
  /** polygon 专用 */
  sides?: number;
  /** line 专用 */
  lineCap?: 'butt' | 'round' | 'square';
}

export interface PathNode extends BaseNode {
  type: 'path';
  /** SVG path data，作为路径的唯一真相 */
  d: string;
  fill: Paint | null;
  stroke: Stroke | null;
  fillRule?: 'nonzero' | 'evenodd';
  /** 布尔运算的结果来源，用于追溯/二次编辑 */
  boolOp?: { op: 'union' | 'subtract' | 'intersect' | 'exclude'; sources: string[] };
}

export interface TextStyle {
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  fontStyle?: 'normal' | 'italic';
  /** 行高倍数，相对 fontSize */
  lineHeight?: number;
  letterSpacing?: number;
  /** 字距微调（印刷用），单位 em 的千分之一 */
  tracking?: number;
  align?: 'left' | 'center' | 'right' | 'justify';
  verticalAlign?: 'top' | 'middle' | 'bottom';
  /** 大小写转换，渲染期应用，不改原文 */
  textTransform?: 'none' | 'uppercase' | 'lowercase';
  underline?: boolean;
  strikethrough?: boolean;
}

export interface TextNode extends BaseNode {
  type: 'text';
  /** 纯文本内容。富文本走 runs */
  text: string;
  /** 富文本分段；存在时忽略 text 的样式继承，逐段应用 */
  runs?: Array<{ start: number; end: number; style: Partial<TextStyle> }>;
  style: TextStyle;
  fill: Paint;
  stroke?: Stroke | null;
  /** 宽度是否随内容自适应。true 时不换行，框随文字增长 */
  autoWidth?: boolean;
  autoHeight?: boolean;
  /** 文字沿路径：指向同页某 PathNode 的 id；设置后忽略 x/y 定位 */
  pathId?: string;
  pathStartOffset?: number;
  /** 溢出策略：打印物料默认 clip，必须先过 preflight */
  overflow?: 'clip' | 'visible' | 'shrink';
}

export interface ImageNode extends BaseNode {
  type: 'image';
  /** 指向 assets[].id */
  assetId: string;
  /** 填充方式 */
  fit: 'cover' | 'contain' | 'fill';
  /** 裁剪框，归一化 0~1，相对原图 */
  crop?: { x: number; y: number; width: number; height: number };
  /** 圆角蒙版 */
  cornerRadius?: [number, number, number, number];
  /** 图像调整 */
  adjustments?: { brightness?: number; contrast?: number; saturation?: number; blur?: number };
}

export interface QrNode extends BaseNode {
  type: 'qr';
  content: string;
  /** 纠错级别 */
  level?: 'L' | 'M' | 'Q' | 'H';
  fgColor?: string;
  bgColor?: string;
  /** 中心嵌入 LOGO 的资产 id */
  logoAssetId?: string;
}

export interface BarcodeNode extends BaseNode {
  type: 'barcode';
  format: 'code128' | 'ean13' | 'code39';
  value: string;
  showText?: boolean;
}
```

**关键决策 4：`text` 是纯文本 + `runs` 分段样式，不是 HTML。**
存 HTML 会立刻引入 XSS、样式漂移、SVG 导出失真三个问题。`runs` 用偏移量表达分段，导出时重建 `<tspan>`。

**关键决策 5：`path` 用 `d` 字符串做唯一真相，不存 anchors 数组。**
`d` 是 SVG 与 PDF 都能直接消费的标准表示。节点编辑时：`d` → 解析为 anchors（缓存）→ 用户拖动 → 重新生成 `d`。
存 anchors 数组会导致与 `d` 双真相，导入外部 SVG 时无法无损往返。

**关键决策 6：`autoWidth/autoHeight` 必填考量。**
打印场景下**文字框尺寸必须明确**，否则 PDF 排版在不同环境会跑版。规则：`autoHeight: true` 时高度由渲染引擎按行数计算并存回 `height`（保存时固化），不允许"永远不落值"。

### 3.5 绘制属性

```ts
export type Paint =
  | { kind: 'solid'; color: string; opacity?: number }
  | { kind: 'linear'; angle: number; stops: GradientStop[] }
  | { kind: 'radial'; cx: number; cy: number; r: number; stops: GradientStop[] }
  | { kind: 'image'; assetId: string; fit: 'cover' | 'repeat'; opacity?: number }
  | { kind: 'pattern'; assetId: string; scale?: number }
  | { kind: 'token'; token: string };  // 引用 styles.colors

export interface GradientStop { offset: number; color: string; opacity?: number }

export interface Stroke {
  paint: Paint;
  width: number;
  align?: 'center' | 'inside' | 'outside';
  cap?: 'butt' | 'round' | 'square';
  join?: 'miter' | 'round' | 'bevel';
  dash?: number[];
  /** 描边转路径（印刷前处理需要） */
  outlined?: boolean;
}

export type BlendMode =
  | 'normal' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten'
  | 'color-dodge' | 'color-burn' | 'hard-light' | 'soft-light'
  | 'difference' | 'exclusion' | 'hue' | 'saturation' | 'color' | 'luminosity';

export type Effect =
  | { kind: 'shadow'; x: number; y: number; blur: number; color: string; spread?: number; inset?: boolean }
  | { kind: 'blur'; radius: number }
  | { kind: 'inner-glow'; blur: number; color: string }
  | { kind: 'outline'; width: number; color: string };
```

**关键决策 7：`Paint` 支持 `token` 间接引用。**
品牌中心要求"改标准色，全平台物料跟着变"。如果元素直接存 `#FF0000`，就只能遍历替换。
`{ kind: 'token', token: 'brand.primary' }` 让品牌改色一次生效，且 AI 生成时天然引用品牌规范（方案 5.3 的要求）。

### 3.6 样式 token 与资产

```ts
export interface StyleTokens {
  colors: Record<string, string>;
  textStyles: Record<string, Partial<TextStyle>>;
  effects: Record<string, Effect[]>;
}

export interface AssetRef {
  id: string;
  kind: 'image' | 'vector' | 'font' | 'logo';
  /** S3 对象键，形如 org/{orgId}/assets/{assetId}/{hash}.png */
  s3Key: string;
  mimeType: string;
  /** 原图尺寸，用于 dpi 判断与裁剪计算 */
  width?: number;
  height?: number;
  /** 文件大小，用于导出体积预估 */
  bytes?: number;
  /** 字体专用 */
  font?: {
    family: string;
    weight: number;
    style: 'normal' | 'italic';
    /** 是否允许嵌入 PDF（版权字段，来自字库授权声明） */
    embeddable: boolean;
  };
  license?: { type: 'owned' | 'licensed' | 'cc0' | 'platform'; expiresAt?: string };
}

export interface DocumentMetadata {
  title?: string;
  orgId: string;
  projectId?: string;
  customerId?: string;
  tags?: string[];
  /** 成品尺寸的人类可读描述，如 "60×90cm 海报" */
  sizeLabel?: string;
  /** 生成溯源：用于复盘与成本归因 */
  ai?: {
    briefHash: string;
    specHash: string;
    templateId?: string;
    provider: string;
    model: string;
    seed?: number;
    generatedAt: string;
  };
  /** 模板变量绑定结果的快照，便于批量重跑 */
  bindings?: Record<string, string | number>;
  /** 设计规范检查白名单（品牌中心） */
  brandId?: string;
}
```

### 3.7 兼容逃生口

外部 SVG / PDF 导入必然遇到契约表达不了的变换。规则：

```ts
export interface BaseNode {
  // ...
  /** 逃生口：外部导入的非正交变换（斜切/复合矩阵）直接存 SVG matrix(a,b,c,d,e,f)。
      存在时忽略 x/y/width/height/rotation，且标记 imported:true，属性面板降级为只读显示。 */
  matrix?: [number, number, number, number, number, number];
  imported?: boolean;
}
```

**原则**：宁可标记"这个元素只能用矩阵表达"，也不为了统一而丢失原始几何。
导入时无法映射的效果（CDR/AI 专有滤镜）渲染为位图并标记 `flattened: true`，同时在 UI 明确告知"此元素已栅格化"。

---

## 4. `DesignSpec` 契约（v1）

### 4.1 设计意图：只描述"要什么"，不描述"在哪"

```ts
export interface DesignSpec {
  schema: 'artverse.spec';
  schemaVersion: 1;

  brief: DesignBrief;
  layout: LayoutIntent;
  content: ContentPlan;
  style: StyleIntent;
  assetPlan: AssetPlan;
  constraints: SpecConstraints;
}
```

### 4.2 DesignBrief

```ts
export interface DesignBrief {
  /** 物料品类，驱动版式原型选择 */
  category: 'poster' | 'flyer' | 'rollup' | 'banner' | 'doorhead' | 'lightbox'
          | 'menu' | 'price-list' | 'coupon' | 'business-card' | 'brochure'
          | 'social-post' | 'ecommerce' | 'certificate' | 'other';
  industry?: string;
  /** 成品尺寸。LLM 输出后必须与用户指定值比对，不一致则以用户为准 */
  size: { width: number; height: number; unit: Unit };
  /** 核心信息，一句话 */
  keyMessage: string;
  /** 必含文字（价格、日期、地址、电话、二维码内容） */
  mandatoryTexts?: string[];
  /** 卖点/辅助信息 */
  supportingPoints?: string[];
  /** 受众 */
  audience?: string;
  /** 风格关键词 */
  mood?: string[];
  /** 禁忌（不能出现的颜色/元素/用语） */
  avoid?: string[];
  /** 品牌绑定 */
  brandId?: string;
}
```

### 4.3 LayoutIntent —— 编译器真正消费的东西

```ts
export interface LayoutIntent {
  /** 版式原型。编译器为每个原型内置一套布局算法 */
  archetype:
    | 'hero-top'      // 上图下文，海报最常见
    | 'hero-fullbleed'// 满版背景图 + 浮层文字
    | 'split'         // 左右分栏
    | 'centered'      // 居中对称，节庆/党建
    | 'grid-promo'    // 网格促销，菜单/价目表
    | 'diagonal'      // 斜切动感，年轻促销
    | 'banded'        // 横向色块分段
    | 'frame';        // 边框包围，名片/证书

  /** 栅格意图（相对比例，不是绝对像素） */
  grid: {
    /** 栏数，1~6 */
    columns: number;
    /** 外边距占短边比例，0~0.15 */
    marginRatio: number;
    /** 栏间距占短边比例 */
    gutterRatio: number;
  };

  /** 区域序列：按顺序纵向堆叠，权重决定高度分配 */
  regions: RegionIntent[];

  /** 背景策略 */
  background: {
    strategy: 'solid' | 'gradient' | 'image' | 'pattern' | 'generated';
    /** 主色占画面比例上限，防止 AI 把整张图刷成一个色 */
    maxCoverage: number;
  };
}

export interface RegionIntent {
  /** 语义角色 —— 决定元素的字号、字重、位置、可用字体族 */
  role:
    | 'logo' | 'headline' | 'subheadline' | 'sellingPoints' | 'price'
    | 'promoBadge' | 'infoBar' | 'qr' | 'heroImage' | 'decoration' | 'spacer';

  /** 相对高度权重（仅在纵向堆叠时有效） */
  weight: number;
  /** 水平对齐 */
  align: 'left' | 'center' | 'right';
  /** 强调层级 1=最强 */
  emphasis: 1 | 2 | 3;

  /** 该区域绑定的文案槽位，对应 ContentPlan.slots 的 key */
  slot?: string;
  /** 该区域需要的素材角色，对应 AssetPlan.roles 的 key */
  assetRole?: string;
}
```

### 4.4 ContentPlan / StyleIntent / AssetPlan

```ts
export interface ContentPlan {
  /** 文案槽位。key 与 RegionIntent.slot 对应 */
  slots: Record<string, {
    text: string;
    /** 该槽位的字数上限，编译器据此判断溢出 */
    maxChars: number;
    /** 是否允许模型继续扩写 */
    locked?: boolean;
  }>;
  /** 语言 */
  language: 'zh-CN' | 'en' | 'zh-TW';
}

export interface StyleIntent {
  /** 语义色板：编译器把 role 映射到具体颜色 */
  palette: {
    primary: string;
    secondary?: string;
    accent?: string;
    background: string;
    foreground: string;
  };
  /** 排版：模块化比例，1.2=小、1.333=大三度、1.5=五度 */
  typography: {
    scaleRatio: number;
    baseSizeRatio: number;      // 基础字号占画布短边比例
    family: { headings: string; body: string };
    /** 中文字体可用的最大字号档数，避免层级过多 */
    levels: 3 | 4 | 5;
  };
  /** 视觉密度：影响留白与元素间距 */
  density: 'airy' | 'balanced' | 'dense';
  /** 圆角策略 */
  cornerStyle: 'sharp' | 'soft' | 'pill';
}

export interface AssetPlan {
  /** 素材角色 → 需求描述。缺失时由生图/抠图补齐 */
  roles: Record<string, {
    kind: 'background' | 'subject' | 'product' | 'illustration' | 'decoration' | 'icon';
    /** 检索用的自然语言描述 */
    query: string;
    /** 检索不到时是否允许生成 */
    generateIfMissing: boolean;
    /** 生成风格提示词 */
    styleHint?: string;
    /** 是否需要抠图（白底图去背） */
    matting?: boolean;
  }>;
}

export interface SpecConstraints {
  /** 元素总数上限，防止 AI 堆砌 */
  maxNodes: number;
  /** 最小字号（mm，按印刷可读性） */
  minFontSizeMm: number;
  /** 最小对比度（WCAG 比值） */
  minContrast: number;
  /** 是否强制满足品牌规范 */
  brandStrict: boolean;
  /** 必须使用的模板（如用户指定） */
  templateId?: string;
}
```

### 4.5 为什么这样切分

| 如果 … | 后果 |
|---|---|
| 让 LLM 直接输出坐标 | 越界、重叠、字号不合理、无法适配不同尺寸，且**没法做批量设计**（换尺寸就崩） |
| 让 LLM 输出 SVG | 不可编辑、字体缺失、层级混乱，等于退回在线图片工具 |
| 让 LLM 输出 HTML/CSS | 无法导出印刷级 PDF，无法做节点编辑 |
| **让 LLM 输出 LayoutIntent** | 坐标由编译器算；换尺寸只需重编译；批量设计天然成立 |

**一句话**：`DesignSpec` 让"同一份设计意图"能编译成任意尺寸的成品。这是批量设计（方案 5.2）能工作的根本原因，不是附加功能。

---

## 5. 布局编译器（`design-compiler`）

### 5.1 输入输出

```ts
export interface CompileInput {
  spec: DesignSpec;
  /** 可选：以模板为骨架（推荐路径） */
  template?: { document: DesignDocument; variables: TemplateVariable[] };
  brand?: BrandSnapshot;
  /** 素材检索/生成结果 */
  resolvedAssets?: Record<string, AssetRef>;
  /** 随机种子，保证同输入同输出 */
  seed: number;
}

export interface CompileResult {
  document: DesignDocument;
  /** 编译期的告警：溢出、对比度不足、素材缺失降级等 */
  warnings: CompileWarning[];
  /** 每个节点的生成来源，供复盘 */
  provenance: Record<string, { role: string; rule: string }>;
}
```

### 5.2 编译算法（八步，全部确定性）

```
1. 归一化画布
   成品尺寸 → 可用区 = 画布 − 出血 − 安全边距
   校验：可用区必须 > 0；minFontSizeMm < 可用区短边 × 0.3

2. 选定版式原型
   spec.layout.archetype（若有模板，以模板骨架为准，archetype 仅影响区域顺序）

3. 区域高度分配
   若 archetype 为纵向堆叠：
     totalWeight = Σ region.weight
     h_i = 可用区高 × (weight_i / totalWeight) − gap(density)
   若为分栏/满版：按原型内置算法（见 5.3）

4. 排版尺度计算（模块化比例）
   baseSize = 可用区短边 × typography.baseSizeRatio
   level_n  = baseSize × scaleRatio^(levels − emphasis)
   headline 取 level_1，subheadline 取 level_2，正文取 level_3

5. 逐区域生成节点
   role=logo        → ImageNode（品牌 LOGO，按安全边距对齐）
   role=headline    → TextNode（family=headings，weight=700，居中/按 align）
   role=sellingPoints → 多个 TextNode（前置装饰符号），内部等距堆叠
   role=price       → TextNode（最大 emphasis）+ 可选装饰底板
   role=qr          → QrNode（内容来自 mandatoryTexts 中的链接或 bindings）
   role=heroImage   → ImageNode（fit=cover，占区域全幅，超出裁剪）
   role=decoration  → PathNode（从服务端装饰库按 mood 抽取）

6. 文字溢出处理（三级降级，必须落 warning）
   a) 按字体度量估算行宽（opentype.js 读字体 hmtx，非估算字符数）
   b) 超出 → 按 0.9 系数逐级缩字号，最低到 minFontSizeMm
   c) 仍超出 → 手动换行 + 减少 maxChars 截断，写 warning { type:'TEXT_TRUNCATED' }

7. 校验
   - 对比度：文字填充色 vs 区域背景采样色，< minContrast 时自动加深/加描边
   - 越界：所有节点 bbox 必须落在安全区内（heroImage 允许出血外扩）
   - 元素数 ≤ maxNodes
   - 品牌：brandStrict 时字体/颜色必须来自品牌 token

8. 输出
   分配节点 id（n_<ULID>）、组装 styles.tokens、收集 assets、
   写入 metadata.ai 溯源信息、返回 provenance
```

### 5.3 模板路径 vs 空白路径

| 路径 | 何时用 | 质量 | 速度 |
|---|---|---|---|
| **模板骨架 + 变量绑定** | 模板库有匹配品类（覆盖率应达 80%） | 高（人类设计师做的版式） | 快（无需布局规划） |
| **空版式编译** | 无匹配模板 / 用户要求全新版式 | 中（算法生成，稳定但不出彩） | 慢（要跑布局规划） |

**产品策略**：模板优先。行业模板库既是资源也是**排版质量的保险**。空白编译是兜底，不是主路径。
这一点必须在立项时讲清楚——**模板库的规模直接决定 AI 出品的下限**。

### 5.4 模板与变量

```ts
export interface TemplateVariable {
  key: string;                    // 对应文档中的 {{key}}
  label: string;
  type: 'text' | 'image' | 'color' | 'number' | 'date';
  required: boolean;
  /** 约束：最大字符数、允许的图片宽高比范围 */
  constraints?: { maxChars?: number; aspect?: [number, number]; allowedColors?: string[] };
  default?: string;
}
```

模板 = `DesignDocument` + `TemplateVariable[]` + 一组 `{{key}}` 占位符。
实例化 = 遍历节点中的占位符 → 替换 → 按 `constraints` 校验 → 重新跑第 5.2 节的第 6/7 步（溢出与越界校验）。

**占位符规则**：只允许出现在 `TextNode.text`、`ImageNode.assetId`、颜色字段三处。不允许出现在路径 `d` 或坐标里——那会让批量设计变成不可控。

---

## 6. 版本与迁移

### 6.1 两套版本号必须分开

| 版本 | 存储位置 | 变更频率 | 兼容要求 | 迁移方式 |
|---|---|---|---|---|
| `schemaVersion`（文档结构） | `DesignDocument.schemaVersion` | 极低（半年一次） | **必须向后兼容至少 2 个版本** | 代码内渐进迁移函数链 |
| `versionNo`（业务版本） | `design_versions.version_no` | 每次保存 | 不要求 | 无需迁移 |

**为什么不能混**：业务版本每次保存都涨，文档结构半年才动一次。混在一起会导致"为了改一个字段升级要迁移十万条业务版本记录"。

### 6.2 迁移函数链

```ts
const MIGRATIONS: Array<(doc: any) => any> = [
  // v1 → v2（示例）
  (doc) => ({ ...doc, schemaVersion: 2, canvas: { ...doc.canvas, newField: defaultValue } }),
];

export function migrateDocument(doc: any): DesignDocument {
  let cur = doc;
  while (cur.schemaVersion < CURRENT_SCHEMA_VERSION) {
    const fn = MIGRATIONS[cur.schemaVersion - 1];
    if (!fn) throw new Error(`无可用迁移: v${cur.schemaVersion}`);
    cur = fn(cur);
  }
  return DesignDocumentSchema.parse(cur);
}
```

规则：
1. **迁移只在读取时执行，读取后立即回写**（惰性迁移）。不做全库批量迁移。
2. 迁移必须**幂等**且**不丢字段**：新增字段给默认值，废弃字段保留在 `metadata._legacy` 而不是删除。
3. 每个迁移函数必须有对应的 fixture 测试（旧文档样本 → 迁移后能通过校验）。

### 6.3 兼容性红线

- **可以**：加可选字段、加新的 `NodeType`、加新的 `Paint` 变体（旧渲染器忽略未知变体并告警）。
- **不可以**：改字段语义、改单位、改坐标系原点、删除字段、把可选改必填。
- 违反红线即视为 v2 大版本，需要**双写过渡期**（新老结构同时存储，导出器兼容两版）。

---

## 7. 校验规则清单（`design-schema` 的 Zod 之外还必须做的语义校验）

Zod 只能保证类型正确。以下规则必须是独立的 `validateDocument()`：

| # | 规则 | 级别 | 违反后果 |
|---|---|---|---|
| 1 | 所有 `assetId` 必须存在于 `assets[]` | 错误 | 渲染缺图 |
| 2 | 所有 `paint.token` 必须存在于 `styles.colors` | 错误 | 颜色丢失 |
| 3 | `pathId` 必须指向同页存在的 `PathNode` | 错误 | 文字沿路径失效 |
| 4 | 节点 id 全文档唯一 | 错误 | 选中错乱、补丁错位 |
| 5 | 节点 bbox 与 `d` 实际范围偏差 < 1mm | 警告 | 命中测试偏移 |
| 6 | `borderRadius` 之和 ≤ min(width,height) | 警告 | 渲染异常 |
| 7 | 文字实际渲染尺寸与 `width/height` 偏差 > 5% | 警告 | 排版跑版 |
| 8 | 位图有效 dpi < 150 | 警告 | 印刷模糊（preflight 用） |
| 9 | 文字填充与背景对比度 < 3:1 | 警告 | 不可读 |
| 10 | 节点数 > 5000 | 性能告警 | 编辑器卡顿 |

前 4 条为**强制错误**，`parseDesignDocument` 直接拒绝保存。
后 6 条为**告警**，写入 `preflight_issues`，不阻塞保存但阻塞"交付"。

---

## 8. 渲染管线

```
DesignDocument
   │
   ├─(屏幕)──> design-renderer.toSvg(doc, { page, dpi: 屏幕, overflow })
   │              → SVG 字符串 / React 节点树
   │              → 交互层（选中框/参考线/吸附提示）叠加在上面，不进文档
   │
   └─(导出)──> design-renderer.toSvg(doc, { page, withBleed, cropMarks, outlineText })
                  → 然后三选一：
                     a) resvg → PNG（缩略图、预览、WEB 用图）
                     b) svg-to-pdfkit + PDFKit → 矢量 PDF（印刷）
                     c) 文字转曲（opentype.js → path）后再走 b（字体无授权时）
```

### 8.1 SVG 生成的几条硬规则

1. **必须内联样式或写进 `<defs>`**，不允许依赖外部 CSS——否则导出会丢样式。
2. **字体必须显式列出 fallback 链**，并在 `document.assets` 里登记实际使用的字体文件。
3. **`<text>` 的定位用 `x/y` + `dominant-baseline`**，不同浏览器基线与 SVG→PDF 转换器行为不一致，需在渲染层统一归一化。
4. **滤镜（阴影/模糊）在 SVG 里用 `<filter>`，但 PDF 管线支持度差**：导出前把滤镜元素**栅格化**或转为等效绘制指令，并落 warning。
5. **渐变的 `gradientUnits` 统一用 `userSpaceOnUse`**，避免 `objectBoundingBox` 与 PDF 坐标不一致。

### 8.2 缩放与坐标

所有节点的 `x/y` 是**父容器坐标系**，父为页面时相对页面左上角（**不是相对成品区，也不是相对出血区**）。
出血与安全区只影响：
- 编辑期辅助线绘制；
- 导出时的画布外扩（`withBleed`）与裁切线位置；
- `preflight` 的越界判定。

**不能**把页面坐标原点偏移到出血角——那会让"同一个元素在有无出血时坐标不同"，是各类跑版 bug 的根源。

---

## 9. 完整示例（可直接作为 v1 的黄金测试样本）

一个 60×90cm 奶茶店海报，见 `fixtures/poster-milk-tea.json`（Wave 0 产出）。

结构示意：

```json
{
  "schema": "artverse.design",
  "schemaVersion": 1,
  "canvas": {
    "unit": "mm",
    "colorSpace": "rgb",
    "exportColorSpace": "cmyk",
    "dpi": 300,
    "bleed": { "top": 3, "right": 3, "bottom": 3, "left": 3 },
    "safeArea": { "top": 10, "right": 10, "bottom": 10, "left": 10 },
    "cropMarks": true,
    "showBleed": true
  },
  "pages": [{
    "id": "p_01",
    "name": "正面",
    "width": 600,
    "height": 900,
    "background": { "kind": "linear", "angle": 135, "stops": [
      { "offset": 0, "color": "#FFE4EC" },
      { "offset": 1, "color": "#F8BBD0" }
    ]},
    "nodes": [
      {
        "id": "n_01HZ8K3M2Q",
        "type": "image",
        "name": "主体饮品",
        "x": 60, "y": 180, "width": 480, "height": 420,
        "assetId": "a_01HZ8K3M2R",
        "fit": "contain",
        "metadata": { "source": "ai.matting" }
      },
      {
        "id": "n_01HZ8K3M2S",
        "type": "text",
        "name": "主标题",
        "x": 60, "y": 90, "width": 480, "height": 96,
        "text": "新店开业",
        "style": {
          "fontFamily": "Source Han Sans SC",
          "fontSize": 64,
          "fontWeight": 900,
          "lineHeight": 1.1,
          "align": "center"
        },
        "fill": { "kind": "token", "token": "brand.primary" },
        "autoHeight": true
      },
      {
        "id": "n_01HZ8K3M2T",
        "type": "text",
        "name": "促销信息",
        "x": 100, "y": 640, "width": 400, "height": 120,
        "text": "第二杯半价",
        "style": {
          "fontFamily": "Source Han Sans SC",
          "fontSize": 48,
          "fontWeight": 700,
          "align": "center"
        },
        "fill": { "kind": "solid", "color": "#FFFFFF" },
        "stroke": { "paint": { "kind": "solid", "color": "#D81B60" }, "width": 1.5, "align": "outside" },
        "autoHeight": true
      },
      {
        "id": "n_01HZ8K3M2U",
        "type": "qr",
        "name": "活动二维码",
        "x": 460, "y": 760, "width": 80, "height": 80,
        "content": "https://example.com/coupon",
        "level": "M"
      }
    ]
  }],
  "styles": {
    "colors": {
      "brand.primary": "#D81B60",
      "brand.bg": "#F8BBD0",
      "neutral.900": "#212121"
    },
    "textStyles": {},
    "effects": {}
  },
  "assets": [
    {
      "id": "a_01HZ8K3M2R",
      "kind": "image",
      "s3Key": "org/9f1e/assets/a_01HZ8K3M2R/8b2c.webp",
      "mimeType": "image/webp",
      "width": 2048,
      "height": 1792,
      "license": { "type": "platform" }
    }
  ],
  "metadata": {
    "title": "奶茶店开业海报",
    "orgId": "9f1e2d3c-0000-4000-8000-000000000001",
    "sizeLabel": "60×90cm 海报",
    "ai": {
      "briefHash": "sha256:1a2b",
      "specHash": "sha256:3c4d",
      "provider": "openai-compatible",
      "model": "standard",
      "seed": 42,
      "generatedAt": "2026-12-20T10:00:00Z"
    }
  }
}
```

**这份样本的用途**：Wave 0 的第一件事就是让它能渲染出来。它同时是：
- 渲染器的黄金测试 fixture；
- 编辑器的初始加载数据；
- PDF 导出的验收样本；
- 给外部合作方看的契约样例。

---

## 10. 评审时需要拍板的四个问题

| # | 问题 | 建议 | 影响 |
|---|---|---|---|
| 1 | `DesignSpec` 是否也对外开放（作为第三方调用 AI 设计的入参）？ | 不开放。对外只给「自然语言 + 尺寸 + 品牌」，spec 是内部实现 | 开放会把内部实现变成永久契约，锁死迭代 |
| 2 | 是否支持多页文档（画册）在一期？ | 支持结构，但一期编辑器只做单页编辑 + 页面列表 | 数据模型预留，交互降级 |
| 3 | 富文本 `runs` 是否一期就做？ | 不做。一期只支持整体样式 | 富文本会显著抬高编辑器与 PDF 管线复杂度 |
| 4 | 模板是否直接存 `DesignDocument`？ | 是。模板 = 文档 + 变量声明，不引入第二套结构 | 避免双真相 |

---

## 11. 与方案原文的对应关系

| 方案原文 | 本文落实 |
|---|---|
| 3.3「AI 生成结果尽量是可编辑设计对象」 | `DesignSpec` → 编译器 → `DesignDocument`，几何全部可编辑 |
| 3.4「生成结构化设计 JSON → 设计引擎校验 → 执行设计操作」 | 第 4 节 DesignSpec + 第 7 节校验清单 + 第 5 节编译器 |
| 6.3「所有编辑器、AI Agent、模板系统和 API 共享同一套设计文件标准」 | 本文即该标准；`packages/design-schema` 是唯一实现 |
| 5.2 批量设计（Excel + 模板字段映射） | 第 5.4 节模板变量 + `batch_items` 逐行编译，行级失败隔离 |
| 5.3 品牌规范 | `Paint.kind='token'` + `StyleTokens` + `brandStrict` 约束 |
| 5.1 印前（出血、CMYK、字体转曲、分辨率） | 第 8 节导出管线；CMYK 在 PDF 阶段处理，不在文档里 |
