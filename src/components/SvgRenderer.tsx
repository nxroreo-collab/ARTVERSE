/**
 * 屏幕渲染层：直接复用 src/render/svg.ts 的序列化结果。
 * 这样编辑器、缩略图、导出三者永远一致。
 */
import { memo, useId, useMemo } from 'react';
import type { DesignDocument, Page } from '../shared/design-schema.ts';
import { contentBounds } from '../shared/design-schema.ts';
import { pageToSvgInner } from '../render/svg.ts';

export const PageSvg = memo(function PageSvg({
  page,
  doc,
  idPrefix,
  hiddenNodeId,
}: {
  page: Page;
  doc: DesignDocument;
  idPrefix?: string;
  hiddenNodeId?: string | null;
}) {
  const prefix = (idPrefix ?? `${page.id}_`).replace(/[^a-zA-Z0-9_-]/g, '');
  const { inner, defs } = useMemo(
    () => pageToSvgInner(page, doc, 'screen', prefix, hiddenNodeId),
    [page, doc, prefix, hiddenNodeId],
  );
  const defsMarkup = useMemo(() => ({ __html: defs.join('') }), [defs]);
  const innerMarkup = useMemo(() => ({ __html: inner }), [inner]);
  return (
    <>
      <defs dangerouslySetInnerHTML={defsMarkup} />
      <g dangerouslySetInnerHTML={innerMarkup} />
    </>
  );
});

/** 全部画板（编辑器画布用） */
export function AllPagesSvg({ doc }: { doc: DesignDocument }) {
  return (
    <>
      {doc.pages.map((page) => (
        <PageSvg key={page.id} page={page} doc={doc} idPrefix={`${page.id.replace(/[^a-zA-Z0-9_-]/g, '')}_`} />
      ))}
    </>
  );
}

/** 单画板缩略图（页面导航用） */
export function PageThumb({ doc, pageIndex }: { doc: DesignDocument; pageIndex: number }) {
  const prefix = useId().replace(/[^a-z0-9_-]/gi, '');
  const page = doc.pages[pageIndex];
  const part = useMemo(() => (page ? pageToSvgInner(page, doc, 'screen', `thumb_${prefix}_`) : null), [page, doc, prefix]);
  if (!page || !part) return <div className="thumb" />;
  return (
    <svg viewBox={`${page.x} ${page.y} ${page.width} ${page.height}`} preserveAspectRatio="xMidYMid meet" style={{ width: '100%', height: '100%', display: 'block' }}>
      <defs dangerouslySetInnerHTML={{ __html: part.defs.join('') }} />
      <g dangerouslySetInnerHTML={{ __html: part.inner }} />
    </svg>
  );
}

/** 缩略图 / 只读预览：按「画板 ∪ 内容」取景，内容在画板外也能看见 */
export function DocumentPreview({ doc, className }: { doc: DesignDocument; className?: string }) {
  const box = useMemo(() => contentBounds(doc), [doc]);
  const pad = Math.max(1, Math.max(box.width, box.height) * 0.02);
  const parts = useMemo(() => doc.pages.map((p) => pageToSvgInner(p, doc, 'screen', `${p.id.replace(/[^a-zA-Z0-9_-]/g, '')}_`)), [doc]);

  if (doc.pages.length === 0) return <div className={`thumb ${className ?? ''}`} />;

  return (
    <svg
      viewBox={`${box.x - pad} ${box.y - pad} ${Math.max(1, box.width + pad * 2)} ${Math.max(1, box.height + pad * 2)}`}
      preserveAspectRatio="xMidYMid meet"
      className={className}
      style={{ width: '100%', height: '100%', display: 'block' }}
      role="img"
    >
      <defs dangerouslySetInnerHTML={{ __html: parts.flatMap((p) => p.defs).join('') }} />
      {parts.map((p, i) => (
        <g key={i} dangerouslySetInnerHTML={{ __html: p.inner }} />
      ))}
    </svg>
  );
}
