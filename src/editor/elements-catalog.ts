/**
 * Canva 风格可编辑矢量元素库（elements-catalog.ts）：
 * - 全部元素插入画布后均生成原生可编辑 SceneNode（rect/ellipse/polygon/path/line/group/table），
 *   支持直接改填充色、改描边、调圆角、改文案、无损矢量导出 PDF/DXF！
 * - 分类覆盖：线条与形状 / 图形与徽章 / 标识符号（行业导视与安全）/ 相框与样机（带原生剪贴蒙版）/ 表格与排版卡片
 */
import type { GroupNode, ImageNode, LineNode, PathNode, PolygonNode, RectNode, SceneNode, TextNode, Unit } from '../shared/design-schema.ts';
import { newId } from '../shared/design-schema.ts';
import { buildCustomTableNode } from './table-engine.ts';

export type CanvaCategoryId = 'shapes' | 'lines' | 'graphics' | 'signage' | 'frames' | 'tables';

export interface CanvaCategoryMeta {
  id: CanvaCategoryId;
  label: string;
  subtitle: string;
}

export const CANVA_CATEGORIES: CanvaCategoryMeta[] = [
  { id: 'shapes', label: '形状', subtitle: '可自由换色与缩放的矢量图形' },
  { id: 'lines', label: '线条与箭头', subtitle: '分割线、虚线与指向箭头' },
  { id: 'graphics', label: '图形与贴纸', subtitle: '促销徽章、评分星标、装饰元素' },
  { id: 'signage', label: '标识符号', subtitle: '行业导视 / 安全 / 公共设施矢量标识，均可改色缩放' },
  { id: 'frames', label: '相框与样机', subtitle: '剪贴蒙版容器，双击即可换图' },
  { id: 'tables', label: '表格与卡片', subtitle: 'Excel 表格模板与信息卡片' },
];

export const CANVA_HOT_TAGS = [
  '箭头', '圆形', '相框', '徽章', '分割线', '星形', '对话框', '表格', '促销', '卡片',
  '标识', '出口', '安全', '导视', '消防',
];

export interface CanvaElementDef {
  id: string;
  name: string;
  category: CanvaCategoryId;
  tags: string[];
  /** 内联 SVG 预览图（viewBox 0 0 80 80） */
  previewSvg: string;
  /** 构建原生可编辑画布节点 */
  build: (center: { x: number; y: number }, unit: Unit) => SceneNode;
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const scaleUnit = (unit: Unit) => (unit === 'px' ? 1 : unit === 'mm' ? 0.34 : unit === 'cm' ? 0.034 : 0.00034);
const FONT = '"Microsoft YaHei", "PingFang SC", sans-serif';

/** 精美渐层山景占位图（SVG Data URI，供 Canva 相框默认填充，双击即可替换真实图片） */
const FRAME_PLACEHOLDER_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#93c5fd"/>
          <stop offset="100%" stop-color="#e0f2fe"/>
        </linearGradient>
      </defs>
      <rect width="400" height="400" fill="url(#sky)"/>
      <circle cx="300" cy="95" r="34" fill="#fef08a"/>
      <path d="M0 295 Q100 185 215 270 T400 245 L400 400 L0 400 Z" fill="#4ade80"/>
      <path d="M0 325 Q140 245 265 320 T400 305 L400 400 L0 400 Z" fill="#16a34a"/>
    </svg>`,
  );

function makeFrameGroup(
  name: string,
  center: { x: number; y: number },
  w: number,
  h: number,
  maskNode: SceneNode,
  overlayNodes: SceneNode[] = [],
): GroupNode {
  const x = r2(center.x - w / 2);
  const y = r2(center.y - h / 2);
  const img: ImageNode = {
    id: newId('img'),
    type: 'image',
    name: `${name}·双击换图`,
    x,
    y,
    width: w,
    height: h,
    assetId: '',
    src: FRAME_PLACEHOLDER_SVG,
    fit: 'cover',
  };
  return {
    id: newId('frm'),
    type: 'group',
    name,
    x,
    y,
    width: w,
    height: h,
    clip: true,
    children: [maskNode, img, ...overlayNodes],
  };
}

/* ============================================================== 标识标牌（signage）行业符号库 */

/**
 * 行业标识符号统一风格：圆角底板 + 单色图形符号。
 * - 图形在 80×80 设计坐标系里定义，previewSvg 与 build 共用同一份几何数据，保证「预览 = 插入结果」；
 * - 底板是原生 RectNode，符号是 path / ellipse / rect / text 原生节点，可单独改填充与描边；
 * - 细描边在 m 单位下经 r2 会归零，而 schema 要求 stroke.width > 0，故统一兜底到 0.005。
 */
const SIGN_BLUE = '#1d4ed8';
const SIGN_GREEN = '#15803d';
const SIGN_RED = '#dc2626';
const SIGN_AMBER = '#f59e0b';
const SIGN_SLATE = '#475569';
const SIGN_DARK = '#334155';
const SIGN_INK = '#0f172a';
const SIGN_WHITE = '#ffffff';
const SIGN_GRAY = '#cbd5e1';
const SIGN_BOX = 80;
const SIGN_PLATE_RADIUS = 18;
const SIGN_PREVIEW_FONT = 'Microsoft YaHei, PingFang SC, sans-serif';
/** 回收三角箭头单支（绕底板中心旋转三份） */
const SIGN_RECYCLE_ARROW = 'M40 14 L46 26 H43 V36 H37 V26 H34 Z';

type SignOp =
  | { k: 'path'; d: string; fill?: string; stroke?: string; sw?: number; cap?: 'round' | 'butt' | 'square'; join?: 'round' | 'miter' | 'bevel'; dash?: number[]; rot?: number }
  | { k: 'rect'; x: number; y: number; w: number; h: number; rx?: number; fill?: string; stroke?: string; sw?: number }
  | { k: 'circle'; cx: number; cy: number; r: number; fill?: string; stroke?: string; sw?: number }
  | { k: 'text'; text: string; x: number; y: number; w: number; h: number; size: number; weight?: number; color?: string; align?: 'left' | 'center' };

interface SignElementSpec {
  id: string;
  name: string;
  tags: string[];
  /** 圆角底板填充色 */
  plate: string;
  /** 白色/浅色底板加细描边，避免在白色画布上不可见 */
  plateStroke?: string;
  ops: SignOp[];
}

function signStrokeAttrs(op: { stroke?: string; sw?: number; cap?: string; join?: string; dash?: number[] }): string {
  if (!op.stroke) return '';
  const attrs = [`stroke="${op.stroke}"`, `stroke-width="${op.sw ?? 4}"`];
  if (op.cap) attrs.push(`stroke-linecap="${op.cap}"`);
  if (op.join) attrs.push(`stroke-linejoin="${op.join}"`);
  if (op.dash && op.dash.length) attrs.push(`stroke-dasharray="${op.dash.join(' ')}"`);
  return ` ${attrs.join(' ')}`;
}

/** 80×80 坐标系 → 画布单位的路径缩放：只含绝对坐标数字、不含 arc flag，可安全逐数字缩放 */
function scaleSignPath(d: string, k: number): string {
  if (k === 1) return d;
  return d.replace(/-?\d+(?:\.\d+)?/g, (m) => String(r2(Number(m) * k)));
}

function signPreviewSvg(spec: SignElementSpec): string {
  const plateStroke = spec.plateStroke ? ` stroke="${spec.plateStroke}" stroke-width="2.5"` : '';
  const symbols = spec.ops
    .map((op) => {
      switch (op.k) {
        case 'path': {
          const rot = op.rot ? ` transform="rotate(${op.rot} 40 40)"` : '';
          return `<path d="${op.d}" fill="${op.fill ?? SIGN_WHITE}"${signStrokeAttrs(op)}${rot}/>`;
        }
        case 'rect':
          return `<rect x="${op.x}" y="${op.y}" width="${op.w}" height="${op.h}"${op.rx === undefined ? '' : ` rx="${op.rx}"`} fill="${op.fill ?? SIGN_WHITE}"${signStrokeAttrs(op)}/>`;
        case 'circle':
          return `<circle cx="${op.cx}" cy="${op.cy}" r="${op.r}" fill="${op.fill ?? SIGN_WHITE}"${signStrokeAttrs(op)}/>`;
        case 'text': {
          // 与 build 出的 TextNode 垂直居中规则对齐（verticalAlign: middle + lineHeight 1.1）
          const baseline = r2(op.y + (op.h - op.size * 1.1) / 2 + op.size * 0.86);
          const anchorX = r2(op.align === 'left' ? op.x : op.x + op.w / 2);
          return `<text x="${anchorX}" y="${baseline}" text-anchor="${op.align === 'left' ? 'start' : 'middle'}" fill="${op.color ?? SIGN_WHITE}" font-size="${op.size}" font-weight="${op.weight ?? 800}" font-family="${SIGN_PREVIEW_FONT}">${op.text}</text>`;
        }
        default:
          return '';
      }
    })
    .join('');
  return `<svg viewBox="0 0 80 80"><rect width="80" height="80" rx="${SIGN_PLATE_RADIUS}" fill="${spec.plate}"${plateStroke}/>${symbols}</svg>`;
}

/** 把 80×80 坐标系的符号渲染成原生可编辑节点（以 center 居中，单位换算复用 scaleUnit） */
function buildSignElement(spec: SignElementSpec, center: { x: number; y: number }, unit: Unit): GroupNode {
  const s = scaleUnit(unit);
  const size = Math.max(0.01, r2(150 * s));
  const k = size / SIGN_BOX;
  const plateX = r2(center.x - size / 2);
  const plateY = r2(center.y - size / 2);
  /** 描边宽度兜底：m 单位下 r2 会归零，schema 要求 width > 0 */
  const strokeW = (v: number) => Math.max(0.005, r2(v * k));
  const plate: RectNode = {
    id: newId('r'),
    type: 'rect',
    name: '圆角底板',
    x: plateX,
    y: plateY,
    width: size,
    height: size,
    cornerRadius: r2(size * (SIGN_PLATE_RADIUS / SIGN_BOX)),
    fill: { kind: 'solid', color: spec.plate },
    ...(spec.plateStroke ? { stroke: { color: spec.plateStroke, width: strokeW(2.5) } } : {}),
  };
  const children: SceneNode[] = [plate];
  for (const op of spec.ops) {
    if (op.k === 'path') {
      const node: PathNode = {
        id: newId('path'),
        type: 'path',
        name: '符号',
        x: plateX,
        y: plateY,
        width: size,
        height: size,
        d: scaleSignPath(op.d, k),
        fill: op.fill === 'none' ? { kind: 'none' } : { kind: 'solid', color: op.fill ?? SIGN_WHITE },
        stroke: op.stroke
          ? {
              color: op.stroke,
              width: strokeW(op.sw ?? 4),
              ...(op.cap ? { cap: op.cap } : {}),
              ...(op.join ? { join: op.join } : {}),
              ...(op.dash ? { dash: op.dash.map((v) => r2(v * k)) } : {}),
            }
          : undefined,
        closed: op.fill !== 'none',
        ...(op.rot ? { rotation: op.rot } : {}),
      };
      children.push(node);
    } else if (op.k === 'rect') {
      const node: RectNode = {
        id: newId('r'),
        type: 'rect',
        name: '符号',
        x: r2(plateX + op.x * k),
        y: r2(plateY + op.y * k),
        width: Math.max(0, r2(op.w * k)),
        height: Math.max(0, r2(op.h * k)),
        cornerRadius: op.rx === undefined ? 0 : Math.max(0, r2(op.rx * k)),
        fill: op.fill === 'none' ? { kind: 'none' } : { kind: 'solid', color: op.fill ?? SIGN_WHITE },
        ...(op.stroke ? { stroke: { color: op.stroke, width: strokeW(op.sw ?? 4) } } : {}),
      };
      children.push(node);
    } else if (op.k === 'circle') {
      const r = Math.max(0, r2(op.r * k));
      const node: SceneNode = {
        id: newId('e'),
        type: 'ellipse',
        name: '符号',
        x: r2(plateX + (op.cx - op.r) * k),
        y: r2(plateY + (op.cy - op.r) * k),
        width: r2(r * 2),
        height: r2(r * 2),
        fill: op.fill === 'none' ? { kind: 'none' } : { kind: 'solid', color: op.fill ?? SIGN_WHITE },
        ...(op.stroke ? { stroke: { color: op.stroke, width: strokeW(op.sw ?? 4) } } : {}),
      };
      children.push(node);
    } else {
      const node: TextNode = {
        id: newId('t'),
        type: 'text',
        name: '文字符号',
        x: r2(plateX + op.x * k),
        y: r2(plateY + op.y * k),
        width: Math.max(0.01, r2(op.w * k)),
        height: Math.max(0.01, r2(op.h * k)),
        text: op.text,
        fontSize: Math.max(0.01, r2(op.size * k)),
        fontFamily: FONT,
        fontWeight: op.weight ?? 800,
        color: op.color ?? SIGN_WHITE,
        align: op.align ?? 'center',
        verticalAlign: 'middle',
        lineHeight: 1.1,
        wrap: false,
      };
      children.push(node);
    }
  }
  return { id: newId('g'), type: 'group', name: spec.name, x: plateX, y: plateY, width: size, height: size, children };
}

function signageElement(spec: SignElementSpec): CanvaElementDef {
  return {
    id: spec.id,
    name: spec.name,
    category: 'signage',
    tags: spec.tags,
    previewSvg: signPreviewSvg(spec),
    build: (center, unit) => buildSignElement(spec, center, unit),
  };
}

export const CANVA_ELEMENTS: CanvaElementDef[] = [
  /* ============================================================== 形状 */
  {
    id: 'el_rect_solid',
    name: '实心矩形',
    category: 'shapes',
    tags: ['矩形', '方形', '块面', '基础'],
    previewSvg: '<svg viewBox="0 0 80 80"><rect x="12" y="18" width="56" height="44" rx="2" fill="#3b82f6"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(180 * s);
      const h = r2(130 * s);
      return { id: newId('r'), type: 'rect', name: '实心矩形', x: r2(c.x - w / 2), y: r2(c.y - h / 2), width: w, height: h, fill: { kind: 'solid', color: '#3b82f6' }, cornerRadius: 0 } as RectNode;
    },
  },
  {
    id: 'el_rect_rounded',
    name: '圆角卡片',
    category: 'shapes',
    tags: ['圆角', '矩形', '卡片', '容器'],
    previewSvg: '<svg viewBox="0 0 80 80"><rect x="12" y="18" width="56" height="44" rx="12" fill="#6366f1"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(200 * s);
      const h = r2(130 * s);
      return { id: newId('r'), type: 'rect', name: '圆角卡片', x: r2(c.x - w / 2), y: r2(c.y - h / 2), width: w, height: h, fill: { kind: 'solid', color: '#6366f1' }, cornerRadius: r2(20 * s) } as RectNode;
    },
  },
  {
    id: 'el_pill',
    name: '胶囊按钮',
    category: 'shapes',
    tags: ['胶囊', '按钮', '标签', 'CTA'],
    previewSvg: '<svg viewBox="0 0 80 80"><rect x="10" y="26" width="60" height="28" rx="14" fill="#10b981"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(200 * s);
      const h = r2(68 * s);
      return { id: newId('r'), type: 'rect', name: '胶囊形状', x: r2(c.x - w / 2), y: r2(c.y - h / 2), width: w, height: h, fill: { kind: 'solid', color: '#10b981' }, cornerRadius: r2(34 * s) } as RectNode;
    },
  },
  {
    id: 'el_rect_outline',
    name: '线框矩形',
    category: 'shapes',
    tags: ['线框', '边框', '描边', '矩形'],
    previewSvg: '<svg viewBox="0 0 80 80"><rect x="14" y="18" width="52" height="44" rx="4" fill="none" stroke="#38bdf8" stroke-width="4"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(180 * s);
      const h = r2(130 * s);
      return { id: newId('r'), type: 'rect', name: '线框矩形', x: r2(c.x - w / 2), y: r2(c.y - h / 2), width: w, height: h, fill: { kind: 'none' }, stroke: { color: '#0f172a', width: r2(3 * s) }, cornerRadius: r2(8 * s) } as RectNode;
    },
  },
  {
    id: 'el_circle',
    name: '正圆',
    category: 'shapes',
    tags: ['圆形', '椭圆', '圆点', '基础'],
    previewSvg: '<svg viewBox="0 0 80 80"><circle cx="40" cy="40" r="26" fill="#f59e0b"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const d = r2(150 * s);
      return { id: newId('e'), type: 'ellipse', name: '正圆', x: r2(c.x - d / 2), y: r2(c.y - d / 2), width: d, height: d, fill: { kind: 'solid', color: '#f59e0b' } };
    },
  },
  {
    id: 'el_ring',
    name: '圆环',
    category: 'shapes',
    tags: ['圆环', '空心圆', '边框'],
    previewSvg: '<svg viewBox="0 0 80 80"><circle cx="40" cy="40" r="24" fill="none" stroke="#f97316" stroke-width="6"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const d = r2(150 * s);
      return { id: newId('e'), type: 'ellipse', name: '圆环', x: r2(c.x - d / 2), y: r2(c.y - d / 2), width: d, height: d, fill: { kind: 'none' }, stroke: { color: '#f97316', width: r2(10 * s) } };
    },
  },
  {
    id: 'el_triangle',
    name: '三角形',
    category: 'shapes',
    tags: ['三角形', '几何', '多边形'],
    previewSvg: '<svg viewBox="0 0 80 80"><polygon points="40,14 68,64 12,64" fill="#ec4899"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const d = r2(150 * s);
      return { id: newId('p'), type: 'polygon', name: '三角形', x: r2(c.x - d / 2), y: r2(c.y - d / 2), width: d, height: d, sides: 3, innerRatio: 1, fill: { kind: 'solid', color: '#ec4899' } } as PolygonNode;
    },
  },
  {
    id: 'el_diamond',
    name: '菱形',
    category: 'shapes',
    tags: ['菱形', '钻石', '几何'],
    previewSvg: '<svg viewBox="0 0 80 80"><polygon points="40,12 68,40 40,68 12,40" fill="#14b8a6"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const d = r2(150 * s);
      return { id: newId('p'), type: 'polygon', name: '菱形', x: r2(c.x - d / 2), y: r2(c.y - d / 2), width: d, height: d, sides: 4, innerRatio: 1, fill: { kind: 'solid', color: '#14b8a6' } } as PolygonNode;
    },
  },
  {
    id: 'el_hexagon',
    name: '六边形',
    category: 'shapes',
    tags: ['六边形', '蜂窝', '几何'],
    previewSvg: '<svg viewBox="0 0 80 80"><polygon points="40,12 65,26 65,54 40,68 15,54 15,26" fill="#8b5cf6"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const d = r2(150 * s);
      return { id: newId('p'), type: 'polygon', name: '六边形', x: r2(c.x - d / 2), y: r2(c.y - d / 2), width: d, height: d, sides: 6, innerRatio: 1, fill: { kind: 'solid', color: '#8b5cf6' } } as PolygonNode;
    },
  },
  {
    id: 'el_star5',
    name: '五角星',
    category: 'shapes',
    tags: ['星形', '星星', '五角星', '评分'],
    previewSvg: '<svg viewBox="0 0 80 80"><polygon points="40,12 48,31 68,33 53,46 57,66 40,56 23,66 27,46 12,33 32,31" fill="#eab308"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const d = r2(150 * s);
      return { id: newId('p'), type: 'polygon', name: '五角星', x: r2(c.x - d / 2), y: r2(c.y - d / 2), width: d, height: d, sides: 5, innerRatio: 0.44, fill: { kind: 'solid', color: '#eab308' } } as PolygonNode;
    },
  },
  {
    id: 'el_burst',
    name: '爆炸星',
    category: 'shapes',
    tags: ['爆炸', '促销', '星形', '标签'],
    previewSvg: '<svg viewBox="0 0 80 80"><polygon points="40,8 47,23 63,16 58,32 72,40 58,48 63,64 47,57 40,72 33,57 17,64 22,48 8,40 22,32 17,16 33,23" fill="#ef4444"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const d = r2(160 * s);
      return { id: newId('p'), type: 'polygon', name: '爆炸星', x: r2(c.x - d / 2), y: r2(c.y - d / 2), width: d, height: d, sides: 10, innerRatio: 0.68, fill: { kind: 'solid', color: '#ef4444' } } as PolygonNode;
    },
  },
  {
    id: 'el_heart',
    name: '爱心',
    category: 'shapes',
    tags: ['爱心', '心形', '喜欢', '情感'],
    previewSvg: '<svg viewBox="0 0 80 80"><path d="M40 66 C40 66 14 49 14 30 C14 20 22 14 31 14 C36 14 39 17 40 20 C41 17 44 14 49 14 C58 14 66 20 66 30 C66 49 40 66 40 66 Z" fill="#f43f5e"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(140 * s);
      const h = r2(130 * s);
      const k = w / 100;
      const d = `M ${r2(50 * k)} ${r2(92 * k)} C ${r2(50 * k)} ${r2(92 * k)} ${r2(8 * k)} ${r2(64 * k)} ${r2(8 * k)} ${r2(34 * k)} C ${r2(8 * k)} ${r2(16 * k)} ${r2(22 * k)} ${r2(6 * k)} ${r2(36 * k)} ${r2(6 * k)} C ${r2(44 * k)} ${r2(6 * k)} ${r2(48 * k)} ${r2(12 * k)} ${r2(50 * k)} ${r2(18 * k)} C ${r2(52 * k)} ${r2(12 * k)} ${r2(56 * k)} ${r2(6 * k)} ${r2(64 * k)} ${r2(6 * k)} C ${r2(78 * k)} ${r2(6 * k)} ${r2(92 * k)} ${r2(16 * k)} ${r2(92 * k)} ${r2(34 * k)} C ${r2(92 * k)} ${r2(64 * k)} ${r2(50 * k)} ${r2(92 * k)} ${r2(50 * k)} ${r2(92 * k)} Z`;
      return { id: newId('path'), type: 'path', name: '爱心', x: r2(c.x - w / 2), y: r2(c.y - h / 2), width: w, height: h, d, fill: { kind: 'solid', color: '#f43f5e' }, closed: true } as PathNode;
    },
  },
  {
    id: 'el_bubble',
    name: '对话气泡',
    category: 'shapes',
    tags: ['对话框', '气泡', '评论', '文案'],
    previewSvg: '<svg viewBox="0 0 80 80"><path d="M14 16 H66 Q72 16 72 22 V50 Q72 56 66 56 H32 L18 68 V56 H14 Q8 56 8 50 V22 Q8 16 14 16 Z" fill="#0ea5e9"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(200 * s);
      const h = r2(140 * s);
      const r = r2(18 * s);
      const bh = r2(106 * s);
      const d = `M ${r} 0 H ${r2(w - r)} Q ${w} 0 ${w} ${r} V ${r2(bh - r)} Q ${w} ${bh} ${r2(w - r)} ${bh} H ${r2(w * 0.34)} L ${r2(w * 0.16)} ${h} V ${bh} H ${r} Q 0 ${bh} 0 ${r2(bh - r)} V ${r} Q 0 0 ${r} 0 Z`;
      return { id: newId('path'), type: 'path', name: '对话气泡', x: r2(c.x - w / 2), y: r2(c.y - h / 2), width: w, height: h, d, fill: { kind: 'solid', color: '#0ea5e9' }, closed: true } as PathNode;
    },
  },
  {
    id: 'el_ribbon',
    name: '丝带横幅',
    category: 'shapes',
    tags: ['丝带', '横幅', '标题', '装饰'],
    previewSvg: '<svg viewBox="0 0 80 80"><path d="M8 26 H72 L64 40 L72 54 H8 L16 40 Z" fill="#dc2626"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(260 * s);
      const h = r2(74 * s);
      const notch = r2(24 * s);
      const d = `M 0 0 H ${w} L ${r2(w - notch)} ${r2(h / 2)} L ${w} ${h} H 0 L ${notch} ${r2(h / 2)} Z`;
      return { id: newId('path'), type: 'path', name: '丝带横幅', x: r2(c.x - w / 2), y: r2(c.y - h / 2), width: w, height: h, d, fill: { kind: 'solid', color: '#dc2626' }, closed: true } as PathNode;
    },
  },

  /* ============================================================== 线条与箭头 */
  {
    id: 'el_line_solid',
    name: '实线分割线',
    category: 'lines',
    tags: ['线条', '实线', '分割线'],
    previewSvg: '<svg viewBox="0 0 80 80"><line x1="10" y1="40" x2="70" y2="40" stroke="#e2e8f0" stroke-width="4" stroke-linecap="round"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(240 * s);
      return { id: newId('l'), type: 'line', name: '实线', x: r2(c.x - w / 2), y: c.y, width: w, height: 0.5, stroke: { color: '#0f172a', width: r2(3 * s) }, dir: 'tlbr' } as LineNode;
    },
  },
  {
    id: 'el_line_dashed',
    name: '虚线分割线',
    category: 'lines',
    tags: ['虚线', '线条', '分割线', '裁切线'],
    previewSvg: '<svg viewBox="0 0 80 80"><line x1="10" y1="40" x2="70" y2="40" stroke="#94a3b8" stroke-width="4" stroke-dasharray="8 6" stroke-linecap="round"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(240 * s);
      return { id: newId('l'), type: 'line', name: '虚线', x: r2(c.x - w / 2), y: c.y, width: w, height: 0.5, stroke: { color: '#475569', width: r2(3 * s), dash: [r2(10 * s), r2(7 * s)] }, dir: 'tlbr' } as LineNode;
    },
  },
  {
    id: 'el_arrow_right',
    name: '实心箭头',
    category: 'lines',
    tags: ['箭头', '向右', '指引', '流程'],
    previewSvg: '<svg viewBox="0 0 80 80"><path d="M12 34 H48 V22 L68 40 L48 58 V46 H12 Z" fill="#3b82f6"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(200 * s);
      const h = r2(80 * s);
      const d = `M 0 ${r2(h * 0.32)} H ${r2(w * 0.65)} V 0 L ${w} ${r2(h / 2)} L ${r2(w * 0.65)} ${h} V ${r2(h * 0.68)} H 0 Z`;
      return { id: newId('path'), type: 'path', name: '实心箭头', x: r2(c.x - w / 2), y: r2(c.y - h / 2), width: w, height: h, d, fill: { kind: 'solid', color: '#3b82f6' }, closed: true } as PathNode;
    },
  },
  {
    id: 'el_arrow_double',
    name: '双向箭头',
    category: 'lines',
    tags: ['双向箭头', '箭头', '对比', '指引'],
    previewSvg: '<svg viewBox="0 0 80 80"><path d="M10 40 L26 24 V34 H54 V24 L70 40 L54 56 V46 H26 V56 Z" fill="#06b6d4"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(220 * s);
      const h = r2(72 * s);
      const d = `M 0 ${r2(h / 2)} L ${r2(w * 0.2)} 0 V ${r2(h * 0.32)} H ${r2(w * 0.8)} V 0 L ${w} ${r2(h / 2)} L ${r2(w * 0.8)} ${h} V ${r2(h * 0.68)} H ${r2(w * 0.2)} V ${h} Z`;
      return { id: newId('path'), type: 'path', name: '双向箭头', x: r2(c.x - w / 2), y: r2(c.y - h / 2), width: w, height: h, d, fill: { kind: 'solid', color: '#06b6d4' }, closed: true } as PathNode;
    },
  },
  {
    id: 'el_arrow_line',
    name: '线性箭头',
    category: 'lines',
    tags: ['线性箭头', '箭头', '标注', '指引'],
    previewSvg: '<svg viewBox="0 0 80 80"><path d="M12 40 H64 M50 26 L64 40 L50 54" fill="none" stroke="#f8fafc" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(200 * s);
      const h = r2(56 * s);
      const d = `M 0 ${r2(h / 2)} H ${w} M ${r2(w - h * 0.5)} 0 L ${w} ${r2(h / 2)} L ${r2(w - h * 0.5)} ${h}`;
      return { id: newId('path'), type: 'path', name: '线性箭头', x: r2(c.x - w / 2), y: r2(c.y - h / 2), width: w, height: h, d, fill: { kind: 'none' }, stroke: { color: '#0f172a', width: r2(3.5 * s), cap: 'round', join: 'round' }, closed: false } as PathNode;
    },
  },
  {
    id: 'el_wave_line',
    name: '波浪装饰线',
    category: 'lines',
    tags: ['波浪', '装饰线', '分割线'],
    previewSvg: '<svg viewBox="0 0 80 80"><path d="M8 40 Q18 24 28 40 T48 40 T68 40" fill="none" stroke="#a78bfa" stroke-width="4" stroke-linecap="round"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(240 * s);
      const h = r2(36 * s);
      const seg = w / 4;
      const d = `M 0 ${r2(h / 2)} Q ${r2(seg / 2)} 0 ${r2(seg)} ${r2(h / 2)} T ${r2(seg * 2)} ${r2(h / 2)} T ${r2(seg * 3)} ${r2(h / 2)} T ${w} ${r2(h / 2)}`;
      return { id: newId('path'), type: 'path', name: '波浪装饰线', x: r2(c.x - w / 2), y: r2(c.y - h / 2), width: w, height: h, d, fill: { kind: 'none' }, stroke: { color: '#8b5cf6', width: r2(4 * s), cap: 'round' }, closed: false } as PathNode;
    },
  },

  /* ============================================================== 图形与贴纸（全部可编辑编组） */
  {
    id: 'el_badge_hot',
    name: '热门促销徽章',
    category: 'graphics',
    tags: ['促销', '徽章', '热门', '贴纸'],
    previewSvg: '<svg viewBox="0 0 80 80"><polygon points="40,8 47,21 62,15 58,30 72,38 59,48 64,62 49,59 40,72 31,59 16,62 21,48 8,38 22,30 18,15 33,21" fill="#ef4444"/><text x="40" y="45" text-anchor="middle" fill="#fff" font-size="14" font-weight="800">HOT</text></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const d = r2(140 * s);
      const x = r2(c.x - d / 2);
      const y = r2(c.y - d / 2);
      const star: PolygonNode = { id: newId('p'), type: 'polygon', name: '徽章底', x, y, width: d, height: d, sides: 12, innerRatio: 0.78, fill: { kind: 'solid', color: '#ef4444' } };
      const txt: TextNode = { id: newId('t'), type: 'text', name: '徽章文字', x, y: r2(y + d * 0.34), width: d, height: r2(d * 0.34), text: 'HOT', fontSize: r2(34 * s), fontFamily: FONT, fontWeight: 900, color: '#ffffff', align: 'center', lineHeight: 1.1 };
      return { id: newId('g'), type: 'group', name: '热门促销徽章', x, y, width: d, height: d, children: [star, txt] } as GroupNode;
    },
  },
  {
    id: 'el_tag_price',
    name: '折扣价格签',
    category: 'graphics',
    tags: ['价格', '标签', '促销', '贴纸'],
    previewSvg: '<svg viewBox="0 0 80 80"><rect x="10" y="22" width="60" height="36" rx="10" fill="#f59e0b"/><text x="40" y="46" text-anchor="middle" fill="#fff" font-size="15" font-weight="800">¥99</text></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(190 * s);
      const h = r2(84 * s);
      const x = r2(c.x - w / 2);
      const y = r2(c.y - h / 2);
      const bg: RectNode = { id: newId('r'), type: 'rect', name: '标签底', x, y, width: w, height: h, cornerRadius: r2(18 * s), fill: { kind: 'solid', color: '#f59e0b' } };
      const txt: TextNode = { id: newId('t'), type: 'text', name: '价格字', x, y: r2(y + h * 0.22), width: w, height: r2(h * 0.56), text: '限时 ¥99', fontSize: r2(32 * s), fontFamily: FONT, fontWeight: 800, color: '#ffffff', align: 'center', lineHeight: 1.2 };
      return { id: newId('g'), type: 'group', name: '折扣价格签', x, y, width: w, height: h, children: [bg, txt] } as GroupNode;
    },
  },
  {
    id: 'el_stars_rating',
    name: '五星好评组',
    category: 'graphics',
    tags: ['五星', '好评', '星形', '评分'],
    previewSvg: '<svg viewBox="0 0 80 80"><g fill="#facc15"><circle cx="16" cy="40" r="6"/><circle cx="28" cy="40" r="6"/><circle cx="40" cy="40" r="6"/><circle cx="52" cy="40" r="6"/><circle cx="64" cy="40" r="6"/></g></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const sz = r2(34 * s);
      const gap = r2(8 * s);
      const totalW = r2(sz * 5 + gap * 4);
      const sx = r2(c.x - totalW / 2);
      const sy = r2(c.y - sz / 2);
      const stars: PolygonNode[] = Array.from({ length: 5 }, (_, i) => ({
        id: newId('p'),
        type: 'polygon',
        name: `星 ${i + 1}`,
        x: r2(sx + i * (sz + gap)),
        y: sy,
        width: sz,
        height: sz,
        sides: 5,
        innerRatio: 0.44,
        fill: { kind: 'solid', color: '#f59e0b' },
      }));
      return { id: newId('g'), type: 'group', name: '五星好评组', x: sx, y: sy, width: totalW, height: sz, children: stars } as GroupNode;
    },
  },
  {
    id: 'el_stamp_seal',
    name: '品质认证印章',
    category: 'graphics',
    tags: ['印章', '认证', '徽章', '品质'],
    previewSvg: '<svg viewBox="0 0 80 80"><circle cx="40" cy="40" r="28" fill="none" stroke="#dc2626" stroke-width="3"/><circle cx="40" cy="40" r="22" fill="none" stroke="#dc2626" stroke-width="1.5" stroke-dasharray="4 3"/><text x="40" y="45" text-anchor="middle" fill="#dc2626" font-size="13" font-weight="800">优选</text></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const d = r2(150 * s);
      const x = r2(c.x - d / 2);
      const y = r2(c.y - d / 2);
      const outer = { id: newId('e'), type: 'ellipse' as const, name: '外圈', x, y, width: d, height: d, fill: { kind: 'none' as const }, stroke: { color: '#dc2626', width: r2(4 * s) } };
      const pad = r2(12 * s);
      const inner = { id: newId('e'), type: 'ellipse' as const, name: '内圈', x: r2(x + pad), y: r2(y + pad), width: r2(d - pad * 2), height: r2(d - pad * 2), fill: { kind: 'none' as const }, stroke: { color: '#dc2626', width: r2(2 * s), dash: [r2(6 * s), r2(4 * s)] } };
      const txt: TextNode = { id: newId('t'), type: 'text', name: '印章文字', x, y: r2(y + d * 0.36), width: d, height: r2(d * 0.3), text: '品质优选', fontSize: r2(24 * s), fontFamily: FONT, fontWeight: 800, color: '#dc2626', align: 'center', lineHeight: 1.2 };
      return { id: newId('g'), type: 'group', name: '品质认证印章', x, y, width: d, height: d, rotation: -12, children: [outer, inner, txt] } as GroupNode;
    },
  },
  {
    id: 'el_gradient_orb',
    name: '渐变光斑球',
    category: 'graphics',
    tags: ['渐变', '光斑', '装饰', '背景'],
    previewSvg: '<svg viewBox="0 0 80 80"><defs><radialGradient id="og"><stop offset="0%" stop-color="#a855f7"/><stop offset="100%" stop-color="#3b82f6" stop-opacity="0.1"/></radialGradient></defs><circle cx="40" cy="40" r="30" fill="url(#og)"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const d = r2(220 * s);
      return {
        id: newId('e'),
        type: 'ellipse',
        name: '渐变光斑球',
        x: r2(c.x - d / 2),
        y: r2(c.y - d / 2),
        width: d,
        height: d,
        fill: {
          kind: 'radial',
          stops: [
            { offset: 0, color: '#a855f7', opacity: 0.9 },
            { offset: 0.65, color: '#3b82f6', opacity: 0.45 },
            { offset: 1, color: '#3b82f6', opacity: 0 },
          ],
        },
      };
    },
  },
  {
    id: 'el_step_pill',
    name: '步骤序号徽标',
    category: 'graphics',
    tags: ['步骤', '序号', '流程', '徽章'],
    previewSvg: '<svg viewBox="0 0 80 80"><rect x="16" y="16" width="48" height="48" rx="14" fill="#2563eb"/><text x="40" y="47" text-anchor="middle" fill="#fff" font-size="22" font-weight="800">01</text></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const d = r2(84 * s);
      const x = r2(c.x - d / 2);
      const y = r2(c.y - d / 2);
      const bg: RectNode = { id: newId('r'), type: 'rect', name: '序号底', x, y, width: d, height: d, cornerRadius: r2(20 * s), fill: { kind: 'solid', color: '#2563eb' } };
      const txt: TextNode = { id: newId('t'), type: 'text', name: '序号字', x, y: r2(y + d * 0.24), width: d, height: r2(d * 0.52), text: '01', fontSize: r2(34 * s), fontFamily: FONT, fontWeight: 800, color: '#ffffff', align: 'center', lineHeight: 1.2 };
      return { id: newId('g'), type: 'group', name: '步骤序号徽标', x, y, width: d, height: d, children: [bg, txt] } as GroupNode;
    },
  },

  /* ============================================================== 相框与样机（Canva 核心特色） */
  {
    id: 'el_frame_circle',
    name: '圆形相框',
    category: 'frames',
    tags: ['相框', '圆形', '头像', '蒙版'],
    previewSvg: '<svg viewBox="0 0 80 80"><defs><clipPath id="fc"><circle cx="40" cy="40" r="28"/></clipPath></defs><g clip-path="url(#fc)"><rect width="80" height="80" fill="#93c5fd"/><circle cx="54" cy="24" r="7" fill="#fef08a"/><path d="M8 58 Q30 38 48 54 T76 50 V80 H8 Z" fill="#22c55e"/></g><circle cx="40" cy="40" r="28" fill="none" stroke="#e2e8f0" stroke-width="2"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const d = r2(200 * s);
      const x = r2(c.x - d / 2);
      const y = r2(c.y - d / 2);
      const mask = { id: newId('m'), type: 'ellipse' as const, name: '圆形蒙版', x, y, width: d, height: d, fill: { kind: 'solid' as const, color: '#e2e8f0' } };
      return makeFrameGroup('圆形相框', c, d, d, mask);
    },
  },
  {
    id: 'el_frame_rounded',
    name: '圆角相框',
    category: 'frames',
    tags: ['相框', '圆角', '图片框', '蒙版'],
    previewSvg: '<svg viewBox="0 0 80 80"><defs><clipPath id="fr"><rect x="12" y="16" width="56" height="48" rx="12"/></clipPath></defs><g clip-path="url(#fr)"><rect width="80" height="80" fill="#93c5fd"/><circle cx="54" cy="28" r="6" fill="#fef08a"/><path d="M8 54 Q30 38 48 52 T76 48 V80 H8 Z" fill="#22c55e"/></g><rect x="12" y="16" width="56" height="48" rx="12" fill="none" stroke="#e2e8f0" stroke-width="2"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(240 * s);
      const h = r2(180 * s);
      const x = r2(c.x - w / 2);
      const y = r2(c.y - h / 2);
      const mask: RectNode = { id: newId('m'), type: 'rect', name: '圆角蒙版', x, y, width: w, height: h, cornerRadius: r2(24 * s), fill: { kind: 'solid', color: '#e2e8f0' } };
      return makeFrameGroup('圆角相框', c, w, h, mask);
    },
  },
  {
    id: 'el_frame_arch',
    name: '拱门相框',
    category: 'frames',
    tags: ['相框', '拱门', '海报', '蒙版'],
    previewSvg: '<svg viewBox="0 0 80 80"><defs><clipPath id="fa"><path d="M18 68 V36 A22 22 0 0 1 62 36 V68 Z"/></clipPath></defs><g clip-path="url(#fa)"><rect width="80" height="80" fill="#93c5fd"/><circle cx="50" cy="28" r="6" fill="#fef08a"/><path d="M10 56 Q30 40 48 54 T76 50 V80 H10 Z" fill="#22c55e"/></g><path d="M18 68 V36 A22 22 0 0 1 62 36 V68 Z" fill="none" stroke="#e2e8f0" stroke-width="2"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(190 * s);
      const h = r2(250 * s);
      const x = r2(c.x - w / 2);
      const y = r2(c.y - h / 2);
      const r = r2(w / 2);
      const d = `M 0 ${h} V ${r} A ${r} ${r} 0 0 1 ${w} ${r} V ${h} Z`;
      const mask: PathNode = { id: newId('m'), type: 'path', name: '拱门蒙版', x, y, width: w, height: h, d, fill: { kind: 'solid', color: '#e2e8f0' }, closed: true };
      return makeFrameGroup('拱门相框', c, w, h, mask);
    },
  },
  {
    id: 'el_frame_hex',
    name: '六边形相框',
    category: 'frames',
    tags: ['相框', '六边形', '几何', '蒙版'],
    previewSvg: '<svg viewBox="0 0 80 80"><defs><clipPath id="fh"><polygon points="40,10 66,25 66,55 40,70 14,55 14,25"/></clipPath></defs><g clip-path="url(#fh)"><rect width="80" height="80" fill="#93c5fd"/><circle cx="52" cy="28" r="6" fill="#fef08a"/><path d="M8 56 Q30 40 48 54 T76 50 V80 H8 Z" fill="#22c55e"/></g><polygon points="40,10 66,25 66,55 40,70 14,55 14,25" fill="none" stroke="#e2e8f0" stroke-width="2"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const d = r2(210 * s);
      const x = r2(c.x - d / 2);
      const y = r2(c.y - d / 2);
      const mask: PolygonNode = { id: newId('m'), type: 'polygon', name: '六边形蒙版', x, y, width: d, height: d, sides: 6, innerRatio: 1, fill: { kind: 'solid', color: '#e2e8f0' } };
      return makeFrameGroup('六边形相框', c, d, d, mask);
    },
  },
  {
    id: 'el_frame_phone',
    name: '手机样机框',
    category: 'frames',
    tags: ['样机', '手机', '相框', '展示'],
    previewSvg: '<svg viewBox="0 0 80 80"><rect x="22" y="8" width="36" height="64" rx="8" fill="#1e293b" stroke="#64748b" stroke-width="2"/><rect x="26" y="15" width="28" height="50" rx="4" fill="#93c5fd"/><rect x="35" y="11" width="10" height="2" rx="1" fill="#475569"/></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(190 * s);
      const h = r2(360 * s);
      const x = r2(c.x - w / 2);
      const y = r2(c.y - h / 2);
      const pad = r2(12 * s);
      const body: RectNode = { id: newId('r'), type: 'rect', name: '机身边框', x, y, width: w, height: h, cornerRadius: r2(28 * s), fill: { kind: 'solid', color: '#0f172a' }, stroke: { color: '#475569', width: r2(2 * s) } };
      const screenMask: RectNode = { id: newId('m'), type: 'rect', name: '屏幕蒙版', x: r2(x + pad), y: r2(y + pad * 1.4), width: r2(w - pad * 2), height: r2(h - pad * 2.8), cornerRadius: r2(18 * s), fill: { kind: 'solid', color: '#e2e8f0' } };
      const screenGroup = makeFrameGroup('屏幕画面', { x: c.x, y: c.y }, screenMask.width, screenMask.height, screenMask);
      return { id: newId('g'), type: 'group', name: '手机样机框', x, y, width: w, height: h, children: [body, screenGroup] } as GroupNode;
    },
  },

  /* ============================================================== 表格与排版卡片 */
  {
    id: 'el_table_business',
    name: '商务深蓝表格',
    category: 'tables',
    tags: ['表格', '商务', 'Excel', '清单'],
    previewSvg: '<svg viewBox="0 0 80 80"><rect x="10" y="16" width="60" height="14" fill="#1e3a8a"/><rect x="10" y="30" width="60" height="16" fill="#ffffff" stroke="#cbd5e1"/><rect x="10" y="46" width="60" height="16" fill="#f1f5f9" stroke="#cbd5e1"/><line x1="30" y1="16" x2="30" y2="62" stroke="#cbd5e1"/><line x1="50" y1="16" x2="50" y2="62" stroke="#cbd5e1"/></svg>',
    build: (c, u) => {
      const tbl = buildCustomTableNode({ x: 0, y: 0, rows: 4, cols: 4, unit: u, name: '商务表格', headerFill: '#1e3a8a', headerColor: '#ffffff' });
      tbl.x = r2(c.x - tbl.width / 2);
      tbl.y = r2(c.y - tbl.height / 2);
      return tbl;
    },
  },
  {
    id: 'el_table_quote',
    name: '报价汇总表（含公式）',
    category: 'tables',
    tags: ['表格', '报价', '公式', 'SUM', 'Excel'],
    previewSvg: '<svg viewBox="0 0 80 80"><rect x="10" y="16" width="60" height="12" fill="#0f766e"/><rect x="10" y="28" width="60" height="22" fill="#ffffff" stroke="#cbd5e1"/><rect x="10" y="50" width="60" height="14" fill="#ccfbf1" stroke="#cbd5e1"/></svg>',
    build: (c, u) => {
      const tbl = buildCustomTableNode({ x: 0, y: 0, rows: 4, cols: 4, unit: u, name: '报价汇总表', headerFill: '#0f766e', headerColor: '#ffffff' });
      tbl.cells = [
        [{ text: '项目', bold: true, align: 'center' }, { text: '单价', bold: true, align: 'center' }, { text: '数量', bold: true, align: 'center' }, { text: '小计', bold: true, align: 'center' }],
        [{ text: '高清喷绘' }, { text: '120', align: 'right' }, { text: '3', align: 'right' }, { text: '360', formula: '=B2*C2', align: 'right' }],
        [{ text: '展架制作' }, { text: '260', align: 'right' }, { text: '2', align: 'right' }, { text: '520', formula: '=B3*C3', align: 'right' }],
        [{ text: '合计', bold: true }, { text: '' }, { text: '' }, { text: '880', formula: '=SUM(D2:D3)', bold: true, align: 'right', fill: '#f0fdfa' }],
      ];
      tbl.x = r2(c.x - tbl.width / 2);
      tbl.y = r2(c.y - tbl.height / 2);
      return tbl;
    },
  },
  {
    id: 'el_card_kpi',
    name: '数据指标卡片',
    category: 'tables',
    tags: ['卡片', 'KPI', '数据', '排版'],
    previewSvg: '<svg viewBox="0 0 80 80"><rect x="10" y="16" width="60" height="48" rx="10" fill="#1e293b" stroke="#3b82f6" stroke-width="2"/><text x="20" y="34" fill="#94a3b8" font-size="9">本月营收</text><text x="20" y="54" fill="#38bdf8" font-size="16" font-weight="800">98.6%</text></svg>',
    build: (c, u) => {
      const s = scaleUnit(u);
      const w = r2(240 * s);
      const h = r2(130 * s);
      const x = r2(c.x - w / 2);
      const y = r2(c.y - h / 2);
      const bg: RectNode = { id: newId('r'), type: 'rect', name: '卡片底板', x, y, width: w, height: h, cornerRadius: r2(16 * s), fill: { kind: 'solid', color: '#0f172a' }, stroke: { color: '#3b82f6', width: r2(2 * s) } };
      const label: TextNode = { id: newId('t'), type: 'text', name: '指标标题', x: r2(x + 20 * s), y: r2(y + 18 * s), width: r2(w - 40 * s), height: r2(28 * s), text: '核心增长指标', fontSize: r2(16 * s), fontFamily: FONT, fontWeight: 500, color: '#94a3b8', align: 'left', lineHeight: 1.3 };
      const numTxt: TextNode = { id: newId('t'), type: 'text', name: '指标数值', x: r2(x + 20 * s), y: r2(y + 54 * s), width: r2(w - 40 * s), height: r2(56 * s), text: '+128.5%', fontSize: r2(40 * s), fontFamily: FONT, fontWeight: 800, color: '#38bdf8', align: 'left', lineHeight: 1.2 };
      return { id: newId('g'), type: 'group', name: '数据指标卡片', x, y, width: w, height: h, children: [bg, label, numTxt] } as GroupNode;
    },
  },

  /* ============================================================== 标识标牌（行业导视 / 安全 / 公共设施） */
  /* ---- 方向箭头 ---- */
  signageElement({
    id: 'sign_arrow_up', name: '向上箭头', tags: ['标识', '箭头', '方向', '向上', '导视'], plate: SIGN_BLUE,
    ops: [{ k: 'path', d: 'M32 66 H48 V38 H58 L40 16 L22 38 H32 Z' }],
  }),
  signageElement({
    id: 'sign_arrow_down', name: '向下箭头', tags: ['标识', '箭头', '方向', '向下', '导视'], plate: SIGN_BLUE,
    ops: [{ k: 'path', d: 'M32 14 H48 V42 H58 L40 64 L22 42 H32 Z' }],
  }),
  signageElement({
    id: 'sign_arrow_left', name: '向左箭头', tags: ['标识', '箭头', '方向', '向左', '导视'], plate: SIGN_BLUE,
    ops: [{ k: 'path', d: 'M66 32 V48 H38 V58 L16 40 L38 22 V32 Z' }],
  }),
  signageElement({
    id: 'sign_arrow_right', name: '向右箭头', tags: ['标识', '箭头', '方向', '向右', '导视'], plate: SIGN_BLUE,
    ops: [{ k: 'path', d: 'M14 32 H42 V22 L64 40 L42 58 V48 H14 Z' }],
  }),
  signageElement({
    id: 'sign_arrow_turn_left', name: '左转箭头', tags: ['标识', '箭头', '左转', '转角', '导视'], plate: SIGN_BLUE,
    ops: [
      { k: 'path', d: 'M48 66 V38 H30', fill: 'none', stroke: SIGN_WHITE, sw: 9, cap: 'round', join: 'round' },
      { k: 'path', d: 'M30 24 L10 38 L30 52 Z' },
    ],
  }),
  signageElement({
    id: 'sign_arrow_turn_right', name: '右转箭头', tags: ['标识', '箭头', '右转', '转角', '导视'], plate: SIGN_BLUE,
    ops: [
      { k: 'path', d: 'M32 66 V38 H50', fill: 'none', stroke: SIGN_WHITE, sw: 9, cap: 'round', join: 'round' },
      { k: 'path', d: 'M50 24 L70 38 L50 52 Z' },
    ],
  }),
  signageElement({
    id: 'sign_arrow_diagonal', name: '斜向箭头', tags: ['标识', '箭头', '斜向', '右上', '导视'], plate: SIGN_BLUE,
    ops: [
      { k: 'path', d: 'M18 64 L58 24', fill: 'none', stroke: SIGN_WHITE, sw: 9, cap: 'round' },
      { k: 'path', d: 'M38 18 H62 V42', fill: 'none', stroke: SIGN_WHITE, sw: 9, cap: 'round', join: 'round' },
    ],
  }),

  /* ---- 出口 / 紧急出口 ---- */
  signageElement({
    id: 'sign_exit', name: '安全出口', tags: ['标识', '出口', '安全', '疏散', '导视'], plate: SIGN_GREEN,
    ops: [
      { k: 'rect', x: 13, y: 16, w: 22, h: 46, rx: 3, fill: 'none', stroke: SIGN_WHITE, sw: 5 },
      { k: 'circle', cx: 31, cy: 40, r: 2.5 },
      { k: 'path', d: 'M38 40 H62', fill: 'none', stroke: SIGN_WHITE, sw: 8, cap: 'round' },
      { k: 'path', d: 'M54 26 L68 40 L54 54 Z' },
    ],
  }),
  signageElement({
    id: 'sign_emergency_exit', name: '紧急出口', tags: ['标识', '出口', '紧急', '安全', '疏散'], plate: SIGN_GREEN,
    ops: [
      { k: 'rect', x: 12, y: 14, w: 20, h: 34, rx: 3, fill: 'none', stroke: SIGN_WHITE, sw: 4 },
      { k: 'path', d: 'M34 31 H56', fill: 'none', stroke: SIGN_WHITE, sw: 7, cap: 'round' },
      { k: 'path', d: 'M50 19 L62 31 L50 43 Z' },
      { k: 'text', text: 'EXIT', x: 8, y: 52, w: 64, h: 16, size: 15, weight: 800 },
    ],
  }),

  /* ---- 卫生间 ---- */
  signageElement({
    id: 'sign_toilet_male', name: '男卫生间', tags: ['标识', '卫生间', '男', '洗手间', '公共设施'], plate: SIGN_BLUE,
    ops: [
      { k: 'circle', cx: 40, cy: 20, r: 7 },
      { k: 'path', d: 'M40 29 C46 29 51 33 51 39 V49 H46 L45 64 H41 L40 55 L39 64 H35 L34 49 H29 V39 C29 33 34 29 40 29 Z' },
    ],
  }),
  signageElement({
    id: 'sign_toilet_female', name: '女卫生间', tags: ['标识', '卫生间', '女', '洗手间', '公共设施'], plate: SIGN_BLUE,
    ops: [
      { k: 'circle', cx: 40, cy: 20, r: 7 },
      { k: 'path', d: 'M40 29 C46 29 50 33 50 38 L55 56 H46 V64 H34 V56 H25 L30 38 C30 33 34 29 40 29 Z' },
    ],
  }),
  signageElement({
    id: 'sign_toilet_accessible', name: '无障碍卫生间', tags: ['标识', '卫生间', '无障碍', '轮椅', '公共设施'], plate: SIGN_BLUE,
    ops: [
      { k: 'circle', cx: 28, cy: 17, r: 5.5 },
      { k: 'path', d: 'M28 24 V39 H40', fill: 'none', stroke: SIGN_WHITE, sw: 5.5, cap: 'round', join: 'round' },
      { k: 'circle', cx: 42, cy: 51, r: 12.5, fill: 'none', stroke: SIGN_WHITE, sw: 5.5 },
    ],
  }),
  signageElement({
    id: 'sign_nursery', name: '母婴室', tags: ['标识', '母婴室', '婴儿', '哺乳', '公共设施'], plate: SIGN_BLUE,
    ops: [
      { k: 'rect', x: 32, y: 26, w: 16, h: 34, rx: 7 },
      { k: 'rect', x: 34.5, y: 18, w: 11, h: 9, rx: 2 },
      { k: 'path', d: 'M36 18 H44 L42 10 H38 Z' },
    ],
  }),

  /* ---- 停车 ---- */
  signageElement({
    id: 'sign_parking', name: '停车场', tags: ['标识', '停车', '停车场', 'P', '导视'], plate: SIGN_BLUE,
    ops: [{ k: 'text', text: 'P', x: 0, y: 8, w: 80, h: 64, size: 56 }],
  }),
  signageElement({
    id: 'sign_no_parking', name: '禁止停车', tags: ['标识', '停车', '禁止停车', '禁停', '禁令'], plate: SIGN_WHITE, plateStroke: SIGN_GRAY,
    ops: [
      { k: 'circle', cx: 40, cy: 40, r: 27, fill: 'none', stroke: SIGN_RED, sw: 7 },
      { k: 'path', d: 'M21 21 L59 59', fill: 'none', stroke: SIGN_RED, sw: 7, cap: 'round' },
      { k: 'text', text: 'P', x: 0, y: 12, w: 80, h: 56, size: 44, color: SIGN_RED },
    ],
  }),

  /* ---- 吸烟 ---- */
  signageElement({
    id: 'sign_no_smoking', name: '禁止吸烟', tags: ['标识', '禁烟', '禁止吸烟', '香烟', '禁令'], plate: SIGN_WHITE, plateStroke: SIGN_GRAY,
    ops: [
      { k: 'circle', cx: 40, cy: 40, r: 27, fill: 'none', stroke: SIGN_RED, sw: 7 },
      { k: 'path', d: 'M21 21 L59 59', fill: 'none', stroke: SIGN_RED, sw: 7, cap: 'round' },
      { k: 'rect', x: 23, y: 37, w: 26, h: 7, rx: 1.5, fill: SIGN_DARK },
      { k: 'rect', x: 51, y: 37, w: 6, h: 7, rx: 1.5, fill: SIGN_SLATE },
      { k: 'path', d: 'M56 32 Q60 26 56 20', fill: 'none', stroke: SIGN_SLATE, sw: 3, cap: 'round' },
    ],
  }),
  signageElement({
    id: 'sign_smoking_area', name: '吸烟区', tags: ['标识', '吸烟区', '香烟', '公共设施'], plate: SIGN_SLATE,
    ops: [
      { k: 'rect', x: 20, y: 36, w: 28, h: 8, rx: 2 },
      { k: 'rect', x: 49, y: 36, w: 7, h: 8, rx: 2 },
      { k: 'path', d: 'M25 30 Q29 24 25 18', fill: 'none', stroke: SIGN_WHITE, sw: 3, cap: 'round' },
      { k: 'path', d: 'M35 30 Q39 22 35 14', fill: 'none', stroke: SIGN_WHITE, sw: 3, cap: 'round' },
    ],
  }),

  /* ---- 消防 ---- */
  signageElement({
    id: 'sign_fire_extinguisher', name: '灭火器', tags: ['标识', '消防', '灭火器', '安全', '公共设施'], plate: SIGN_RED,
    ops: [
      { k: 'rect', x: 32, y: 32, w: 18, h: 30, rx: 5 },
      { k: 'rect', x: 37, y: 25, w: 8, h: 8, rx: 1 },
      { k: 'path', d: 'M29 23 H45', fill: 'none', stroke: SIGN_WHITE, sw: 4, cap: 'round' },
      { k: 'path', d: 'M32 37 Q22 39 22 49', fill: 'none', stroke: SIGN_WHITE, sw: 3.5, cap: 'round' },
    ],
  }),
  signageElement({
    id: 'sign_fire_alarm', name: '火警报警', tags: ['标识', '消防', '火警', '警报', '安全'], plate: SIGN_RED,
    ops: [
      { k: 'path', d: 'M40 14 C31 14 27 23 27 34 V40 L20 50 H60 L53 40 V34 C53 23 49 14 40 14 Z' },
      { k: 'circle', cx: 40, cy: 56, r: 4.5 },
      { k: 'rect', x: 37, y: 8, w: 6, h: 7, rx: 1 },
    ],
  }),
  signageElement({
    id: 'sign_fire_hydrant', name: '消防栓', tags: ['标识', '消防', '消防栓', '消火栓', '安全'], plate: SIGN_RED,
    ops: [
      { k: 'path', d: 'M30 29 C30 22 34 17 40 17 C46 17 50 22 50 29 Z' },
      { k: 'rect', x: 30, y: 28, w: 20, h: 31, rx: 4 },
      { k: 'rect', x: 20, y: 36, w: 10, h: 8, rx: 2 },
      { k: 'rect', x: 50, y: 36, w: 10, h: 8, rx: 2 },
      { k: 'rect', x: 26, y: 59, w: 28, h: 5, rx: 2 },
      { k: 'rect', x: 36, y: 10, w: 8, h: 8, rx: 1.5 },
    ],
  }),

  /* ---- 急救 / 医院 ---- */
  signageElement({
    id: 'sign_first_aid', name: '急救', tags: ['标识', '急救', '医疗', '十字', '医院'], plate: SIGN_GREEN,
    ops: [{ k: 'path', d: 'M34 18 H46 V34 H62 V46 H46 V62 H34 V46 H18 V34 H34 Z' }],
  }),
  signageElement({
    id: 'sign_hospital', name: '医院', tags: ['标识', '医院', '医疗', 'H', '导视'], plate: SIGN_BLUE,
    ops: [{ k: 'text', text: 'H', x: 0, y: 8, w: 80, h: 64, size: 56 }],
  }),

  /* ---- 楼梯 / 电梯 / 扶梯 ---- */
  signageElement({
    id: 'sign_stairs', name: '楼梯', tags: ['标识', '楼梯', '台阶', '导视', '公共设施'], plate: SIGN_BLUE,
    ops: [{ k: 'path', d: 'M18 64 H30 V52 H42 V40 H54 V28 H62 V64 Z' }],
  }),
  signageElement({
    id: 'sign_elevator', name: '电梯', tags: ['标识', '电梯', '升降', '导视', '公共设施'], plate: SIGN_BLUE,
    ops: [
      { k: 'rect', x: 22, y: 14, w: 36, h: 52, rx: 5, fill: 'none', stroke: SIGN_WHITE, sw: 4 },
      { k: 'path', d: 'M33 36 L40 26 L47 36 Z' },
      { k: 'path', d: 'M33 44 L40 54 L47 44 Z' },
    ],
  }),
  signageElement({
    id: 'sign_escalator', name: '自动扶梯', tags: ['标识', '扶梯', '自动扶梯', '电梯', '导视'], plate: SIGN_BLUE,
    ops: [
      { k: 'path', d: 'M16 64 H30 L60 28 H68', fill: 'none', stroke: SIGN_WHITE, sw: 5, cap: 'round', join: 'round' },
      { k: 'path', d: 'M8 50 H20 L52 14 H64', fill: 'none', stroke: SIGN_WHITE, sw: 4, cap: 'round', join: 'round' },
      { k: 'circle', cx: 44, cy: 34, r: 4.5 },
      { k: 'path', d: 'M44 39 L42 47 M44 41 L49 46', fill: 'none', stroke: SIGN_WHITE, sw: 3.5, cap: 'round' },
    ],
  }),

  /* ---- 问询 / 导览 ---- */
  signageElement({
    id: 'sign_info', name: '问询台', tags: ['标识', '问询', '信息', '服务台', '导视'], plate: SIGN_BLUE,
    ops: [
      { k: 'circle', cx: 40, cy: 24, r: 5.5 },
      { k: 'rect', x: 36.5, y: 32, w: 7, h: 27, rx: 3.5 },
    ],
  }),
  signageElement({
    id: 'sign_guide_map', name: '导览图', tags: ['标识', '导览', '地图', '指示牌', '导视'], plate: SIGN_BLUE,
    ops: [
      { k: 'path', d: 'M18 24 L32 18 L48 24 L62 18 V56 L48 62 L32 56 L18 62 Z', fill: 'none', stroke: SIGN_WHITE, sw: 4, join: 'round' },
      { k: 'path', d: 'M32 18 V56 M48 24 V62', fill: 'none', stroke: SIGN_WHITE, sw: 3, cap: 'round' },
      { k: 'circle', cx: 40, cy: 39, r: 5 },
    ],
  }),

  /* ---- 禁令 / 警告 ---- */
  signageElement({
    id: 'sign_no_entry', name: '禁止通行', tags: ['标识', '禁止通行', '禁令', '安全', '交通'], plate: SIGN_WHITE, plateStroke: SIGN_GRAY,
    ops: [
      { k: 'circle', cx: 40, cy: 40, r: 27, fill: SIGN_RED },
      { k: 'rect', x: 21, y: 36, w: 38, h: 8, rx: 2 },
    ],
  }),
  signageElement({
    id: 'sign_warning', name: '警告', tags: ['标识', '警告', '注意', '三角', '安全'], plate: SIGN_AMBER,
    ops: [
      { k: 'path', d: 'M40 14 L68 62 H12 Z', fill: 'none', stroke: SIGN_INK, sw: 5, join: 'round' },
      { k: 'rect', x: 37, y: 28, w: 6, h: 15, rx: 2, fill: SIGN_INK },
      { k: 'circle', cx: 40, cy: 52, r: 4, fill: SIGN_INK },
    ],
  }),
  signageElement({
    id: 'sign_caution', name: '注意', tags: ['标识', '注意', '提醒', '感叹号', '安全'], plate: SIGN_AMBER,
    ops: [
      { k: 'rect', x: 34, y: 16, w: 12, h: 28, rx: 6, fill: SIGN_INK },
      { k: 'circle', cx: 40, cy: 57, r: 8, fill: SIGN_INK },
    ],
  }),

  /* ---- 监控 / 回收 ---- */
  signageElement({
    id: 'sign_cctv', name: '监控摄像', tags: ['标识', '监控', '摄像', '安防', '安全'], plate: SIGN_INK,
    ops: [
      { k: 'path', d: 'M22 30 V18', fill: 'none', stroke: SIGN_WHITE, sw: 4, cap: 'round' },
      { k: 'rect', x: 16, y: 30, w: 24, h: 20, rx: 4 },
      { k: 'path', d: 'M40 34 L58 26 V54 L40 46 Z' },
    ],
  }),
  signageElement({
    id: 'sign_recycle', name: '回收', tags: ['标识', '回收', '环保', '循环', '公共设施'], plate: SIGN_GREEN,
    ops: [
      { k: 'path', d: SIGN_RECYCLE_ARROW, rot: 0 },
      { k: 'path', d: SIGN_RECYCLE_ARROW, rot: 120 },
      { k: 'path', d: SIGN_RECYCLE_ARROW, rot: 240 },
    ],
  }),

  /* ---- 行李 / 交通 / 售票 ---- */
  signageElement({
    id: 'sign_luggage', name: '行李寄存', tags: ['标识', '行李', '寄存', '箱包', '交通'], plate: SIGN_BLUE,
    ops: [
      { k: 'path', d: 'M32 28 V22 Q32 17 37 17 H43 Q48 17 48 22 V28', fill: 'none', stroke: SIGN_WHITE, sw: 4, cap: 'round' },
      { k: 'rect', x: 22, y: 28, w: 36, h: 31, rx: 4 },
      { k: 'rect', x: 29, y: 35, w: 5, h: 17, rx: 2, fill: SIGN_BLUE },
      { k: 'rect', x: 46, y: 35, w: 5, h: 17, rx: 2, fill: SIGN_BLUE },
    ],
  }),
  signageElement({
    id: 'sign_taxi', name: '出租车上客点', tags: ['标识', '出租车', '打车', '交通', '导视'], plate: SIGN_AMBER,
    ops: [
      { k: 'rect', x: 35, y: 25, w: 10, h: 7, rx: 1.5, fill: SIGN_INK },
      { k: 'path', d: 'M24 44 L30 32 H50 L56 44 Z', fill: SIGN_INK },
      { k: 'rect', x: 14, y: 44, w: 52, h: 11, rx: 4, fill: SIGN_INK },
      { k: 'circle', cx: 27, cy: 56, r: 6, fill: SIGN_INK },
      { k: 'circle', cx: 53, cy: 56, r: 6, fill: SIGN_INK },
    ],
  }),
  signageElement({
    id: 'sign_bus', name: '公交车站', tags: ['标识', '公交', '巴士', '车站', '交通'], plate: SIGN_BLUE,
    ops: [
      { k: 'rect', x: 18, y: 20, w: 44, h: 35, rx: 6 },
      { k: 'rect', x: 24, y: 27, w: 9, h: 10, rx: 2, fill: SIGN_BLUE },
      { k: 'rect', x: 35.5, y: 27, w: 9, h: 10, rx: 2, fill: SIGN_BLUE },
      { k: 'rect', x: 47, y: 27, w: 9, h: 10, rx: 2, fill: SIGN_BLUE },
      { k: 'circle', cx: 27, cy: 57, r: 5 },
      { k: 'circle', cx: 53, cy: 57, r: 5 },
    ],
  }),
  signageElement({
    id: 'sign_ticket', name: '售票处', tags: ['标识', '售票', '门票', '票务', '导视'], plate: SIGN_BLUE,
    ops: [
      { k: 'rect', x: 16, y: 28, w: 48, h: 26, rx: 5 },
      { k: 'path', d: 'M36 28 V54', fill: 'none', stroke: SIGN_BLUE, sw: 2.5, dash: [3.5, 3.5] },
      { k: 'circle', cx: 16, cy: 41, r: 4.5, fill: SIGN_BLUE },
      { k: 'circle', cx: 64, cy: 41, r: 4.5, fill: SIGN_BLUE },
    ],
  }),

  /* ---- 时钟 / 定位 / 电话 / 网络 / 充电 ---- */
  signageElement({
    id: 'sign_clock', name: '时钟', tags: ['标识', '时钟', '时间', '服务', '公共设施'], plate: SIGN_BLUE,
    ops: [
      { k: 'circle', cx: 40, cy: 40, r: 26, fill: 'none', stroke: SIGN_WHITE, sw: 5 },
      { k: 'path', d: 'M40 40 V25 M40 40 H53', fill: 'none', stroke: SIGN_WHITE, sw: 5, cap: 'round' },
      { k: 'circle', cx: 40, cy: 40, r: 3.5 },
    ],
  }),
  signageElement({
    id: 'sign_map_pin', name: '地图定位', tags: ['标识', '定位', '地图', '位置', '导视'], plate: SIGN_BLUE,
    ops: [
      { k: 'path', d: 'M40 14 C51 14 60 23 60 34 C60 48 40 66 40 66 C40 66 20 48 20 34 C20 23 29 14 40 14 Z' },
      { k: 'circle', cx: 40, cy: 34, r: 8, fill: SIGN_BLUE },
    ],
  }),
  signageElement({
    id: 'sign_phone', name: '公用电话', tags: ['标识', '电话', '公用电话', '通讯', '公共设施'], plate: SIGN_BLUE,
    ops: [
      { k: 'path', d: 'M22 16 H30 L34 28 L28 32 C32 42 38 48 48 52 L52 46 L64 50 V58 C64 61 61 64 58 64 C36 64 16 44 16 22 C16 19 19 16 22 16 Z' },
    ],
  }),
  signageElement({
    id: 'sign_wifi', name: '无线网络', tags: ['标识', 'WIFI', '网络', '无线', '公共设施'], plate: SIGN_BLUE,
    ops: [
      { k: 'circle', cx: 40, cy: 58, r: 4.5 },
      { k: 'path', d: 'M30 49 Q40 39 50 49', fill: 'none', stroke: SIGN_WHITE, sw: 4.5, cap: 'round' },
      { k: 'path', d: 'M23 42 Q40 25 57 42', fill: 'none', stroke: SIGN_WHITE, sw: 4.5, cap: 'round' },
      { k: 'path', d: 'M16 35 Q40 11 64 35', fill: 'none', stroke: SIGN_WHITE, sw: 4.5, cap: 'round' },
    ],
  }),
  signageElement({
    id: 'sign_charging', name: '充电站', tags: ['标识', '充电', 'USB', '电源', '公共设施'], plate: SIGN_BLUE,
    ops: [{ k: 'path', d: 'M46 14 L26 44 H38 L34 66 L56 34 H42 Z' }],
  }),

  /* ---- 清洁 / 禁止拍照 ---- */
  signageElement({
    id: 'sign_keep_clean', name: '保持清洁', tags: ['标识', '清洁', '垃圾', '卫生', '公共设施'], plate: SIGN_GREEN,
    ops: [
      { k: 'path', d: 'M34 22 V18 H46 V22', fill: 'none', stroke: SIGN_WHITE, sw: 3.5, cap: 'round', join: 'round' },
      { k: 'rect', x: 24, y: 22, w: 32, h: 7, rx: 2 },
      { k: 'path', d: 'M28 31 H52 L48 64 H32 Z' },
      { k: 'path', d: 'M36 38 V56 M44 38 V56', fill: 'none', stroke: SIGN_GREEN, sw: 3, cap: 'round' },
    ],
  }),
  signageElement({
    id: 'sign_no_photo', name: '禁止拍照', tags: ['标识', '禁止拍照', '相机', '禁令', '安全'], plate: SIGN_WHITE, plateStroke: SIGN_GRAY,
    ops: [
      { k: 'circle', cx: 40, cy: 40, r: 27, fill: 'none', stroke: SIGN_RED, sw: 7 },
      { k: 'path', d: 'M21 21 L59 59', fill: 'none', stroke: SIGN_RED, sw: 7, cap: 'round' },
      { k: 'rect', x: 22, y: 32, w: 36, h: 23, rx: 4, fill: SIGN_DARK },
      { k: 'rect', x: 31, y: 27, w: 13, h: 6, rx: 2, fill: SIGN_DARK },
      { k: 'circle', cx: 40, cy: 44, r: 7.5 },
      { k: 'circle', cx: 40, cy: 44, r: 3.5, fill: SIGN_DARK },
    ],
  }),
];

export function findCanvaElement(id: string): CanvaElementDef | undefined {
  return CANVA_ELEMENTS.find((e) => e.id === id);
}
