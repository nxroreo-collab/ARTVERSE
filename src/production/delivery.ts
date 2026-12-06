import { jsPDF } from 'jspdf';
import { svg2pdf } from 'svg2pdf.js';
import Papa from 'papaparse';
import { documentWithOutlinedText } from '../fonts/outline.ts';
import { inlineDocumentImages } from '../export/svg-file.ts';
import { createZip, type ZipEntryInput } from '../export/zip.ts';
import { pageToSvgString, measureTextBlock, textWidth } from '../render/svg.ts';
import type { DesignDocument, Page, SceneNode } from '../shared/design-schema.ts';
import { checkCuts } from './geometry.ts';
import { orderState } from './order.ts';

const encoder = new TextEncoder();
export interface DeliveryItem {
  key: string;
  quantity: number;
  page: Page;
}
export interface Delivered {
  entries: ZipEntryInput[];
  manifest: (string | number)[];
}
export function deliveryItems(doc: DesignDocument): DeliveryItem[] {
  const order = orderState(doc);
  if (!order) return doc.pages.map((page) => ({ key: page.id, quantity: 1, page }));
  return order.items.map(({ row, baseline }) => {
    const page = doc.pages.find((p) => p.id === baseline.id);
    if (!page) throw Error(row.key + '：缺少绑定画板，请重新应用清单');
    return { key: row.key, quantity: row.quantity, page };
  });
}
function splitNodes(nodes: SceneNode[], cuts: SceneNode[]): SceneNode[] {
  const art: SceneNode[] = [];
  for (const n of nodes) {
    if (n.visible === false) continue;
    if (n.name === '刀线') {
      if (n.type !== 'path') throw Error(n.id + '：请先生成实体刀线');
      cuts.push(n);
      continue;
    }
    if (n.type === 'text') {
      if (!n.text.trim()) continue;
      if (n.pathId || n.runs?.length || n.italic || n.paragraphSpacing || n.underline)
        throw Error(n.name + '：此文字样式请先在编辑器转曲并校对');
      if (
        measureTextBlock(n).overflow > 0.01 ||
        (n.wrap === false &&
          n.text
            .split('\n')
            .some(
              (line) =>
                textWidth(line, n.fontSize, n.fontWeight, n.fontFamily) +
                  Math.max(0, line.length - 1) * (n.letterSpacing ?? 0) >
                n.width + 0.01,
            ))
      )
        throw Error(n.name + '：文字溢出');
    }
    if (
      n.effects?.some((e) => e.enabled !== false) ||
      (n.blendMode && n.blendMode !== 'normal') ||
      n.type === 'bool' ||
      (n.type === 'image' && n.adjustments)
    )
      throw Error((n.name || n.id) + '：请将效果转换为图片或展开布尔路径');
    if (n.type === 'group') {
      const count = cuts.length;
      const children = splitNodes(n.children, cuts);
      if (cuts.length !== count && (n.rotation || n.clip)) throw Error(n.name + '：请将刀线移出旋转或裁剪组');
      if (children.length) art.push({ ...n, children });
    } else art.push(n);
  }
  return art;
}
function physicalSvg(doc: DesignDocument, bleed: number) {
  const p = doc.pages[0],
    w = p.width + 2 * bleed,
    h = p.height + 2 * bleed;
  return pageToSvgString({ ...doc, canvas: { ...doc.canvas, bleed } }, { withBleed: bleed > 0 }).replace(
    /width="[^"]+" height="[^"]+"/,
    `width="${w}mm" height="${h}mm"`,
  );
}
async function vectorPdf(source: string, page: Page, bleed: number) {
  const w = page.width + bleed * 2,
    h = page.height + bleed * 2;
  if ((Math.max(w, h) * 72) / 25.4 > 14400) throw Error('超过 PDF 单页输出尺寸');
  const pdf = new jsPDF({
    unit: 'mm',
    format: [w, h],
    orientation: w >= h ? 'landscape' : 'portrait',
    putOnlyUsedFonts: true,
  });
  const info = (
    pdf as unknown as { getCurrentPageInfo(): { pageContext: Record<string, unknown> } }
  ).getCurrentPageInfo();
  const box = (inset: number) => ({
    bottomLeftX: (inset * 72) / 25.4,
    bottomLeftY: (inset * 72) / 25.4,
    topRightX: ((w - inset) * 72) / 25.4,
    topRightY: ((h - inset) * 72) / 25.4,
  });
  info.pageContext.trimBox = box(bleed);
  info.pageContext.bleedBox = box(0);
  const svg = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement;
  if (svg.localName !== 'svg') throw Error('矢量图解析失败');
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(h));
  await svg2pdf(svg, pdf, { width: w, height: h });
  return new Uint8Array(pdf.output('arraybuffer'));
}
export async function produce(doc: DesignDocument, item: DeliveryItem, index: number): Promise<Delivered> {
  if (doc.canvas.unit !== 'mm') throw Error('请使用毫米画板交付');
  const { page } = item,
    cuts: SceneNode[] = [];
  const art = splitNodes(page.nodes, cuts);
  checkCuts(cuts);
  const source = { ...doc, pages: [{ ...page, nodes: art }] };
  const inline = await inlineDocumentImages(source);
  if (inline.warnings.length) throw Error(inline.warnings.join('；'));
  const outlined = await documentWithOutlinedText(inline.doc, { strict: true });
  if (outlined.skipped) {
    const names: string[] = [];
    const visit = (nodes: SceneNode[]) =>
      nodes.forEach((n) => {
        if (n.type === 'text') names.push(n.name || n.id);
        if ('children' in n) visit(n.children);
      });
    visit(outlined.doc.pages[0].nodes);
    throw Error('字体转曲失败或缺字：' + names.join('、'));
  }
  const bleed = doc.canvas.bleed;
  // Extend a solid page background into the bleed. Artwork retains its original dimensions.
  const output = outlined.doc.pages[0];
  if (bleed)
    output.nodes = output.nodes.map((n) => {
      if (n.type !== 'rect' || n.rotation || n.stroke || n.cornerRadius || n.fill.kind !== 'solid') return n;
      const left = n.x === page.x ? bleed : 0,
        top = n.y === page.y ? bleed : 0;
      const right = n.x + n.width === page.x + page.width ? bleed : 0;
      const bottom = n.y + n.height === page.y + page.height ? bleed : 0;
      return { ...n, x: n.x - left, y: n.y - top, width: n.width + left + right, height: n.height + top + bottom };
    });
  if (bleed && page.background.kind === 'solid')
    output.nodes = [
      {
        type: 'rect',
        id: 'print-bleed',
        x: page.x - bleed,
        y: page.y - bleed,
        width: page.width + 2 * bleed,
        height: page.height + 2 * bleed,
        fill: page.background,
      },
      ...output.nodes,
    ];
  const production = physicalSvg(outlined.doc, bleed);
  const proof = physicalSvg(outlined.doc, 0);
  const cut = physicalSvg({ ...doc, pages: [{ ...page, background: { kind: 'none' }, nodes: cuts }] }, 0);
  const stem = String(index + 1).padStart(3, '0') + '-' + item.key.replace(/[^\p{L}\p{N}._-]/gu, '_').slice(0, 60);
  const entries = [
    { name: '生产/' + stem + '.pdf', data: await vectorPdf(production, page, bleed) },
    { name: '校稿/' + stem + '.svg', data: encoder.encode(proof) },
    { name: '刀线/' + stem + '.svg', data: encoder.encode(cut) },
  ];
  const fingerprints = await Promise.all(entries.map(async ({data}) => {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(data)));
    return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }));
  return { entries, manifest: [item.key, page.name, page.width, page.height, bleed, item.quantity, stem, ...fingerprints] };
}
export function deliveryZip(results: Delivered[], revision: number) {
  const manifest = Papa.unparse(
    [
      ['编号', '画板', '宽mm', '高mm', '出血mm', '数量', '文件名', '生产PDF_SHA256', '校稿SVG_SHA256', '刀线SVG_SHA256', '订单修订'],
      ...results.map((r) => [...r.manifest, revision]),
    ],
    { escapeFormulae: true },
  );
  return createZip([
    ...results.flatMap((r) => r.entries),
    { name: '生产清单.csv', data: encoder.encode('\uFEFF' + manifest) },
  ]);
}
