/**
 * 绘界工程源文件（.artverse.json）序列化、校验解析与画板合并工具。
 * 纯 TypeScript 无浏览器 API 依赖，供编辑器与单元测试共用。
 */
import {
  cloneNodeWithNewIds,
  designDocumentSchema,
  ensureDocumentDefaults,
  newId,
  translateNode,
  type DesignDocument,
  type Page,
} from '../shared/design-schema.ts';
import { sanitizeFileName } from '../export/types.ts';

export interface ArtverseDesignEnvelope {
  format: 'artverse.design.file';
  version: 1;
  exportedAt: string;
  name: string;
  document: DesignDocument;
}

export type ParseDesignFileResult =
  | { ok: true; name?: string; document: DesignDocument }
  | { ok: false; error: string };

/** 将设计文档打包为标准 .artverse.json 文件文本 */
export function serializeDesignFile(
  doc: DesignDocument,
  designName: string,
): { filename: string; content: string } {
  const safeName = sanitizeFileName(designName || '未命名设计', 'design');
  const envelope: ArtverseDesignEnvelope = {
    format: 'artverse.design.file',
    version: 1,
    exportedAt: new Date().toISOString(),
    name: designName || '未命名设计',
    document: ensureDocumentDefaults(doc),
  };
  return {
    filename: `${safeName}.artverse.json`,
    content: JSON.stringify(envelope, null, 2),
  };
}

/** 校验并解析 .artverse.json 或裸 DesignDocument JSON 文本 */
export function parseDesignFile(rawText: string): ParseDesignFileResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: '文件内容为空，无法解析设计源文件。' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: '不是有效的 JSON 文件，请确认选择的是 .artverse.json 设计源文件。' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '设计源文件格式不正确。' };
  }
  const obj = parsed as Record<string, unknown>;
  const rawCandidate =
    obj.format === 'artverse.design.file' && obj.document && typeof obj.document === 'object'
      ? (obj.document as Record<string, unknown>)
      : obj;
  const candidate = {
    styles: { colors: {} },
    assets: [],
    metadata: {},
    ...rawCandidate,
  };

  const validated = designDocumentSchema.safeParse(candidate);
  if (!validated.success) {
    const first = validated.error.issues[0];
    const loc = first?.path?.length ? `（字段 ${first.path.join('.')}）` : '';
    return {
      ok: false,
      error: `设计源文件结构校验失败${loc}：${first?.message ?? '请确认该文件由绘界 ARTVERSE 导出'}`,
    };
  }
  const doc = ensureDocumentDefaults(validated.data as unknown as DesignDocument);
  const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : doc.metadata?.title;
  return { ok: true, name, document: doc };
}

/** 将导入文档中的所有画板安全追加到当前文档右侧（自动重分配页面与节点 ID、合并资源与色板） */
export function mergeImportedPages(
  currentDoc: DesignDocument,
  importedDoc: DesignDocument,
): { doc: DesignDocument; firstAddedIndex: number; addedCount: number } {
  const basePages = currentDoc.pages;
  const maxRight = basePages.reduce((acc, p) => Math.max(acc, p.x + p.width), 0);
  const gap = currentDoc.canvas.unit === 'px' ? 80 : 30;
  let cursorX = basePages.length > 0 ? maxRight + gap : 0;

  const existingNames = new Set(basePages.map((p) => p.name));
  const nextPageName = (raw: string, fallbackIndex: number) => {
    const base = raw?.trim() || `导入画板 ${fallbackIndex + 1}`;
    if (!existingNames.has(base)) {
      existingNames.add(base);
      return base;
    }
    let idx = 2;
    while (existingNames.has(`${base} (${idx})`)) idx += 1;
    const unique = `${base} (${idx})`;
    existingNames.add(unique);
    return unique;
  };

  const pageIdMap = new Map<string, string>();
  const appendedPages: Page[] = importedDoc.pages.map((srcPage, idx) => {
    const nextId = newId('p');
    pageIdMap.set(srcPage.id, nextId);
    const dx = Math.round((cursorX - srcPage.x) * 100) / 100;
    const dy = Math.round((0 - srcPage.y) * 100) / 100;
    const clonedNodes = srcPage.nodes.map((node) => {
      const cloned = cloneNodeWithNewIds(node, () => newId('n'));
      return dx !== 0 || dy !== 0 ? translateNode(cloned, dx, dy) : cloned;
    });
    const page: Page = {
      ...srcPage,
      id: nextId,
      name: nextPageName(srcPage.name, idx),
      x: Math.round(cursorX * 100) / 100,
      y: 0,
      nodes: clonedNodes,
    };
    cursorX += srcPage.width + gap;
    return page;
  });

  // 合并文档素材表（按 id 去重）
  const assetMap = new Map((currentDoc.assets ?? []).map((a) => [a.id, a]));
  for (const a of importedDoc.assets ?? []) {
    if (!assetMap.has(a.id)) assetMap.set(a.id, a);
  }

  // 合并导入画板对应的参考线（按平移后的位置同步偏移）
  const pageOffset = new Map<string, { dx: number; dy: number }>();
  importedDoc.pages.forEach((srcPage, idx) => {
    const dst = appendedPages[idx];
    pageOffset.set(srcPage.id, { dx: dst.x - srcPage.x, dy: dst.y - srcPage.y });
  });
  const appendedGuides = (importedDoc.guides ?? [])
    .filter((g) => g.pageId && pageIdMap.has(g.pageId))
    .map((g) => {
      const off = pageOffset.get(g.pageId!) ?? { dx: 0, dy: 0 };
      return {
        ...g,
        id: newId('gd'),
        pageId: pageIdMap.get(g.pageId!)!,
        position: g.position + (g.axis === 'x' ? off.dx : off.dy),
      };
    });

  // 合并颜色 token 与段落样式（不覆盖当前文档已有同名键）
  const mergedColors = { ...(importedDoc.styles?.colors ?? {}), ...(currentDoc.styles?.colors ?? {}) };
  const mergedTextStyles = { ...(importedDoc.textStyles ?? {}), ...(currentDoc.textStyles ?? {}) };

  const nextDoc: DesignDocument = {
    ...currentDoc,
    pages: [...basePages, ...appendedPages],
    assets: Array.from(assetMap.values()),
    guides: [...(currentDoc.guides ?? []), ...appendedGuides],
    styles: { colors: mergedColors },
    textStyles: mergedTextStyles,
  };

  return {
    doc: nextDoc,
    firstAddedIndex: basePages.length,
    addedCount: appendedPages.length,
  };
}
