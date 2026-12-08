import type { Design } from '../shared/api-types.ts';

export function lastBoardIndex(design: Design) {
  try {
    const id = localStorage.getItem('artverse.board.' + design.id);
    return Math.max(0, design.document.pages.findIndex(page => page.id === id));
  } catch { /* 隐私模式或存储受限时回落到首个画板 */ return 0; }
}

export function rememberBoard(designId: string, pageId: string) {
  try { localStorage.setItem('artverse.board.' + designId, pageId); } catch { /* Storage is optional. */ }
}
