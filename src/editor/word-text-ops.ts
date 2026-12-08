/**
 * Word 式富文本操作纯函数引擎（零 DOM 依赖，便于单元测试）：
 * - 精准维护 TextNode.runs 区间（支持局部加粗/斜体/下划线/删除线/字号/字体/颜色/荧光高亮/上下标）
 * - 文本编辑 diff 偏移同步（打字/删除/粘贴不破坏已有局部格式）
 * - Word 智能样式切换（选区全为某样式则取消，否则全应用）
 * - 列表回车延续与空行退出、清除格式、格式刷提取
 */
import type { TextNode, TextRun, TextRunStyle } from '../shared/design-schema.ts';

function cleanStyle(s: TextRunStyle): TextRunStyle {
  const out: TextRunStyle = {};
  if (s.fontFamily !== undefined) out.fontFamily = s.fontFamily;
  if (s.fontSize !== undefined) out.fontSize = s.fontSize;
  if (s.fontWeight !== undefined) out.fontWeight = s.fontWeight;
  if (s.color !== undefined) out.color = s.color;
  if (s.italic !== undefined) out.italic = s.italic;
  if (s.underline !== undefined) out.underline = s.underline;
  if (s.strikethrough !== undefined) out.strikethrough = s.strikethrough;
  if (s.highlight !== undefined && s.highlight !== '' && s.highlight !== 'transparent') out.highlight = s.highlight;
  if (s.script !== undefined) out.script = s.script;
  return out;
}

function isEmptyStyle(s: TextRunStyle): boolean {
  return Object.keys(s).length === 0;
}

function styleEquals(a: TextRunStyle, b: TextRunStyle): boolean {
  const ka = Object.keys(a) as (keyof TextRunStyle)[];
  const kb = Object.keys(b) as (keyof TextRunStyle)[];
  if (ka.length !== kb.length) return false;
  return ka.every((k) => a[k] === b[k]);
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** 将索引对齐到完整的 UTF-16 码点边界，避免在代理对中间截断 */
function clampToCodePointBoundary(text: string, index: number, direction: 'floor' | 'ceil' = 'floor'): number {
  const i = Math.max(0, Math.min(text.length, Math.floor(index)));
  if (i > 0 && i < text.length && isLowSurrogate(text.charCodeAt(i)) && isHighSurrogate(text.charCodeAt(i - 1))) {
    return direction === 'floor' ? i - 1 : i + 1;
  }
  return i;
}

/** 归一化 runs：裁剪到 [0, textLen]、拆解重叠为不交区间并合并相邻同样式区间 */
export function normalizeRuns(runs: readonly TextRun[] | undefined, textLen: number): TextRun[] {
  if (!runs || runs.length === 0 || textLen <= 0) return [];
  const clamped = runs
    .map((r) => ({
      start: Math.max(0, Math.min(textLen, Math.floor(r.start))),
      end: Math.max(0, Math.min(textLen, Math.floor(r.end))),
      style: cleanStyle(r.style),
    }))
    .filter((r) => r.end > r.start && !isEmptyStyle(r.style));

  if (clamped.length === 0) return [];

  const cuts = new Set<number>();
  for (const r of clamped) {
    cuts.add(r.start);
    cuts.add(r.end);
  }
  const points = Array.from(cuts).sort((a, b) => a - b);
  const out: TextRun[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const s = points[i];
    const e = points[i + 1];
    if (e <= s) continue;
    let merged: TextRunStyle = {};
    for (const r of clamped) {
      if (r.start <= s && r.end >= e) {
        merged = { ...merged, ...r.style };
      }
    }
    merged = cleanStyle(merged);
    if (isEmptyStyle(merged)) continue;
    const prev = out[out.length - 1];
    if (prev && prev.end === s && styleEquals(prev.style, merged)) {
      prev.end = e;
    } else {
      out.push({ start: s, end: e, style: merged });
    }
  }
  return out;
}

/** 计算单次文本变更的公共前后缀并同步更新 runs 偏移 */
export function adjustRunsForTextChange(oldText: string, newText: string, runs: readonly TextRun[] | undefined): TextRun[] {
  if (!runs || runs.length === 0) return [];
  if (oldText === newText) return normalizeRuns(runs, newText.length);

  let prefix = 0;
  const minLen = Math.min(oldText.length, newText.length);
  while (prefix < minLen && oldText[prefix] === newText[prefix]) prefix++;
  if (prefix > 0) {
    const oldSplit = prefix < oldText.length && isLowSurrogate(oldText.charCodeAt(prefix)) && isHighSurrogate(oldText.charCodeAt(prefix - 1));
    const newSplit = prefix < newText.length && isLowSurrogate(newText.charCodeAt(prefix)) && isHighSurrogate(newText.charCodeAt(prefix - 1));
    if (oldSplit || newSplit) prefix -= 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
  ) {
    suffix++;
  }
  if (suffix > 0) {
    const oldIdx = oldText.length - suffix;
    const newIdx = newText.length - suffix;
    const oldSplit = oldIdx > 0 && oldIdx < oldText.length && isLowSurrogate(oldText.charCodeAt(oldIdx)) && isHighSurrogate(oldText.charCodeAt(oldIdx - 1));
    const newSplit = newIdx > 0 && newIdx < newText.length && isLowSurrogate(newText.charCodeAt(newIdx)) && isHighSurrogate(newText.charCodeAt(newIdx - 1));
    if (oldSplit || newSplit) suffix -= 1;
  }

  const removedEnd = oldText.length - suffix;
  const insertedLen = newText.length - suffix - prefix;
  const delta = newText.length - oldText.length;

  const next: TextRun[] = [];
  for (const r of runs) {
    let s = r.start;
    let e = r.end;

    // 变更在 run 右侧：不变
    if (prefix >= e) {
      // 如果正好在 run 末尾紧挨着输入文字，顺延该 run 样式（符合 Word 习惯）
      if (prefix === e && removedEnd === e && insertedLen > 0) {
        e += insertedLen;
      }
      next.push({ start: s, end: e, style: { ...r.style } });
      continue;
    }
    // 变更在 run 左侧：整体平移
    if (removedEnd <= s) {
      next.push({ start: s + delta, end: e + delta, style: { ...r.style } });
      continue;
    }
    // 变更与 run 相交
    const newS = s < prefix ? s : prefix;
    const newE = e > removedEnd ? e + delta : prefix + (s < prefix ? insertedLen : 0);
    if (newE > newS) {
      next.push({ start: newS, end: newE, style: { ...r.style } });
    }
  }
  return normalizeRuns(next, newText.length);
}

/** 构造选区与节点基础样式合并后的有效样式（逐字符一致度检查） */
export function queryRangeStyle(
  node: TextNode,
  start: number,
  end: number,
): {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  color: string;
  highlight: string;
  fontSize: number;
  fontFamily: string;
} {
  const rawS = Math.min(start, end);
  const rawE = Math.max(start, end);
  const s = clampToCodePointBoundary(node.text, rawS, 'floor');
  const e = rawS === rawE ? s : clampToCodePointBoundary(node.text, rawE, 'ceil');
  const runs = normalizeRuns(node.runs, node.text.length);

  if (s === e) {
    // 光标态：检查光标前一个字符（或节点默认样式）
    const probe = s > 0 ? s - 1 : 0;
    const hit = runs.find((r) => probe >= r.start && probe < r.end);
    return {
      bold: (hit?.style.fontWeight ?? node.fontWeight) >= 700,
      italic: Boolean(hit?.style.italic ?? node.italic),
      underline: Boolean(hit?.style.underline ?? node.underline),
      strikethrough: Boolean(hit?.style.strikethrough ?? node.strikethrough),
      color: hit?.style.color ?? node.color,
      highlight: hit?.style.highlight ?? '',
      fontSize: hit?.style.fontSize ?? node.fontSize,
      fontFamily: hit?.style.fontFamily ?? node.fontFamily,
    };
  }

  let allBold = true;
  let allItalic = true;
  let allUnderline = true;
  let allStrike = true;
  let firstColor: string | null = null;
  let firstHighlight: string | null = null;
  let firstSize: number | null = null;
  let firstFamily: string | null = null;

  // 采样区间内各个分片
  const points = new Set<number>([s, e]);
  for (const r of runs) {
    if (r.start > s && r.start < e) points.add(r.start);
    if (r.end > s && r.end < e) points.add(r.end);
  }
  const sorted = Array.from(points).sort((a, b) => a - b);
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const hit = runs.find((r) => a >= r.start && a < r.end);
    const w = hit?.style.fontWeight ?? node.fontWeight;
    const it = Boolean(hit?.style.italic ?? node.italic);
    const ul = Boolean(hit?.style.underline ?? node.underline);
    const st = Boolean(hit?.style.strikethrough ?? node.strikethrough);
    if (w < 700) allBold = false;
    if (!it) allItalic = false;
    if (!ul) allUnderline = false;
    if (!st) allStrike = false;
    if (firstColor === null) firstColor = hit?.style.color ?? node.color;
    if (firstHighlight === null) firstHighlight = hit?.style.highlight ?? '';
    if (firstSize === null) firstSize = hit?.style.fontSize ?? node.fontSize;
    if (firstFamily === null) firstFamily = hit?.style.fontFamily ?? node.fontFamily;
  }

  return {
    bold: allBold,
    italic: allItalic,
    underline: allUnderline,
    strikethrough: allStrike,
    color: firstColor ?? node.color,
    highlight: firstHighlight ?? '',
    fontSize: firstSize ?? node.fontSize,
    fontFamily: firstFamily ?? node.fontFamily,
  };
}

/** 对选区 [start, end) 应用样式补丁；若未选区（start === end）或全选，则直接修改节点级默认属性并清理冗余 run */
export function applyStyleToRange(
  node: TextNode,
  start: number,
  end: number,
  patch: Partial<TextRunStyle>,
): Partial<TextNode> {
  const rawS = Math.min(start, end);
  const rawE = Math.max(start, end);
  const s = clampToCodePointBoundary(node.text, rawS, 'floor');
  const e = rawS === rawE ? s : clampToCodePointBoundary(node.text, rawE, 'ceil');

  // 无选区或全选整个文本框：应用到节点主属性，并从 runs 中剥离对应字段（保持整框干净一致）
  if (s === e || (s === 0 && e === node.text.length)) {
    const nodePatch: Partial<TextNode> = {};
    if (patch.fontFamily !== undefined) nodePatch.fontFamily = patch.fontFamily;
    if (patch.fontSize !== undefined) nodePatch.fontSize = patch.fontSize;
    if (patch.fontWeight !== undefined) nodePatch.fontWeight = patch.fontWeight;
    if (patch.color !== undefined) nodePatch.color = patch.color;
    if (patch.italic !== undefined) nodePatch.italic = patch.italic;
    if (patch.underline !== undefined) nodePatch.underline = patch.underline;
    if (patch.strikethrough !== undefined) nodePatch.strikethrough = patch.strikethrough;

    // 荧光高亮/上下标没有节点级字段，全选时挂一个全长 run
    const needsRun = patch.highlight !== undefined || patch.script !== undefined;
    const baseRuns = normalizeRuns(node.runs, node.text.length);
    const stripped = baseRuns.map((r) => {
      const nextStyle = { ...r.style };
      for (const k of Object.keys(patch) as (keyof TextRunStyle)[]) {
        if (k !== 'highlight' && k !== 'script') delete nextStyle[k];
      }
      return { ...r, style: nextStyle };
    });
    if (needsRun && node.text.length > 0) {
      const extra: TextRunStyle = {};
      if (patch.highlight !== undefined) extra.highlight = patch.highlight || undefined;
      if (patch.script !== undefined) extra.script = patch.script;
      const withoutSpecial = stripped.map((r) => {
        const st = { ...r.style };
        if (patch.highlight !== undefined) delete st.highlight;
        if (patch.script !== undefined) delete st.script;
        return { ...r, style: st };
      });
      const combined = patch.highlight === '' ? withoutSpecial : [...withoutSpecial, { start: 0, end: node.text.length, style: extra }];
      nodePatch.runs = normalizeRuns(combined, node.text.length);
    } else {
      nodePatch.runs = normalizeRuns(stripped, node.text.length);
    }
    return nodePatch;
  }

  // 局部选区 [s, e)
  const existing = normalizeRuns(node.runs, node.text.length);
  const nextRuns: TextRun[] = [];
  for (const r of existing) {
    if (r.end <= s || r.start >= e) {
      nextRuns.push(r);
      continue;
    }
    if (r.start < s) nextRuns.push({ start: r.start, end: s, style: { ...r.style } });
    if (r.end > e) nextRuns.push({ start: e, end: r.end, style: { ...r.style } });
    const overlapS = Math.max(r.start, s);
    const overlapE = Math.min(r.end, e);
    const merged: TextRunStyle = { ...r.style, ...patch };
    if (patch.highlight === '' || patch.highlight === 'transparent') delete merged.highlight;
    nextRuns.push({ start: overlapS, end: overlapE, style: merged });
  }

  // 填补选区中原本无 run 覆盖的空隙
  const covered: [number, number][] = existing
    .filter((r) => r.end > s && r.start < e)
    .map((r) => [Math.max(s, r.start), Math.min(e, r.end)] as [number, number])
    .sort((a, b) => a[0] - b[0]);

  let cursor = s;
  for (const [cs, ce] of covered) {
    if (cs > cursor) {
      const gapStyle: TextRunStyle = { ...patch };
      if (gapStyle.highlight === '' || gapStyle.highlight === 'transparent') delete gapStyle.highlight;
      nextRuns.push({ start: cursor, end: cs, style: gapStyle });
    }
    cursor = Math.max(cursor, ce);
  }
  if (cursor < e) {
    const gapStyle: TextRunStyle = { ...patch };
    if (gapStyle.highlight === '' || gapStyle.highlight === 'transparent') delete gapStyle.highlight;
    nextRuns.push({ start: cursor, end: e, style: gapStyle });
  }

  return { runs: normalizeRuns(nextRuns, node.text.length) };
}

/** Word 智能切换布尔样式（B / I / U / S） */
export function toggleRangeFlag(
  node: TextNode,
  start: number,
  end: number,
  flag: 'bold' | 'italic' | 'underline' | 'strikethrough',
): Partial<TextNode> {
  const cur = queryRangeStyle(node, start, end);
  if (flag === 'bold') {
    return applyStyleToRange(node, start, end, { fontWeight: cur.bold ? 400 : 700 });
  }
  if (flag === 'italic') {
    return applyStyleToRange(node, start, end, { italic: !cur.italic });
  }
  if (flag === 'underline') {
    return applyStyleToRange(node, start, end, { underline: !cur.underline });
  }
  return applyStyleToRange(node, start, end, { strikethrough: !cur.strikethrough });
}

/** Word 清除格式：有选区时清除选区内的局部覆盖；无选区时重置整框为干净正文 */
export function clearRangeFormatting(node: TextNode, start?: number, end?: number): Partial<TextNode> {
  const s = start ?? 0;
  const e = end ?? 0;
  if (s !== e) {
    const lo = Math.max(0, Math.min(s, e));
    const hi = Math.min(node.text.length, Math.max(s, e));
    const kept: TextRun[] = [];
    for (const r of normalizeRuns(node.runs, node.text.length)) {
      if (r.end <= lo || r.start >= hi) {
        kept.push(r);
      } else {
        if (r.start < lo) kept.push({ start: r.start, end: lo, style: { ...r.style } });
        if (r.end > hi) kept.push({ start: hi, end: r.end, style: { ...r.style } });
      }
    }
    return { runs: kept };
  }
  return {
    fontWeight: 400,
    italic: false,
    underline: false,
    strikethrough: false,
    letterSpacing: 0,
    paragraphSpacing: 0,
    textIndent: 0,
    listStyle: 'none',
    backgroundColor: undefined,
    runs: [],
  };
}

/** 列表模式回车处理：空行按回车自动退出列表，非空行正常换行延续列表 */
export function handleListEnter(
  text: string,
  caretPos: number,
  listStyle: 'none' | 'bullet' | 'number' | undefined,
): { exitList: boolean } {
  if (!listStyle || listStyle === 'none') return { exitList: false };
  const lineStart = text.lastIndexOf('\n', Math.max(0, caretPos - 1)) + 1;
  const nextNl = text.indexOf('\n', caretPos);
  const lineEnd = nextNl === -1 ? text.length : nextNl;
  const currentLine = text.slice(lineStart, lineEnd);
  return { exitList: currentLine.trim() === '' };
}

/** 提取格式刷样式快照 */
export type TextFormatBrush = Pick<
  TextNode,
  'fontFamily' | 'fontSize' | 'fontWeight' | 'color' | 'italic' | 'underline' | 'strikethrough' | 'align' | 'lineHeight' | 'letterSpacing' | 'listStyle' | 'textIndent'
>;

export function captureFormatBrush(node: TextNode): TextFormatBrush {
  return {
    fontFamily: node.fontFamily,
    fontSize: node.fontSize,
    fontWeight: node.fontWeight,
    color: node.color,
    italic: node.italic,
    underline: node.underline,
    strikethrough: node.strikethrough,
    align: node.align,
    lineHeight: node.lineHeight,
    letterSpacing: node.letterSpacing,
    listStyle: node.listStyle,
    textIndent: node.textIndent,
  };
}
