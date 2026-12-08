/**
 * 文字轮廓化（text → vector path）的前端封装。
 *
 * 浏览器拿不到系统字体轮廓，所以轮廓由本地 Node 服务解析字体文件后返回：
 * - listFonts()                 拉取本机字体列表
 * - outlineTextViaServer()      单个文字串 → 单位 em 的 SVG path（y 向下，基线在 y=0）
 * - documentWithOutlinedText()  文档内所有 TextNode 换成 PathNode（导出转曲用）
 *
 * 坐标系约定（与 src/render/svg.ts 严格对齐，别搞双重平移）：
 * - 服务端返回的 d 以 em 为单位、基线在 y=0、y 向下；
 * - SVG 序列化器渲染 path 节点时是 `transform="translate(node.x node.y)"`，
 *   也就是说 PathNode.d 必须是「节点自身坐标系」里的绝对坐标，node.x/node.y 不能再烘焙进 d；
 * - 文字基线在渲染器里是 `y = node.y + fontSize * 0.86`（renderText 的 tspan y），
 *   所以节点内的变换是：x' = dx + fontSize * x，y' = fontSize*0.86 + lineIndex*lineH + fontSize * y。
 *
 * 能力与限制说明：
 * - 支持 TrueType（.ttf / .ttc 多字面）与 OpenType CFF（.otf）解析，以及 kern + GPOS 字距调整；
 * - 富文本 runs（同一节点多字号/多色）只按节点基础样式转曲；
 * - 沿路径文字（pathId）、自动换行两端对齐、段间距等特殊排版只做近似。
 */
import type { DesignDocument, Page, PathNode, SceneNode, TextNode } from '../shared/design-schema.ts';
import { walkNodes } from '../shared/design-schema.ts';
import { wrapLines } from '../render/svg.ts';

const API_BASE = '/api';

export interface ServerFontListEntry {
  file: string;
  name: string;
  faceIndex?: number;
  format?: 'ttf' | 'ttc' | 'otf';
  hasKerning?: boolean;
}

export interface OutlinePathResult {
  d: string;
  advance: number;
  missing: string[];
  kerningApplied?: boolean;
}

export interface FontCoverageReport {
  file: string;
  faceIndex: number;
  fontName: string;
  format: 'ttf' | 'ttc' | 'otf';
  hasKerning: boolean;
  totalUnique: number;
  supported: number;
  missing: string[];
}

/* ------------------------------------------------------------------ 服务端接口 */

let fontListCache: Promise<ServerFontListEntry[]> | null = null;

/** 拉取本机字体列表（结果缓存；失败时会重置缓存以便重试） */
export async function listFonts(): Promise<ServerFontListEntry[]> {
  if (!fontListCache) {
    fontListCache = fetch(`${API_BASE}/fonts`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`字体列表接口失败（HTTP ${res.status}）`);
        const payload = (await res.json()) as { data?: unknown };
        const list = Array.isArray(payload.data) ? payload.data : [];
        return list
          .map((item): ServerFontListEntry | null => {
            const record = item as {
              file?: unknown;
              name?: unknown;
              faceIndex?: unknown;
              format?: unknown;
              hasKerning?: unknown;
            } | null;
            if (!record || typeof record.file !== 'string' || record.file === '') return null;
            const fmt = record.format === 'ttf' || record.format === 'ttc' || record.format === 'otf' ? record.format : undefined;
            return {
              file: record.file,
              name: typeof record.name === 'string' && record.name !== '' ? record.name : record.file,
              ...(typeof record.faceIndex === 'number' && Number.isInteger(record.faceIndex) ? { faceIndex: record.faceIndex } : {}),
              ...(fmt ? { format: fmt } : {}),
              ...(typeof record.hasKerning === 'boolean' ? { hasKerning: record.hasKerning } : {}),
            };
          })
          .filter((item): item is ServerFontListEntry => item !== null);
      })
      .catch((error: unknown) => {
        fontListCache = null;
        throw error;
      });
  }
  return fontListCache;
}

/** 单个文字串转 path（支持 .ttf / .ttc 多字面 / .otf 及 kern/GPOS 字距调整）；服务端不可用返回 null */
export async function outlineTextViaServer(opts: {
  file: string;
  text: string;
  faceIndex?: number;
  letterSpacing?: number;
  kerning?: boolean;
}): Promise<OutlinePathResult | null> {
  try {
    const res = await fetch(`${API_BASE}/fonts/outline`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        file: opts.file,
        faceIndex: opts.faceIndex ?? 0,
        text: opts.text,
        letterSpacing: opts.letterSpacing ?? 0,
        kerning: opts.kerning !== false,
      }),
    });
    if (!res.ok) return null;
    const payload = (await res.json()) as {
      data?: { d?: unknown; advance?: unknown; missing?: unknown; kerningApplied?: unknown };
    };
    const data = payload.data;
    if (!data || typeof data.d !== 'string') return null;
    const advance = Number(data.advance);
    return {
      d: data.d,
      advance: Number.isFinite(advance) ? advance : 0,
      missing: Array.isArray(data.missing) ? data.missing.map((item) => String(item)) : [],
      kerningApplied: Boolean(data.kerningApplied),
    };
  } catch {
    return null;
  }
}

const coverageCache = new Map<string, FontCoverageReport>();
const MAX_COVERAGE_CACHE = 400;

/** 毫秒级缺字检测：查询指定字体文件对一段文案的字形覆盖率与缺字清单（含去重缓存） */
export async function checkFontCoverageViaServer(opts: {
  file: string;
  text: string;
  faceIndex?: number;
}): Promise<FontCoverageReport | null> {
  const faceIndex = opts.faceIndex ?? 0;
  // 按去重排序后的非空白字符作为缓存键，文案微调或重复检查直接零请求命中
  const uniqueChars = [...new Set([...opts.text].filter((ch) => !/^\s$/.test(ch)))].sort().join('');
  if (!uniqueChars) {
    return {
      file: opts.file,
      faceIndex,
      fontName: opts.file,
      format: opts.file.toLowerCase().endsWith('.otf') ? 'otf' : opts.file.toLowerCase().endsWith('.ttc') ? 'ttc' : 'ttf',
      hasKerning: false,
      totalUnique: 0,
      supported: 0,
      missing: [],
    };
  }
  const cacheKey = `${opts.file}#${faceIndex}|${uniqueChars}`;
  const cached = coverageCache.get(cacheKey);
  if (cached) return cached;

  try {
    const res = await fetch(`${API_BASE}/fonts/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        file: opts.file,
        faceIndex,
        text: uniqueChars,
      }),
    });
    if (!res.ok) return null;
    const payload = (await res.json()) as { data?: FontCoverageReport };
    const report = payload.data ?? null;
    if (report) {
      if (coverageCache.size >= MAX_COVERAGE_CACHE) coverageCache.clear();
      coverageCache.set(cacheKey, report);
    }
    return report;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ path 数值变换 */

const PATH_TOKEN_RE = /[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)/g;
const OUT_SCALE = 1000;

function fmt(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * OUT_SCALE) / OUT_SCALE;
  return rounded === 0 ? '0' : String(rounded);
}

/**
 * 把 em 单位的 path 数值变换到节点局部坐标（只认服务端产出的 M / L / C / Z）。
 * x' = dx + scale * x，y' = dy + scale * y。
 */
function transformEmPath(d: string, scale: number, dx: number, dy: number): string {
  const tokens = d.match(PATH_TOKEN_RE);
  if (!tokens) return '';
  const out: string[] = [];
  let i = 0;
  const read = (): number => {
    const value = Number(tokens[i]);
    i += 1;
    return Number.isFinite(value) ? value : 0;
  };
  while (i < tokens.length) {
    const command = tokens[i];
    i += 1;
    switch (command) {
      case 'M':
      case 'L':
        out.push(`${command} ${fmt(dx + scale * read())} ${fmt(dy + scale * read())}`);
        break;
      case 'C': {
        const values = [read(), read(), read(), read(), read(), read()];
        out.push(`C ${values.map((value, index) => fmt((index % 2 === 0 ? dx : dy) + scale * value)).join(' ')}`);
        break;
      }
      case 'Z':
        out.push('Z');
        break;
      default:
        // 其它命令不应出现；直接丢弃，避免把非法数值写进 path
        break;
    }
  }
  return out.join(' ');
}

/* ------------------------------------------------------------------ 字体匹配 */

const CJK_TEXT_RE = /[\u2E80-\u2EFF\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;

const CJK_FONT_KEYWORDS = [
  'yahei',
  'msyh',
  'simsun',
  'simhei',
  'stsong',
  'stkaiti',
  'kaiti',
  'fangsong',
  'dengxian',
  'mingliu',
  'pmingliu',
  'microsoft jhenghei',
  'noto sans cjk',
  'noto serif cjk',
  'source han',
  'pingfang',
  'wenquanyi',
  'droid sans fallback',
  '黑体',
  '宋体',
  '楷体',
  '仿宋',
  '雅黑',
  '等线',
  '幼圆',
];

const GENERIC_FAMILIES = new Set([
  'sansserif',
  'serif',
  'monospace',
  'systemui',
  'cursive',
  'fantasy',
  'inherit',
  'initial',
  'unset',
  'auto',
]);

function normalizeFontName(value: string): string {
  return value
    .toLowerCase()
    .replace(/["']/g, '')
    .replace(/[\s_-]+/g, '');
}

function isCjkFont(font: ServerFontListEntry): boolean {
  const haystack = `${font.name} ${font.file}`.toLowerCase();
  return CJK_FONT_KEYWORDS.some((keyword) => haystack.includes(keyword));
}

/** 族名里的中文别名 → 字体名/文件名里的拉丁关键字（英文族名直接走归一化匹配，不需要别名） */
const FAMILY_ALIAS_KEYWORDS: { alias: string; keywords: string[] }[] = [
  { alias: '微软雅黑', keywords: ['yahei', 'msyh'] },
  { alias: '雅黑', keywords: ['yahei', 'msyh'] },
  { alias: '宋体', keywords: ['simsun', 'song'] },
  { alias: '新宋体', keywords: ['nsimsun'] },
  { alias: '黑体', keywords: ['simhei', 'hei'] },
  { alias: '楷体', keywords: ['kaiti', 'kai'] },
  { alias: '仿宋', keywords: ['fangsong', 'fang'] },
  { alias: '等线', keywords: ['dengxian', 'deng'] },
  { alias: '苹方', keywords: ['pingfang'] },
  { alias: '思源黑体', keywords: ['sourcehansans', 'source han sans', 'notosanscjk'] },
  { alias: '思源宋体', keywords: ['sourcehanserif', 'source han serif', 'notoserifcjk'] },
  { alias: '华文细黑', keywords: ['stxihei', 'stheiti'] },
  { alias: '华文黑体', keywords: ['stheiti'] },
  { alias: '幼圆', keywords: ['youyuan'] },
  { alias: '隶书', keywords: ['lisu'] },
];

interface FontStyleHints {
  bold: boolean;
  light: boolean;
  italic: boolean;
}

function fontStyleHints(font: ServerFontListEntry): FontStyleHints {
  const haystack = `${font.name} ${font.file}`.toLowerCase();
  return {
    bold: /bold|black|heavy|semibold|demi/.test(haystack),
    light: /light|thin|ultralight|extralight/.test(haystack),
    italic: /italic|oblique/.test(haystack),
  };
}

function hasCjkText(text: string): boolean {
  return CJK_TEXT_RE.test(text);
}

/** 字体族名（去引号、去空项） */
function rawFamilyNames(fontFamily: string): string[] {
  return String(fontFamily ?? '')
    .split(',')
    .map((part) => part.trim().replace(/^["']+|["']+$/g, ''))
    .filter((part) => part !== '');
}

/** 单个族名与一个字体面的匹配分；0 = 不匹配 */
function familyMatchScore(familyRaw: string, font: ServerFontListEntry): number {
  const familyNorm = normalizeFontName(familyRaw);
  if (!familyNorm) return 0;
  const nameNorm = normalizeFontName(font.name);
  const fileNorm = normalizeFontName(font.file.replace(/\.(ttf|ttc|otf)$/i, ''));
  if (nameNorm === familyNorm) return 1000;
  if (fileNorm === familyNorm) return 900;
  if (nameNorm !== '' && (nameNorm.includes(familyNorm) || familyNorm.includes(nameNorm))) return 400;
  if (fileNorm !== '' && (fileNorm.includes(familyNorm) || familyNorm.includes(fileNorm))) return 300;
  // 英文族名拆词：如 "Microsoft YaHei" 的 microsoft / yahei 都能在候选名里找到
  if (familyNorm.length >= 3) {
    const words = familyRaw
      .toLowerCase()
      .split(/[^a-z0-9\u4e00-\u9fff]+/)
      .filter((word) => word.length >= 3);
    if (words.length > 0 && words.every((word) => nameNorm.includes(word) || fileNorm.includes(word))) return 700;
  }
  // 中文族名 → 拉丁关键字
  for (const { alias, keywords } of FAMILY_ALIAS_KEYWORDS) {
    if (!familyRaw.includes(alias)) continue;
    if (keywords.some((keyword) => nameNorm.includes(keyword) || fileNorm.includes(keyword))) return 650;
  }
  return 0;
}

export interface SuggestedFontMatch {
  entry: ServerFontListEntry;
  /** 是否与节点显式声明的 fontFamily 存在真实名称/别名匹配（false 表示仅靠回退规则推荐） */
  matchedFamily: boolean;
}

/** 把服务端字体条目的显示名规范化为可直接写入 TextNode.fontFamily 的 CSS 字体栈 */
export function fontEntryToCssFamily(entry: ServerFontListEntry): string {
  // 去掉常见字重/斜体尾缀（如 "Microsoft YaHei Bold" -> "Microsoft YaHei"），确保浏览器 CSS fontFamily 可命中
  const cleaned = entry.name
    .replace(/\s+(Regular|Bold|Italic|Bold Italic|Light|Medium|SemiBold|Semibold|Black|Heavy|Thin|ExtraLight|ExtraBold|Oblique)$/i, '')
    .trim();
  const base = cleaned || entry.name || entry.file.replace(/\.(ttf|ttc|otf)$/i, '');
  const quoted = /[\s"']/.test(base) ? `"${base.replace(/"/g, '')}"` : base;
  return `${quoted}, sans-serif`;
}

/**
 * 给一个文字节点推荐最合适的本机字体条目（含 TTC faceIndex 与是否精确命中 fontFamily）。
 */
export function suggestFontEntry(fonts: ServerFontListEntry[], node: TextNode): SuggestedFontMatch | null {
  if (fonts.length === 0) return null;
  const text = node.text ?? '';
  const cjkText = hasCjkText(text);
  const families = rawFamilyNames(node.fontFamily).filter((raw) => !GENERIC_FAMILIES.has(normalizeFontName(raw)));
  const weight = node.fontWeight ?? 400;
  const wantBold = weight >= 600;
  const wantLight = weight <= 300;
  const wantItalic = Boolean(node.italic);

  const familyScores = fonts.map((font) => {
    let score = 0;
    for (const family of families) score = Math.max(score, familyMatchScore(family, font));
    if (score > 0 && cjkText && isCjkFont(font)) score += 120;
    return score;
  });
  const bestFamily = familyScores.reduce((max, score) => Math.max(max, score), 0);

  if (bestFamily > 0) {
    // 候选 = 所有族名匹配到的字体面（不只最高分那一个，否则 msyhbd/msyhl 会被 250 分差挡掉）
    let pool = fonts.map((font, index) => ({ font, index })).filter(({ index }) => familyScores[index] > 0);
    // 字重/斜体优先：bold 文本要 msyhbd.ttc 而不是 msyh.ttc
    if (wantBold) {
      const bold = pool.filter(({ font }) => fontStyleHints(font).bold);
      if (bold.length > 0) pool = bold;
    } else if (wantLight) {
      const light = pool.filter(({ font }) => fontStyleHints(font).light);
      if (light.length > 0) pool = light;
    } else {
      const regular = pool.filter(({ font }) => !fontStyleHints(font).bold && !fontStyleHints(font).light);
      if (regular.length > 0) pool = regular;
    }
    if (wantItalic) {
      const italic = pool.filter(({ font }) => fontStyleHints(font).italic);
      if (italic.length > 0) pool = italic;
    }
    pool.sort(
      (a, b) =>
        familyScores[b.index] - familyScores[a.index] ||
        a.font.name.length - b.font.name.length ||
        a.font.file.localeCompare(b.font.file, 'en') ||
        (a.font.faceIndex ?? 0) - (b.font.faceIndex ?? 0),
    );
    return { entry: pool[0].font, matchedFamily: true };
  }

  // 没有可匹配的族名：中文文本优先中文字体（按常见程度），其次看字重
  const poolFonts = cjkText ? fonts.filter(isCjkFont) : fonts;
  let candidates = poolFonts.length > 0 ? poolFonts : fonts;
  const styled = candidates.filter((font) => {
    const hints = fontStyleHints(font);
    if (wantBold) return hints.bold;
    if (wantLight) return hints.light;
    return !hints.bold && !hints.light;
  });
  if (styled.length > 0) candidates = styled;
  if (wantItalic) {
    const italic = candidates.filter((font) => fontStyleHints(font).italic);
    if (italic.length > 0) candidates = italic;
  }
  if (cjkText) {
    candidates = [...candidates].sort(
      (a, b) =>
        cjkFallbackPreference(b) - cjkFallbackPreference(a) ||
        a.name.length - b.name.length ||
        a.file.localeCompare(b.file, 'en') ||
        (a.faceIndex ?? 0) - (b.faceIndex ?? 0),
    );
  }
  return { entry: candidates[0], matchedFamily: false };
}

/**
 * 为存在缺字或未安装字体的文本节点推荐替代本机字体清单（按族名去重，优先覆盖中文与常用印刷字体）。
 */
export function suggestReplacementFonts(
  fonts: ServerFontListEntry[],
  node: TextNode,
  excludeFile?: string,
  limit = 5,
): { name: string; fontFamily: string; file: string; faceIndex: number; format?: 'ttf' | 'ttc' | 'otf'; hasKerning?: boolean }[] {
  if (fonts.length === 0) return [];
  const cjkText = hasCjkText(node.text ?? '');
  const wantBold = (node.fontWeight ?? 400) >= 600;
  const sorted = [...fonts].sort((a, b) => {
    const cjkA = cjkText ? (isCjkFont(a) ? 1 : 0) : 0;
    const cjkB = cjkText ? (isCjkFont(b) ? 1 : 0) : 0;
    if (cjkB !== cjkA) return cjkB - cjkA;
    const prefDiff = cjkFallbackPreference(b) - cjkFallbackPreference(a);
    if (prefDiff !== 0) return prefDiff;
    const styleA = fontStyleHints(a);
    const styleB = fontStyleHints(b);
    const matchA = wantBold ? (styleA.bold ? 1 : 0) : !styleA.bold && !styleA.light && !styleA.italic ? 1 : 0;
    const matchB = wantBold ? (styleB.bold ? 1 : 0) : !styleB.bold && !styleB.light && !styleB.italic ? 1 : 0;
    if (matchB !== matchA) return matchB - matchA;
    return a.name.length - b.name.length || a.file.localeCompare(b.file, 'en');
  });

  const out: { name: string; fontFamily: string; file: string; faceIndex: number; format?: 'ttf' | 'ttc' | 'otf'; hasKerning?: boolean }[] = [];
  const seenFamily = new Set<string>();
  const currentNorm = normalizeFontName(rawFamilyNames(node.fontFamily)[0] ?? '');
  for (const font of sorted) {
    if (excludeFile && font.file === excludeFile && (font.faceIndex ?? 0) === 0) continue;
    const cssFamily = fontEntryToCssFamily(font);
    const norm = normalizeFontName(cssFamily.split(',')[0]);
    if (!norm || norm === currentNorm || seenFamily.has(norm)) continue;
    seenFamily.add(norm);
    out.push({
      name: cssFamily.split(',')[0].replace(/^"|"$/g, ''),
      fontFamily: cssFamily,
      file: font.file,
      faceIndex: font.faceIndex ?? 0,
      format: font.format,
      hasKerning: font.hasKerning,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * 给一个文字节点推荐最合适的本机字体文件（Inspector 字体下拉 / 转曲字体选择用）。
 * 规则：族名精确匹配 > 文件名匹配 > 拆词/中文别名 > 字重与斜体偏好 > 中文文本偏好中文字体。
 * 都匹配不上时：中文文本取最贴近字重的中文字体，否则取列表第一个。
 */
export function suggestFontFile(fonts: ServerFontListEntry[], node: TextNode): string {
  return suggestFontEntry(fonts, node)?.entry.file ?? '';
}

interface FontRef {
  file: string;
  faceIndex: number;
}

interface NodeFontChoice {
  primary: FontRef | null;
  fallback?: FontRef;
}

/** 转曲时选字体：主字体用 suggestFontEntry（保留 TTC faceIndex）；中文文本再准备一个中文字体作为缺字备选 */
function resolveNodeFont(fonts: ServerFontListEntry[], node: TextNode, explicit?: string): NodeFontChoice {
  if (explicit) return { primary: { file: explicit, faceIndex: 0 } };
  if (fonts.length === 0) return { primary: null };
  const suggested = suggestFontEntry(fonts, node);
  if (!suggested) return { primary: null };
  const primary: FontRef = { file: suggested.entry.file, faceIndex: suggested.entry.faceIndex ?? 0 };
  const cjkText = hasCjkText(node.text ?? '');
  const fallbackEntry = cjkText ? pickCjkFontEntry(fonts, node) : null;
  const fallback: FontRef | undefined =
    fallbackEntry && (fallbackEntry.file !== primary.file || (fallbackEntry.faceIndex ?? 0) !== primary.faceIndex)
      ? { file: fallbackEntry.file, faceIndex: fallbackEntry.faceIndex ?? 0 }
      : undefined;
  return { primary, fallback };
}

/** 没有族名线索时的中文回退优先级（按常见程度） */
const CJK_FALLBACK_PREFERENCE: { keyword: string; score: number }[] = [
  { keyword: 'yahei', score: 100 },
  { keyword: 'msyh', score: 100 },
  { keyword: 'simsun', score: 90 },
  { keyword: 'song', score: 90 },
  { keyword: 'simhei', score: 80 },
  { keyword: 'dengxian', score: 70 },
  { keyword: 'deng', score: 70 },
  { keyword: 'kaiti', score: 60 },
  { keyword: 'fangsong', score: 50 },
  { keyword: 'jhenghei', score: 40 },
];

function cjkFallbackPreference(font: ServerFontListEntry): number {
  const haystack = `${font.name} ${font.file}`.toLowerCase();
  for (const item of CJK_FALLBACK_PREFERENCE) {
    if (haystack.includes(item.keyword)) return item.score;
  }
  return 0;
}

function pickCjkFontEntry(fonts: ServerFontListEntry[], node: TextNode): ServerFontListEntry | null {
  const cjkFonts = fonts.filter(isCjkFont);
  if (cjkFonts.length === 0) return null;
  const families = rawFamilyNames(node.fontFamily).filter((raw) => !GENERIC_FAMILIES.has(normalizeFontName(raw)));
  const scored = cjkFonts.map((font) => {
    let score = 0;
    for (const family of families) score = Math.max(score, familyMatchScore(family, font));
    return { font, score };
  });
  // 族名（如字体栈里排第二的 "Microsoft YaHei"）能匹配到中文字体就用匹配结果
  let pool = scored.filter((item) => item.score > 0);
  if (pool.length === 0) pool = scored;
  const wantBold = (node.fontWeight ?? 400) >= 600;
  const wantLight = (node.fontWeight ?? 400) <= 300;
  const styled = pool.filter(({ font }) => {
    const hints = fontStyleHints(font);
    if (wantBold) return hints.bold;
    if (wantLight) return hints.light;
    return !hints.bold && !hints.light;
  });
  const finalPool = styled.length > 0 ? styled : pool;
  finalPool.sort(
    (a, b) =>
      b.score - a.score ||
      cjkFallbackPreference(b.font) - cjkFallbackPreference(a.font) ||
      a.font.name.length - b.font.name.length ||
      a.font.file.localeCompare(b.font.file, 'en') ||
      (a.font.faceIndex ?? 0) - (b.font.faceIndex ?? 0),
  );
  return finalPool[0].font;
}

/* ------------------------------------------------------------------ 单个文字节点 → PathNode */

/** 与 src/render/svg.ts 里 renderText 的基线位置保持一致 */
const TEXT_BASELINE_RATIO = 0.86;

interface OutlinedNodeResult {
  pathNode: PathNode;
  missing: number;
}

async function outlineOneTextNode(node: TextNode, ref: FontRef): Promise<OutlinedNodeResult | null> {
  // 沿路径文字无法用直线 path 复刻，交给调用方按「跳过」处理
  if (node.pathId) return null;

  const fontSize = node.fontSize > 0 ? node.fontSize : 16;
  const lineHeight = node.lineHeight > 0 ? node.lineHeight : 1.2;
  const letterSpacingEm = (node.letterSpacing ?? 0) / fontSize;
  const pad = Math.max(0, node.padding ?? 0);
  const innerW = Math.max(1, node.width - pad * 2);
  const innerH = Math.max(1, node.height - pad * 2);

  const parts: string[] = [];
  let missing = 0;

  if (node.direction === 'vertical') {
    const stepY = fontSize * lineHeight + (node.letterSpacing ?? 0);
    const colW = fontSize * 1.25;
    const wrap = node.wrap !== false;
    const maxPerCol = wrap && innerH > stepY ? Math.max(1, Math.floor(innerH / stepY)) : Infinity;
    const cols: string[][] = [];
    for (const para of node.text.split('\n')) {
      const chars = Array.from(para);
      if (chars.length === 0) {
        cols.push([' ']);
        continue;
      }
      for (let i = 0; i < chars.length; i += maxPerCol) {
        cols.push(chars.slice(i, i + maxPerCol));
      }
    }
    const totalCols = Math.max(1, cols.length);
    const startRightX =
      node.align === 'center'
        ? pad + innerW / 2 + ((totalCols - 1) * colW) / 2
        : node.align === 'left'
          ? pad + colW / 2 + (totalCols - 1) * colW
          : pad + innerW - colW / 2;

    const charCache = new Map<string, Awaited<ReturnType<typeof outlineTextViaServer>>>();
    for (let ci = 0; ci < cols.length; ci += 1) {
      const col = cols[ci];
      const cx = startRightX - ci * colW;
      for (let ri = 0; ri < col.length; ri += 1) {
        const ch = col[ri];
        if (!ch.trim()) continue;
        let result = charCache.get(ch);
        if (result === undefined) {
          result = await outlineTextViaServer({
            file: ref.file,
            faceIndex: ref.faceIndex,
            text: ch,
            letterSpacing: 0,
            kerning: false,
          });
          charCache.set(ch, result);
        }
        if (!result) return null;
        missing += result.missing.length;
        if (!result.d) continue;
        const advancePx = result.advance * fontSize;
        const cy = pad + fontSize * 0.88 + ri * stepY;
        parts.push(transformEmPath(result.d, fontSize, cx - advancePx / 2, cy));
      }
    }
  } else {
    const listStyle = node.listStyle ?? 'none';
    const listPrefixW = listStyle === 'none' ? 0 : fontSize * 1.45;
    const firstIndent = Math.max(0, node.textIndent ?? 0);
    const effectiveWrapW = Math.max(fontSize, innerW - listPrefixW);
    // 换行规则与渲染器一致（wrap === false 时按 \n 断行）
    const lines =
      node.wrap !== false
        ? wrapLines(node.text, effectiveWrapW, fontSize, node.fontWeight, node.fontFamily)
        : node.text.split('\n');
    const lineAdvance = fontSize * lineHeight;
    const baseline = fontSize * TEXT_BASELINE_RATIO;
    const para = node.paragraphSpacing ?? 0;
    const totalParaBreaks = Math.max(0, node.text.split('\n').length - 1);
    const contentH = lines.length * lineAdvance + totalParaBreaks * para;
    const vOffset =
      node.verticalAlign === 'middle'
        ? Math.max(0, (innerH - contentH) / 2)
        : node.verticalAlign === 'bottom'
          ? Math.max(0, innerH - contentH)
          : 0;

    // 简化段落追踪：wrapLines 内部按 \n 分段；通过逐行匹配原文判断段落首行
    const rawParas = node.text.split('\n');
    let paraIdx = 0;
    let paraLineOffset = 0;
    const paraLineCounts = rawParas.map((p) =>
      node.wrap !== false ? wrapLines(p, effectiveWrapW, fontSize, node.fontWeight, node.fontFamily).length : 1,
    );

    for (let index = 0; index < lines.length; index += 1) {
      while (paraIdx < paraLineCounts.length - 1 && paraLineOffset >= paraLineCounts[paraIdx]) {
        paraIdx += 1;
        paraLineOffset = 0;
      }
      const isParaStart = paraLineOffset === 0;
      paraLineOffset += 1;

      const lineY = pad + vOffset + baseline + index * lineAdvance + paraIdx * para;

      if (isParaStart && listStyle !== 'none') {
        const marker = listStyle === 'bullet' ? '•' : `${paraIdx + 1}.`;
        const markerRes = await outlineTextViaServer({
          file: ref.file,
          faceIndex: ref.faceIndex,
          text: marker,
          letterSpacing: 0,
          kerning: true,
        });
        if (markerRes?.d) {
          const mx = node.align === 'right' ? pad + innerW - listPrefixW : pad;
          parts.push(transformEmPath(markerRes.d, fontSize, mx, lineY));
        }
      }

      const line = lines[index];
      if (!line) continue;
      const result = await outlineTextViaServer({
        file: ref.file,
        faceIndex: ref.faceIndex,
        text: line,
        letterSpacing: letterSpacingEm,
        kerning: true,
      });
      if (!result) return null;
      missing += result.missing.length;
      if (!result.d) continue;
      const advancePx = result.advance * fontSize;
      const indentX = isParaStart && node.align === 'left' ? firstIndent : 0;
      let offsetX = pad + listPrefixW + indentX;
      if (node.align === 'center') offsetX = pad + innerW / 2 - advancePx / 2;
      else if (node.align === 'right') offsetX = pad + innerW - advancePx;
      parts.push(transformEmPath(result.d, fontSize, offsetX, lineY));
    }
  }
  if (parts.length === 0) return null;

  const pathNode: PathNode & { metadata: { outlined: true } } = {
    id: node.id,
    name: node.name ?? '文字（转曲）',
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
    type: 'path',
    // d 是节点局部坐标：渲染器会再套 translate(node.x node.y)，这里绝不能再加 node.x/node.y
    d: parts.join(' '),
    fill: node.outlineOnly ? { kind: 'none' } : { kind: 'solid', color: node.color },
    // 不描边时必须省略 stroke：schema 要求 stroke.width 为正数，写 0 会导致整份文档校验失败
    stroke: node.outlineOnly ? { color: node.color, width: Math.max(0.1, fontSize * 0.05) } : node.stroke,
    closed: true,
    rotation: node.rotation,
    opacity: node.opacity,
    locked: node.locked,
    visible: node.visible,
    blendMode: node.blendMode,
    effects: node.effects,
    note: node.note,
    gridLock: node.gridLock,
    ...(node.spotColor ? { spotColor: node.spotColor } : {}),
    ...(node.skewX !== undefined ? { skewX: node.skewX } : {}),
    ...(node.skewY !== undefined ? { skewY: node.skewY } : {}),
    ...(node.semanticRole ? { semanticRole: node.semanticRole } : {}),
    metadata: { outlined: true },
  };
  return { pathNode, missing };
}

/** 按名字匹配字体转曲；若缺字且有更合适的备选字体，重试一次取缺字更少的 */
async function outlineTextNode(node: TextNode, fonts: ServerFontListEntry[], explicit?: string, strict = false): Promise<PathNode | null> {
  const choice = resolveNodeFont(fonts, node, explicit);
  if (!choice.primary) return null;
  if (strict && !explicit) {
    const chosen = fonts.find(
      (f) => f.file === choice.primary!.file && (f.faceIndex ?? 0) === choice.primary!.faceIndex,
    );
    if (!chosen || !rawFamilyNames(node.fontFamily).some((family) => familyMatchScore(family, chosen) > 0)) return null;
  }
  const first = await outlineOneTextNode(node, choice.primary);
  if (!first) return null;
  if (
    !strict &&
    first.missing > 0 &&
    choice.fallback &&
    (choice.fallback.file !== choice.primary.file || choice.fallback.faceIndex !== choice.primary.faceIndex)
  ) {
    const retry = await outlineOneTextNode(node, choice.fallback);
    if (retry && retry.missing < first.missing) return retry.pathNode;
  }
  return strict && first.missing ? null : first.pathNode;
}

/* ------------------------------------------------------------------ 文档级转曲 */

/**
 * 把文档里所有 TextNode 替换成 PathNode（转曲）。
 * 逐节点请求服务端；单个节点失败/字体缺失时该节点计入 skipped 并原样保留，不中断整篇。
 */
export async function documentWithOutlinedText(
  doc: DesignDocument,
  opts: { strict?: boolean; fontFile?: string; onProgress?: (done: number, total: number) => void } = {},
): Promise<{ doc: DesignDocument; outlined: number; skipped: number }> {
  const explicit = opts.fontFile && opts.fontFile.trim() !== '' ? opts.fontFile.trim() : undefined;

  let total = 0;
  for (const page of doc.pages) {
    walkNodes(page.nodes, (node) => {
      if (node.type === 'text') total += 1;
    });
  }
  if (total === 0) return { doc, outlined: 0, skipped: 0 };

  let fonts: ServerFontListEntry[] = [];
  let listFailed = false;
  try {
    fonts = await listFonts();
  } catch {
    listFailed = true;
  }
  // 服务端不可用且没有显式指定字体文件：整篇跳过，原样返回
  if (listFailed && !explicit) return { doc, outlined: 0, skipped: total };

  let done = 0;
  let outlined = 0;
  let skipped = 0;
  const report = (): void => opts.onProgress?.(done, total);

  const mapList = async (nodes: SceneNode[]): Promise<SceneNode[]> => {
    const mapped: SceneNode[] = [];
    for (const node of nodes) {
      if (node.type === 'text') {
        const pathNode = await outlineTextNode(node, fonts, explicit, opts.strict);
        if (pathNode) {
          mapped.push(pathNode);
          outlined += 1;
        } else {
          mapped.push(node);
          skipped += 1;
        }
        done += 1;
        report();
        continue;
      }
      if (node.type === 'group' || node.type === 'bool') {
        mapped.push({ ...node, children: await mapList(node.children) } as SceneNode);
        continue;
      }
      mapped.push(node);
    }
    return mapped;
  };

  const pages: Page[] = [];
  for (const page of doc.pages) pages.push({ ...page, nodes: await mapList(page.nodes) });
  const nextDoc: DesignDocument = { ...doc, pages };
  return { doc: nextDoc, outlined, skipped };
}

/** 按 id 从文档里找节点（转曲后 id 不变，用于导出选区时的节点映射） */
export function findNodesByIds(doc: DesignDocument, ids: string[]): SceneNode[] {
  const byId = new Map<string, SceneNode>();
  for (const page of doc.pages) {
    walkNodes(page.nodes, (node) => {
      if (!byId.has(node.id)) byId.set(node.id, node);
    });
  }
  return ids.map((id) => byId.get(id)).filter((node): node is SceneNode => Boolean(node));
}
