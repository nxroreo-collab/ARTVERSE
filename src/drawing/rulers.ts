/**
 * 专业辅助绘图尺引擎（对称尺 + 透视网格 + 2.5D 等距网格）：
 * - 对称尺：支持垂直镜像、水平镜像、四象限双轴镜像、N 瓣万花筒放射对称（3~24 瓣），自动把用户一笔扩展为多笔
 * - 透视网格：支持 1 点透视、2 点透视灭点参考线生成与绘图方向吸附
 * - 2.5D 等距轴测网格：30° / 90° / 150° 轴测辅助线生成与角度吸附
 */
import type { Rect } from '../shared/design-schema.ts';
import type { DrawRulerMode } from '../editor/types.ts';
import type { StrokeSample } from './stroke-stabilizer.ts';

export interface GuideSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  accent?: boolean;
}

/** 按当前对称尺模式，将一条手绘样本扩展为多条对称样本（返回数组第 0 项为原笔触） */
export function expandSymmetricSamples(
  samples: StrokeSample[],
  mode: DrawRulerMode,
  center: { x: number; y: number },
  radialSegments = 8,
): StrokeSample[][] {
  if (samples.length === 0) return [];
  if (mode === 'mirror-v') {
    const mirror = samples.map((s) => ({ ...s, x: 2 * center.x - s.x }));
    return [samples, mirror];
  }
  if (mode === 'mirror-h') {
    const mirror = samples.map((s) => ({ ...s, y: 2 * center.y - s.y }));
    return [samples, mirror];
  }
  if (mode === 'quad') {
    return [
      samples,
      samples.map((s) => ({ ...s, x: 2 * center.x - s.x })),
      samples.map((s) => ({ ...s, y: 2 * center.y - s.y })),
      samples.map((s) => ({ ...s, x: 2 * center.x - s.x, y: 2 * center.y - s.y })),
    ];
  }
  if (mode === 'radial') {
    const n = Math.max(3, Math.min(24, Math.round(radialSegments)));
    const out: StrokeSample[][] = [samples];
    for (let k = 1; k < n; k++) {
      const ang = (Math.PI * 2 * k) / n;
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      out.push(
        samples.map((s) => {
          const dx = s.x - center.x;
          const dy = s.y - center.y;
          return {
            ...s,
            x: center.x + dx * cos - dy * sin,
            y: center.y + dx * sin + dy * cos,
          };
        }),
      );
    }
    return out;
  }
  return [samples];
}

/** 透视与等距绘图吸附：在按住辅助尺吸附时，将当前点投影到最近的灭点射线或轴测角度线上 */
export function snapPointToRuler(
  origin: { x: number; y: number },
  curr: { x: number; y: number },
  mode: DrawRulerMode,
  page: Rect,
): { x: number; y: number } {
  const dx = curr.x - origin.x;
  const dy = curr.y - origin.y;
  const len = Math.hypot(dx, dy);
  if (len < 2) return curr;

  const candidateDirs: { ux: number; uy: number }[] = [];

  if (mode === 'perspective-1') {
    const vp = { x: page.x + page.width / 2, y: page.y + page.height * 0.42 };
    const vx = vp.x - origin.x;
    const vy = vp.y - origin.y;
    const vl = Math.hypot(vx, vy);
    candidateDirs.push({ ux: 1, uy: 0 }, { ux: 0, uy: 1 });
    if (vl > 1) candidateDirs.push({ ux: vx / vl, uy: vy / vl });
  } else if (mode === 'perspective-2') {
    const vp1 = { x: page.x - page.width * 0.15, y: page.y + page.height * 0.45 };
    const vp2 = { x: page.x + page.width * 1.15, y: page.y + page.height * 0.45 };
    candidateDirs.push({ ux: 0, uy: 1 });
    for (const vp of [vp1, vp2]) {
      const vx = vp.x - origin.x;
      const vy = vp.y - origin.y;
      const vl = Math.hypot(vx, vy);
      if (vl > 1) candidateDirs.push({ ux: vx / vl, uy: vy / vl });
    }
  } else if (mode === 'isometric') {
    // 30° / 90° / 150° 等距轴测三轴
    for (const deg of [30, 90, 150]) {
      const rad = (deg * Math.PI) / 180;
      candidateDirs.push({ ux: Math.cos(rad), uy: Math.sin(rad) });
    }
  } else {
    return curr;
  }

  let best = curr;
  let bestDot = -1;
  for (const dir of candidateDirs) {
    const proj = dx * dir.ux + dy * dir.uy;
    const cosSim = Math.abs(proj) / len;
    if (cosSim > bestDot) {
      bestDot = cosSim;
      best = { x: origin.x + dir.ux * proj, y: origin.y + dir.uy * proj };
    }
  }
  return bestDot > 0.92 ? best : curr;
}

/** 生成画布上可见的辅助尺参考线（仅视觉提示，不参与导出） */
export function buildRulerOverlaySegments(
  mode: DrawRulerMode,
  page: Rect,
  radialSegments = 8,
): { lines: GuideSegment[]; points: { x: number; y: number; label: string }[] } {
  const cx = page.x + page.width / 2;
  const cy = page.y + page.height / 2;
  const lines: GuideSegment[] = [];
  const points: { x: number; y: number; label: string }[] = [];

  if (mode === 'mirror-v' || mode === 'quad') {
    lines.push({ x1: cx, y1: page.y - 40, x2: cx, y2: page.y + page.height + 40, accent: true });
  }
  if (mode === 'mirror-h' || mode === 'quad') {
    lines.push({ x1: page.x - 40, y1: cy, x2: page.x + page.width + 40, y2: cy, accent: true });
  }
  if (mode === 'radial') {
    const n = Math.max(3, Math.min(24, Math.round(radialSegments)));
    const r = Math.hypot(page.width, page.height) * 0.6;
    for (let i = 0; i < n; i++) {
      const a = (Math.PI * 2 * i) / n - Math.PI / 2;
      lines.push({ x1: cx, y1: cy, x2: cx + Math.cos(a) * r, y2: cy + Math.sin(a) * r, accent: i === 0 });
    }
    points.push({ x: cx, y: cy, label: `${n} 瓣对称中心` });
  }
  if (mode === 'perspective-1') {
    const vy = page.y + page.height * 0.42;
    lines.push({ x1: page.x - 80, y1: vy, x2: page.x + page.width + 80, y2: vy, accent: true });
    const r = Math.hypot(page.width, page.height) * 0.85;
    for (let i = 0; i < 16; i++) {
      const a = (Math.PI * 2 * i) / 16;
      lines.push({ x1: cx, y1: vy, x2: cx + Math.cos(a) * r, y2: vy + Math.sin(a) * r });
    }
    points.push({ x: cx, y: vy, label: 'VP1' });
  }
  if (mode === 'perspective-2') {
    const vy = page.y + page.height * 0.45;
    const vp1 = { x: page.x - page.width * 0.15, y: vy };
    const vp2 = { x: page.x + page.width * 1.15, y: vy };
    lines.push({ x1: vp1.x, y1: vy, x2: vp2.x, y2: vy, accent: true });
    const r = Math.hypot(page.width, page.height) * 1.3;
    for (const vp of [vp1, vp2]) {
      for (let i = -5; i <= 5; i++) {
        const a = (i * 12 * Math.PI) / 180 + (vp === vp1 ? 0 : Math.PI);
        lines.push({ x1: vp.x, y1: vp.y, x2: vp.x + Math.cos(a) * r, y2: vp.y + Math.sin(a) * r });
      }
    }
    points.push({ x: vp1.x, y: vp1.y, label: 'VP1' }, { x: vp2.x, y: vp2.y, label: 'VP2' });
  }
  if (mode === 'isometric') {
    const step = Math.max(24, Math.round(Math.min(page.width, page.height) / 10));
    const tan30 = Math.tan(Math.PI / 6);
    for (let x = page.x - page.height / tan30; x <= page.x + page.width + page.height / tan30; x += step * 2) {
      lines.push({ x1: x, y1: page.y, x2: x + page.height / tan30, y2: page.y + page.height });
      lines.push({ x1: x, y1: page.y, x2: x - page.height / tan30, y2: page.y + page.height });
    }
    for (let x = page.x; x <= page.x + page.width; x += step) {
      lines.push({ x1: x, y1: page.y, x2: x, y2: page.y + page.height });
    }
  }

  return { lines, points };
}
