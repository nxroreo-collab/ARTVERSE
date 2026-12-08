/** 编辑器共享的轻量类型 */
import type { LeafType } from '../shared/design-schema.ts';
import type { RefAnchor } from './geometry-aids.ts';

export type WorkspaceMode = 'lite' | 'pro' | 'draw';
export type DrawRulerMode = 'none' | 'mirror-v' | 'mirror-h' | 'quad' | 'radial' | 'perspective-1' | 'perspective-2' | 'isometric';

export type Tool =
  | 'select'
  | LeafType
  | 'pen'
  | 'pencil'
  | 'brush'
  | 'width'
  | 'shapebuilder'
  | 'pixelBrush'
  | 'pixelEraser'
  | 'eyedropper';
export type ShapeTool = 'rect' | 'ellipse' | 'line' | 'text' | 'image' | 'polygon' | 'table';
export type GridStyle = 'line' | 'dot';

export interface DrawSettings {
  strokeColor: string;
  strokeWidth: number;
  stabilizer: number; // 0~100 绳索防抖
  pressureMode: 'auto' | 'velocity' | 'pen';
  brushPreset: 'round' | 'calligraphy' | 'dry' | 'marker';
  pixelHardness: number; // 0~1
  pixelOpacity: number; // 0.05~1
  rulerMode: DrawRulerMode;
  radialSegments: number; // 3~24
  snapPerspective: boolean;
}

export const DEFAULT_DRAW_SETTINGS: DrawSettings = {
  strokeColor: '#1e293b',
  strokeWidth: 8,
  stabilizer: 35,
  pressureMode: 'auto',
  brushPreset: 'round',
  pixelHardness: 0.85,
  pixelOpacity: 1,
  rulerMode: 'none',
  radialSegments: 8,
  snapPerspective: true,
};

/** 世界坐标 → 屏幕：screen = world * zoom + {x,y} */
export interface View {
  x: number;
  y: number;
  zoom: number;
}

export interface EditorPrefs {
  snap: boolean;
  snapGrid: boolean;
  snapGuides: boolean;
  grid: number;
  gridSubdivisions: number;
  gridStyle: GridStyle;
  showGrid: boolean;
  showRulers: boolean;
  showGuides: boolean;
  lockGuides: boolean;
  showBleed: boolean;
  outlineMode: boolean;
  /** 画布底（跟随主题时由 CSS 变量控制，这里只做深/浅覆盖） */
  canvasDark: boolean;
  /** 缩放/尺寸输入时锁定宽高比（相当于一直按住 Shift） */
  aspectLock: boolean;
  /** 对齐基准：画板 或 选区 */
  alignBase: 'page' | 'selection';
  /** 9 点变换基准锚点 */
  refAnchor: RefAnchor;
  /** 三工作区模式：轻设计 / 专业设计 / 自由绘图 */
  workspaceMode: WorkspaceMode;
  /** 绘图笔刷与辅助尺配置 */
  draw: DrawSettings;
  /** 是否启用画布悬浮迷你工具条 */
  showFloatingToolbar: boolean;
  /** 画布滚轮习惯：zoom = CAD 直接滚轮缩放，pan = 触控板滚动平移 */
  wheelMode: 'zoom' | 'pan';
  /** 图形绘制完成后是否保持当前工具连续绘制 */
  continuousDraw: boolean;
  /** CAD 正交锁定（F8）：强制约束水平/垂直四向（0°/90°/180°/270°） */
  ortho: boolean;
  /** CAD 极轴追踪（F10）：自动吸附步进角度延长线 */
  polar: boolean;
  /** CAD 极轴步进角度 */
  polarStep: 15 | 30 | 45;
  /** CAD 几何对象特征点捕捉（F3：端点/中点/圆心/象限点/交点） */
  osnap: boolean;
  /** CAD 光标旁动态命令输入模式（默认按 / 唤出；开启后可在空闲态直接敲字母唤出，空格确认） */
  cadCursorCommand: boolean;
}

export const DEFAULT_PREFS: EditorPrefs = {
  snap: true,
  snapGrid: false,
  snapGuides: true,
  grid: 10,
  gridSubdivisions: 5,
  gridStyle: 'line',
  showGrid: false,
  showRulers: true,
  showGuides: true,
  lockGuides: false,
  showBleed: true,
  outlineMode: false,
  canvasDark: false,
  aspectLock: false,
  alignBase: 'page',
  refAnchor: 'tl',
  workspaceMode: 'pro',
  draw: DEFAULT_DRAW_SETTINGS,
  showFloatingToolbar: true,
  wheelMode: 'zoom',
  continuousDraw: false,
  ortho: false,
  polar: true,
  polarStep: 15,
  osnap: true,
  cadCursorCommand: false,
};

export const TOOL_META: { tool: Tool; icon: string; label: string; key: string; group?: 'design' | 'draw' }[] = [
  { tool: 'select', icon: 'cursor', label: '选择 / 移动', key: 'V', group: 'design' },
  { tool: 'rect', icon: 'square', label: '矩形（单击自由拖动 + 输数值，或按住拖拽）', key: 'R', group: 'design' },
  { tool: 'ellipse', icon: 'circle', label: '椭圆（单击自由拖动 + 输数值，或按住拖拽）', key: 'O', group: 'design' },
  { tool: 'polygon', icon: 'hexagon', label: '多边形 / 星形（单击自由拖动 + 输数值）', key: 'Y', group: 'design' },
  { tool: 'line', icon: 'line', label: '直线（单击自由拖动 + 输长度/角度）', key: 'L', group: 'design' },
  { tool: 'pen', icon: 'pen', label: '钢笔（点按尖角，拖拽拉出贝塞尔曲线，Enter 完成、C 闭合）', key: 'P', group: 'design' },
  { tool: 'pencil', icon: 'pencil', label: '自由铅笔（手绘自动拟合平滑贝塞尔路径）', key: 'N', group: 'draw' },
  { tool: 'brush', icon: 'brush', label: '压感矢量画笔（压感/速度变宽有机笔触）', key: 'B', group: 'draw' },
  { tool: 'pixelBrush', icon: 'palette', label: '像素画笔（在像素绘图层自由涂绘）', key: 'M', group: 'draw' },
  { tool: 'pixelEraser', icon: 'eraser', label: '像素橡皮擦', key: 'E', group: 'draw' },
  { tool: 'shapebuilder', icon: 'layers', label: '形状生成器（拖拽合并重叠区域，Alt 点击扣除）', key: 'S', group: 'design' },
  { tool: 'text', icon: 'text', label: '文字（单击自由框选或直接放置并输入，支持 Word 富文本编辑）', key: 'T', group: 'design' },
  { tool: 'table', icon: 'grid', label: '表格（画布拖拽绘制或选行列快捷创建，支持 Excel 操作逻辑）', key: 'TB', group: 'design' },
  { tool: 'image', icon: 'image', label: '图片占位（单击自由拖动 + 输尺寸）', key: 'I', group: 'design' },
  { tool: 'eyedropper', icon: 'eyedropper', label: '吸管取色', key: 'K', group: 'design' },
];

const PREFS_KEY = 'artverse.editor.prefs.v2';

export function loadPrefs(): EditorPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<EditorPrefs>;
    return {
      ...DEFAULT_PREFS,
      ...parsed,
      draw: { ...DEFAULT_DRAW_SETTINGS, ...(parsed.draw ?? {}) },
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(prefs: EditorPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* 隐私模式忽略 */
  }
}
