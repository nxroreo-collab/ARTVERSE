/**
 * 严格白名单 SVG 清洗器（零外部依赖，纯 TypeScript 实现）：
 * - 抵御基于 HTML 实体编码、大小写混淆、无引号属性、CSS `@import`/`expression()`、`javascript:`/`vbscript:`/`data:` 外链、
 *   `<animate>`/`<set>`/`<foreignObject>`/`<iframe>`/`<script>`、XML `<!DOCTYPE>`/`<!ENTITY>` XXE 等存储型 XSS 向量；
 * - 保留标准矢量图形、渐变、滤镜、裁切、蒙版与文本排版标签，保证广告标识/图标 SVG 100% 正常渲染。
 */

/** 允许保留的安全 SVG 元素白名单（小写比较） */
const ALLOWED_TAGS = new Set([
  'svg',
  'g',
  'defs',
  'symbol',
  'use',
  'title',
  'desc',
  'metadata',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'textpath',
  'image',
  'clippath',
  'mask',
  'pattern',
  'marker',
  'lineargradient',
  'radialgradient',
  'stop',
  'filter',
  'fegaussianblur',
  'feoffset',
  'feblend',
  'fecolormatrix',
  'fecomponenttransfer',
  'fefuncr',
  'fefuncg',
  'fefuncb',
  'fefunca',
  'fecomposite',
  'feflood',
  'femerge',
  'femergenode',
  'fedropshadow',
  'femorphology',
  'fetile',
  'feturbulence',
  'fedisplacementmap',
  'style',
]);

/** 必须连同内部子节点一起整块移除的高危容器标签 */
const DROP_SUBTREE_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'applet',
  'audio',
  'video',
  'canvas',
  'link',
  'meta',
  'base',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
  'handler',
  'listener',
]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  colon: ':',
  tab: '\t',
  newline: '\n',
};

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);?/gi, (m, code: string) => {
    const lower = code.toLowerCase();
    if (lower.startsWith('#x')) {
      const n = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    if (lower.startsWith('#')) {
      const n = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    return NAMED_ENTITIES[lower] ?? m;
  });
}

function normalizeForProtocolCheck(value: string): string {
  // 去掉控制字符、空白与零宽字符后再判定协议，防止 `java\tscript:` 或 `&#106;avascript:` 绕过
  return decodeEntities(value)
    .replace(/[\u0000-\u0020\u007f\u200b-\u200f\ufeff]+/g, '')
    .toLowerCase();
}

function isSafeFragmentOrImageHref(rawValue: string, tagLower: string): boolean {
  const decoded = decodeEntities(rawValue).trim();
  if (!decoded) return false;
  if (/^#[a-zA-Z0-9_.:-]+$/.test(decoded)) return true;
  // 仅允许 <image> 携带非 SVG 的位图 data URL（PNG/JPEG/WebP/GIF），阻断 data:image/svg+xml 与所有外链
  if (tagLower === 'image') {
    const norm = normalizeForProtocolCheck(rawValue);
    if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=]+$/i.test(norm)) {
      return true;
    }
  }
  return false;
}

function decodeCssEscapes(css: string): string {
  // 还原 CSS 反斜杠十六进制转义（如 `\75 rl(`）与单字符转义（如 `\u\r\l(`）
  return css.replace(/\\([0-9a-fA-F]{1,6})\s?|\\([^\r\n\f0-9a-fA-F])/g, (_m, hex?: string, ch?: string) => {
    if (hex) {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    }
    return ch ?? '';
  });
}

function sanitizeCssText(css: string): string {
  let out = decodeCssEscapes(decodeEntities(css));
  // 去除 CSS 注释避免拆分关键词
  out = out.replace(/\/\*[\s\S]*?\*\//g, '');
  // 剔除 @import / @charset / behavior / -moz-binding / expression() / javascript:
  out = out.replace(/@import\b[^;]*(;|$)/gi, '');
  out = out.replace(/@charset\b[^;]*(;|$)/gi, '');
  out = out.replace(/expression\s*\([^)]*\)/gi, '');
  out = out.replace(/(?:behavior|-moz-binding)\s*:[^;]*(;|$)/gi, '');
  out = out.replace(/javascript\s*:/gi, '');
  out = out.replace(/vbscript\s*:/gi, '');
  // 仅保留内部片段 url(#id)，剥离外部 url(...) 与 data: url(...)
  out = out.replace(/url\s*\(([^)]*)\)/gi, (_m, inner: string) => {
    const cleaned = inner.trim().replace(/^['"]|['"]$/g, '').trim();
    if (/^#[a-zA-Z0-9_.:-]+$/.test(cleaned)) {
      return `url(${cleaned})`;
    }
    return 'none';
  });
  return out.replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeTextChunk(text: string): string {
  return text.replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttrValue(value: string): string {
  return value.replace(/"/g, '&quot;');
}

function sanitizeAttributes(rawAttrs: string, tagLower: string): string {
  const result: string[] = [];
  const attrRe = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;

  while ((match = attrRe.exec(rawAttrs)) !== null) {
    const name = match[1];
    const nameLower = name.toLowerCase();
    const rawVal = match[2] ?? match[3] ?? match[4] ?? '';

    // 1. 禁止所有事件处理器属性（含 xml:base 等高危属性）
    if (nameLower.startsWith('on') || nameLower === 'xml:base' || nameLower === 'formaction') {
      continue;
    }

    // 2. href / xlink:href / src 严格限制
    if (nameLower === 'href' || nameLower === 'xlink:href' || nameLower === 'src') {
      if (!isSafeFragmentOrImageHref(rawVal, tagLower)) continue;
      result.push(`${name}="${escapeAttrValue(rawVal.trim())}"`);
      continue;
    }

    // 3. style 内联样式消毒
    if (nameLower === 'style') {
      const cleanedStyle = sanitizeCssText(rawVal).trim();
      if (cleanedStyle) result.push(`style="${escapeAttrValue(cleanedStyle)}"`);
      continue;
    }

    // 4. 其余属性若包含 url(...) / javascript: / vbscript: 必须校验
    const normVal = normalizeForProtocolCheck(rawVal);
    if (normVal.includes('javascript:') || normVal.includes('vbscript:') || normVal.includes('data:text/html') || normVal.includes('data:image/svg')) {
      continue;
    }
    if (/url\s*\(/i.test(decodeEntities(rawVal))) {
      const cleaned = sanitizeCssText(rawVal).trim();
      if (!cleaned) continue;
      result.push(`${name}="${escapeAttrValue(cleaned)}"`);
      continue;
    }

    // 5. 保留常规 SVG 几何/样式/命名空间/aria/data 属性
    if (/^(?:[a-z][a-z0-9-]*|xmlns(?::[a-z0-9-]+)?|xml:[a-z0-9-]+|xlink:[a-z0-9-]+|aria-[a-z0-9-]+|data-[a-z0-9-]+)$/i.test(name)) {
      result.push(`${name}="${escapeAttrValue(rawVal)}"`);
    }
  }

  return result.length > 0 ? ` ${result.join(' ')}` : '';
}

/**
 * 清洗用户上传的 SVG 源码：
 * 基于标签流状态机实现白名单过滤与危险子树裁剪，确保输出既安全又保留正常矢量内容。
 */
export function sanitizeSvg(source: string): string {
  if (!source) return '';

  // 1. 先循环删除注释直到不动点，防止嵌套注释拼接还原出 `<!DOCTYPE` / `<!ENTITY`
  let input = source;
  let prev: string;
  do {
    prev = input;
    input = input.replace(/<!--[\s\S]*?-->/g, '');
  } while (input !== prev);

  // 清除 CDATA 包装、XML 声明/处理指令、DOCTYPE/ENTITY 声明；若仍残留 `<!` 或 `<?` 则全部转义
  input = input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, (_m, body: string) =>
      body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    )
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?(?:\[[\s\S]*?\])?>/gi, '')
    .replace(/<!ENTITY[\s\S]*?>/gi, '');
  if (/<!|<\?/.test(input)) {
    input = input.replace(/<([!?])/g, '&lt;$1');
  }

  // 2. 扫描标签流：裁剪高危子树、过滤非白名单标签、清洗属性与 <style> 内容（支持 `/` 作为标签名后属性分隔）
  const tokenRe = /<(\/?)([a-zA-Z][\w:.-]*)((?:(?:\s+|\/(?!>))[^<>]*?)?)(\/?)>/g;
  let out = '';
  let lastIndex = 0;
  let dropDepth = 0;
  let dropTag: string | null = null;
  let inStyle = false;
  let styleBuf = '';

  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(input)) !== null) {
    const textChunk = input.slice(lastIndex, match.index);
    lastIndex = tokenRe.lastIndex;

    if (dropDepth === 0) {
      if (inStyle) {
        styleBuf += textChunk;
      } else {
        out += escapeTextChunk(textChunk);
      }
    }

    const isClose = match[1] === '/';
    const rawTag = match[2];
    const localTag = rawTag.includes(':') ? rawTag.split(':').pop()! : rawTag;
    const tagLower = localTag.toLowerCase();
    const rawAttrs = match[3] ?? '';
    const isSelfClosing = match[4] === '/';

    // 正在裁剪高危子树内部
    if (dropDepth > 0) {
      if (tagLower === dropTag) {
        if (isClose) {
          dropDepth -= 1;
          if (dropDepth === 0) dropTag = null;
        } else if (!isSelfClosing) {
          dropDepth += 1;
        }
      }
      continue;
    }

    // 命中高危容器标签 → 丢弃整棵子树
    if (DROP_SUBTREE_TAGS.has(tagLower)) {
      if (!isClose && !isSelfClosing) {
        dropDepth = 1;
        dropTag = tagLower;
      }
      continue;
    }

    // 非白名单标签：剥离标签壳但保留内部纯文本（避免破坏文案）
    if (!ALLOWED_TAGS.has(tagLower)) {
      continue;
    }

    // <style> 标签特殊处理：消毒内部 CSS，并拒绝任何残留 `<`
    if (tagLower === 'style') {
      if (isClose) {
        if (inStyle) {
          const cleanedCss = sanitizeCssText(styleBuf);
          out += `${cleanedCss.includes('<') ? '' : cleanedCss}</style>`;
          styleBuf = '';
          inStyle = false;
        }
      } else if (!isSelfClosing) {
        const attrs = sanitizeAttributes(rawAttrs, 'style');
        out += `<style${attrs}>`;
        inStyle = true;
        styleBuf = '';
      }
      continue;
    }

    if (isClose) {
      out += `</${rawTag}>`;
    } else {
      const attrs = sanitizeAttributes(rawAttrs, tagLower);
      out += `<${rawTag}${attrs}${isSelfClosing ? '/>' : '>'}`;
    }
  }

  // 尾部残余文本
  const tail = input.slice(lastIndex);
  if (dropDepth === 0) {
    if (inStyle) {
      const cleanedCss = sanitizeCssText(styleBuf + tail);
      out += `${cleanedCss.includes('<') ? '' : cleanedCss}</style>`;
    } else {
      out += escapeTextChunk(tail);
    }
  }

  return out;
}
