/**
 * DesignDocument v3 —— 绘界 ARTVERSE 的设计文件标准
 *
 * 关键升级（相对 v2）：
 * - 多画板：Page 自带 x/y/width/height，文档内可排多个画板
 * - 绘制能力：渐变 / 图片 / 图案 / token 填充、效果、混合模式
 * - 形状：矩形 / 椭圆 / 直线 / 多边形与星形 / 贝塞尔路径 / 非破坏布尔
 * - 文本：自动换行、富文本 runs、字距段距、沿路径
 * - 编组：可剪切内容、可绑定组件
 * - 文档级：参考线、组件库
 */
import { z } from 'zod';
import svgpath from 'svgpath';

export const SCHEMA_VERSION = 3 as const;
export type Unit = 'mm' | 'cm' | 'm' | 'px';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/* ------------------------------------------------------------------ 填充与效果 */

export interface GradientStop {
  offset: number;
  color: string;
  opacity?: number;
}

export type Paint =
  | { kind: 'solid'; color: string; opacity?: number }
  | { kind: 'none' }
  | { kind: 'linear'; angle: number; stops: GradientStop[] }
  | { kind: 'radial'; stops: GradientStop[] }
  | { kind: 'image'; assetId: string; src: string; fit: 'cover' | 'repeat' }
  | { kind: 'pattern'; assetId: string; src: string; scale: number }
  | { kind: 'token'; token: string };

/** 兼容旧名 */
export type Fill = Paint;

export type EffectKind = 'shadow' | 'innerShadow' | 'glow' | 'blur';

export interface Effect {
  kind: EffectKind;
  blur: number;
  x?: number;
  y?: number;
  color?: string;
  enabled?: boolean;
}

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

export const BLEND_MODES: { value: BlendMode; label: string }[] = [
  { value: 'normal', label: '正常' },
  { value: 'multiply', label: '正片叠底' },
  { value: 'screen', label: '滤色' },
  { value: 'overlay', label: '叠加' },
  { value: 'darken', label: '变暗' },
  { value: 'lighten', label: '变亮' },
  { value: 'color-dodge', label: '颜色减淡' },
  { value: 'color-burn', label: '颜色加深' },
  { value: 'hard-light', label: '强光' },
  { value: 'soft-light', label: '柔光' },
  { value: 'difference', label: '差值' },
  { value: 'exclusion', label: '排除' },
  { value: 'hue', label: '色相' },
  { value: 'saturation', label: '饱和度' },
  { value: 'color', label: '颜色' },
  { value: 'luminosity', label: '明度' },
];

export interface Stroke {
  color: string;
  width: number;
  dash?: number[];
  cap?: 'butt' | 'round' | 'square';
  join?: 'miter' | 'round' | 'bevel';
  align?: 'center' | 'inside' | 'outside';
}

/* ------------------------------------------------------------------ 节点 */

interface BaseNode {
  id: string;
  name?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  opacity?: number;
  locked?: boolean;
  visible?: boolean;
  blendMode?: BlendMode;
  effects?: Effect[];
  note?: string;
  /** 只允许按网格步长移动（逐对象网格锁定） */
  gridLock?: boolean;
  /** 水平/垂直倾斜角（度） */
  skewX?: number;
  skewY?: number;
  /** 专色 / 工艺刀版图层标识（如 CutContour / GoldFoil / UV） */
  spotColor?: string;
  /** 万能数据合并变量绑定键（如 title / price / avatar） */
  bindingKey?: string;
  /** 语义角色（供 Magic Resize 智能延展与 AI 副驾使用） */
  semanticRole?: 'title' | 'subtitle' | 'body' | 'hero' | 'logo' | 'badge' | 'cta' | 'bg' | 'footer';
}

/** 编组自动布局 */
export interface AutoLayout {
  direction: 'row' | 'column';
  gap: number;
  padding: number;
  align: 'start' | 'center' | 'end' | 'stretch';
}

export interface GroupNode extends BaseNode {
  type: 'group';
  children: SceneNode[];
  collapsed?: boolean;
  /** 用包围盒裁剪子节点 */
  clip?: boolean;
  /** 组件实例指向的主组件 id */
  componentId?: string;
  /** 实例覆盖：节点 id → 属性补丁 */
  overrides?: Record<string, Partial<SceneNode>>;
  /** 智能布局：开启后子节点位置由排布规则决定 */
  layout?: AutoLayout;
}

export interface RectNode extends BaseNode {
  type: 'rect';
  fill: Paint;
  stroke?: Stroke;
  cornerRadius?: number;
  /** 独立四角圆角 [左上, 右上, 右下, 左下] */
  cornerRadii?: [number, number, number, number];
}

export interface EllipseNode extends BaseNode {
  type: 'ellipse';
  fill: Paint;
  stroke?: Stroke;
}

export interface LineNode extends BaseNode {
  type: 'line';
  stroke: Stroke;
  dir?: 'tlbr' | 'trbl';
}

export interface PolygonNode extends BaseNode {
  type: 'polygon';
  fill: Paint;
  stroke?: Stroke;
  sides: number;
  /** 星形内径比例；=1 时为正多边形 */
  innerRatio?: number;
  cornerRadius?: number;
}

export interface PathNode extends BaseNode {
  type: 'path';
  d: string;
  fill: Paint;
  stroke?: Stroke;
  closed?: boolean;
}

export type BoolOp = 'union' | 'subtract' | 'intersect' | 'exclude';

export interface BoolNode extends BaseNode {
  type: 'bool';
  op: BoolOp;
  children: SceneNode[];
  fill: Paint;
  stroke?: Stroke;
}

export interface TextRunStyle {
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: number;
  color?: string;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  /** 文字荧光高亮背景色（如 #fef08a） */
  highlight?: string;
  /** 上下标 */
  script?: 'sub' | 'sup';
}

export interface TextRun {
  start: number;
  end: number;
  style: TextRunStyle;
}

export interface TextNode extends BaseNode {
  type: 'text';
  text: string;
  fontSize: number;
  fontFamily: string;
  fontWeight: number;
  color: string;
  align: 'left' | 'center' | 'right' | 'justify';
  lineHeight: number;
  letterSpacing?: number;
  paragraphSpacing?: number;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  /** 文本框垂直对齐 */
  verticalAlign?: 'top' | 'middle' | 'bottom';
  /** Word 式列表类型：无 / 项目符号 / 自动编号 */
  listStyle?: 'none' | 'bullet' | 'number';
  /** 首行缩进（文档单位） */
  textIndent?: number;
  /** 文本框背景色（默认透明） */
  backgroundColor?: string;
  /** 文本框内边距 */
  padding?: number;
  /** 按宽度自动换行（默认 true） */
  wrap?: boolean;
  runs?: TextRun[];
  /** 沿路径排字：指向同画板 PathNode 的 id */
  pathId?: string;
  pathOffset?: number;
  /** 文字本身作为填补（忽略 fill） */
  outlineOnly?: boolean;
  /** 文字排版方向：横排或竖排 */
  direction?: 'horizontal' | 'vertical';
  /** 文字描边（paint-order: stroke fill，先描边后填充） */
  stroke?: { color: string; width: number };
}

export interface ImageNode extends BaseNode {
  type: 'image';
  assetId: string;
  src: string;
  fit: 'cover' | 'contain' | 'fill';
  cornerRadius?: number;
  /** 归一化裁剪框 0~1 */
  crop?: { x: number; y: number; width: number; height: number };
  adjustments?: {
    brightness?: number;
    contrast?: number;
    saturation?: number;
    blur?: number;
    temperature?: number;
    tint?: number;
  };
}

export interface WidthSample {
  /** 沿路径归一化位置 0~1 */
  t: number;
  /** 该位置的笔触总宽度 */
  width: number;
}

/** 压感变宽矢量笔刷路径：保留中心骨架 d 与变宽外轮廓 outlineD */
export interface BrushPathNode extends BaseNode {
  type: 'brushPath';
  /** 中心骨架路径（局部坐标） */
  d: string;
  /** 变宽笔触包络外轮廓路径（局部坐标，渲染与转曲/DXF 导出唯一真相） */
  outlineD: string;
  brushPreset: 'round' | 'calligraphy' | 'dry' | 'marker';
  baseWidth: number;
  widthProfile?: WidthSample[];
  fill: Paint;
  stroke?: Stroke;
  closed?: boolean;
}

/** Affinity 式原生像素绘图层：与矢量节点任意穿插叠放、支持蒙版/混合模式 */
export interface RasterNode extends BaseNode {
  type: 'raster';
  rasterId: string;
  /** 指向 /api/raster/:id 或 data:image/png;base64,... */
  src: string;
  pixelWidth: number;
  pixelHeight: number;
  adjustments?: {
    brightness?: number;
    contrast?: number;
    saturation?: number;
    blur?: number;
    temperature?: number;
    tint?: number;
  };
}

export interface TableCell {
  text: string;
  /** Excel 公式源码（如 =SUM(B2:B5)）；存在时 text 为计算后的展示文本 */
  formula?: string;
  fill?: string;
  color?: string;
  align?: 'left' | 'center' | 'right';
  vAlign?: 'top' | 'middle' | 'bottom';
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  fontSize?: number;
  /** 合并单元格跨行数（>=1） */
  rowSpan?: number;
  /** 合并单元格跨列数（>=1） */
  colSpan?: number;
  /** 被合并到主单元格的坐标 */
  mergedInto?: { r: number; c: number };
  /** Excel 数字显示格式 */
  numberFormat?: 'general' | 'number' | 'currency' | 'percent';
}

/** 原生表格节点：支持行列宽、表头样式、斑马纹与 CSV 粘贴 */
export interface TableNode extends BaseNode {
  type: 'table';
  colWidths: number[];
  rowHeights: number[];
  cells: TableCell[][];
  headerRow?: boolean;
  striped?: boolean;
  borderColor?: string;
  borderWidth?: number;
  fontSize?: number;
  fontFamily?: string;
  headerFill?: string;
  headerColor?: string;
  cellColor?: string;
}

export type SceneNode =
  | GroupNode
  | RectNode
  | EllipseNode
  | LineNode
  | PolygonNode
  | PathNode
  | BrushPathNode
  | RasterNode
  | TableNode
  | BoolNode
  | TextNode
  | ImageNode;

export type NodeType = SceneNode['type'];
export type LeafNode = Exclude<SceneNode, GroupNode | BoolNode>;
export type LeafType = LeafNode['type'];

/* ------------------------------------------------------------------ 页面与文档 */

export interface Page {
  id: string;
  name: string;
  /** 画板在画布上的位置 */
  x: number;
  y: number;
  width: number;
  height: number;
  background: Paint;
  nodes: SceneNode[];
}

export interface Guide {
  id: string;
  axis: 'x' | 'y';
  position: number;
  color?: string;
  locked?: boolean;
  pageId?: string | null;
}

export interface CanvasSettings {
  unit: Unit;
  /** 新画板的默认尺寸；单画板时也作为导出参考 */
  width: number;
  height: number;
  dpi: number;
  bleed: number;
  safeArea: number;
  background: string;
  showArtboard: boolean;
  /** 工程比例尺分母（如 1 表示 1:1，10 表示 1:10） */
  scaleRatio?: number;
}

export interface ComponentDef {
  id: string;
  name: string;
  node: SceneNode;
  /** 组件族：同一族的多个组件互为变体 */
  family?: string;
  /** 变体名 */
  variant?: string;
  createdAt?: string;
}

export interface AssetRef {
  id: string;
  kind: 'image';
  src: string;
  mimeType: string;
  name?: string;
}

export interface DocumentMetadata {
  title?: string;
  projectId?: string | null;
  sizeLabel?: string;
  /** 颜色 token 说明 */
  colorNames?: Record<string, string>;
  ai?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface DesignDocument {
  schema: 'artverse.design';
  schemaVersion: 3;
  canvas: CanvasSettings;
  pages: Page[];
  styles: { colors: Record<string, string> };
  /** 可复用文字样式 */
  textStyles?: Record<string, Partial<TextNode>>;
  assets: AssetRef[];
  guides?: Guide[];
  components?: ComponentDef[];
  metadata: DocumentMetadata;
}

/* ------------------------------------------------------------------ Zod */

const stopSchema = z.object({ offset: z.number(), color: z.string(), opacity: z.number().optional() });

const paintSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('solid'), color: z.string(), opacity: z.number().optional() }),
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('linear'), angle: z.number(), stops: z.array(stopSchema) }),
  z.object({ kind: z.literal('radial'), stops: z.array(stopSchema) }),
  z.object({ kind: z.literal('image'), assetId: z.string(), src: z.string(), fit: z.enum(['cover', 'repeat']) }),
  z.object({ kind: z.literal('pattern'), assetId: z.string(), src: z.string(), scale: z.number() }),
  z.object({ kind: z.literal('token'), token: z.string() }),
]) as z.ZodType<Paint>;

const blendModeSchema = z.enum([
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
]);

const effectSchema = z.object({
  kind: z.enum(['shadow', 'innerShadow', 'glow', 'blur']),
  blur: z.number(),
  x: z.number().optional(),
  y: z.number().optional(),
  color: z.string().optional(),
  enabled: z.boolean().optional(),
});

const strokeSchema = z.object({
  color: z.string(),
  width: z.number().positive(),
  dash: z.array(z.number()).optional(),
  cap: z.enum(['butt', 'round', 'square']).optional(),
  join: z.enum(['miter', 'round', 'bevel']).optional(),
  align: z.enum(['center', 'inside', 'outside']).optional(),
});

const base = {
  id: z.string().min(1),
  name: z.string().optional(),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  rotation: z.number().optional(),
  opacity: z.number().min(0).max(1).optional(),
  locked: z.boolean().optional(),
  visible: z.boolean().optional(),
  blendMode: blendModeSchema.optional(),
  effects: z.array(effectSchema).optional(),
  note: z.string().optional(),
  gridLock: z.boolean().optional(),
  skewX: z.number().optional(),
  skewY: z.number().optional(),
  spotColor: z.string().optional(),
  bindingKey: z.string().optional(),
  semanticRole: z.enum(['title', 'subtitle', 'body', 'hero', 'logo', 'badge', 'cta', 'bg', 'footer']).optional(),
};

const runSchema = z.object({
  start: z.number(),
  end: z.number(),
  style: z.object({
    fontFamily: z.string().optional(),
    fontSize: z.number().optional(),
    fontWeight: z.number().optional(),
    color: z.string().optional(),
    italic: z.boolean().optional(),
    underline: z.boolean().optional(),
    strikethrough: z.boolean().optional(),
    highlight: z.string().optional(),
    script: z.enum(['sub', 'sup']).optional(),
  }),
});

export const sceneNodeSchema: z.ZodType<SceneNode> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z.object({
      ...base,
      type: z.literal('rect'),
      fill: paintSchema,
      stroke: strokeSchema.optional(),
      cornerRadius: z.number().min(0).optional(),
      cornerRadii: z.tuple([z.number().min(0), z.number().min(0), z.number().min(0), z.number().min(0)]).optional(),
    }),
    z.object({ ...base, type: z.literal('ellipse'), fill: paintSchema, stroke: strokeSchema.optional() }),
    z.object({ ...base, type: z.literal('line'), stroke: strokeSchema, dir: z.enum(['tlbr', 'trbl']).optional() }),
    z.object({
      ...base,
      type: z.literal('polygon'),
      fill: paintSchema,
      stroke: strokeSchema.optional(),
      sides: z.number().min(3).max(64),
      innerRatio: z.number().min(0.05).max(1).optional(),
      cornerRadius: z.number().min(0).optional(),
    }),
    z.object({ ...base, type: z.literal('path'), d: z.string(), fill: paintSchema, stroke: strokeSchema.optional(), closed: z.boolean().optional() }),
    z.object({
      ...base,
      type: z.literal('bool'),
      op: z.enum(['union', 'subtract', 'intersect', 'exclude']),
      children: z.array(sceneNodeSchema).min(2),
      fill: paintSchema,
      stroke: strokeSchema.optional(),
    }),
    z.object({
      ...base,
      type: z.literal('text'),
      text: z.string(),
      fontSize: z.number().positive(),
      fontFamily: z.string(),
      fontWeight: z.number(),
      color: z.string(),
      align: z.enum(['left', 'center', 'right', 'justify']),
      lineHeight: z.number().positive(),
      letterSpacing: z.number().optional(),
      paragraphSpacing: z.number().optional(),
      italic: z.boolean().optional(),
      underline: z.boolean().optional(),
      strikethrough: z.boolean().optional(),
      verticalAlign: z.enum(['top', 'middle', 'bottom']).optional(),
      listStyle: z.enum(['none', 'bullet', 'number']).optional(),
      textIndent: z.number().optional(),
      backgroundColor: z.string().optional(),
      padding: z.number().min(0).optional(),
      wrap: z.boolean().optional(),
      runs: z.array(runSchema).optional(),
      pathId: z.string().optional(),
      pathOffset: z.number().optional(),
      outlineOnly: z.boolean().optional(),
      direction: z.enum(['horizontal', 'vertical']).optional(),
      stroke: z.object({ color: z.string(), width: z.number().positive() }).optional(),
    }),
    z.object({
      ...base,
      type: z.literal('image'),
      assetId: z.string(),
      src: z.string(),
      fit: z.enum(['cover', 'contain', 'fill']),
      cornerRadius: z.number().min(0).optional(),
      crop: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).optional(),
      adjustments: z
        .object({
          brightness: z.number().optional(),
          contrast: z.number().optional(),
          saturation: z.number().optional(),
          blur: z.number().optional(),
          temperature: z.number().optional(),
          tint: z.number().optional(),
        })
        .optional(),
    }),
    z.object({
      ...base,
      type: z.literal('brushPath'),
      d: z.string(),
      outlineD: z.string(),
      brushPreset: z.enum(['round', 'calligraphy', 'dry', 'marker']),
      baseWidth: z.number().positive(),
      widthProfile: z.array(z.object({ t: z.number(), width: z.number().min(0) })).optional(),
      fill: paintSchema,
      stroke: strokeSchema.optional(),
      closed: z.boolean().optional(),
    }),
    z.object({
      ...base,
      type: z.literal('raster'),
      rasterId: z.string(),
      src: z.string(),
      pixelWidth: z.number().positive(),
      pixelHeight: z.number().positive(),
      adjustments: z
        .object({
          brightness: z.number().optional(),
          contrast: z.number().optional(),
          saturation: z.number().optional(),
          blur: z.number().optional(),
          temperature: z.number().optional(),
          tint: z.number().optional(),
        })
        .optional(),
    }),
    z.object({
      ...base,
      type: z.literal('table'),
      colWidths: z.array(z.number().positive()).min(1),
      rowHeights: z.array(z.number().positive()).min(1),
      cells: z.array(
        z.array(
          z.object({
            text: z.string(),
            formula: z.string().optional(),
            fill: z.string().optional(),
            color: z.string().optional(),
            align: z.enum(['left', 'center', 'right']).optional(),
            vAlign: z.enum(['top', 'middle', 'bottom']).optional(),
            bold: z.boolean().optional(),
            italic: z.boolean().optional(),
            underline: z.boolean().optional(),
            fontSize: z.number().positive().optional(),
            rowSpan: z.number().int().min(1).optional(),
            colSpan: z.number().int().min(1).optional(),
            mergedInto: z.object({ r: z.number().int().min(0), c: z.number().int().min(0) }).optional(),
            numberFormat: z.enum(['general', 'number', 'currency', 'percent']).optional(),
          }),
        ),
      ),
      headerRow: z.boolean().optional(),
      striped: z.boolean().optional(),
      borderColor: z.string().optional(),
      borderWidth: z.number().min(0).optional(),
      fontSize: z.number().positive().optional(),
      fontFamily: z.string().optional(),
      headerFill: z.string().optional(),
      headerColor: z.string().optional(),
      cellColor: z.string().optional(),
    }),
    z.object({
      ...base,
      type: z.literal('group'),
      children: z.array(sceneNodeSchema),
      collapsed: z.boolean().optional(),
      clip: z.boolean().optional(),
      componentId: z.string().optional(),
      overrides: z.record(z.string(), z.unknown()).optional(),
      layout: z
        .object({
          direction: z.enum(['row', 'column']),
          gap: z.number(),
          padding: z.number(),
          align: z.enum(['start', 'center', 'end', 'stretch']),
        })
        .optional(),
    }),
  ]) as z.ZodType<SceneNode>,
);

const pageSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  background: paintSchema,
  nodes: z.array(sceneNodeSchema),
});

export const designDocumentSchema = z.object({
  schema: z.literal('artverse.design'),
  schemaVersion: z.number(),
  canvas: z.object({
    unit: z.enum(['mm', 'cm', 'm', 'px']),
    width: z.number().positive(),
    height: z.number().positive(),
    dpi: z.number().positive(),
    bleed: z.number().min(0),
    safeArea: z.number().min(0),
    background: z.string(),
    showArtboard: z.boolean().optional().default(true),
    scaleRatio: z.number().positive().optional(),
  }),
  pages: z.array(pageSchema).min(1),
  styles: z.object({ colors: z.record(z.string(), z.string()) }),
  textStyles: z.record(z.string(), z.unknown()).optional(),
  assets: z.array(z.object({ id: z.string(), kind: z.literal('image'), src: z.string(), mimeType: z.string(), name: z.string().optional() })),
  guides: z.array(z.object({ id: z.string(), axis: z.enum(['x', 'y']), position: z.number(), color: z.string().optional(), locked: z.boolean().optional(), pageId: z.string().nullish() })).optional(),
  components: z.array(z.object({ id: z.string(), name: z.string(), node: sceneNodeSchema, family: z.string().optional(), variant: z.string().optional(), createdAt: z.string().optional() })).optional(),
  metadata: z.object({
    doorOrder: z.object({
      revision: z.number().int().nonnegative(),
      logo: z.string().optional(),
      items: z.array(z.object({
        row: z.object({key:z.string().min(1),cn:z.string(),en:z.string(),size:z.enum(['S','M','L']),arrow:z.string(),quantity:z.number().int().positive()}),
        baseline: pageSchema.extend({x:z.number(),y:z.number(),width:z.number().positive(),height:z.number().positive()})
      }))
    }).optional(),
    title: z.string().optional(), projectId: z.string().nullish(), sizeLabel: z.string().optional() }).passthrough(),
});

export type ValidationResult = { ok: true; document: DesignDocument } | { ok: false; errors: string[] };

/** 老文档补默认值（不改内容，只补缺失字段） */
export function ensureDocumentDefaults(input: DesignDocument): DesignDocument {
  const doc = input;
  const c = doc.canvas;
  const pages = (doc.pages ?? []).map((p, i) => ({
    ...p,
    x: typeof p.x === 'number' ? p.x : 0,
    y: typeof p.y === 'number' ? p.y : 0,
    width: typeof p.width === 'number' ? p.width : c.width,
    height: typeof p.height === 'number' ? p.height : c.height,
    name: p.name || `画板 ${i + 1}`,
  }));
  return {
    ...doc,
    schemaVersion: 3,
    canvas: { ...c, showArtboard: c.showArtboard ?? true },
    pages: pages.length ? pages : [{ id: 'p_1', name: '画板 1', x: 0, y: 0, width: c.width, height: c.height, background: { kind: 'solid', color: c.background }, nodes: [] }],
    styles: doc.styles ?? { colors: {} },
    assets: doc.assets ?? [],
    guides: doc.guides ?? [],
    components: doc.components ?? [],
    textStyles: doc.textStyles ?? {},
  };
}

const MAX_NODE_DEPTH = 10;
const MAX_TOTAL_NODES = 20000;

function precheckDocumentLimits(input: unknown): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const obj = input as { pages?: unknown; components?: unknown };
  let totalNodes = 0;

  const checkNodes = (nodes: unknown[], startDepth: number): string | null => {
    const stack: { list: unknown[]; depth: number }[] = [{ list: nodes, depth: startDepth }];
    while (stack.length > 0) {
      const { list, depth } = stack.pop()!;
      if (depth > MAX_NODE_DEPTH) return '嵌套层级超过 10 层';
      for (const item of list) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        totalNodes += 1;
        if (totalNodes > MAX_TOTAL_NODES) return `节点总数超过 ${MAX_TOTAL_NODES} 个`;
        const children = (item as { children?: unknown }).children;
        if (Array.isArray(children)) {
          stack.push({ list: children, depth: depth + 1 });
        }
      }
    }
    return null;
  };

  if (Array.isArray(obj.pages)) {
    for (const page of obj.pages) {
      if (!page || typeof page !== 'object' || Array.isArray(page)) continue;
      const nodes = (page as { nodes?: unknown }).nodes;
      if (Array.isArray(nodes)) {
        const err = checkNodes(nodes, 0);
        if (err) return err;
      }
    }
  }

  if (Array.isArray(obj.components)) {
    for (const comp of obj.components) {
      if (!comp || typeof comp !== 'object' || Array.isArray(comp)) continue;
      const node = (comp as { node?: unknown }).node;
      if (node && typeof node === 'object' && !Array.isArray(node)) {
        const err = checkNodes([node], 0);
        if (err) return err;
      }
    }
  }

  return null;
}

export function validateDocument(input: unknown): ValidationResult {
  const limitErr = precheckDocumentLimits(input);
  if (limitErr) return { ok: false, errors: [limitErr] };
  const parsed = designDocumentSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) };
  }
  const doc = ensureDocumentDefaults(parsed.data as unknown as DesignDocument);
  const errors: string[] = [];
  const seen = new Set<string>();
  const assetIds = new Set(doc.assets.map((a) => a.id));

  const visit = (nodes: SceneNode[], depth: number, checkIds: boolean) => {
    if (depth > MAX_NODE_DEPTH) {
      errors.push('嵌套层级超过 10 层');
      return;
    }
    for (const node of nodes) {
      if (checkIds) {
        if (seen.has(node.id)) errors.push(`节点 id 重复: ${node.id}`);
        seen.add(node.id);
      }
      if (node.type === 'image' && node.assetId && !assetIds.has(node.assetId)) {
        errors.push(`节点 ${node.id} 引用了不存在的素材 ${node.assetId}`);
      }
      if (node.type === 'group' || node.type === 'bool') {
        if (node.children.length === 0) errors.push(`${node.type} ${node.id} 为空`);
        visit(node.children, depth + 1, checkIds);
      }
    }
  };

  for (const page of doc.pages) visit(page.nodes, 0, true);
  for (const comp of doc.components ?? []) visit([comp.node], 0, false);
  return errors.length ? { ok: false, errors } : { ok: true, document: doc };
}

/* ------------------------------------------------------------------ 树遍历 */

export function walkNodes(nodes: SceneNode[], fn: (node: SceneNode, depth: number) => void, depth = 0): void {
  for (const node of nodes) {
    fn(node, depth);
    if (node.type === 'group' || node.type === 'bool') walkNodes(node.children, fn, depth + 1);
  }
}

export function findNode(nodes: SceneNode[], id: string): SceneNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    if (node.type === 'group' || node.type === 'bool') {
      const hit = findNode(node.children, id);
      if (hit) return hit;
    }
  }
  return null;
}

export function findContainer(nodes: SceneNode[], id: string): { list: SceneNode[]; index: number } | null {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.id === id) return { list: nodes, index: i };
    if (node.type === 'group' || node.type === 'bool') {
      const hit = findContainer(node.children, id);
      if (hit) return hit;
    }
  }
  return null;
}

export function topLevelNodes(doc: DesignDocument, pageIndex = 0): SceneNode[] {
  return doc.pages[pageIndex]?.nodes ?? [];
}

export function topLevelAncestor(nodes: SceneNode[], id: string): SceneNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    if (node.type === 'group' || node.type === 'bool') {
      const hit = topLevelAncestor(node.children, id);
      if (hit) return node;
    }
  }
  return null;
}

export function removeNodeFrom(nodes: SceneNode[], id: string): { nodes: SceneNode[]; removed: SceneNode | null } {
  const removed = findNode(nodes, id);
  const strip = (list: SceneNode[]): SceneNode[] =>
    list
      .filter((n) => n.id !== id)
      .map((n) => (n.type === 'group' || n.type === 'bool' ? { ...n, children: strip(n.children) } : n));
  return { nodes: strip(nodes), removed };
}

export function updateNodeIn(nodes: SceneNode[], id: string, patch: Partial<SceneNode>): SceneNode[] {
  return nodes.map((n) => {
    if (n.id === id) return { ...n, ...patch } as SceneNode;
    if (n.type === 'group' || n.type === 'bool') return { ...n, children: updateNodeIn(n.children, id, patch) };
    return n;
  });
}

export function mapNodes(nodes: SceneNode[], fn: (node: SceneNode) => SceneNode): SceneNode[] {
  return nodes.map((n) => {
    const mapped = fn(n);
    if (mapped.type === 'group' || mapped.type === 'bool') return { ...mapped, children: mapNodes(mapped.children, fn) };
    return mapped;
  });
}

/* ------------------------------------------------------------------ 几何 */

export function nodeBounds(node: SceneNode): Rect {
  if (node.type === 'group' || node.type === 'bool') {
    if (node.children.length === 0) return { x: node.x, y: node.y, width: 0, height: 0 };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const child of node.children) {
      const b = nodeBounds(child);
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.width);
      maxY = Math.max(maxY, b.y + b.height);
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }
  return { x: node.x, y: node.y, width: node.width, height: node.height };
}

export function unionBounds(nodes: SceneNode[]): Rect | null {
  if (nodes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    const b = nodeBounds(n);
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** 全部内容 + 全部画板的并集 */
export function contentBounds(doc: DesignDocument): Rect {
  const rects: Rect[] = doc.pages.map((p) => ({ x: p.x, y: p.y, width: p.width, height: p.height }));
  for (const page of doc.pages) {
    const b = unionBounds(page.nodes);
    if (b) rects.push(b);
  }
  const u = rects.reduce<Rect>(
    (acc, r) => {
      const minX = Math.min(acc.x, r.x);
      const minY = Math.min(acc.y, r.y);
      const maxX = Math.max(acc.x + acc.width, r.x + r.width);
      const maxY = Math.max(acc.y + acc.height, r.y + r.height);
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    },
    { ...rects[0] },
  );
  return u;
}

export function translateNode(node: SceneNode, dx: number, dy: number): SceneNode {
  if (node.type === 'group' || node.type === 'bool') {
    return { ...node, x: node.x + dx, y: node.y + dy, children: node.children.map((c) => translateNode(c, dx, dy)) };
  }
  return { ...node, x: node.x + dx, y: node.y + dy };
}

export function scaleNode(node: SceneNode, origin: { x: number; y: number }, sx: number, sy: number): SceneNode {
  if (node.type === 'group' || node.type === 'bool') {
    const b = nodeBounds(node);
    return {
      ...node,
      x: origin.x + (b.x - origin.x) * sx,
      y: origin.y + (b.y - origin.y) * sy,
      // 容器自身宽高也要跟着缩放，否则字段值与子内容不一致
      width: Math.max(0.5, node.width * sx),
      height: Math.max(0.5, node.height * sy),
      children: node.children.map((c) => scaleNode(c, origin, sx, sy)),
    };
  }
  const scaled = {
    ...node,
    x: origin.x + (node.x - origin.x) * sx,
    y: origin.y + (node.y - origin.y) * sy,
    width: Math.max(0.5, node.width * sx),
    height: Math.max(0.5, node.height * sy),
  } as SceneNode;
  const safeSx = Number.isFinite(sx) && sx > 0 ? sx : 1;
  const safeSy = Number.isFinite(sy) && sy > 0 ? sy : 1;
  const avgScale = (safeSx + safeSy) / 2;
  if (scaled.type === 'text') {
    const avg = (Math.abs(sx) + Math.abs(sy)) / 2;
    return { ...scaled, fontSize: Math.max(0.5, scaled.fontSize * avg) };
  }
  if (scaled.type === 'path') {
    const d = scaled.d ? svgpath(scaled.d).scale(safeSx, safeSy).round(2).toString() : scaled.d;
    const stroke = scaled.stroke
      ? { ...scaled.stroke, width: Math.max(0.1, Math.round(scaled.stroke.width * avgScale * 100) / 100) }
      : undefined;
    return { ...scaled, d, ...(stroke ? { stroke } : {}) };
  }
  if (scaled.type === 'brushPath') {
    const d = scaled.d ? svgpath(scaled.d).scale(safeSx, safeSy).round(2).toString() : scaled.d;
    const outlineD = scaled.outlineD
      ? svgpath(scaled.outlineD).scale(safeSx, safeSy).round(2).toString()
      : scaled.outlineD;
    const stroke = scaled.stroke
      ? { ...scaled.stroke, width: Math.max(0.1, Math.round(scaled.stroke.width * avgScale * 100) / 100) }
      : undefined;
    return {
      ...scaled,
      d,
      outlineD,
      baseWidth: Math.max(0.5, Math.round(scaled.baseWidth * avgScale * 100) / 100),
      ...(stroke ? { stroke } : {}),
    };
  }
  if (scaled.type === 'table') {
    return {
      ...scaled,
      colWidths: scaled.colWidths.map((w) => Math.max(4, Math.round(w * sx * 100) / 100)),
      rowHeights: scaled.rowHeights.map((h) => Math.max(4, Math.round(h * sy * 100) / 100)),
    };
  }
  return scaled;
}

export function cloneNodeWithNewIds(node: SceneNode, makeId: () => string): SceneNode {
  const base = { ...node, id: makeId() } as SceneNode;
  if (base.type === 'group' || base.type === 'bool') {
    return { ...base, children: (node as GroupNode).children.map((c) => cloneNodeWithNewIds(c, makeId)) };
  }
  return base;
}

/* ------------------------------------------------------------------ 工厂 */

export function newId(prefix = 'n'): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
}

export function createEmptyDocument(opts: {
  width: number;
  height: number;
  unit?: Unit;
  title?: string;
  projectId?: string | null;
  background?: string;
  showArtboard?: boolean;
}): DesignDocument {
  const { width, height, unit = 'mm', title, projectId = null, background = '#ffffff', showArtboard = true } = opts;
  return {
    schema: 'artverse.design',
    schemaVersion: 3,
    canvas: { unit, width, height, dpi: 300, bleed: 3, safeArea: 10, background, showArtboard },
    pages: [{ id: newId('p'), name: '画板 1', x: 0, y: 0, width, height, background: { kind: 'solid', color: background }, nodes: [] }],
    styles: { colors: {} },
    textStyles: {},
    assets: [],
    guides: [],
    components: [],
    metadata: { title, projectId },
  };
}

export function createNode(
  type: LeafType,
  init: { x?: number; y?: number; width?: number; height?: number; unit?: Unit } = {},
): LeafNode {
  const unit = init.unit ?? 'mm';
  const isPx = unit === 'px';
  const base = {
    id: newId(),
    x: init.x ?? 0,
    y: init.y ?? 0,
    width: init.width ?? (isPx ? 180 : 40),
    height: init.height ?? (isPx ? 130 : 30),
  };
  switch (type) {
    case 'rect':
      return { ...base, type: 'rect', name: '矩形', fill: { kind: 'solid', color: '#3b82f6' }, cornerRadius: 0 };
    case 'ellipse':
      return { ...base, type: 'ellipse', name: '椭圆', fill: { kind: 'solid', color: '#f59e0b' } };
    case 'line':
      return { ...base, type: 'line', name: '直线', height: Math.max(0.5, base.height * 0.01), stroke: { color: '#0f172a', width: isPx ? 2 : 1 }, dir: 'tlbr' };
    case 'polygon':
      return { ...base, type: 'polygon', name: '多边形', width: init.width ?? (isPx ? 160 : 40), height: init.height ?? (isPx ? 160 : 40), fill: { kind: 'solid', color: '#8b5cf6' }, sides: 6, innerRatio: 1 };
    case 'path':
      return {
        ...base,
        type: 'path',
        name: '路径',
        width: init.width ?? (isPx ? 160 : 40),
        height: init.height ?? (isPx ? 120 : 30),
        d: isPx ? 'M 0 120 C 40 0, 120 0, 160 120' : 'M 0 30 C 10 0, 30 0, 40 30',
        fill: { kind: 'none' },
        stroke: { color: '#0f172a', width: isPx ? 4 : 1 },
        closed: false,
      };
    case 'text': {
      const fontSize = isPx ? 36 : 12;
      return {
        ...base,
        type: 'text',
        name: '文本',
        width: init.width ?? (isPx ? 300 : 120),
        height: init.height ?? fontSize * 1.5,
        text: '双击编辑文字',
        fontSize,
        fontFamily: '"Microsoft YaHei", "PingFang SC", "Source Han Sans SC", sans-serif',
        fontWeight: 700,
        color: '#0f172a',
        align: 'left',
        lineHeight: 1.4,
        wrap: true,
        letterSpacing: 0,
      };
    }
    case 'image':
      return {
        ...base,
        type: 'image',
        name: '图片',
        width: init.width ?? (isPx ? 360 : 120),
        height: init.height ?? (isPx ? 260 : 90),
        assetId: '',
        src: '',
        fit: 'cover',
      };
    case 'brushPath':
      return {
        ...base,
        type: 'brushPath',
        name: '压感笔触',
        width: init.width ?? (isPx ? 160 : 40),
        height: init.height ?? (isPx ? 80 : 20),
        d: isPx ? 'M 0 40 Q 80 0 160 40' : 'M 0 10 Q 20 0 40 10',
        outlineD: isPx ? 'M 0 36 Q 80 -6 160 38 L 160 42 Q 80 8 0 44 Z' : 'M 0 9 Q 20 -2 40 9 L 40 11 Q 20 2 0 11 Z',
        brushPreset: 'round',
        baseWidth: isPx ? 8 : 2,
        fill: { kind: 'solid', color: '#0f172a' },
        closed: false,
      };
    case 'raster':
      return {
        ...base,
        type: 'raster',
        name: '像素绘图层',
        width: init.width ?? (isPx ? 600 : 150),
        height: init.height ?? (isPx ? 400 : 100),
        rasterId: newId('ras'),
        src: '',
        pixelWidth: Math.max(64, Math.round(init.width ?? (isPx ? 600 : 300))),
        pixelHeight: Math.max(64, Math.round(init.height ?? (isPx ? 400 : 200))),
      };
    case 'table': {
      const colW = isPx ? 120 : 36;
      const rowH = isPx ? 38 : 12;
      return {
        ...base,
        type: 'table',
        name: '数据表格',
        width: colW * 3,
        height: rowH * 3,
        colWidths: [colW, colW, colW],
        rowHeights: [rowH, rowH, rowH],
        cells: [
          [{ text: '项目', bold: true }, { text: '规格', bold: true }, { text: '备注', bold: true }],
          [{ text: '示例 A' }, { text: '60×90cm' }, { text: '高清喷绘' }],
          [{ text: '示例 B' }, { text: '80×200cm' }, { text: '易拉宝' }],
        ],
        headerRow: true,
        striped: true,
        borderColor: '#cbd5e1',
        borderWidth: isPx ? 1 : 0.4,
        fontSize: isPx ? 14 : 4.5,
        fontFamily: '"Microsoft YaHei", "PingFang SC", sans-serif',
        headerFill: '#1e293b',
        headerColor: '#ffffff',
        cellColor: '#0f172a',
      };
    }
  }
}

export function createGroup(children: SceneNode[], name = '编组'): GroupNode {
  const b = unionBounds(children) ?? { x: 0, y: 0, width: 0, height: 0 };
  return { id: newId('g'), type: 'group', name, x: b.x, y: b.y, width: b.width, height: b.height, children };
}

/* ------------------------------------------------------------------ 画布预设 */

export interface CanvasPreset {
  key: string;
  label: string;
  width: number;
  height: number;
  unit: Unit;
  note?: string;
  freeform?: boolean;
}

export const CANVAS_PRESETS: CanvasPreset[] = [
  { key: 'free', label: '自由画布（无限）', width: 1440, height: 900, unit: 'mm', note: '不限定尺寸，自由排版', freeform: true },
  { key: 'square-1200', label: '方图 1200×1200px', width: 1200, height: 1200, unit: 'px', note: '社媒/电商通用' },
  { key: 'social-1080', label: '电商主图 1080×1080', width: 1080, height: 1080, unit: 'px', note: '线上投放' },
  { key: 'poster-60x90', label: '海报 60×90cm', width: 600, height: 900, unit: 'mm', note: '开业/促销主视觉' },
  { key: 'a4', label: 'A4 210×297mm', width: 210, height: 297, unit: 'mm', note: '宣传单/文件' },
  { key: 'rollup-90x200', label: '易拉宝 90×200cm', width: 900, height: 2000, unit: 'mm', note: '门店展架' },
  { key: 'doorhead-300x80', label: '门头 300×80cm', width: 3000, height: 800, unit: 'mm', note: '招牌' },
  { key: 'card-90x54', label: '名片 90×54mm', width: 90, height: 54, unit: 'mm', note: '横版名片' },
];

/* ------------------------------------------------------------------ 单位换算 */

export function mmToPx(mm: number, dpi = 300): number {
  return Math.round((mm / 25.4) * dpi);
}

export function unitToMm(value: number, unit: Unit): number {
  switch (unit) {
    case 'mm':
      return value;
    case 'cm':
      return value * 10;
    case 'm':
      return value * 1000;
    case 'px':
      return (value / 96) * 25.4;
  }
}

export function unitToScreenPx(unit: Unit): number {
  switch (unit) {
    case 'mm':
      return 96 / 25.4;
    case 'cm':
      return (96 * 10) / 25.4;
    case 'm':
      return (96 * 1000) / 25.4;
    case 'px':
      return 1;
  }
}

/** 文档单位 → 目标 dpi 下的像素比（导出用） */
export function unitToPxAtDpi(unit: Unit, dpi: number): number {
  switch (unit) {
    case 'mm':
      return dpi / 25.4;
    case 'cm':
      return (dpi * 10) / 25.4;
    case 'm':
      return (dpi * 1000) / 25.4;
    case 'px':
      return dpi / 96;
  }
}

export function countNodes(doc: DesignDocument): number {
  let total = 0;
  for (const page of doc.pages) {
    walkNodes(page.nodes, (n) => {
      if (n.type !== 'group' && n.type !== 'bool') total++;
    });
  }
  return total;
}

export function countLayers(doc: DesignDocument): number {
  let total = 0;
  for (const page of doc.pages) walkNodes(page.nodes, () => total++);
  return total;
}

/** 把填充统一解析成可直接用的颜色（token → 实际色值） */
export function resolvePaintColor(paint: Paint | undefined, doc: DesignDocument): string {
  if (!paint) return '#000000';
  if (paint.kind === 'solid') return paint.color;
  if (paint.kind === 'token') return doc.styles.colors[paint.token] ?? '#000000';
  if (paint.kind === 'linear' || paint.kind === 'radial') return paint.stops[0]?.color ?? '#000000';
  return '#000000';
}
