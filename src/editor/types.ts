/** 编辑器共享的轻量类型 */
import type { LeafType } from '../shared/design-schema.ts';

export type Tool = 'select' | LeafType | 'pen' | 'eyedropper';
export type ShapeTool = 'rect' | 'ellipse' | 'line' | 'text' | 'image' | 'polygon';

/** 世界坐标 → 屏幕：screen = world * zoom + {x,y} */
export interface View {
  x: number;
  y: number;
  zoom: number;
}

export interface EditorPrefs {
  snap: boolean;
  snapGrid: boolean;
  grid: number;
  showGrid: boolean;
  showRulers: boolean;
  showGuides: boolean;
  /** 画布底（跟随主题时由 CSS 变量控制，这里只做深/浅覆盖） */
  canvasDark: boolean;
  /** 缩放/尺寸输入时锁定宽高比（相当于一直按住 Shift） */
  aspectLock: boolean;
  /** 对齐基准：画板 或 选区 */
  alignBase: 'page' | 'selection';
}

export const DEFAULT_PREFS: EditorPrefs = {
  snap: true,
  snapGrid: false,
  grid: 10,
  showGrid: false,
  showRulers: true,
  showGuides: true,
  canvasDark: false,
  aspectLock: false,
  alignBase: 'page',
};

export const TOOL_META: { tool: Tool; icon: string; label: string; key: string }[] = [
  { tool: 'select', icon: 'cursor', label: '选择 / 移动', key: 'V' },
  { tool: 'rect', icon: 'square', label: '矩形', key: 'R' },
  { tool: 'ellipse', icon: 'circle', label: '椭圆', key: 'O' },
  { tool: 'polygon', icon: 'hexagon', label: '多边形 / 星形', key: 'Y' },
  { tool: 'line', icon: 'line', label: '直线', key: 'L' },
  { tool: 'pen', icon: 'pen', label: '钢笔（点按绘制，Enter 完成、C 闭合）', key: 'P' },
  { tool: 'text', icon: 'text', label: '文字', key: 'T' },
  { tool: 'image', icon: 'image', label: '图片占位', key: 'I' },
  { tool: 'eyedropper', icon: 'eyedropper', label: '吸管取色', key: 'K' },
];

const PREFS_KEY = 'artverse.editor.prefs.v2';

export function loadPrefs(): EditorPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    return { ...DEFAULT_PREFS, ...(JSON.parse(raw) as Partial<EditorPrefs>) };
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
