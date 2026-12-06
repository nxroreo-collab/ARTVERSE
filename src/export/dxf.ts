/**
 * 工业切割 / 激光雕刻机 DXF R12 矢量导出器（纯 TypeScript，零外部依赖）：
 * - 自动按文档单位换算为物理毫米（mm），Y 轴按 CAD 坐标系向上翻转
 * - 将所有可见矢量节点（矩形/椭圆/多边形/路径/布尔/直线）离散为高精度闭合/开放 POLYLINE
 * - 支持专色/刀版图层分离：名为「刀线」「CutContour」或带有 spotColor 的路径自动写入独立 CAD 图层
 */
import type { DesignDocument, SceneNode } from '../shared/design-schema.ts';
import { sampleNodeContours } from '../editor/vector-engine.ts';
import { unitToMm } from './types.ts';

const SCALE = 1000;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

export interface DxfExportOptions {
  pageIndex?: number;
  /** 仅导出刀版/专色层 */
  cutOnly?: boolean;
}

function layerForNode(node: SceneNode): string {
  const spot = (node as { spotColor?: string }).spotColor;
  if (spot) return spot.replace(/[^a-zA-Z0-9_-]/g, '_').toUpperCase();
  const name = (node.name ?? '').toLowerCase();
  if (name.includes('刀线') || name.includes('cut') || name.includes('die')) return 'CUTCONTOUR';
  return 'ARTWORK';
}

function collectLeafVectors(nodes: SceneNode[], out: { node: SceneNode; layer: string }[]): void {
  for (const n of nodes) {
    if (n.visible === false) continue;
    if (n.type === 'group') {
      collectLeafVectors(n.children, out);
      continue;
    }
    if (n.type === 'text' || n.type === 'image') continue;
    out.push({ node: n, layer: layerForNode(n) });
  }
}

export function buildDxfFromDocument(
  doc: DesignDocument,
  opts: DxfExportOptions = {},
): { dxf: string; entityCount: number; layers: string[]; warnings: string[] } {
  const page = doc.pages[opts.pageIndex ?? 0] ?? doc.pages[0];
  if (!page) return { dxf: '', entityCount: 0, layers: [], warnings: ['画板为空'] };

  const unit = doc.canvas.unit;
  const pageH = page.height;
  const toMm = (v: number) => r3(unitToMm(v, unit));

  const items: { node: SceneNode; layer: string }[] = [];
  collectLeafVectors(page.nodes, items);

  const filtered = opts.cutOnly ? items.filter((it) => it.layer !== 'ARTWORK') : items;
  const layerSet = new Set<string>(['0', 'ARTWORK', 'CUTCONTOUR']);
  const entities: string[] = [];
  const warnings: string[] = [];
  let entityCount = 0;

  if (page.nodes.some((n) => n.type === 'text')) {
    warnings.push('DXF 仅输出矢量几何轮廓，文字请先「轮廓化为路径」后再导出。');
  }

  for (const { node, layer } of filtered) {
    layerSet.add(layer);
    const { paths, closed } = sampleNodeContours(node);
    for (const ring of paths) {
      if (ring.length < 2) continue;
      entityCount += 1;
      const flags = closed ? 1 : 0;
      entities.push(
        '0',
        'POLYLINE',
        '8',
        layer,
        '66',
        '1',
        '70',
        String(flags),
      );
      for (const pt of ring) {
        const wx = pt.X / SCALE - page.x;
        const wy = pageH - (pt.Y / SCALE - page.y); // CAD Y 轴向上
        entities.push('0', 'VERTEX', '8', layer, '10', String(toMm(wx)), '20', String(toMm(wy)), '30', '0');
      }
      entities.push('0', 'SEQEND', '8', layer);
    }
  }

  const layers = Array.from(layerSet);
  const layerTable: string[] = [
    '0',
    'TABLE',
    '2',
    'LAYER',
    '70',
    String(layers.length),
  ];
  layers.forEach((name, idx) => {
    const colorIndex = name === 'CUTCONTOUR' ? 1 : name === 'ARTWORK' ? 7 : ((idx % 6) + 2);
    layerTable.push('0', 'LAYER', '2', name, '70', '0', '62', String(colorIndex), '6', 'CONTINUOUS');
  });
  layerTable.push('0', 'ENDTAB');

  const lines = [
    '0',
    'SECTION',
    '2',
    'HEADER',
    '9',
    '$ACADVER',
    '1',
    'AC1009',
    '9',
    '$INSUNITS',
    '70',
    '4', // 4 = Millimeters
    '0',
    'ENDSEC',
    '0',
    'SECTION',
    '2',
    'TABLES',
    ...layerTable,
    '0',
    'ENDSEC',
    '0',
    'SECTION',
    '2',
    'ENTITIES',
    ...entities,
    '0',
    'ENDSEC',
    '0',
    'EOF',
    '',
  ];

  return { dxf: lines.join('\r\n'), entityCount, layers, warnings };
}
