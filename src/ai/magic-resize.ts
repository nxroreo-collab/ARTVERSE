/**
 * 智能多尺寸延展引擎（Magic Resize）：
 * 识别源画板中各元素的语义角色（背景/标题/副题/主视觉/按钮/落款/常规元素），
 * 一键在同文档派生多个目标尺寸画板并按比例+安全区智能重排，而非机械拉伸变形！
 */
import type { DesignDocument, Page, SceneNode } from '../shared/design-schema.ts';
import { cloneNodeWithNewIds, newId, nodeBounds, scaleNode, translateNode } from '../shared/design-schema.ts';

const r2 = (v: number) => Math.round(v * 100) / 100;

export interface ResizeTargetPreset {
  key: string;
  name: string;
  width: number;
  height: number;
  note: string;
}

export const MAGIC_RESIZE_PRESETS: ResizeTargetPreset[] = [
  { key: 'square', name: '社媒方图 1:1', width: 1080, height: 1080, note: '微信朋友圈 / 电商主图' },
  { key: 'xhs', name: '小红书竖版 3:4', width: 1080, height: 1440, note: '图文封面 / 海报' },
  { key: 'story', name: '竖屏长图 9:16', width: 1080, height: 1920, note: '手机海报 / 闪屏' },
  { key: 'wx-cover', name: '公众号头图 2.35:1', width: 1175, height: 500, note: '横幅封面' },
  { key: 'banner', name: '宽屏门头横幅 3:1', width: 1800, height: 600, note: '横幅 / 灯箱 / 网页 Hero' },
  { key: 'rollup', name: '易拉宝展架 2:5', width: 800, height: 2000, note: '线下展架' },
];

/** 推断节点的隐式语义角色（当节点未显式标注 semanticRole 时） */
function inferRole(node: SceneNode, page: Page): NonNullable<SceneNode['semanticRole']> | 'other' {
  if (node.semanticRole) return node.semanticRole;
  const b = nodeBounds(node);
  const relW = b.width / Math.max(1, page.width);
  const relH = b.height / Math.max(1, page.height);
  const relY = (b.y - page.y) / Math.max(1, page.height);

  if (relW >= 0.85 && relH >= 0.7) return 'bg';
  if (relW >= 0.85 && relY > 0.82 && relH < 0.2) return 'footer';
  if (node.type === 'text' && node.fontSize >= Math.min(page.width, page.height) * 0.045) return 'title';
  if (node.type === 'image' && relW * relH >= 0.12) return 'hero';
  return 'other';
}

/** 根据源画板派生单个目标尺寸画板并执行角色感知智能重排 */
export function buildResizedPage(sourcePage: Page, target: { name: string; width: number; height: number }, offsetX: number): Page {
  const srcW = Math.max(1, sourcePage.width);
  const srcH = Math.max(1, sourcePage.height);
  const dstW = Math.max(10, target.width);
  const dstH = Math.max(10, target.height);

  const sx = dstW / srcW;
  const sy = dstH / srcH;
  const uniform = Math.min(sx, sy);

  const nextNodes: SceneNode[] = sourcePage.nodes.map((srcNode) => {
    const cloned = cloneNodeWithNewIds(srcNode, () => newId());
    const role = inferRole(cloned, sourcePage);
    const b = nodeBounds(cloned);
    const localX = b.x - sourcePage.x;
    const localY = b.y - sourcePage.y;

    // 1. 全幅背景 / 页脚条：铺满目标尺寸对应轴
    if (role === 'bg') {
      const scaled = scaleNode(cloned, { x: b.x, y: b.y }, sx, sy);
      return translateNode(scaled, r2(offsetX + localX * sx - b.x), r2(localY * sy - b.y));
    }
    if (role === 'footer') {
      const nextH = Math.max(12, r2(b.height * uniform));
      const scaled = scaleNode(cloned, { x: b.x, y: b.y }, sx, nextH / Math.max(1, b.height));
      return translateNode(scaled, r2(offsetX + localX * sx - b.x), r2(dstH - nextH - b.y));
    }

    // 2. 其余前景元素（标题/正文/视觉/按钮）：等比缩放防变形 + 锚点比例重定位 + 防越界夹取
    const scaled = scaleNode(cloned, { x: b.x, y: b.y }, uniform, uniform);
    const sb = nodeBounds(scaled);
    const relCx = (localX + b.width / 2) / srcW;
    const relCy = (localY + b.height / 2) / srcH;

    let targetX = offsetX + relCx * dstW - sb.width / 2;
    let targetY = relCy * dstH - sb.height / 2;

    // 文本宽度在横竖切换时弹性适配目标画板安全宽度
    const pad = Math.min(dstW, dstH) * 0.05;
    if (scaled.type === 'text' && sb.width > dstW - pad * 2) {
      const clampedW = Math.max(40, r2(dstW - pad * 2));
      const adjusted = { ...scaled, width: clampedW };
      targetX = Math.max(offsetX + pad, Math.min(offsetX + dstW - pad - clampedW, targetX));
      targetY = Math.max(pad, Math.min(dstH - pad - sb.height, targetY));
      return translateNode(adjusted, r2(targetX - sb.x), r2(targetY - sb.y));
    }

    targetX = Math.max(offsetX + pad * 0.5, Math.min(offsetX + dstW - pad * 0.5 - sb.width, targetX));
    targetY = Math.max(pad * 0.5, Math.min(dstH - pad * 0.5 - sb.height, targetY));
    return translateNode(scaled, r2(targetX - sb.x), r2(targetY - sb.y));
  });

  return {
    id: newId('p'),
    name: target.name,
    x: r2(offsetX),
    y: 0,
    width: dstW,
    height: dstH,
    background: sourcePage.background,
    nodes: nextNodes,
  };
}

/** 一键派生多个目标尺寸画板并横向整齐追加到文档中 */
export function applyMagicResize(
  doc: DesignDocument,
  sourcePageIndex: number,
  targets: { name: string; width: number; height: number }[],
): { doc: DesignDocument; addedIndices: number[] } {
  const sourcePage = doc.pages[sourcePageIndex] ?? doc.pages[0];
  if (!sourcePage || targets.length === 0) return { doc, addedIndices: [] };

  let cursorX = Math.max(...doc.pages.map((p) => p.x + p.width)) + 120;
  const newPages: Page[] = [];
  const addedIndices: number[] = [];

  for (const t of targets) {
    const page = buildResizedPage(sourcePage, t, cursorX);
    addedIndices.push(doc.pages.length + newPages.length);
    newPages.push(page);
    cursorX += t.width + 120;
  }

  return {
    doc: { ...doc, pages: [...doc.pages, ...newPages] },
    addedIndices,
  };
}
