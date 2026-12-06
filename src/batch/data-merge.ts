/**
 * 万能模板变量数据合并引擎（Universal Data Merge）：
 * - 自动扫描任意模板/设计稿中的 {{variable}} 文本占位符与 node.bindingKey 绑定字段
 * - 将 CSV / JSON 数据表按行编译为多画板 DesignDocument（每条记录派生一个命名画板，一键批量导出 PNG/PDF/SVG）
 */
import Papa from 'papaparse';
import type { DesignDocument, Page, SceneNode } from '../shared/design-schema.ts';
import { cloneNodeWithNewIds, newId, translateNode, walkNodes } from '../shared/design-schema.ts';

const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_\u4e00-\u9fa5.-]+)\s*\}\}/g;

/** 扫描文档（默认第 0 画板）中的所有模板变量名 */
export function extractTemplateVariables(doc: DesignDocument, pageIndex = 0): string[] {
  const page = doc.pages[pageIndex] ?? doc.pages[0];
  if (!page) return [];
  const vars = new Set<string>();
  walkNodes(page.nodes, (n) => {
    if (n.bindingKey) vars.add(n.bindingKey);
    if (n.type === 'text') {
      let m: RegExpExecArray | null;
      PLACEHOLDER_RE.lastIndex = 0;
      while ((m = PLACEHOLDER_RE.exec(n.text))) {
        vars.add(m[1]);
      }
    }
    if (n.type === 'table') {
      for (const row of n.cells) {
        for (const cell of row) {
          let m: RegExpExecArray | null;
          PLACEHOLDER_RE.lastIndex = 0;
          while ((m = PLACEHOLDER_RE.exec(cell.text))) vars.add(m[1]);
        }
      }
    }
  });
  return Array.from(vars);
}

/** 解析 CSV 文本为表头 + 对象记录数组 */
export function parseMergeCsv(csvText: string): { headers: string[]; rows: Record<string, string>[] } {
  const parsed = Papa.parse<Record<string, string>>(csvText.trim(), {
    header: true,
    skipEmptyLines: true,
  });
  const headers = (parsed.meta.fields ?? []).map((h) => h.trim()).filter(Boolean);
  const rows = (parsed.data ?? []).map((row) => {
    const clean: Record<string, string> = {};
    for (const h of headers) clean[h] = String(row[h] ?? '').trim();
    return clean;
  });
  return { headers, rows };
}

function replacePlaceholders(text: string, record: Record<string, string>): string {
  return text.replace(PLACEHOLDER_RE, (full, key: string) => (key in record ? record[key] : full));
}

function bindNodeWithRecord(node: SceneNode, record: Record<string, string>): SceneNode {
  if (node.type === 'group' || node.type === 'bool') {
    return { ...node, children: node.children.map((c) => bindNodeWithRecord(c, record)) };
  }
  if (node.type === 'text') {
    const bound = node.bindingKey && node.bindingKey in record ? record[node.bindingKey] : replacePlaceholders(node.text, record);
    return { ...node, text: bound };
  }
  if (node.type === 'image' && node.bindingKey && record[node.bindingKey]) {
    return { ...node, src: record[node.bindingKey] };
  }
  if (node.type === 'table') {
    return {
      ...node,
      cells: node.cells.map((r) => r.map((c) => ({ ...c, text: replacePlaceholders(c.text, record) }))),
    };
  }
  return node;
}

/** 将模板文档与多行数据记录合并为多画板 DesignDocument（每行一个画板，支持一键批量导出） */
export function mergeTemplateWithRows(
  templateDoc: DesignDocument,
  rows: Record<string, string>[],
  opts: { pageIndex?: number; nameField?: string } = {},
): DesignDocument {
  const srcPage = templateDoc.pages[opts.pageIndex ?? 0] ?? templateDoc.pages[0];
  if (!srcPage || rows.length === 0) return templateDoc;

  const gap = Math.max(40, Math.round(srcPage.width * 0.1));
  const pages: Page[] = rows.map((record, idx) => {
    const offsetX = idx * (srcPage.width + gap);
    const label = (opts.nameField && record[opts.nameField]) || Object.values(record)[0] || `记录 ${idx + 1}`;
    const nodes = srcPage.nodes.map((n) => {
      const cloned = cloneNodeWithNewIds(n, () => newId());
      const shifted = translateNode(cloned, offsetX - srcPage.x, -srcPage.y);
      return bindNodeWithRecord(shifted, record);
    });
    return {
      id: newId('p'),
      name: `${idx + 1}. ${String(label).slice(0, 24)}`,
      x: offsetX,
      y: 0,
      width: srcPage.width,
      height: srcPage.height,
      background: srcPage.background,
      nodes,
    };
  });

  return {
    ...templateDoc,
    pages,
    metadata: {
      ...templateDoc.metadata,
      dataMergeCount: rows.length,
    },
  };
}
