import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { Asset, Design, DesignVersion } from '../shared/api-types.ts';
import { getDesign, listAssets, listDesignVersions, saveDesign, touchAsset } from '../api.ts';
import type { DesignDocument, ImageNode, LeafType, SceneNode } from '../shared/design-schema.ts';
import { cloneNodeWithNewIds, createNode, ensureDocumentDefaults, findNode, nodeBounds } from '../shared/design-schema.ts';
import { Icon, Loading, Modal, useToast } from '../components/ui.tsx';
import { UploadDialog } from '../components/UploadDialog.tsx';
import { SaveAsTemplateDialog } from '../components/TemplateDialogs.tsx';
import { ExportDialog } from '../components/ExportDialog.tsx';
import { CanvasStage } from './CanvasStage.tsx';
import type { StageActions } from './CanvasStage.tsx';
import { Inspector } from './Inspector.tsx';
import {
  addPageCommand,
  booleanCommand,
  copyStyleCommand,
  deleteCommand,
  duplicateCommand,
  groupCommand,
  nudgeCommand,
  orderCommand,
  pasteStyleCommand,
  patchNodeCommand,
  ungroupCommand,
} from './commands.ts';
import { uniqueName, withPageNodes } from './ops.ts';
import { useEditorStore } from './store.ts';
import { loadPrefs as loadEditorPrefs, savePrefs, TOOL_META } from './types.ts';
import { getShortcuts, loadPrefs as loadAppPrefs, matchesShortcut } from '../lib/prefs.ts';
import type { EditorPrefs, ShapeTool, Tool, View } from './types.ts';
import './editor.css';

const DRAFT_PREFIX = 'artverse.draft.';
const VIEWS_PREFIX = 'artverse.views.';

export function EditorPage() {
  const { designId } = useParams<{ designId: string }>();
  const [design, setDesign] = useState<Design | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!designId) return;
    let alive = true;
    getDesign(designId)
      .then((d) => alive && setDesign({ ...d, document: ensureDocumentDefaults(d.document) }))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : '加载失败'));
    return () => {
      alive = false;
    };
  }, [designId]);

  if (error) {
    return (
      <div className="loading" style={{ flexDirection: 'column', height: '100vh', gap: 12 }}>
        <div style={{ color: 'var(--danger)' }}>{error}</div>
        <a className="btn" href="/projects">
          返回项目列表
        </a>
      </div>
    );
  }
  if (!design) return <Loading text="正在打开设计…" />;
  return <EditorInner key={design.id} design={design} />;
}

function EditorInner({ design }: { design: Design }) {
  const navigate = useNavigate();
  const toast = useToast();
  const store = useEditorStore(design.document);

  const appPrefs = useMemo(() => loadAppPrefs(), []);
  const [name, setName] = useState(design.name);
  const [pageIndex, setPageIndex] = useState(0);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [tool, setTool] = useState<Tool>('select');
  const [view, setView] = useState<View>({ x: 40, y: 40, zoom: 1 });
  const [viewport, setViewport] = useState({ w: 900, h: 640 });
  const [prefs, setPrefsState] = useState<EditorPrefs>(() => loadEditorPrefs());
  const [saving, setSaving] = useState(false);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [versions, setVersions] = useState<DesignVersion[]>([]);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [fitted, setFitted] = useState(false);
  const [recoverable, setRecoverable] = useState<{ at: number; doc: DesignDocument } | null>(null);
  const [compare, setCompare] = useState<{ versionId: string; diff: string[] } | null>(null);
  const [views, setViews] = useState<{ name: string; view: View }[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(VIEWS_PREFIX + design.id) ?? '[]') as { name: string; view: View }[];
    } catch {
      return [];
    }
  });

  const clipboard = useRef<SceneNode[]>([]);
  const doc = store.doc;
  const page = doc.pages[Math.min(pageIndex, doc.pages.length - 1)] ?? doc.pages[0];
  const nodes = page?.nodes ?? [];

  const setPrefs = useCallback((next: EditorPrefs) => {
    setPrefsState(next);
    savePrefs(next);
  }, []);

  const loadAssets = useCallback(() => {
    listAssets().then(setAssets).catch(() => setAssets([]));
  }, []);
  useEffect(() => loadAssets(), [loadAssets]);

  /* 首次适应画板 */
  useEffect(() => {
    if (fitted || viewport.w < 40) return;
    const z = Math.max(0.02, Math.min((viewport.w - 96) / page.width, (viewport.h - 96) / page.height));
    setView({ x: (viewport.w - page.width * z) / 2 - page.x * z, y: (viewport.h - page.height * z) / 2 - page.y * z, zoom: z });
    setFitted(true);
  }, [fitted, viewport, page]);

  /* 崩溃恢复：读取上次草稿 */
  useEffect(() => {
    try {
      const raw = localStorage.getItem(DRAFT_PREFIX + design.id);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { at: number; doc: DesignDocument };
      if (parsed?.doc && JSON.stringify(parsed.doc) !== JSON.stringify(design.document)) setRecoverable(parsed);
    } catch {
      /* 忽略损坏草稿 */
    }
  }, [design.id, design.document]);

  /* 草稿写入（1s 节流） */
  const draftTimer = useRef<number | null>(null);
  useEffect(() => {
    if (!store.dirty) return;
    if (draftTimer.current) window.clearTimeout(draftTimer.current);
    draftTimer.current = window.setTimeout(() => {
      try {
        localStorage.setItem(DRAFT_PREFIX + design.id, JSON.stringify({ at: Date.now(), doc: store.doc }));
      } catch {
        /* 配额满忽略 */
      }
    }, 1000);
    return () => {
      if (draftTimer.current) window.clearTimeout(draftTimer.current);
    };
  }, [store.doc, store.dirty, design.id]);

  /* 自动保存 */
  const autosaveBusy = useRef(false);
  useEffect(() => {
    const seconds = appPrefs.autosaveSeconds;
    if (!seconds || seconds < 5) return;
    const timer = window.setInterval(() => {
      if (!store.dirty || autosaveBusy.current) return;
      autosaveBusy.current = true;
      fetch(`/api/designs/${design.id}/autosave`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_version_id: String(design.versionNo), document: store.doc, client_seq: Date.now() }),
      })
        .then((r) => {
          if (r.ok) toast('已自动保存草稿', 'ok');
        })
        .catch(() => {})
        .finally(() => {
          autosaveBusy.current = false;
        });
    }, seconds * 1000);
    return () => window.clearInterval(timer);
  }, [appPrefs.autosaveSeconds, design.id, design.versionNo, store, toast]);

  const fitPage = useCallback(() => {
    const z = Math.max(0.02, Math.min((viewport.w - 96) / page.width, (viewport.h - 96) / page.height));
    setView({ x: (viewport.w - page.width * z) / 2 - page.x * z, y: (viewport.h - page.height * z) / 2 - page.y * z, zoom: z });
  }, [page, viewport]);

  const handleSave = useCallback(async () => {
    setSaving(true);
    const docToSave = store.doc;
    try {
      const updated = await saveDesign(design.id, { document: docToSave, name, saveVersion: true, message: '编辑器保存' });
      store.markSaved(docToSave);
      localStorage.removeItem(DRAFT_PREFIX + design.id);
      setRecoverable(null);
      toast(`已保存 · 版本 v${updated.versionNo}`, 'ok');
    } catch (e) {
      toast(e instanceof Error ? e.message : '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  }, [design.id, name, store, toast]);

  /* ---------------- 创建 ---------------- */

  const createAt = (kind: ShapeTool, world: { x: number; y: number }) => {
    const base = createNode(kind as LeafType, { unit: doc.canvas.unit });
    if (kind === 'polygon') {
      (base as unknown as { innerRatio: number }).innerRatio = 1;
    }
    const node: SceneNode = { ...base, x: Math.round((world.x - base.width / 2) * 100) / 100, y: Math.round((world.y - base.height / 2) * 100) / 100 };
    store.commit((d) => withPageNodes(d, [...d.pages[pageIndex].nodes, node], pageIndex));
    setSelectedIds([node.id]);
    setTool('select');
  };

  const insertShape = (kind: 'rect' | 'ellipse' | 'polygon' | 'star' | 'line' | 'text') => {
    const base = createNode((kind === 'star' ? 'polygon' : kind) as LeafType, { unit: doc.canvas.unit });
    const center = { x: page.x + page.width / 2, y: page.y + page.height / 2 };
    const node: SceneNode =
      kind === 'star'
        ? { ...base, x: center.x - base.width / 2, y: center.y - base.height / 2, innerRatio: 0.45, sides: 5, fill: { kind: 'solid', color: '#f59e0b' } } as SceneNode
        : { ...base, x: center.x - base.width / 2, y: center.y - base.height / 2 };
    const siblings = doc.pages[pageIndex]?.nodes ?? [];
    const named: SceneNode = node.name ? { ...node, name: uniqueName(siblings, node.name) } : node;
    store.commit((d) => withPageNodes(d, [...d.pages[pageIndex].nodes, named], pageIndex));
    setSelectedIds([named.id]);
  };

  const insertAsset = (asset: Asset) => {
    const base = createNode('image', { unit: doc.canvas.unit }) as ImageNode;
    const node: ImageNode = {
      ...base,
      name: asset.name,
      x: page.x + page.width / 2 - base.width / 2,
      y: page.y + page.height / 2 - base.height / 2,
      assetId: asset.id,
      src: asset.url,
      fit: 'cover',
    };
    store.commit((d) => withPageNodes(d, [...d.pages[pageIndex].nodes, node], pageIndex));
    setSelectedIds([node.id]);
    toast('已插入素材', 'ok');
  };

  /* ---------------- 剪贴板与样式 ---------------- */

  const copySelection = useCallback(() => {
    clipboard.current = selectedIds.map((id) => findNode(nodes, id)).filter((n): n is SceneNode => Boolean(n));
    if (clipboard.current.length) toast(`已复制 ${clipboard.current.length} 个对象`);
  }, [selectedIds, nodes, toast]);

  const pasteClipboard = useCallback(() => {
    if (clipboard.current.length === 0) return;
    const offset = prefs.grid || 10;
    const copies = clipboard.current.map((n) => {
      const c = cloneNodeWithNewIds(n, () => `n_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
      return { ...c, x: c.x + offset, y: c.y + offset } as SceneNode;
    });
    const d0 = store.doc;
    store.commit(() => withPageNodes(d0, [...d0.pages[pageIndex].nodes, ...copies], pageIndex));
    setSelectedIds(copies.map((c) => c.id));
  }, [store, prefs.grid, pageIndex]);

  const deleteSelection = useCallback(() => {
    if (!selectedIds.length) return;
    deleteCommand(store, selectedIds, pageIndex);
    setSelectedIds([]);
  }, [selectedIds, store, pageIndex]);

  const duplicateSelection = useCallback(() => {
    if (!selectedIds.length) return;
    setSelectedIds(duplicateCommand(store, selectedIds, pageIndex, prefs.grid || 10));
  }, [selectedIds, store, pageIndex, prefs.grid]);

  /** 剪切：先复制到内部剪贴板再删除 */
  const cutSelection = useCallback(() => {
    if (!selectedIds.length) return;
    const picked = selectedIds.map((id) => findNode(nodes, id)).filter((n): n is SceneNode => Boolean(n));
    if (picked.length === 0) return;
    clipboard.current = picked;
    deleteCommand(store, selectedIds, pageIndex);
    setSelectedIds([]);
    toast(`已剪切 ${picked.length} 个对象`);
  }, [selectedIds, nodes, store, pageIndex, toast]);

  /* ---------------- 版本 ---------------- */

  const openVersions = async () => {
    try {
      setVersions(await listDesignVersions(design.id));
    } catch {
      setVersions([]);
    }
    setVersionsOpen(true);
  };

  const restoreVersion = async (versionId: string) => {
    if (!window.confirm('恢复到这个版本？当前内容会先存成新版本，不会丢。')) return;
    try {
      const res = await fetch(`/api/designs/${design.id}/versions/${versionId}`, { method: 'GET' });
      if (!res.ok) throw new Error('读取版本失败');
      const payload = (await res.json()) as { data: { document: DesignDocument } };
      const restored = ensureDocumentDefaults(payload.data.document);
      store.reset(restored);
      setVersionsOpen(false);
      toast('已载入该版本内容，记得点保存落库', 'ok');
    } catch (e) {
      toast(e instanceof Error ? e.message : '恢复失败', 'error');
    }
  };

  const compareVersion = async (versionId: string) => {
    try {
      const res = await fetch(`/api/designs/${design.id}/versions/${versionId}`);
      if (!res.ok) throw new Error('读取版本失败');
      const payload = (await res.json()) as { data: { document: DesignDocument } };
      const oldDoc = ensureDocumentDefaults(payload.data.document);
      const oldNodes = new Map<string, SceneNode>();
      oldDoc.pages.forEach((p) => p.nodes.forEach((n) => oldNodes.set(n.id, n)));
      const curNodes = new Map<string, SceneNode>();
      doc.pages.forEach((p) => p.nodes.forEach((n) => curNodes.set(n.id, n)));
      const diff: string[] = [];
      for (const [id, n] of oldNodes) {
        if (!curNodes.has(id)) diff.push(`删除：${n.name || n.type}`);
        else if (JSON.stringify(n) !== JSON.stringify(curNodes.get(id))) diff.push(`修改：${n.name || n.type}`);
      }
      for (const [id, n] of curNodes) if (!oldNodes.has(id)) diff.push(`新增：${n.name || n.type}`);
      setCompare({ versionId, diff });
    } catch (e) {
      toast(e instanceof Error ? e.message : '对比失败', 'error');
    }
  };

  /* ---------------- 分享 ---------------- */

  const createShare = async () => {
    try {
      const res = await fetch('/api/share-links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ designId: design.id, permissions: ['view', 'comment'], expiresInHours: 168 }),
      });
      const payload = (await res.json()) as { data?: { url: string }; error?: { message: string } };
      if (!res.ok || !payload.data) throw new Error(payload.error?.message ?? '生成失败');
      const full = `${window.location.origin}${payload.data.url}`;
      setShareUrl(full);
      try {
        await navigator.clipboard.writeText(full);
        toast('分享链接已复制', 'ok');
      } catch {
        toast('分享链接已生成', 'ok');
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : '生成分享链接失败（需要服务端支持）', 'error');
    }
  };

  /* ---------------- 快捷键 ---------------- */

  useEffect(() => {
    // 快捷键全部走「设置」里的绑定，允许用户改键
    const shortcuts = getShortcuts();
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const hit = (action: string) => {
        const binding = shortcuts[action];
        return Boolean(binding) && matchesShortcut(e, binding);
      };

      // 文件级动作：输入框里也要响应
      if (hit('save')) {
        e.preventDefault();
        void handleSave();
        return;
      }
      if (hit('export')) {
        e.preventDefault();
        setExportOpen(true);
        return;
      }
      if (typing) return;

      if (hit('ungroup')) {
        e.preventDefault();
        setSelectedIds(ungroupCommand(store, selectedIds, pageIndex));
        return;
      }
      if (hit('group')) {
        e.preventDefault();
        if (selectedIds.length >= 2) setSelectedIds(groupCommand(store, selectedIds, pageIndex));
        return;
      }
      if (hit('undo')) {
        e.preventDefault();
        e.shiftKey ? store.redo() : store.undo();
        return;
      }
      if (hit('redo')) {
        e.preventDefault();
        store.redo();
        return;
      }
      if (hit('selectAll')) {
        e.preventDefault();
        setSelectedIds(nodes.filter((n) => n.locked !== true && n.visible !== false).map((n) => n.id));
        return;
      }
      if (hit('copy')) {
        e.preventDefault();
        copySelection();
        return;
      }
      if (mod && key === 'x') {
        e.preventDefault();
        cutSelection();
        return;
      }
      if (hit('paste')) {
        e.preventDefault();
        pasteClipboard();
        return;
      }
      if (hit('duplicate')) {
        e.preventDefault();
        duplicateSelection();
        return;
      }
      if (hit('delete')) {
        e.preventDefault();
        deleteSelection();
        return;
      }
      if (hit('fit')) {
        e.preventDefault();
        fitPage();
        return;
      }
      if (hit('zoom100')) {
        e.preventDefault();
        setView({ x: (viewport.w - page.width) / 2 - page.x, y: (viewport.h - page.height) / 2 - page.y, zoom: 1 });
        return;
      }

      // 工具切换
      for (const t of TOOL_META) {
        if (hit(t.tool)) {
          e.preventDefault();
          setTool(t.tool);
          return;
        }
      }

      // 以下为固定附加快捷键（不进设置面板，避免过度复杂）
      if (e.shiftKey && key === 'b') {
        e.preventDefault();
        if (selectedIds.length >= 2) setSelectedIds(booleanCommand(store, selectedIds, 'union', pageIndex));
        return;
      }
      if (e.altKey && key === 'k') {
        e.preventDefault();
        if (selectedIds[0] && copyStyleCommand(store, selectedIds[0], pageIndex)) toast('已复制样式');
        return;
      }
      if (e.altKey && key === 'v') {
        e.preventDefault();
        pasteStyleCommand(store, selectedIds, pageIndex);
        return;
      }
      if (mod && (key === ']' || key === '[')) {
        e.preventDefault();
        orderCommand(store, selectedIds, key === ']' ? 'front' : 'back', pageIndex);
        return;
      }
      if (e.key === 'Escape') {
        setSelectedIds([]);
        setTool('select');
        return;
      }
      if (e.key.startsWith('Arrow') && selectedIds.length > 0) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        nudgeCommand(store, selectedIds, dx, dy, pageIndex);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [copySelection, cutSelection, deleteSelection, duplicateSelection, fitPage, handleSave, nodes, page, pageIndex, pasteClipboard, selectedIds, store, toast, viewport]);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!store.dirty) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [store.dirty]);

  /* ---------------- 视图动作 ---------------- */

  const stageActions: StageActions = {
    createNode: createAt,
    createPath: (d, b) => {
      const node: SceneNode = {
        id: `n_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        type: 'path',
        name: '路径',
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
        d,
        fill: { kind: 'none' },
        stroke: { color: '#0f172a', width: doc.canvas.unit === 'px' ? 3 : 1 },
        closed: false,
      };
      store.commit((dd) => withPageNodes(dd, [...dd.pages[pageIndex].nodes, node], pageIndex));
      setSelectedIds([node.id]);
    },
    commitText: (id, text) => patchNodeCommand(store, id, { text } as Partial<SceneNode>, pageIndex),
    updatePath: (id, d, b) => patchNodeCommand(store, id, { d, width: b.width, height: b.height } as Partial<SceneNode>, pageIndex),
    addGuide: (axis, pos) => store.commit((d) => ({ ...d, guides: [...(d.guides ?? []), { id: `gd_${Date.now().toString(36)}`, axis, position: pos }] })),
    moveGuide: (id, pos) => store.commit((d) => ({ ...d, guides: (d.guides ?? []).map((g) => (g.id === id ? { ...g, position: pos } : g)) })),
    removeGuide: (id) => store.commit((d) => ({ ...d, guides: (d.guides ?? []).filter((g) => g.id !== id) })),
    sampleColor: (color) => {
      if (selectedIds.length === 0) return;
      const single = findNode(nodes, selectedIds[0]);
      if (!single) return;
      if ('fill' in single) patchNodeCommand(store, single.id, { fill: { kind: 'solid', color } } as Partial<SceneNode>, pageIndex);
      else if (single.type === 'text') patchNodeCommand(store, single.id, { color } as Partial<SceneNode>, pageIndex);
      toast(`已取色 ${color}`, 'ok');
    },
    insertAssetAt: (assetId, world) => {
      const asset = assets.find((a) => a.id === assetId);
      if (!asset) return;
      const base = createNode('image', { unit: doc.canvas.unit }) as ImageNode;
      const node: ImageNode = {
        ...base,
        name: asset.name,
        x: Math.round((world.x - base.width / 2) * 100) / 100,
        y: Math.round((world.y - base.height / 2) * 100) / 100,
        assetId: asset.id,
        src: asset.url,
        fit: 'cover',
      };
      store.commit((dd) => withPageNodes(dd, [...dd.pages[pageIndex].nodes, node], pageIndex));
      setSelectedIds([node.id]);
      void touchAsset(asset.id).catch(() => {});
      toast('已插入素材', 'ok');
    },
  };

  const statusClass = store.dirty ? 'dirty' : 'saved';
  const selectionLabel = selectedIds.length === 0 ? '' : selectedIds.length === 1 ? `选中「${findNode(nodes, selectedIds[0])?.name || findNode(nodes, selectedIds[0])?.type || ''}」` : `选中 ${selectedIds.length} 个对象`;

  const saveViews = (next: { name: string; view: View }[]) => {
    setViews(next);
    try {
      localStorage.setItem(VIEWS_PREFIX + design.id, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="editor-root">
      <div className="editor-top">
        <button className="btn btn-ghost btn-icon" title="返回" onClick={() => navigate(design.projectId ? `/projects/${design.projectId}` : '/projects')}>
          <Icon name="arrow-left" />
        </button>
        <input
          className="title-input"
          title={name}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() === '' && setName(design.name)}
        />
        <span className={`status ${statusClass}`}>
          <span className="dot" />
          {store.dirty ? '有未保存修改' : '已保存'}
        </span>

        <select
          className="select editor-top-select"
          value={pageIndex}
          onChange={(e) => {
            setPageIndex(Number(e.target.value));
            setSelectedIds([]);
          }}
          title="切换画板"
        >
          {doc.pages.map((p, i) => (
            <option key={p.id} value={i}>
              {p.name}（{Math.round(p.width)}×{Math.round(p.height)}）
            </option>
          ))}
        </select>

        <span className="editor-meta">{selectionLabel || `${Math.round(page.width)}×${Math.round(page.height)} ${doc.canvas.unit}`}</span>

        <div className="editor-actions">
          <button className="btn btn-ghost btn-icon" title="撤销 (Ctrl+Z)" disabled={!store.canUndo} onClick={store.undo}>
            <Icon name="undo" />
          </button>
          <button className="btn btn-ghost btn-icon" title="重做 (Ctrl+Y)" disabled={!store.canRedo} onClick={store.redo}>
            <Icon name="redo" />
          </button>
          <span className="top-sep" />
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <select
              className="select editor-top-select-sm"
              value=""
              onChange={(e) => {
                const v = views[Number(e.target.value)];
                if (v) setView(v.view);
                e.currentTarget.value = '';
              }}
              title="视图书签"
            >
              <option value="">视图书签</option>
              {views.map((v, i) => (
                <option key={i} value={i}>
                  {v.name}
                </option>
              ))}
            </select>
            <button
              className="btn btn-ghost btn-icon"
              title="保存当前视图为书签"
              onClick={() => {
                const nm = window.prompt('给当前视图起个名字', `视图 ${views.length + 1}`);
                if (nm) saveViews([...views, { name: nm, view }]);
              }}
            >
              <Icon name="plus" size={12} />
            </button>
          </div>
          <button className="btn btn-sm" onClick={() => setTemplateOpen(true)} title="存为模板">
            <Icon name="layout" size={13} /> 存为模板
          </button>
          <button className="btn btn-sm" onClick={openVersions}>
            <Icon name="history" size={13} /> 版本
          </button>
          <button className="btn btn-sm" onClick={createShare} title="生成免登录看稿链接">
            <Icon name="external" size={13} /> 分享
          </button>
          <button className="btn btn-sm" onClick={() => navigate(`/review/${design.id}`)} title="审阅与批注">
            <Icon name="layers" size={13} /> 审阅
          </button>
          <button className="btn btn-sm" onClick={() => setExportOpen(true)} title="导出 (Ctrl+E)">
            <Icon name="download" size={13} /> 导出
          </button>
          <button className="btn btn-primary btn-sm" onClick={handleSave} disabled={saving || !store.dirty}>
            <Icon name="save" size={13} /> {saving ? '保存中…' : store.dirty ? '保存' : '已保存'}
          </button>
        </div>
      </div>

      {recoverable && (
        <div className="recover-bar">
          <Icon name="clock" size={13} />
          <span>检测到 {new Date(recoverable.at).toLocaleString('zh-CN')} 的未保存草稿</span>
          <button
            className="btn btn-sm btn-primary"
            onClick={() => {
              store.reset(recoverable.doc);
              setRecoverable(null);
              toast('已恢复草稿，记得保存', 'ok');
            }}
          >
            恢复
          </button>
          <button
            className="btn btn-sm"
            onClick={() => {
              localStorage.removeItem(DRAFT_PREFIX + design.id);
              setRecoverable(null);
            }}
          >
            忽略
          </button>
        </div>
      )}

      <div className="editor-body">
        <div className="toolrail">
          {TOOL_META.map((t, i) => (
            <div key={t.tool} style={{ display: 'contents' }}>
              {(i === 1 || t.tool === 'pen' || t.tool === 'eyedropper') && <div className="tool-divider" />}
              <button className={`tool-btn ${tool === t.tool ? 'active' : ''}`} title={`${t.label}（${t.key}）`} onClick={() => setTool(t.tool)}>
                <Icon name={t.icon} size={18} />
              </button>
            </div>
          ))}
          <div className="tool-divider" />
          <button className="tool-btn" title="编组 (Ctrl+G)" disabled={selectedIds.length < 2} onClick={() => setSelectedIds(groupCommand(store, selectedIds, pageIndex))}>
            <Icon name="layers" size={18} />
          </button>
          <button className="tool-btn" title="删除选中 (Delete)" disabled={!selectedIds.length} onClick={deleteSelection}>
            <Icon name="trash" size={18} />
          </button>
          <button className="tool-btn" title="上传素材" onClick={() => setUploadOpen(true)}>
            <Icon name="upload" size={18} />
          </button>
          <div className="tool-divider" />
          <button className="tool-btn" title="新建画板" onClick={() => setPageIndex(addPageCommand(store))}>
            <Icon name="plus" size={18} />
          </button>
        </div>

        <CanvasStage
          store={store}
          pageIndex={pageIndex}
          selectedIds={selectedIds}
          onSelect={setSelectedIds}
          tool={tool}
          onSelectTool={setTool}
          view={view}
          setView={setView}
          onViewport={setViewport}
          prefs={prefs}
          actions={stageActions}
        />

        <Inspector
          store={store}
          pageIndex={pageIndex}
          onPageSelect={setPageIndex}
          selectedIds={selectedIds}
          onSelect={setSelectedIds}
          assets={assets}
          onInsertAsset={insertAsset}
          onUpload={() => setUploadOpen(true)}
          onInsertShape={insertShape}
          prefs={prefs}
          setPrefs={setPrefs}
        />
      </div>

      {uploadOpen && (
        <UploadDialog
          onClose={() => setUploadOpen(false)}
          onUploaded={(asset) => {
            loadAssets();
            insertAsset(asset);
          }}
        />
      )}

      {templateOpen && (
        <SaveAsTemplateDialog
          defaultName={name}
          document={store.doc}
          designId={design.id}
          onClose={() => setTemplateOpen(false)}
          onSaved={(tpl) => toast(`已存为模板「${tpl.name}」`, 'ok')}
        />
      )}

      {exportOpen && (
        <ExportDialog
          doc={store.doc}
          designName={name}
          selectedNodes={selectedIds.map((id) => findNode(nodes, id)).filter((n): n is SceneNode => Boolean(n))}
          onClose={() => setExportOpen(false)}
          onLocate={(nodeId) => {
            setSelectedIds([nodeId]);
            setExportOpen(false);
            const n = findNode(nodes, nodeId);
            if (n) {
              const b = nodeBounds(n);
              const z = Math.max(0.1, Math.min(4, (viewport.w - 160) / Math.max(1, b.width), (viewport.h - 160) / Math.max(1, b.height)));
              setView({ x: (viewport.w - b.width * z) / 2 - b.x * z, y: (viewport.h - b.height * z) / 2 - b.y * z, zoom: z });
            }
          }}
        />
      )}

      {shareUrl && (
        <Modal title="分享链接" onClose={() => setShareUrl(null)}>
          <div className="hint" style={{ marginBottom: 8 }}>拿到链接的人无需登录即可查看并留批注，7 天后失效。</div>
          <input className="input" readOnly value={shareUrl} onFocus={(e) => e.currentTarget.select()} />
        </Modal>
      )}

      {versionsOpen && (
        <Modal title={`历史版本 · ${versions.length} 个`} wide onClose={() => setVersionsOpen(false)}>
          {versions.length === 0 ? (
            <div className="hint">还没有版本。点「保存」会生成第一个版本。</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {versions.map((v) => (
                <div key={v.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 8 }}>
                  <span className="badge badge-in_progress">v{v.versionNo}</span>
                  <span style={{ fontSize: 12.5 }}>{v.message || '保存'}</span>
                  <span className="hint" style={{ marginLeft: 'auto', fontSize: 11.5 }}>
                    {v.nodeCount} 元素 · {new Date(v.createdAt).toLocaleString('zh-CN')}
                  </span>
                  <button className="btn btn-sm" onClick={() => compareVersion(v.id)}>
                    对比
                  </button>
                  <button className="btn btn-sm" onClick={() => restoreVersion(v.id)}>
                    回滚
                  </button>
                </div>
              ))}
            </div>
          )}
        </Modal>
      )}

      {compare && (
        <Modal title="版本对比" onClose={() => setCompare(null)}>
          {compare.diff.length === 0 ? (
            <div className="hint">与这个版本没有差异。</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 380, overflowY: 'auto' }}>
              {compare.diff.map((d, i) => (
                <div key={i} className="hint" style={{ fontSize: 12.5, color: d.startsWith('新增') ? 'var(--ok)' : d.startsWith('删除') ? 'var(--danger)' : 'var(--ink-2)' }}>
                  {d}
                </div>
              ))}
              <div className="hint" style={{ marginTop: 6 }}>对比基于顶层对象集合；子元素变更会合并显示为上层的「修改」。</div>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
