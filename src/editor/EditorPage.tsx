import { lastBoardIndex, rememberBoard } from '../lib/last-board.ts';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { Asset, Design, DesignVersion } from '../shared/api-types.ts';
import { computeAssetSignature, getDesign, getProject, getSystemNetwork, listAssets, listBrands, listDesignVersions, saveDesign, touchAsset, uploadAsset, type BrandKitDto } from '../api.ts';
import { copyText } from '../lib/clipboard.ts';
import type { DesignDocument, ImageNode, LeafType, RasterNode, SceneNode, TextNode } from '../shared/design-schema.ts';
import { cloneNodeWithNewIds, createNode, ensureDocumentDefaults, findNode, newId, nodeBounds, translateNode, unionBounds } from '../shared/design-schema.ts';
import { measureTextBlock } from '../render/svg.ts';
import { downloadArtifact } from '../export/exporter.ts';
import { CustomSelect, Icon, Loading, Modal, useDialog, useToast } from '../components/ui.tsx';
import { UploadDialog } from '../components/UploadDialog.tsx';
import { SaveAsTemplateDialog } from '../components/TemplateDialogs.tsx';
import { ExportDialog } from '../components/ExportDialog.tsx';
import { CanvasStage } from './CanvasStage.tsx';
import type { StageActions, StageContextMenuEvent } from './CanvasStage.tsx';
import { parseCadCommandAlias, type CadCommandKind } from './cad/command-machine.ts';
import { ContextMenu } from './ContextMenu.tsx';
import type { ContextMenuItem } from './ContextMenu.tsx';
import { CommandPalette, type PaletteCommand } from './CommandPalette.tsx';
import { FloatingToolbar } from './FloatingToolbar.tsx';
import {
  AiCopilotModal,
  applyBrandKitToDocument,
  ArrayDialog,
  DrawToolbarStrip,
  MagicResizeDialog,
  OffsetPathDialog,
} from './ProStudioModals.tsx';
import { flattenBooleanToPath, outlineStrokeToPath, simplifyPathD } from './vector-engine.ts';
import { importSvgToNodes } from '../import/svg-importer.ts';
import { CadImportDialog } from '../import/CadImportDialog.tsx';
import { ImportHubDialog } from '../import/ImportHubDialog.tsx';
import { mergeImportedPages, parseDesignFile, serializeDesignFile } from '../import/design-file.ts';
import { QrCodeDialog } from './QrCodeDialog.tsx';
import { traceImageUrlToPaths } from '../drawing/image-trace.ts';
import { removeImageUrlBackground } from '../drawing/bg-remove.ts';
import { DesignSearch, searchIndex, type SearchTarget } from './DesignSearch.tsx';
import { GeometryBar, ColorRail } from './WorkspaceTools.tsx';
import { Inspector } from './Inspector.tsx';
import { LeftPanel, type LeftTab } from './LeftPanel.tsx';
import { HistoryPopover } from './HistoryPopover.tsx';
import { ShortcutsModal } from './ShortcutsModal.tsx';
import {
  addGuidesBatchCommand,
  addPageCommand,
  booleanCommand,
  clearGuidesCommand,
  clipMaskCommand,
  copyStyleCommand,
  deleteCommand,
  duplicateCommand,
  flipCommand,
  groupCommand,
  nudgeCommand,
  orderCommand,
  pasteStyleCommand,
  patchNodeCommand,
  toggleFlagCommand,
  toggleGuideLockCommand,
  ungroupCommand,
} from './commands.ts';
import { buildCalloutAnnotation, buildHorizontalDimension, buildVerticalDimension } from './annotations.ts';
import type { Rect } from '../shared/design-schema.ts';
import { patchTree, registerImageAsset, uniqueName, withPageNodes } from './ops.ts';
import { useEditorStore } from './store.ts';
import { loadPrefs as loadEditorPrefs, savePrefs, TOOL_META } from './types.ts';
import { getShortcuts, loadPrefs as loadAppPrefs, matchesShortcut } from '../lib/prefs.ts';
import type { EditorPrefs, ShapeTool, Tool, View, WorkspaceMode } from './types.ts';
import './editor.css';

const ProductionDialog = lazy(() => import('../production/ProductionDialog.tsx').then(m => ({default:m.ProductionDialog})));
const DRAFT_PREFIX = 'artverse.draft.';
const VIEWS_PREFIX = 'artverse.views.';
const COLOR_RAIL_KEY = 'artverse.editor.colorRail';
const INTERNAL_CLIP_SENTINEL = '<!--artverse:nodes-->';

function readImageAspect(file: File): Promise<number | undefined> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const aspect = img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : undefined;
      URL.revokeObjectURL(url);
      resolve(aspect);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(undefined);
    };
    img.src = url;
  });
}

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
  const dialog = useDialog();
  const store = useEditorStore(design.document);

  const appPrefs = useMemo(() => loadAppPrefs(), []);
  const [name, setName] = useState(design.name);
  const [requestedPage, setPageIndex] = useState(() => lastBoardIndex(design));
  const [zoomDock, setZoomDock] = useState<HTMLDivElement | null>(null);
  const [leftOpen, setLeftOpen] = useState(true);
  const [leftTab, setLeftTab] = useState<LeftTab>('layers');
  const [rightOpen, setRightOpen] = useState(true);
  const [colorRailOpen, setColorRailOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(COLOR_RAIL_KEY) !== '0';
    } catch {
      return true;
    }
  });
  const toggleColorRail = useCallback(() => {
    setColorRailOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(COLOR_RAIL_KEY, next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<StageContextMenuEvent | null>(null);
  const [cursorWorld, setCursorWorld] = useState<{ x: number; y: number } | null>(null);
  const [stageInteracting, setStageInteracting] = useState(false);
  const [autoEditTextId, setAutoEditTextId] = useState<string | null>(null);
  const [dimMenuOpen, setDimMenuOpen] = useState(false);
  const [projectName, setProjectName] = useState('');
  useEffect(() => {
    if (!design.projectId) return;
    let active = true;
    getProject(design.projectId).then(p => { if (active) setProjectName(p.name); }).catch(() => {});
    return () => { active = false; };
  }, [design.projectId]);
  const pageIndex = Math.min(requestedPage, store.doc.pages.length - 1);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [tool, setTool] = useState<Tool>('select');
  const [view, setView] = useState<View>({ x: 40, y: 40, zoom: 1 });
  const [viewport, setViewport] = useState({ w: 0, h: 0 });
  const [prefs, setPrefsState] = useState<EditorPrefs>(() => loadEditorPrefs());
  const [saving, setSaving] = useState(false);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [versions, setVersions] = useState<DesignVersion[]>([]);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [searchOpen,setSearchOpen] = useState(false);
  const searchEntries = useMemo(()=>searchOpen ? searchIndex(store.doc) : [],[searchOpen,store.doc]);
  const [productionOpen,setProductionOpen] = useState(() => new URLSearchParams(location.search).has('production'));
  const productionCache = useRef<import('../production/ProductionDialog.tsx').DeliveryCache>(new Map());
  const [exportOpen, setExportOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [arrayOpen, setArrayOpen] = useState(false);
  const [offsetOpen, setOffsetOpen] = useState(false);
  const [magicResizeOpen, setMagicResizeOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [cadImportOpen, setCadImportOpen] = useState(false);
  const [cadInitialFile, setCadInitialFile] = useState<File | null>(null);
  const [cadCommandReq, setCadCommandReq] = useState<{ id: number; kind: CadCommandKind } | null>(null);
  const [cadPrompt, setCadPrompt] = useState<{ active: boolean; kind?: CadCommandKind; prompt: string } | null>(null);
  const [cadCmdText, setCadCmdText] = useState('');
  const cadCmdInputRef = useRef<HTMLInputElement>(null);
  const cadReqSeqRef = useRef(0);
  const triggerCadCommand = useCallback((kind: CadCommandKind) => {
    cadReqSeqRef.current += 1;
    setCadCommandReq({ id: cadReqSeqRef.current, kind });
  }, []);
  const submitCadAlias = useCallback(
    (raw: string) => {
      const parsed = parseCadCommandAlias(raw);
      if (!parsed) {
        if (raw.trim()) toast(`未识别 CAD 命令「${raw.trim()}」，支持 M/CO/RO/SC/MI/O/C/PL/F/CHA/TR/EX/AA/DI/DIM`, 'error');
        return;
      }
      setCadCmdText('');
      cadCmdInputRef.current?.blur();
      if (parsed.type === 'modal') {
        triggerCadCommand(parsed.kind);
      } else if (parsed.type === 'action') {
        addDimension(parsed.action === 'dim-h' ? 'h' : parsed.action === 'dim-v' ? 'v' : 'both');
      } else {
        setTool(parsed.tool);
      }
    },
    [toast, triggerCadCommand],
  );
  const [pendingDesignImport, setPendingDesignImport] = useState<{
    fileName: string;
    name?: string;
    document: DesignDocument;
  } | null>(null);
  const [inspectorAction, setInspectorAction] = useState<{ kind: 'batchText' | 'replaceText'; seq: number } | null>(null);
  const [brands, setBrands] = useState<BrandKitDto[]>([]);
  const svgFileInputRef = useRef<HTMLInputElement>(null);
  const localImageInputRef = useRef<HTMLInputElement>(null);
  const replaceImageInputRef = useRef<HTMLInputElement>(null);
  const replaceImageNodeIdRef = useRef<string | null>(null);
  const designFileInputRef = useRef<HTMLInputElement>(null);
  const lastNativePasteAtRef = useRef(0);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [versionNo, setVersionNo] = useState(design.versionNo);
  const [manualViewport, setManualViewport] = useState(false);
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
  useEffect(() => { rememberBoard(design.id, page.id); }, [design.id, page.id]);
  const nodes = page?.nodes ?? [];

  const setPrefs = useCallback((next: EditorPrefs) => {
    setPrefsState(next);
    savePrefs(next);
  }, []);

  const loadAssets = useCallback(() => {
    listAssets().then(setAssets).catch(() => setAssets([]));
  }, []);
  useEffect(() => loadAssets(), [loadAssets]);
  useEffect(() => {
    listBrands().then(setBrands).catch(() => {});
  }, []);

  // Fit against the measured canvas until the user pans or zooms.
  useEffect(() => {
    if (manualViewport || viewport.w <= 0 || viewport.h <= 0) return;
    const zoom = Math.max(0.02, Math.min((viewport.w - 96) / page.width, (viewport.h - 148) / page.height));
    setView({ x: viewport.w/2 - (page.x+page.width/2)*zoom, y: viewport.h/2 - (page.y+page.height/2)*zoom, zoom });
  }, [manualViewport, viewport.w, viewport.h, page.id, page.width, page.height, page.x, page.y]);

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
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_version_id: String(versionNo), document: store.doc, client_seq: Date.now() }),
      })
        .then(async (r) => {
          if (r.ok) {
            toast('已自动保存草稿', 'ok');
          } else if (r.status === 409) {
            const payload = (await r.json().catch(() => null)) as { error?: { message?: string } } | null;
            toast(payload?.error?.message ?? '其他设备已保存了更新版本，请刷新后再继续编辑', 'error');
          }
        })
        .catch(() => {})
        .finally(() => {
          autosaveBusy.current = false;
        });
    }, seconds * 1000);
    return () => window.clearInterval(timer);
  }, [appPrefs.autosaveSeconds, design.id, versionNo, store, toast]);

  const fitPage = useCallback(() => setManualViewport(false), []);
  const manualView = useCallback((next: View | ((previous: View) => View)) => { setManualViewport(true); setView(next); }, []);

  const handleSave = useCallback(async () => {
    setSaving(true);
    const docToSave = store.doc;
    try {
      const updated = await saveDesign(design.id, {
        document: docToSave,
        name,
        saveVersion: true,
        message: '编辑器保存',
        baseVersionNo: versionNo,
      });
      setVersionNo(updated.versionNo);
      store.markSaved(docToSave);
      localStorage.removeItem(DRAFT_PREFIX + design.id);
      setRecoverable(null);
      toast(`已保存 · 版本 v${updated.versionNo}`, 'ok');
    } catch (e) {
      toast(e instanceof Error ? e.message : '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  }, [design.id, name, versionNo, store, toast]);

  /* ---------------- 创建 ---------------- */

  const createAt = (kind: ShapeTool, world: { x: number; y: number }, rect?: Rect, extra?: { lineDir?: 'tlbr' | 'trbl' }) => {
    const base = createNode(kind as LeafType, { unit: doc.canvas.unit });
    if (kind === 'polygon') {
      (base as unknown as { innerRatio: number }).innerRatio = 1;
    }
    const isLine = kind === 'line';
    const node: SceneNode = rect
      ? ({
          ...base,
          x: rect.x,
          y: rect.y,
          width: isLine ? Math.max(0, rect.width) : Math.max(1, rect.width),
          height: isLine ? Math.max(0, rect.height) : Math.max(1, rect.height),
          ...(isLine && extra?.lineDir ? { dir: extra.lineDir } : {}),
        } as SceneNode)
      : {
          ...base,
          x: Math.round((world.x - base.width / 2) * 100) / 100,
          y: Math.round((world.y - base.height / 2) * 100) / 100,
        };
    store.commit((d) => withPageNodes(d, [...d.pages[pageIndex].nodes, node], pageIndex), `新建${base.name ?? kind}`);
    setSelectedIds([node.id]);
    if (kind === 'text') {
      setAutoEditTextId(node.id);
      setTool('select');
    } else if (!prefs.continuousDraw) {
      setTool('select');
    }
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

  const insertAsset = (asset: Asset, aspect?: number) => {
    const base = createNode('image', { unit: doc.canvas.unit }) as ImageNode;
    if (aspect && Number.isFinite(aspect) && aspect > 0) {
      base.width = Math.min(base.width, page.width, base.height * aspect, page.height * aspect);
      base.height = base.width / aspect;
    }
    const node: ImageNode = {
      ...base,
      name: asset.name,
      x: page.x + page.width / 2 - base.width / 2,
      y: page.y + page.height / 2 - base.height / 2,
      assetId: asset.id,
      src: asset.url,
      fit: 'cover',
    };
    store.commit((d) => withPageNodes(registerImageAsset(d, asset), [...d.pages[pageIndex].nodes, node], pageIndex));
    setSelectedIds([node.id]);
    toast('已插入素材', 'ok');
  };

  /* ---------------- 剪贴板与样式 ---------------- */

  const copySelection = useCallback(() => {
    clipboard.current = selectedIds.map((id) => findNode(nodes, id)).filter((n): n is SceneNode => Boolean(n));
    if (clipboard.current.length) {
      void copyText(INTERNAL_CLIP_SENTINEL);
      toast(`已复制 ${clipboard.current.length} 个对象`);
    }
  }, [selectedIds, nodes, toast]);

  const pasteClipboard = useCallback(
    (inPlace = false) => {
      if (clipboard.current.length === 0) return;
      const offset = inPlace ? 0 : prefs.grid || 10;
      const copies = clipboard.current.map((n) => {
        const c = cloneNodeWithNewIds(n, () => `n_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
        return { ...c, x: c.x + offset, y: c.y + offset } as SceneNode;
      });
      const d0 = store.doc;
      store.commit(() => withPageNodes(d0, [...d0.pages[pageIndex].nodes, ...copies], pageIndex), inPlace ? '原位粘贴' : '粘贴');
      setSelectedIds(copies.map((c) => c.id));
    },
    [store, prefs.grid, pageIndex],
  );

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
    void copyText(INTERNAL_CLIP_SENTINEL);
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
    if (!(await dialog.confirm({ title: '恢复历史版本', message: '恢复到这个版本？当前内容会先存成新版本，不会丢。', confirmText: '确认恢复' }))) return;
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
      const [res, netInfo] = await Promise.all([
        fetch('/api/share-links', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ designId: design.id, permissions: ['view', 'comment'], expiresInHours: 168 }),
        }),
        getSystemNetwork().catch(() => null),
      ]);
      const payload = (await res.json()) as { data?: { url: string }; error?: { message: string } };
      if (!res.ok || !payload.data) throw new Error(payload.error?.message ?? '生成失败');
      const origin = netInfo?.shareBaseUrl || window.location.origin;
      const full = `${origin}${payload.data.url}`;
      setShareUrl(full);
      const copied = await copyText(full);
      toast(copied ? '分享链接已复制' : '分享链接已生成', 'ok');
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
      if (document.querySelector('[role="dialog"]')) return;
      const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const hit = (action: string) => {
        const binding = shortcuts[action];
        return Boolean(binding) && matchesShortcut(e, binding);
      };

      if (!typing && !e.isComposing && hit('find') && !document.querySelector('[role="dialog"]')) {
        e.preventDefault(); setSearchOpen(true); return;
      }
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
      if (mod && e.shiftKey && key === 'i') {
        e.preventDefault();
        setImportOpen(true);
        return;
      }
      if (mod && key === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (mod && key === 'j') {
        e.preventDefault();
        setAiOpen((v) => !v);
        return;
      }
      if (typing) return;
      if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      // CAD 功能开关与命令栏聚焦
      if (e.key === 'F3' && !mod && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        const next = !prefs.osnap;
        setPrefs({ ...prefs, osnap: next });
        toast(next ? '对象捕捉 (F3) 已开启' : '对象捕捉 (F3) 已关闭');
        return;
      }
      if (e.key === 'F8' && !mod && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        const next = !prefs.ortho;
        setPrefs({ ...prefs, ortho: next });
        toast(next ? '正交模式 (F8) 已开启' : '正交模式 (F8) 已关闭');
        return;
      }
      if (e.key === 'F10' && !mod && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        const next = !prefs.polar;
        setPrefs({ ...prefs, polar: next });
        toast(next ? `极轴追踪 (F10 · ${prefs.polarStep ?? 15}°) 已开启` : '极轴追踪 (F10) 已关闭');
        return;
      }
      if (e.key === '/' && !mod && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        cadCmdInputRef.current?.focus();
        cadCmdInputRef.current?.select();
        return;
      }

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
      if (hit('clipMask')) {
        e.preventDefault();
        if (selectedIds.length >= 2) setSelectedIds(clipMaskCommand(store, selectedIds, pageIndex));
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
      if (hit('pasteInPlace')) {
        e.preventDefault();
        pasteClipboard(true);
        return;
      }
      if (hit('paste')) {
        // 默认 Ctrl+V 交给原生 paste 事件统一分流（支持外部截图/SVG/文本 + 内部节点）；
        // 若合成事件未触发 paste（如自动化测试），40ms 后自动兜底粘贴内部剪贴板。
        const binding = (shortcuts.paste ?? 'Ctrl+V').toLowerCase();
        if (binding === 'ctrl+v' || binding === 'cmd+v') {
          const triggerAt = performance.now();
          window.setTimeout(() => {
            if (lastNativePasteAtRef.current < triggerAt - 10 && clipboard.current.length > 0) {
              pasteClipboard(false);
            }
          }, 40);
          return;
        }
        e.preventDefault();
        pasteClipboard(false);
        return;
      }
      if (hit('duplicate')) {
        e.preventDefault();
        duplicateSelection();
        return;
      }
      if (hit('delete') || (!mod && !e.altKey && !e.shiftKey && key === 'backspace')) {
        e.preventDefault();
        deleteSelection();
        return;
      }
      if (hit('flipH') && selectedIds.length > 0) {
        e.preventDefault();
        flipCommand(store, selectedIds, 'h', pageIndex);
        return;
      }
      if (hit('flipV') && selectedIds.length > 0) {
        e.preventDefault();
        flipCommand(store, selectedIds, 'v', pageIndex);
        return;
      }
      if (hit('toggleRulers')) {
        e.preventDefault();
        setPrefs({ ...prefs, showRulers: !prefs.showRulers });
        return;
      }
      if (hit('lockGuides')) {
        e.preventDefault();
        setPrefs({ ...prefs, lockGuides: !prefs.lockGuides });
        return;
      }
      if (hit('toggleGuides')) {
        e.preventDefault();
        setPrefs({ ...prefs, showGuides: !prefs.showGuides });
        return;
      }
      if (hit('toggleGrid')) {
        e.preventDefault();
        setPrefs({ ...prefs, showGrid: !prefs.showGrid });
        return;
      }
      if (hit('toggleOutline')) {
        e.preventDefault();
        setPrefs({ ...prefs, outlineMode: !prefs.outlineMode });
        return;
      }
      if (hit('fit')) {
        e.preventDefault();
        fitPage();
        return;
      }
      if (hit('zoom100')) {
        e.preventDefault();
        setManualViewport(true);
        setView({ x: (viewport.w - page.width) / 2 - page.x, y: (viewport.h - page.height) / 2 - page.y, zoom: 1 });
        return;
      }
      if (mod && !e.altKey && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        setManualViewport(true);
        setView((v) => {
          const cx = viewport.w / 2;
          const cy = viewport.h / 2;
          const z = Math.min(64, v.zoom * 1.25);
          return { x: cx - ((cx - v.x) / v.zoom) * z, y: cy - ((cy - v.y) / v.zoom) * z, zoom: z };
        });
        return;
      }
      if (mod && !e.altKey && e.key === '-') {
        e.preventDefault();
        setManualViewport(true);
        setView((v) => {
          const cx = viewport.w / 2;
          const cy = viewport.h / 2;
          const z = Math.max(0.02, v.zoom / 1.25);
          return { x: cx - ((cx - v.x) / v.zoom) * z, y: cy - ((cy - v.y) / v.zoom) * z, zoom: z };
        });
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && key === '2') {
        e.preventDefault();
        const picked = selectedIds.map((id) => findNode(nodes, id)).filter((n): n is SceneNode => Boolean(n));
        const b = unionBounds(picked);
        if (b && viewport.w > 0 && viewport.h > 0) {
          const pad = 120;
          const z = Math.max(0.02, Math.min(16, (viewport.w - pad) / Math.max(1, b.width), (viewport.h - pad) / Math.max(1, b.height)));
          setManualViewport(true);
          setView({ x: (viewport.w - b.width * z) / 2 - b.x * z, y: (viewport.h - b.height * z) / 2 - b.y * z, zoom: z });
        }
        return;
      }

      // 上下文分流：专业/轻设计模式下按 M 启动 CAD 精确移动；自由绘图模式下按 M 保持像素画笔
      if (!mod && !e.altKey && !e.shiftKey && key === 'm' && prefs.workspaceMode !== 'draw') {
        e.preventDefault();
        triggerCadCommand('move');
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
      // 绘图与形状生成器快捷单键
      if (!mod && !e.altKey && !e.shiftKey) {
        if (key === 'n') {
          e.preventDefault();
          setTool('pencil');
          return;
        }
        if (key === 'b') {
          e.preventDefault();
          setTool('brush');
          return;
        }
        if (key === 'm') {
          e.preventDefault();
          setTool('pixelBrush');
          return;
        }
        if (key === 'e') {
          e.preventDefault();
          setTool('pixelEraser');
          return;
        }
        if (key === 's') {
          e.preventDefault();
          setTool('shapebuilder');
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
        const dir = e.shiftKey ? (key === ']' ? 'front' : 'back') : key === ']' ? 'up' : 'down';
        orderCommand(store, selectedIds, dir, pageIndex);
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
  }, [copySelection, cutSelection, deleteSelection, duplicateSelection, fitPage, handleSave, nodes, page, pageIndex, pasteClipboard, prefs, selectedIds, setPrefs, store, toast, triggerCadCommand, viewport]);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!store.dirty) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [store.dirty]);

  /* ---------------- 统一文件导入、源文件导出、原位换图与剪贴板粘贴 ---------------- */

  const handleExportDesignFile = useCallback(() => {
    const { filename, content } = serializeDesignFile(store.doc, name);
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    downloadArtifact({ filename, mime: 'application/json', blob, bytes: blob.size });
    toast(`已导出工程源文件 ${filename}`, 'ok');
  }, [name, store.doc, toast]);

  const handleReplaceImageFile = useCallback((nodeId: string) => {
    replaceImageNodeIdRef.current = nodeId;
    replaceImageInputRef.current?.click();
  }, []);

  const handleReplaceImagePicked = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      const targetId = replaceImageNodeIdRef.current;
      replaceImageNodeIdRef.current = null;
      if (!file || !targetId) return;
      try {
        const signature = await computeAssetSignature(file);
        const uploaded = await uploadAsset(file, {
          name: file.name.replace(/\.[^.]+$/, '') || '图片',
          category: '图片',
          license: '自有',
          signature,
        });
        loadAssets();
        store.commit((d) => {
          const reg = registerImageAsset(d, uploaded);
          const nextNodes = patchTree(reg.pages[pageIndex].nodes, new Set([targetId]), (n) =>
            n.type === 'image' ? { ...n, assetId: uploaded.id, src: uploaded.url, name: uploaded.name } : n,
          );
          return withPageNodes(reg, nextNodes, pageIndex);
        }, '替换图片');
        toast(`已替换为「${uploaded.name}」`, 'ok');
      } catch (err) {
        toast(err instanceof Error ? err.message : '图片替换失败', 'error');
      }
    },
    [loadAssets, pageIndex, store, toast],
  );

  const handleImportLocalFiles = useCallback(
    async (files: File[], dropWorld?: { x: number; y: number }) => {
      if (!files.length) return;
      const cadFiles: File[] = [];
      const designFiles: File[] = [];
      const svgFiles: File[] = [];
      const imageFiles: File[] = [];
      const unsupported: string[] = [];

      for (const f of files) {
        const lower = f.name.toLowerCase();
        if (lower.endsWith('.dxf') || lower.endsWith('.dwg')) cadFiles.push(f);
        else if (lower.endsWith('.json') || lower.endsWith('.artverse.json')) designFiles.push(f);
        else if (lower.endsWith('.svg') || f.type === 'image/svg+xml') svgFiles.push(f);
        else if (f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(lower)) imageFiles.push(f);
        else unsupported.push(f.name);
      }

      if (cadFiles.length > 0) {
        setCadInitialFile(cadFiles[0]);
        setCadImportOpen(true);
      }

      if (designFiles.length > 0) {
        const f = designFiles[0];
        try {
          const raw = await f.text();
          const parsed = parseDesignFile(raw);
          if (!parsed.ok) {
            toast(parsed.error, 'error');
          } else {
            setPendingDesignImport({ fileName: f.name, name: parsed.name, document: parsed.document });
          }
        } catch (err) {
          toast(err instanceof Error ? err.message : '读取设计源文件失败', 'error');
        }
      }

      // 导入 SVG 为可编辑矢量节点；若解析无矢量图元则降级为图片素材
      for (const f of svgFiles) {
        try {
          const text = await f.text();
          const imported = importSvgToNodes(text, { x: page.x, y: page.y, width: page.width, height: page.height });
          if (imported.nodes.length > 0) {
            let positioned = imported.nodes;
            if (dropWorld) {
              const b = unionBounds(positioned);
              if (b) {
                const dx = Math.round((dropWorld.x - (b.x + b.width / 2)) * 100) / 100;
                const dy = Math.round((dropWorld.y - (b.y + b.height / 2)) * 100) / 100;
                positioned = positioned.map((n) => translateNode(n, dx, dy));
              }
            }
            store.commit((d) => withPageNodes(d, [...d.pages[pageIndex].nodes, ...positioned], pageIndex), `导入 SVG (${f.name})`);
            setSelectedIds(positioned.map((n) => n.id));
            toast(`已导入 ${positioned.length} 个可编辑矢量图层`, 'ok');
          } else {
            imageFiles.push(f);
          }
        } catch {
          imageFiles.push(f);
        }
      }

      // 批量上传并按原比例插入本地图片
      if (imageFiles.length > 0) {
        try {
          if (imageFiles.length > 1) toast(`正在导入 ${imageFiles.length} 张图片…`, 'info');
          const uploadedEntries: { asset: Asset; aspect?: number }[] = [];
          for (const f of imageFiles) {
            const [aspect, signature] = await Promise.all([readImageAspect(f), computeAssetSignature(f)]);
            const asset = await uploadAsset(f, {
              name: f.name.replace(/\.[^.]+$/, '') || '导入图片',
              category: '图片',
              license: '自有',
              signature,
            });
            uploadedEntries.push({ asset, aspect });
          }
          loadAssets();
          const stepOffset = doc.canvas.unit === 'px' ? 28 : 10;
          const createdNodes: ImageNode[] = uploadedEntries.map(({ asset, aspect }, idx) => {
            const base = createNode('image', { unit: doc.canvas.unit }) as ImageNode;
            const maxW = page.width * 0.65;
            const maxH = page.height * 0.65;
            let w = Math.min(base.width, maxW);
            let h = Math.min(base.height, maxH);
            if (aspect && Number.isFinite(aspect) && aspect > 0) {
              w = Math.min(maxW, maxH * aspect, Math.max(base.width, maxW * 0.6));
              h = w / aspect;
              if (h > maxH) {
                h = maxH;
                w = h * aspect;
              }
            }
            const centerX = (dropWorld ? dropWorld.x : page.x + page.width / 2) + idx * stepOffset;
            const centerY = (dropWorld ? dropWorld.y : page.y + page.height / 2) + idx * stepOffset;
            return {
              ...base,
              name: asset.name,
              x: Math.round((centerX - w / 2) * 100) / 100,
              y: Math.round((centerY - h / 2) * 100) / 100,
              width: Math.round(w * 100) / 100,
              height: Math.round(h * 100) / 100,
              assetId: asset.id,
              src: asset.url,
              fit: 'cover',
            };
          });
          store.commit((d) => {
            let nextDoc = d;
            for (const entry of uploadedEntries) nextDoc = registerImageAsset(nextDoc, entry.asset);
            return withPageNodes(nextDoc, [...nextDoc.pages[pageIndex].nodes, ...createdNodes], pageIndex);
          }, createdNodes.length > 1 ? `批量导入 ${createdNodes.length} 张图片` : `导入图片 (${createdNodes[0]?.name ?? ''})`);
          setSelectedIds(createdNodes.map((n) => n.id));
          toast(createdNodes.length > 1 ? `已导入 ${createdNodes.length} 张图片到画布` : `已导入图片「${createdNodes[0]?.name ?? ''}」`, 'ok');
        } catch (err) {
          toast(err instanceof Error ? err.message : '导入图片失败', 'error');
        }
      }

      if (unsupported.length > 0) {
        toast(`暂不支持的文件格式：${unsupported.join('、')}`, 'error');
      }
    },
    [doc.canvas.unit, loadAssets, page.height, page.width, page.x, page.y, pageIndex, store, toast],
  );

  /* ---------------- 系统剪贴板智能粘贴（截图 / SVG / 外部文本 / 内部节点） ---------------- */

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;

      lastNativePasteAtRef.current = performance.now();
      const cd = e.clipboardData;
      if (!cd) {
        if (clipboard.current.length > 0) {
          e.preventDefault();
          pasteClipboard(false);
        }
        return;
      }

      // 1. 优先识别剪贴板图片（系统/微信截图、复制的图片文件）
      const imageFiles: File[] = [];
      for (const item of Array.from(cd.items ?? [])) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
            const named = file.name && file.name !== 'image.png' ? file : new File([file], `剪贴板图片-${Date.now().toString(36)}.${ext}`, { type: file.type });
            imageFiles.push(named);
          }
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        void handleImportLocalFiles(imageFiles);
        return;
      }

      const rawText = cd.getData('text/plain') ?? '';
      const trimmed = rawText.trim();

      // 2. 命中内部复制标记 → 精准粘贴内部画布节点
      if (trimmed === INTERNAL_CLIP_SENTINEL || (!trimmed && clipboard.current.length > 0)) {
        e.preventDefault();
        pasteClipboard(false);
        return;
      }

      // 3. 外部 SVG 矢量代码 → 解析为可编辑矢量节点
      if (/^<svg[\s>]/i.test(trimmed) && /<\/svg>/i.test(trimmed)) {
        e.preventDefault();
        const imported = importSvgToNodes(trimmed, { x: page.x, y: page.y, width: page.width, height: page.height });
        if (imported.nodes.length > 0) {
          store.commit((d) => withPageNodes(d, [...d.pages[pageIndex].nodes, ...imported.nodes], pageIndex), '粘贴 SVG 矢量');
          setSelectedIds(imported.nodes.map((n) => n.id));
          toast(`已粘贴 ${imported.nodes.length} 个可编辑矢量图层`, 'ok');
          return;
        }
      }

      // 4. 外部纯文本 → 自动新建按内容定高的文本框
      if (trimmed.length > 0) {
        e.preventDefault();
        const base = createNode('text', { unit: doc.canvas.unit }) as TextNode;
        const maxWidth = Math.min(page.width * 0.72, Math.max(base.width, doc.canvas.unit === 'px' ? 420 : 120));
        const draft: TextNode = {
          ...base,
          name: trimmed.replace(/\s+/g, ' ').slice(0, 14) || '粘贴文本',
          text: rawText.replace(/\r\n/g, '\n'),
          width: Math.round(maxWidth * 100) / 100,
          wrap: true,
        };
        const metrics = measureTextBlock(draft);
        const h = Math.max(draft.height, Math.round((metrics.height + draft.fontSize * 0.4) * 100) / 100);
        const placed: TextNode = {
          ...draft,
          height: h,
          x: Math.round((page.x + page.width / 2 - draft.width / 2) * 100) / 100,
          y: Math.round((page.y + page.height / 2 - h / 2) * 100) / 100,
        };
        store.commit((d) => withPageNodes(d, [...d.pages[pageIndex].nodes, placed], pageIndex), '粘贴外部文本');
        setSelectedIds([placed.id]);
        toast('已粘贴为文本框', 'ok');
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [doc.canvas.unit, handleImportLocalFiles, page.height, page.width, page.x, page.y, pageIndex, pasteClipboard, store, toast]);

  /* ---------------- 视图动作 ---------------- */

  const stageActions: StageActions = {
    createNode: createAt,
    createPath: (d, b, closed = false) => {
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
        closed,
      };
      store.commit((dd) => withPageNodes(dd, [...dd.pages[pageIndex].nodes, node], pageIndex), '绘制路径');
      setSelectedIds([node.id]);
    },
    commitText: (id, text) => patchNodeCommand(store, id, { text } as Partial<SceneNode>, pageIndex),
    updatePath: (id, d, b) => patchNodeCommand(store, id, { d, width: b.width, height: b.height } as Partial<SceneNode>, pageIndex),
    addGuide: (axis, pos) =>
      store.commit(
        (d) => ({ ...d, guides: [...(d.guides ?? []), { id: `gd_${Date.now().toString(36)}`, axis, position: pos, pageId: page?.id }] }),
        '添加参考线',
      ),
    moveGuideLive: (id, pos) =>
      store.live((d) => ({ ...d, guides: (d.guides ?? []).map((g) => (g.id === id ? { ...g, position: pos } : g)) })),
    removeGuide: (id) => store.commit((d) => ({ ...d, guides: (d.guides ?? []).filter((g) => g.id !== id) }), '删除参考线'),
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
      store.commit((dd) => withPageNodes(registerImageAsset(dd, asset), [...dd.pages[pageIndex].nodes, node], pageIndex));
      setSelectedIds([node.id]);
      void touchAsset(asset.id).catch(() => {});
      toast('已插入素材', 'ok');
    },
    importFilesAt: (files, world) => {
      void handleImportLocalFiles(files, world);
    },
    openImageReplace: handleReplaceImageFile,
  };

  const statusClass = store.dirty ? 'dirty' : 'saved';
  const selectionLabel = selectedIds.length === 0 ? '' : selectedIds.length === 1 ? `选中「${findNode(nodes, selectedIds[0])?.name || findNode(nodes, selectedIds[0])?.type || ''}」` : `选中 ${selectedIds.length} 个对象`;

  function locate(target: SearchTarget) {
    setPageIndex(target.pageIndex);
    setSelectedIds(target.selection);
    const b = 'nodes' in target.object ? target.object : nodeBounds(target.object);
    const z = Math.max(0.02, Math.min(4,(viewport.w-96)/Math.max(1,b.width),(viewport.h-96)/Math.max(1,b.height)));
    setManualViewport(true);
    setView({x:(viewport.w-b.width*z)/2-b.x*z,y:(viewport.h-b.height*z)/2-b.y*z,zoom:z});
    setSearchOpen(false);
  }

  function addDimension(kind: 'h' | 'v' | 'both' | 'callout' = 'h') {
    const pickedNodes = selectedIds.map((id) => findNode(nodes, id)).filter((n): n is SceneNode => Boolean(n));
    const target = pickedNodes.length === 1 ? pickedNodes[0] : null;
    const assocIds = pickedNodes.length > 0 ? pickedNodes.map((n) => n.id) : undefined;
    const bounds =
      (pickedNodes.length > 0 ? unionBounds(pickedNodes) : null) ?? {
        x: page.x,
        y: page.y,
        width: page.width,
        height: page.height,
      };
    const created: SceneNode[] = [];
    if (kind === 'h' || kind === 'both') {
      created.push(
        buildHorizontalDimension({
          bounds,
          pageHeight: page.height,
          unit: doc.canvas.unit,
          scaleRatio: doc.canvas.scaleRatio ?? 1,
          targetIds: assocIds,
        }),
      );
    }
    if (kind === 'v' || kind === 'both') {
      created.push(
        buildVerticalDimension({
          bounds,
          pageHeight: page.height,
          unit: doc.canvas.unit,
          scaleRatio: doc.canvas.scaleRatio ?? 1,
          targetIds: assocIds,
        }),
      );
    }
    if (kind === 'callout') {
      const anchor = { x: bounds.x + bounds.width, y: bounds.y + bounds.height * 0.5 };
      created.push(
        buildCalloutAnnotation({
          anchor,
          pageHeight: page.height,
          unit: doc.canvas.unit,
          text: target?.name ? `${target.name} 工艺说明` : '1.5公分PVC字',
        }),
      );
    }
    if (created.length === 0) return;
    store.commit((d) => withPageNodes(d, [...d.pages[pageIndex].nodes, ...created], pageIndex), kind === 'callout' ? '添加工艺引出线' : '添加工程尺寸标注');
    setSelectedIds(created.map((c) => c.id));
    setDimMenuOpen(false);
  }
  const saveViews = (next: { name: string; view: View }[]) => {
    setViews(next);
    try {
      localStorage.setItem(VIEWS_PREFIX + design.id, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  const selectedNodes = useMemo(
    () => selectedIds.map((id) => findNode(nodes, id)).filter((n): n is SceneNode => Boolean(n)),
    [nodes, selectedIds],
  );
  const selectedBounds = useMemo(() => unionBounds(selectedNodes), [selectedNodes]);
  const singleSelected = selectedNodes.length === 1 ? selectedNodes[0] : null;

  const switchWorkspaceMode = useCallback(
    (mode: WorkspaceMode) => {
      setPrefs({ ...prefs, workspaceMode: mode });
      if (mode === 'draw') {
        setLeftOpen(false);
        setRightOpen(false);
        if (tool === 'select') setTool('brush');
      } else if (mode === 'lite') {
        setLeftOpen(true);
        setRightOpen(false);
        setTool('select');
      } else {
        setLeftOpen(true);
        setRightOpen(true);
      }
    },
    [prefs, setPrefs, tool],
  );

  const handleFlattenBool = useCallback(() => {
    if (!singleSelected || singleSelected.type !== 'bool') return;
    const flat = flattenBooleanToPath(singleSelected.children, singleSelected.op, {
      name: `${singleSelected.name || '布尔'} 实体路径`,
      fill: singleSelected.fill,
      stroke: singleSelected.stroke,
    });
    if (!flat) {
      toast('布尔结果为空，无法展平', 'error');
      return;
    }
    store.commit((d) => {
      const list = d.pages[pageIndex].nodes.map((n) => (n.id === singleSelected.id ? flat : n));
      return withPageNodes(d, list, pageIndex);
    }, '展平布尔为实体矢量路径');
    setSelectedIds([flat.id]);
    toast('已展平为可编辑矢量路径', 'ok');
  }, [pageIndex, singleSelected, store, toast]);

  const handleOutlineStroke = useCallback(() => {
    if (!singleSelected) return;
    const outlined = outlineStrokeToPath(singleSelected);
    if (!outlined) {
      toast('请先为选中图形设置大于 0 的描边', 'info');
      return;
    }
    store.commit((d) => withPageNodes(d, [...d.pages[pageIndex].nodes, outlined], pageIndex), '轮廓化描边');
    setSelectedIds([outlined.id]);
    toast('已生成描边轮廓闭合路径', 'ok');
  }, [pageIndex, singleSelected, store, toast]);

  const handleSimplifyPath = useCallback(() => {
    if (!singleSelected || singleSelected.type !== 'path') return;
    const nextD = simplifyPathD(singleSelected.d, 2.5);
    patchNodeCommand(store, singleSelected.id, { d: nextD } as Partial<SceneNode>, pageIndex);
    toast('已简化并平滑路径曲线', 'ok');
  }, [pageIndex, singleSelected, store, toast]);

  const handleInsertTable = useCallback(() => {
    const tbl = createNode('table', {
      x: Math.round(page.x + page.width * 0.15),
      y: Math.round(page.y + page.height * 0.2),
      unit: doc.canvas.unit,
    });
    store.commit((d) => withPageNodes(d, [...d.pages[pageIndex].nodes, tbl], pageIndex), '插入数据表格');
    setSelectedIds([tbl.id]);
  }, [doc.canvas.unit, page.height, page.width, page.x, page.y, pageIndex, store]);

  const handleNewRasterLayer = useCallback(() => {
    const ras: RasterNode = {
      id: newId('ras'),
      type: 'raster',
      name: uniqueName(nodes, '像素绘图层'),
      x: page.x,
      y: page.y,
      width: page.width,
      height: page.height,
      rasterId: newId('tile'),
      src: '',
      pixelWidth: Math.min(1600, Math.max(320, Math.round(page.width))),
      pixelHeight: Math.min(1600, Math.max(320, Math.round(page.height))),
    };
    store.commit((d) => withPageNodes(d, [...d.pages[pageIndex].nodes, ras], pageIndex), '新建像素绘图层');
    setSelectedIds([ras.id]);
    setTool('pixelBrush');
    toast('已新建透明像素绘图层，可直接涂绘', 'ok');
  }, [nodes, page.height, page.width, page.x, page.y, pageIndex, store, toast]);

  const handleSvgFilePicked = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      const text = await file.text();
      const imported = importSvgToNodes(text, { x: page.x, y: page.y, width: page.width, height: page.height });
      if (imported.nodes.length === 0) {
        toast('未在该 SVG 中解析到可编辑图形', 'error');
        return;
      }
      store.commit((d) => withPageNodes(d, [...d.pages[pageIndex].nodes, ...imported.nodes], pageIndex), `导入 SVG (${file.name})`);
      setSelectedIds(imported.nodes.map((n) => n.id));
      toast(`已导入 ${imported.nodes.length} 个可编辑矢量图层`, 'ok');
    },
    [page.height, page.width, page.x, page.y, pageIndex, store, toast],
  );

  const handleTraceImage = useCallback(async () => {
    if (!singleSelected || singleSelected.type !== 'image' || !singleSelected.src) return;
    try {
      toast('正在自动描摹位图为可编辑矢量路径…', 'info');
      const traced = await traceImageUrlToPaths(singleSelected.src, nodeBounds(singleSelected), { colorCount: 4 });
      if (traced.length === 0) {
        toast('未检测到明显前景轮廓', 'error');
        return;
      }
      store.commit((d) => withPageNodes(d, [...d.pages[pageIndex].nodes, ...traced], pageIndex), '位图描摹转矢量');
      setSelectedIds(traced.map((n) => n.id));
      toast(`位图描摹完成，生成 ${traced.length} 层矢量路径`, 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : '位图描摹失败', 'error');
    }
  }, [pageIndex, singleSelected, store, toast]);

  const handleRemoveBg = useCallback(async () => {
    if (!singleSelected || singleSelected.type !== 'image' || !singleSelected.src) return;
    try {
      toast('正在智能抠图去除背景…', 'info');
      const { dataUrl, removedPixels } = await removeImageUrlBackground(singleSelected.src);
      if (removedPixels === 0) {
        toast('未检测到可去除的边缘背景色', 'info');
        return;
      }
      const res = await fetch(dataUrl);
      const blob = await res.blob();
      const file = new File([blob], `${singleSelected.name || 'cutout'}-抠图.png`, { type: 'image/png' });
      const uploaded = await uploadAsset(file, { name: `${singleSelected.name || '图片'}-抠图`, category: '图片' });
      loadAssets();
      store.commit((d) => {
        const reg = registerImageAsset(d, uploaded);
        const nextNodes = reg.pages[pageIndex].nodes.map((n) =>
          n.id === singleSelected.id && n.type === 'image' ? { ...n, assetId: uploaded.id, src: uploaded.url } : n,
        );
        return withPageNodes(reg, nextNodes, pageIndex);
      }, '一键智能抠图');
      toast('已完成智能抠图并替换透明图层', 'ok');
    } catch (err) {
      toast(err instanceof Error ? err.message : '抠图失败', 'error');
    }
  }, [loadAssets, pageIndex, singleSelected, store, toast]);

  const paletteCommands = useMemo<PaletteCommand[]>(
    () => [
      { id: 'cad-move', category: 'CAD 精密', label: 'CAD 精确移动（指定基点 / 锁方向 / 输距离或坐标）', shortcut: 'M', keywords: 'cad move 精确 移动 定距', run: () => triggerCadCommand('move') },
      { id: 'cad-copy', category: 'CAD 精密', label: 'CAD 精确复制（支持连续多点定距落位）', shortcut: 'CO', keywords: 'cad copy 复制 连续', run: () => triggerCadCommand('copy') },
      { id: 'cad-rotate', category: 'CAD 精密', label: 'CAD 基点旋转（指定任意旋转基点 + 角度数值）', shortcut: 'RO', keywords: 'cad rotate 旋转 基点', run: () => triggerCadCommand('rotate') },
      { id: 'cad-scale', category: 'CAD 精密', label: 'CAD 基点缩放（指定任意基点 + 精确倍率）', shortcut: 'SC', keywords: 'cad scale 缩放 基点', run: () => triggerCadCommand('scale') },
      { id: 'cad-mirror', category: 'CAD 精密', label: 'CAD 任意轴镜像（两点指定对称轴线 + 保留/删除原件）', shortcut: 'MI', keywords: 'cad mirror 镜像 对称', run: () => triggerCadCommand('mirror') },
      { id: 'cad-offset', category: 'CAD 精密', label: 'CAD 交互式偏移（移内外侧实时预览 + 连续等距偏移）', shortcut: 'O', keywords: 'cad offset 偏移 外扩 内缩 刀版', run: () => triggerCadCommand('offset') },
      { id: 'cad-circle', category: 'CAD 精密', label: 'CAD 精准画圆（圆心 + 半径 / 按 D 切换直径）', shortcut: 'C', keywords: 'cad circle 画圆 半径 直径', run: () => triggerCadCommand('circle') },
      { id: 'cad-polyline', category: 'CAD 精密', label: 'CAD 连续多段线（定距定角 + A 圆弧 / L 直线 / C 闭合）', shortcut: 'PL', keywords: 'cad polyline pline 多段线 折线 圆弧', run: () => triggerCadCommand('polyline') },
      { id: 'cad-fillet', category: 'CAD 精密', label: 'CAD 精确倒圆角（输入半径实时预览）', shortcut: 'F', keywords: 'cad fillet 倒圆角 圆角 半径', run: () => triggerCadCommand('fillet') },
      { id: 'cad-chamfer', category: 'CAD 精密', label: 'CAD 精确倒斜角（输入退距实时预览）', shortcut: 'CHA', keywords: 'cad chamfer 倒斜角 切角', run: () => triggerCadCommand('chamfer') },
      { id: 'cad-trim', category: 'CAD 精密', label: 'CAD 快捷修剪（悬停相交线段预览并点击连续剪除）', shortcut: 'TR', keywords: 'cad trim 修剪 裁剪 剪断', run: () => triggerCadCommand('trim') },
      { id: 'cad-extend', category: 'CAD 精密', label: 'CAD 快捷延伸（悬停端点向最近边界连续延伸）', shortcut: 'EX', keywords: 'cad extend 延伸 延长', run: () => triggerCadCommand('extend') },
      { id: 'cad-area', category: 'CAD 精密', label: 'CAD 面积 / 切割周长算料测量（支持对象与多点圈选）', shortcut: 'AA', keywords: 'cad area perimeter 面积 周长 切割 算料', run: () => triggerCadCommand('area') },
      { id: 'cad-dim-assoc', category: 'CAD 精密', label: 'CAD 动态关联尺寸标注（随对象移动/缩放自动重算）', shortcut: 'DIM', keywords: 'cad dim dimension 关联 标注 尺寸', run: () => addDimension('both') },
      { id: 'cad-dist', category: 'CAD 精密', label: 'CAD 两点精确测距（距离 / ΔX / ΔY / 角度）', shortcut: 'DI', keywords: 'cad dist measure 测距 测量', run: () => triggerCadCommand('measure') },
      { id: 'cad-ortho', category: 'CAD 精密', label: `${prefs.ortho ? '关闭' : '开启'} CAD 正交模式（0°/90° 锁向）`, shortcut: 'F8', keywords: 'cad ortho 正交', run: () => setPrefs({ ...prefs, ortho: !prefs.ortho }) },
      { id: 'cad-polar', category: 'CAD 精密', label: `${prefs.polar ? '关闭' : '开启'} CAD 极轴追踪（${prefs.polarStep ?? 15}° 吸附）`, shortcut: 'F10', keywords: 'cad polar 极轴', run: () => setPrefs({ ...prefs, polar: !prefs.polar }) },
      { id: 'cad-osnap', category: 'CAD 精密', label: `${prefs.osnap ? '关闭' : '开启'} CAD 对象特征点捕捉（端点/中点/圆心/交点）`, shortcut: 'F3', keywords: 'cad osnap 捕捉', run: () => setPrefs({ ...prefs, osnap: !prefs.osnap }) },
      { id: 'mode-lite', category: '工作区', label: '切换到「轻设计」模式（Canva 极简体验）', keywords: 'lite canva mode', run: () => switchWorkspaceMode('lite') },
      { id: 'mode-pro', category: '工作区', label: '切换到「专业设计」模式（全功能）', keywords: 'pro figma mode', run: () => switchWorkspaceMode('pro') },
      { id: 'mode-draw', category: '工作区', label: '切换到「自由绘图」模式（压感画笔与辅助尺）', keywords: 'draw procreate brush', run: () => switchWorkspaceMode('draw') },
      { id: 'tool-pencil', category: '绘图工具', label: '自由铅笔工具（平滑贝塞尔手绘）', shortcut: 'N', keywords: 'pencil draw', run: () => setTool('pencil') },
      { id: 'tool-brush', category: '绘图工具', label: '压感矢量画笔（变宽有机笔触）', shortcut: 'B', keywords: 'brush calligraphy', run: () => setTool('brush') },
      { id: 'tool-pixel', category: '绘图工具', label: '像素画笔工具（Affinity 双核涂绘）', shortcut: 'M', keywords: 'pixel raster paint', run: () => setTool('pixelBrush') },
      { id: 'tool-eraser', category: '绘图工具', label: '像素橡皮擦', shortcut: 'E', keywords: 'eraser raster', run: () => setTool('pixelEraser') },
      { id: 'tool-sb', category: '矢量工坊', label: '形状生成器工具（划过合并 / Alt 扣除）', shortcut: 'S', keywords: 'shape builder merge', run: () => setTool('shapebuilder') },
      { id: 'new-raster', category: '绘图工具', label: '新建透明像素绘图层', keywords: 'raster layer pixel', run: handleNewRasterLayer },
      { id: 'insert-table', category: '排版工具', label: '插入原生数据表格', keywords: 'table grid', run: handleInsertTable },
      { id: 'insert-qrcode', category: '排版工具', label: '插入矢量二维码（扫码链接/名片/海报）', keywords: 'qrcode qr 二维码', run: () => setQrOpen(true) },
      { id: 'dim-both', category: '工程标注', label: '添加水平 + 垂直尺寸标注', keywords: 'dimension size 标注 尺寸', run: () => addDimension('both') },
      { id: 'dim-callout', category: '工程标注', label: '添加工艺引出线标注', keywords: 'callout 工艺 引线', run: () => addDimension('callout') },
      { id: 'batch-text', category: '排版工具', label: '批量导入文案（每行生成一个文本框）', keywords: 'batch text 文案', run: () => { setRightOpen(true); setInspectorAction({ kind: 'batchText', seq: Date.now() }); } },
      { id: 'replace-text', category: '排版工具', label: '批量查找与替换文本', keywords: 'replace find text 替换', run: () => { setRightOpen(true); setInspectorAction({ kind: 'replaceText', seq: Date.now() }); } },
      { id: 'import-hub', category: '导入导出', label: '打开导入中心（图片 / SVG / CAD / 源文件）', shortcut: 'Ctrl+Shift+I', keywords: 'import hub image svg cad json 导入', run: () => setImportOpen(true) },
      { id: 'import-image', category: '导入导出', label: '导入本地图片（支持多选）', keywords: 'import image photo png jpg 图片', run: () => localImageInputRef.current?.click() },
      { id: 'import-svg', category: '导入导出', label: '导入外部 SVG 为可编辑矢量节点', keywords: 'svg import vector', run: () => svgFileInputRef.current?.click() },
      { id: 'import-cad', category: '导入导出', label: '导入 CAD 图纸（DXF / DWG）', keywords: 'cad dxf dwg import 图纸', run: () => { setCadInitialFile(null); setCadImportOpen(true); } },
      { id: 'import-design-file', category: '导入导出', label: '导入设计源文件（.artverse.json）', keywords: 'json artverse file import 源文件', run: () => designFileInputRef.current?.click() },
      { id: 'export-design-file', category: '导入导出', label: '导出设计源文件（.artverse.json 无损备份）', keywords: 'json artverse export backup 源文件', run: handleExportDesignFile },
      { id: 'export', category: '导入导出', label: '打开导出弹窗（PNG / JPG / SVG / 矢量 PDF / DXF）', shortcut: 'Ctrl+E', keywords: 'export pdf dxf', run: () => setExportOpen(true) },
      { id: 'open-production', category: '导入导出', label: '打开制作与交付（拼版 / BOM / 报价单）', keywords: 'production bom nesting 制作 交付', run: () => setProductionOpen(true) },
      { id: 'vec-offset', category: '矢量工坊', label: '路径偏移（外扩贴纸白边 / 内缩 / 刀版轮廓）', disabled: !singleSelected, keywords: 'offset expand cutcontour', run: () => setOffsetOpen(true) },
      { id: 'vec-flatten', category: '矢量工坊', label: '展平布尔为实体矢量路径', disabled: singleSelected?.type !== 'bool', keywords: 'flatten bool', run: handleFlattenBool },
      { id: 'vec-outline-stroke', category: '矢量工坊', label: '轮廓化描边（描边转为实体闭合路径）', disabled: !singleSelected, keywords: 'outline stroke', run: handleOutlineStroke },
      { id: 'vec-simplify', category: '矢量工坊', label: '简化并平滑路径锚点', disabled: singleSelected?.type !== 'path', keywords: 'simplify smooth', run: handleSimplifyPath },
      { id: 'op-array', category: '专业排版', label: '阵列复制（二维网格 / 线性递增 / 环形放射）', disabled: selectedIds.length === 0, keywords: 'array repeat grid radial', run: () => setArrayOpen(true) },
      { id: 'img-bg', category: '图像处理', label: '选中图片一键智能抠图（去除背景）', disabled: singleSelected?.type !== 'image', keywords: 'remove background cutout', run: () => void handleRemoveBg() },
      { id: 'img-trace', category: '图像处理', label: '位图自动描摹转为可编辑矢量路径', disabled: singleSelected?.type !== 'image', keywords: 'image trace vectorize', run: () => void handleTraceImage() },
      { id: 'ai-copilot', category: 'AI 副驾', label: '打开 AI 局部改稿 & 离线版式体检', shortcut: 'Ctrl+J', keywords: 'ai copilot lint', run: () => setAiOpen(true) },
      { id: 'magic-resize', category: 'AI 副驾', label: 'Magic Resize · 一键多尺寸智能延展', keywords: 'resize social banner', run: () => setMagicResizeOpen(true) },
      ...brands.map((b) => ({
        id: `brand-${b.id}`,
        category: '品牌换肤',
        label: `一键应用品牌规范「${b.name}」`,
        keywords: `brand theme ${b.name}`,
        run: () => {
          store.commit((d) => applyBrandKitToDocument(d, b), `应用品牌规范：${b.name}`);
          toast(`已套用品牌「${b.name}」色板与字体`, 'ok');
        },
      })),
      { id: 'view-fit', category: '视图', label: '适应画板', shortcut: 'Ctrl+0', keywords: 'fit zoom', run: fitPage },
      { id: 'view-outline', category: '视图', label: '切换轮廓线框视图', shortcut: 'Ctrl+Shift+O', keywords: 'outline wireframe', run: () => setPrefs({ ...prefs, outlineMode: !prefs.outlineMode }) },
      { id: 'view-search', category: '视图', label: '跨画板查找设计内容', shortcut: 'Ctrl+F', keywords: 'search find 查找', run: () => setSearchOpen(true) },
      { id: 'view-shortcuts', category: '视图', label: '打开快捷键速查表', shortcut: '?', keywords: 'shortcut keymap help 快捷键', run: () => setShortcutsOpen(true) },
    ],
    [
      brands,
      fitPage,
      handleExportDesignFile,
      handleFlattenBool,
      handleInsertTable,
      handleNewRasterLayer,
      handleOutlineStroke,
      handleRemoveBg,
      handleSimplifyPath,
      handleTraceImage,
      prefs,
      selectedIds.length,
      setPrefs,
      singleSelected,
      store,
      switchWorkspaceMode,
      toast,
    ],
  );

  const contextMenuItems = useMemo<ContextMenuItem[]>(() => {
    if (!contextMenu) return [];
    if (contextMenu.kind === 'guide' && contextMenu.targetId) {
      const g = (doc.guides ?? []).find((x) => x.id === contextMenu.targetId);
      if (!g) return [];
      return [
        {
          id: 'lock-one',
          label: g.locked ? '解锁此参考线' : '锁定此参考线',
          checked: Boolean(g.locked),
          onSelect: () => toggleGuideLockCommand(store, g.id),
        },
        {
          id: 'del-one',
          label: '删除此参考线',
          danger: true,
          onSelect: () => stageActions.removeGuide(g.id),
        },
        { id: 'sep-g1', label: '', sep: true },
        {
          id: 'lock-all',
          label: '锁定全部参考线',
          shortcut: 'Ctrl+Alt+;',
          checked: prefs.lockGuides,
          onSelect: () => setPrefs({ ...prefs, lockGuides: !prefs.lockGuides }),
        },
        {
          id: 'clear-all',
          label: '清空当前画板参考线',
          danger: true,
          onSelect: () => clearGuidesCommand(store, page?.id),
        },
      ];
    }
    if (contextMenu.kind === 'node' && selectedIds.length > 0) {
      const singleNode = selectedIds.length === 1 ? findNode(nodes, selectedIds[0]) : null;
      const canUngroup = selectedIds.some((id) => {
        const n = findNode(nodes, id);
        return n?.type === 'group' || n?.type === 'bool';
      });
      return [
        { id: 'cut', label: '剪切', shortcut: 'Ctrl+X', onSelect: cutSelection },
        { id: 'copy', label: '复制', shortcut: 'Ctrl+C', onSelect: copySelection },
        { id: 'paste-here', label: '原位粘贴', shortcut: 'Ctrl+Shift+V', disabled: clipboard.current.length === 0, onSelect: () => pasteClipboard(true) },
        { id: 'dup', label: '再制副本', shortcut: 'Ctrl+D', onSelect: duplicateSelection },
        { id: 'sep-1', label: '', sep: true },
        { id: 'front', label: '置于顶层', shortcut: 'Ctrl+Shift+]', onSelect: () => orderCommand(store, selectedIds, 'front', pageIndex) },
        { id: 'up', label: '上移一层', shortcut: 'Ctrl+]', onSelect: () => orderCommand(store, selectedIds, 'up', pageIndex) },
        { id: 'down', label: '下移一层', shortcut: 'Ctrl+[', onSelect: () => orderCommand(store, selectedIds, 'down', pageIndex) },
        { id: 'back', label: '置于底层', shortcut: 'Ctrl+Shift+[', onSelect: () => orderCommand(store, selectedIds, 'back', pageIndex) },
        { id: 'sep-2', label: '', sep: true },
        { id: 'flip-h', label: '水平翻转', shortcut: 'Shift+H', onSelect: () => flipCommand(store, selectedIds, 'h', pageIndex) },
        { id: 'flip-v', label: '垂直翻转', shortcut: 'Shift+V', onSelect: () => flipCommand(store, selectedIds, 'v', pageIndex) },
        ...(selectedIds.length >= 2
          ? [
              { id: 'grp', label: '编组', shortcut: 'Ctrl+G', onSelect: () => setSelectedIds(groupCommand(store, selectedIds, pageIndex)) },
              { id: 'clip', label: '创建剪贴蒙版', shortcut: 'Ctrl+7', onSelect: () => setSelectedIds(clipMaskCommand(store, selectedIds, pageIndex)) },
            ]
          : []),
        ...(canUngroup ? [{ id: 'ungrp', label: '取消编组', shortcut: 'Ctrl+Shift+G', onSelect: () => setSelectedIds(ungroupCommand(store, selectedIds, pageIndex)) }] : []),
        { id: 'sep-pro', label: '', sep: true },
        { id: 'cad-m', label: 'CAD 精确移动（选基点 + 输数值）', shortcut: 'M', onSelect: () => triggerCadCommand('move') },
        { id: 'cad-co', label: 'CAD 精确复制（连续落位）', shortcut: 'CO', onSelect: () => triggerCadCommand('copy') },
        { id: 'cad-ro', label: 'CAD 基点旋转…', shortcut: 'RO', onSelect: () => triggerCadCommand('rotate') },
        { id: 'cad-sc', label: 'CAD 基点缩放…', shortcut: 'SC', onSelect: () => triggerCadCommand('scale') },
        { id: 'cad-mi', label: 'CAD 任意轴镜像…', shortcut: 'MI', onSelect: () => triggerCadCommand('mirror') },
        { id: 'cad-o', label: 'CAD 交互式连续偏移…', shortcut: 'O', onSelect: () => triggerCadCommand('offset') },
        { id: 'cad-f', label: 'CAD 精确倒圆角…', shortcut: 'F', onSelect: () => triggerCadCommand('fillet') },
        { id: 'cad-cha', label: 'CAD 精确倒斜角…', shortcut: 'CHA', onSelect: () => triggerCadCommand('chamfer') },
        { id: 'cad-aa', label: 'CAD 测量面积与切割周长', shortcut: 'AA', onSelect: () => triggerCadCommand('area') },
        { id: 'cad-dim', label: '添加动态关联双向尺寸标注', shortcut: 'DIM', onSelect: () => addDimension('both') },
        { id: 'arr', label: '阵列复制（网格 / 环形）…', onSelect: () => setArrayOpen(true) },
        ...(singleNode && ['rect', 'ellipse', 'polygon', 'path', 'bool', 'brushPath'].includes(singleNode.type)
          ? [
              { id: 'offset', label: '路径偏移（外扩 / 刀版）…', onSelect: () => setOffsetOpen(true) },
              { id: 'outline-s', label: '轮廓化描边为路径', onSelect: handleOutlineStroke },
            ]
          : []),
        ...(singleNode?.type === 'bool' ? [{ id: 'flatten-b', label: '展平布尔为实体路径', onSelect: handleFlattenBool }] : []),
        ...(singleNode?.type === 'path' ? [{ id: 'simp-p', label: '简化并平滑路径', onSelect: handleSimplifyPath }] : []),
        ...(singleNode?.type === 'image'
          ? [
              { id: 'rm-bg', label: '智能抠图（去除背景）', onSelect: () => void handleRemoveBg() },
              { id: 'trace-img', label: '位图描摹转为矢量路径', onSelect: () => void handleTraceImage() },
            ]
          : []),
        { id: 'sep-3', label: '', sep: true },
        ...(singleNode
          ? [
              {
                id: 'to-guides',
                label: '按对象边缘生成参考线',
                onSelect: () => {
                  const b = nodeBounds(singleNode);
                  addGuidesBatchCommand(store, [
                    { axis: 'x', position: b.x, pageId: page?.id },
                    { axis: 'x', position: b.x + b.width, pageId: page?.id },
                    { axis: 'y', position: b.y, pageId: page?.id },
                    { axis: 'y', position: b.y + b.height, pageId: page?.id },
                  ]);
                },
              },
              {
                id: 'lock',
                label: singleNode.locked ? '解锁对象' : '锁定对象',
                onSelect: () => toggleFlagCommand(store, singleNode.id, { locked: !singleNode.locked }, pageIndex),
              },
              {
                id: 'hide',
                label: '隐藏对象',
                onSelect: () => {
                  toggleFlagCommand(store, singleNode.id, { visible: false }, pageIndex);
                  setSelectedIds([]);
                },
              },
            ]
          : [
              {
                id: 'lock-multi',
                label: selectedIds.every((id) => findNode(nodes, id)?.locked) ? '解锁所选对象' : '锁定所选对象',
                onSelect: () => {
                  const allLocked = selectedIds.every((id) => findNode(nodes, id)?.locked);
                  store.commit(
                    (d) =>
                      withPageNodes(
                        d,
                        patchTree(d.pages[pageIndex].nodes, new Set(selectedIds), (n) => ({ ...n, locked: !allLocked })),
                        pageIndex,
                      ),
                    allLocked ? '批量解锁' : '批量锁定',
                  );
                },
              },
              {
                id: 'hide-multi',
                label: '隐藏所选对象',
                onSelect: () => {
                  store.commit(
                    (d) =>
                      withPageNodes(
                        d,
                        patchTree(d.pages[pageIndex].nodes, new Set(selectedIds), (n) => ({ ...n, visible: false })),
                        pageIndex,
                      ),
                    '批量隐藏',
                  );
                  setSelectedIds([]);
                },
              },
            ]),
        { id: 'del', label: '删除', shortcut: 'Delete', danger: true, onSelect: deleteSelection },
      ];
    }
    return [
      { id: 'paste', label: '粘贴', shortcut: 'Ctrl+V', disabled: clipboard.current.length === 0, onSelect: () => pasteClipboard(false) },
      { id: 'paste-in-place', label: '原位粘贴', shortcut: 'Ctrl+Shift+V', disabled: clipboard.current.length === 0, onSelect: () => pasteClipboard(true) },
      { id: 'sel-all', label: '全选', shortcut: 'Ctrl+A', onSelect: () => setSelectedIds(nodes.filter((n) => !n.locked && n.visible !== false).map((n) => n.id)) },
      { id: 'sep-c1', label: '', sep: true },
      { id: 'rulers', label: '显示标尺', shortcut: 'Ctrl+R', checked: prefs.showRulers, onSelect: () => setPrefs({ ...prefs, showRulers: !prefs.showRulers }) },
      { id: 'guides', label: '显示参考线', shortcut: 'Ctrl+;', checked: prefs.showGuides, onSelect: () => setPrefs({ ...prefs, showGuides: !prefs.showGuides }) },
      { id: 'grid', label: '显示网格', shortcut: "Ctrl+'", checked: prefs.showGrid, onSelect: () => setPrefs({ ...prefs, showGrid: !prefs.showGrid }) },
      { id: 'outline', label: '轮廓线框视图', shortcut: 'Ctrl+Shift+O', checked: prefs.outlineMode, onSelect: () => setPrefs({ ...prefs, outlineMode: !prefs.outlineMode }) },
      { id: 'sep-c2', label: '', sep: true },
      { id: 'fit', label: '适应画板', shortcut: 'Ctrl+0', onSelect: fitPage },
    ];
  }, [contextMenu, doc.guides, nodes, page?.id, pageIndex, prefs, selectedIds, store, copySelection, cutSelection, deleteSelection, duplicateSelection, fitPage, pasteClipboard, setPrefs]);

  const showDrawStrip =
    prefs.workspaceMode === 'draw' ||
    tool === 'pencil' ||
    tool === 'brush' ||
    tool === 'pixelBrush' ||
    tool === 'pixelEraser' ||
    tool === 'shapebuilder';

  return (
    <div className="editor-root" data-workspace-mode={prefs.workspaceMode}>
      <input
        ref={svgFileInputRef}
        type="file"
        accept=".svg,image/svg+xml"
        style={{ display: 'none' }}
        onChange={(e) => void handleSvgFilePicked(e)}
      />
      <input
        ref={localImageInputRef}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/webp,image/gif"
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (files.length) void handleImportLocalFiles(files);
        }}
      />
      <input
        ref={replaceImageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
        style={{ display: 'none' }}
        onChange={(e) => void handleReplaceImagePicked(e)}
      />
      <input
        ref={designFileInputRef}
        type="file"
        accept=".json,.artverse.json,application/json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (files.length) void handleImportLocalFiles(files);
        }}
      />
      {paletteOpen && <CommandPalette commands={paletteCommands} onClose={() => setPaletteOpen(false)} />}
      {aiOpen && (
        <AiCopilotModal
          store={store}
          pageIndex={pageIndex}
          selectedIds={selectedIds}
          onToast={toast}
          onClose={() => setAiOpen(false)}
        />
      )}
      {arrayOpen && selectedIds.length > 0 && (
        <ArrayDialog store={store} pageIndex={pageIndex} selectedIds={selectedIds} onSelect={setSelectedIds} onClose={() => setArrayOpen(false)} />
      )}
      {offsetOpen && singleSelected && (
        <OffsetPathDialog
          store={store}
          pageIndex={pageIndex}
          node={singleSelected}
          onCreated={(id) => setSelectedIds([id])}
          onClose={() => setOffsetOpen(false)}
        />
      )}
      {magicResizeOpen && (
        <MagicResizeDialog
          store={store}
          pageIndex={pageIndex}
          onDone={(idx, count) => {
            setPageIndex(idx);
            setSelectedIds([]);
            setManualViewport(false);
            toast(`已智能延展生成 ${count} 个新画板`, 'ok');
          }}
          onClose={() => setMagicResizeOpen(false)}
        />
      )}
      {contextMenu && contextMenuItems.length > 0 && (
        <ContextMenu x={contextMenu.clientX} y={contextMenu.clientY} items={contextMenuItems} onClose={() => setContextMenu(null)} />
      )}
      {searchOpen && <DesignSearch entries={searchEntries} onClose={()=>setSearchOpen(false)} onLocate={locate}/>}
      {productionOpen && <Suspense fallback={<Loading/>}><ProductionDialog doc={doc} pageIndex={pageIndex} selected={selectedIds} assets={assets} cache={productionCache.current}
        onClose={()=>setProductionOpen(false)} apply={next=>store.commit(()=>next)}/></Suspense>}
      <div className="editor-top">
        <div className="editor-top-left">
          <button className="btn btn-ghost btn-icon" title="返回" onClick={() => navigate(design.projectId ? `/projects/${design.projectId}` : '/projects')}>
            <Icon name="arrow-left" size={17} />
          </button>
          <button className="project-crumb" onClick={()=>navigate(design.projectId ? '/projects/'+design.projectId : '/')}>{projectName || '工作台'}</button><span className="crumb-divider">/</span>
          <input
            className="title-input"
            title={name}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name.trim() === '' && setName(design.name)}
          />
          <span className={`status ${statusClass}`}>
            <span className="dot" />
            {store.dirty ? '未保存' : '已保存'}
          </span>
        </div>

        <div className="editor-top-center">
          <div className="view-switch" role="group" aria-label="工作区模式">
            <button aria-pressed={!exportOpen && prefs.workspaceMode === 'lite'} title="轻设计模式（Canva 极简体验）" onClick={() => { setExportOpen(false); switchWorkspaceMode('lite'); }}>
              轻设计
            </button>
            <button aria-pressed={!exportOpen && prefs.workspaceMode === 'pro'} title="专业设计模式（全功能工作台）" onClick={() => { setExportOpen(false); switchWorkspaceMode('pro'); }}>
              专业
            </button>
            <button aria-pressed={!exportOpen && prefs.workspaceMode === 'draw'} title="自由绘图模式（压感画笔、像素层与辅助尺）" onClick={() => { setExportOpen(false); switchWorkspaceMode('draw'); }}>
              绘图
            </button>
            <button aria-pressed={exportOpen} title="打开制作与导出预览" onClick={() => setExportOpen(true)}>
              制作预览
            </button>
          </div>
        </div>

        <div className="editor-actions">
          <div className="history-wrap" style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <button type="button" className="btn top-btn top-btn-soft" title="撤销 (Ctrl+Z)" disabled={!store.canUndo} onClick={store.undo}>
              <Icon name="undo" size={16} /> 撤销
            </button>
            <button type="button" className="btn top-btn top-btn-soft" title="重做 (Ctrl+Y)" disabled={!store.canRedo} onClick={store.redo}>
              <Icon name="redo" size={16} /> 重做
            </button>
            <button
              type="button"
              className={`btn top-btn top-btn-soft${historyOpen ? ' active' : ''}`}
              title="编辑历史记录"
              aria-expanded={historyOpen}
              onClick={() => setHistoryOpen(!historyOpen)}
            >
              <Icon name="history" size={16} /> 历史
            </button>
            {historyOpen && <HistoryPopover store={store} onClose={() => setHistoryOpen(false)} />}
          </div>

          <button type="button" className="btn top-btn top-btn-soft" title={'查找设计内容 (' + getShortcuts().find + ')'} aria-label="查找设计内容" onClick={() => setSearchOpen(true)}>
            <Icon name="search" size={16} /> 查找
          </button>
          <button type="button" className="btn top-btn top-btn-soft" title="快捷键速查 (?)" aria-label="快捷键速查" onClick={() => setShortcutsOpen(true)}>
            <Icon name="help" size={16} /> 帮助
          </button>
          <button type="button" className="btn top-btn top-btn-soft" title="全局命令面板 (Ctrl+K)" onClick={() => setPaletteOpen(true)}>
            <Icon name="command" size={16} /> 命令<span className="sr-only">⌘K</span>
          </button>

          <button className="btn top-btn top-btn-ai" title="AI 局部改稿 & 离线版式体检 (Ctrl+J)" onClick={() => setAiOpen(true)}>
            <Icon name="sparkles" size={16} /> AI
          </button>
          <button className="btn top-btn top-btn-soft" onClick={() => setProductionOpen(true)}>
            <Icon name="package" size={16} /> 制作与交付
          </button>
          <details className="document-menu">
            <summary className="btn top-btn top-btn-soft">
              <Icon name="file" size={16} /> 文档 <Icon name="chevron-down" size={14} className="doc-caret" />
            </summary>
            <div
              onClick={(e) => {
                if ((e.target as HTMLElement).closest('button')) e.currentTarget.closest('details')?.removeAttribute('open');
              }}
            >
              <div className="doc-menu-bookmarks">
                <CustomSelect
                  size="sm"
                  className="editor-top-select-sm"
                  style={{ flex: 1 }}
                  value=""
                  placeholder="视图书签"
                  title="视图书签"
                  ariaLabel="视图书签"
                  options={views.map((v, i) => ({ value: String(i), label: v.name }))}
                  onChange={(val) => {
                    const v = views[Number(val)];
                    if (v) manualView(v.view);
                  }}
                />
                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-sm"
                  title="保存当前视图为书签"
                  onClick={async () => {
                    const nm = await dialog.prompt({
                      title: '保存视图书签',
                      message: '给当前画布缩放与位置起个名字，便于随时一键定位。',
                      defaultValue: `视图 ${views.length + 1}`,
                      placeholder: '输入视图名称…',
                      confirmText: '保存书签',
                    });
                    if (nm?.trim()) saveViews([...views, { name: nm.trim(), view }]);
                  }}
                >
                  <Icon name="plus" size={14} />
                </button>
              </div>
              <div className="doc-menu-sep" />
              <button type="button" className="doc-menu-item" onClick={() => localImageInputRef.current?.click()} title="直接选择一张或多张本地图片插入画布">
                <Icon name="image" size={15} /> 导入本地图片
              </button>
              <button type="button" className="doc-menu-item" onClick={() => svgFileInputRef.current?.click()} title="导入外部 SVG 为可编辑矢量节点">
                <Icon name="upload" size={15} /> 导入 SVG
              </button>
              <button type="button" className="doc-menu-item" onClick={() => { setCadInitialFile(null); setCadImportOpen(true); }} title="导入 CAD 图纸（DXF / DWG）为可编辑矢量图层">
                <Icon name="upload" size={15} /> 导入 CAD
              </button>
              <button type="button" className="doc-menu-item" onClick={() => designFileInputRef.current?.click()} title="导入绘界工程源文件 (.artverse.json)">
                <Icon name="file" size={15} /> 导入源文件
              </button>
              <button type="button" className="doc-menu-item" onClick={handleExportDesignFile} title="导出完整无损工程源文件 (.artverse.json)">
                <Icon name="download" size={15} /> 导出源文件
              </button>
              <div className="doc-menu-sep" />
              <button type="button" className="doc-menu-item" onClick={() => navigate('/ai?mode=replicate')} title="上传参考图多模态复刻为可编辑矢量稿件">
                <Icon name="sparkles" size={15} /> 参考图复刻
              </button>
              <button type="button" className="doc-menu-item" onClick={handleInsertTable} title="插入原生数据表格">
                <Icon name="grid" size={15} /> 插入表格
              </button>
              <button type="button" className="doc-menu-item" onClick={() => setQrOpen(true)} title="生成并插入矢量二维码">
                <Icon name="qrcode" size={15} /> 插入二维码
              </button>
              <button type="button" className="doc-menu-item" onClick={() => setMagicResizeOpen(true)} title="一键多尺寸智能延展">
                <Icon name="sparkles" size={15} /> 多尺寸延展
              </button>
              <div className="doc-menu-sep" />
              <button type="button" className="doc-menu-item" onClick={() => setTemplateOpen(true)} title="存为模板">
                <Icon name="layout" size={15} /> 存为模板
              </button>
              <button type="button" className="doc-menu-item" onClick={openVersions}>
                <Icon name="history" size={15} /> 版本
              </button>
              <button type="button" className="doc-menu-item" onClick={createShare} title="生成免登录看稿链接">
                <Icon name="external" size={15} /> 分享
              </button>
              <button type="button" className="doc-menu-item" onClick={() => navigate(`/review/${design.id}`)} title="审阅与批注">
                <Icon name="layers" size={15} /> 审阅
              </button>
            </div>
          </details>
          <button className="btn top-btn top-btn-soft" data-editor-import="1" onClick={() => setImportOpen(true)} title="导入图片 / SVG / CAD / 源文件 (Ctrl+Shift+I)">
            <Icon name="upload" size={16} /> 导入
          </button>
          <button className={`btn top-btn ${store.dirty ? 'top-btn-save-dirty' : 'top-btn-soft'}`} onClick={handleSave} disabled={saving || !store.dirty}>
            <Icon name="save" size={16} /> {saving ? '保存中…' : store.dirty ? '保存' : '已保存'}
          </button>
          <button className="btn btn-primary top-btn" onClick={() => setExportOpen(true)} title="导出 (Ctrl+E)">
            <Icon name="download" size={16} /> 导出
          </button>

          <div className="panel-toggle-group" role="group" aria-label="侧栏显隐">
            <button type="button" className="panel-toggle-btn" title={leftOpen ? '收起左栏' : '展开左栏'} aria-pressed={leftOpen} onClick={() => setLeftOpen(!leftOpen)}>
              <Icon name="panel-left" size={16} />
            </button>
            <button type="button" className="panel-toggle-btn" title={rightOpen ? '收起右栏' : '展开右栏'} aria-pressed={rightOpen} onClick={() => setRightOpen(!rightOpen)}>
              <Icon name="panel-right" size={16} />
            </button>
          </div>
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

      <div className={`editor-body${leftOpen ? '' : ' left-closed'}${rightOpen ? '' : ' right-closed'}`}>
        {leftOpen && (
          <LeftPanel
            store={store}
            pageIndex={pageIndex}
            onPageSelect={(index) => {
              setSelectedIds([]);
              setPageIndex(index);
              setManualViewport(false);
            }}
            selectedIds={selectedIds}
            onSelect={setSelectedIds}
            assets={assets}
            onAssetsReload={loadAssets}
            onInsertAsset={insertAsset}
            onSearch={() => setSearchOpen(true)}
            onUpload={() => setUploadOpen(true)}
            onImport={() => setImportOpen(true)}
            onInsertShape={insertShape}
            onInsertTable={handleInsertTable}
            onInsertQrCode={() => setQrOpen(true)}
            activeTab={leftTab}
            onTabChange={setLeftTab}
          />
        )}

        <div className="editor-center">
          {prefs.workspaceMode !== 'lite' && (
            <div className="context-strip">
              <GeometryBar
                ratio={prefs.aspectLock}
                setRatio={(aspectLock) => setPrefs({ ...prefs, aspectLock })}
                store={store}
                index={pageIndex}
                ids={selectedIds}
                onSelect={setSelectedIds}
                prefs={prefs}
                setPrefs={setPrefs}
                tool={tool}
              />
              <span className="editor-meta-inline">{selectionLabel || `${Math.round(page.width)}×${Math.round(page.height)} ${doc.canvas.unit}`}</span>
            </div>
          )}

          {showDrawStrip && (
            <DrawToolbarStrip
              tool={tool}
              onSelectTool={setTool}
              prefs={prefs}
              setPrefs={setPrefs}
              onNewRasterLayer={handleNewRasterLayer}
            />
          )}

          <div className={`stage-shell${colorRailOpen ? '' : ' rail-closed'}`}>
            <div className="canvas-stage-wrap">
              <CanvasStage
                zoomDock={zoomDock}
                fitPage={fitPage}
                store={store}
                pageIndex={pageIndex}
                selectedIds={selectedIds}
                onSelect={setSelectedIds}
                tool={tool}
                onSelectTool={setTool}
                view={view}
                setView={manualView}
                onViewport={setViewport}
                prefs={prefs}
                actions={stageActions}
                onOpenContextMenu={setContextMenu}
                onCursorWorld={setCursorWorld}
                onInteractingChange={setStageInteracting}
                autoEditTextId={autoEditTextId}
                onAutoEditConsumed={() => setAutoEditTextId(null)}
                cadCommandReq={cadCommandReq}
                onCadPromptChange={setCadPrompt}
                onCadToast={(msg) => toast(msg)}
              />

              {prefs.showFloatingToolbar && !stageInteracting && tool === 'select' && selectedNodes.length > 0 && (
                <FloatingToolbar
                  store={store}
                  pageIndex={pageIndex}
                  selectedNodes={selectedNodes}
                  selectionBounds={selectedBounds}
                  view={view}
                  area={viewport}
                  onSelect={setSelectedIds}
                  onDelete={deleteSelection}
                  onOffsetPath={() => setOffsetOpen(true)}
                  onFlattenBool={handleFlattenBool}
                  onOpenArray={() => setArrayOpen(true)}
                  onOpenAi={() => setAiOpen(true)}
                  onTraceImage={() => void handleTraceImage()}
                  onRemoveBg={() => void handleRemoveBg()}
                />
              )}

              <div className="floating-tool-dock" role="toolbar" aria-label="绘图工具">
                {TOOL_META.map((t, i) => (
                  <div key={t.tool} style={{ display: 'contents' }}>
                    {(i === 1 || t.tool === 'text' || t.tool === 'eyedropper') && <span className="dock-sep" />}
                    <button className={`tool-btn ${tool === t.tool ? 'active' : ''}`} title={`${t.label}（${t.key}）`} onClick={() => setTool(t.tool)}>
                      <Icon name={t.icon} size={20} />
                      <span className="tool-key" aria-hidden="true">{t.key}</span>
                    </button>
                  </div>
                ))}
                <span className="dock-sep" />
                <button className="tool-btn" title="编组 (Ctrl+G)" disabled={selectedIds.length < 2} onClick={() => setSelectedIds(groupCommand(store, selectedIds, pageIndex))}>
                  <Icon name="layers" size={20} />
                </button>
                <button className="tool-btn" title="删除选中 (Delete)" disabled={!selectedIds.length} onClick={deleteSelection}>
                  <Icon name="trash" size={20} />
                </button>
                <button className="tool-btn" title="导入图片 / SVG / CAD / 源文件 (Ctrl+Shift+I)" onClick={() => setImportOpen(true)}>
                  <Icon name="upload" size={20} />
                </button>
                <div style={{ position: 'relative', display: 'inline-flex' }}>
                  <button
                    className={`tool-btn ${dimMenuOpen ? 'active' : ''}`}
                    title="工程尺寸标注与工艺引线（水平 / 垂直 / 引出线）"
                    aria-expanded={dimMenuOpen}
                    onClick={() => setDimMenuOpen((v) => !v)}
                  >
                    <Icon name="dimension" size={20} />
                  </button>
                  {dimMenuOpen && (
                    <div className="dim-popover" role="menu" aria-label="工程标注工具">
                      <button type="button" role="menuitem" onClick={() => addDimension('h')}>
                        水平尺寸标注
                      </button>
                      <button type="button" role="menuitem" onClick={() => addDimension('v')}>
                        垂直尺寸标注
                      </button>
                      <button type="button" role="menuitem" onClick={() => addDimension('both')}>
                        水平 + 垂直双向标注
                      </button>
                      <button type="button" role="menuitem" onClick={() => addDimension('callout')}>
                        工艺引出线标注
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {!colorRailOpen && (
                <button
                  type="button"
                  className="color-rail-fab"
                  title="展开快捷色板"
                  aria-label="展开快捷色板"
                  aria-expanded={false}
                  onClick={toggleColorRail}
                >
                  <Icon name="chevron-left" size={14} />
                  <Icon name="palette" size={16} />
                </button>
              )}
            </div>

            {colorRailOpen && <ColorRail store={store} index={pageIndex} ids={selectedIds} onCollapse={toggleColorRail} />}
          </div>
        </div>

        {rightOpen && (
          <Inspector
            store={store}
            pageIndex={pageIndex}
            selectedIds={selectedIds}
            onSelect={setSelectedIds}
            assets={assets}
            prefs={prefs}
            setPrefs={setPrefs}
            onSwitchLeftTab={(tab) => {
              setLeftOpen(true);
              setLeftTab(tab);
            }}
            onReplaceImageFile={handleReplaceImageFile}
            externalAction={inspectorAction}
          />
        )}
      </div>

      <footer className="board-dock"><button className="btn btn-sm" title="新建画板" onClick={()=>{setSelectedIds([]);setManualViewport(false);setPageIndex(addPageCommand(store));}}>＋</button>
        <nav aria-label="画板标签">{doc.pages.map((p,i)=><button key={p.id} aria-current={pageIndex===i?'page':undefined} onClick={()=>{setPageIndex(i);setSelectedIds([]);setManualViewport(false);}}>{p.name}</button>)}</nav>
        <CustomSelect
          size="sm"
          className="editor-top-select"
          style={{ width: 'auto', minWidth: 128 }}
          menuMinWidth={168}
          value={String(pageIndex)}
          title="切换画板"
          ariaLabel="切换画板"
          dataSelect="board-picker"
          options={doc.pages.map((p, i) => ({
            value: String(i),
            label: `${p.name}（${Math.round(p.width)}×${Math.round(p.height)}）`,
          }))}
          onChange={(val) => {
            setManualViewport(false);
            setPageIndex(Number(val));
            setSelectedIds([]);
          }}
        />

        {cursorWorld && (
          <span className="dock-coords" data-cursor-coords="1" title="相对当前标尺零点的鼠标坐标">
            X {cursorWorld.x.toFixed(1)} · Y {cursorWorld.y.toFixed(1)}
          </span>
        )}
        <span className="dock-unit">
          {doc.canvas.unit}
          {doc.canvas.scaleRatio && doc.canvas.scaleRatio > 1 ? ` · 1:${doc.canvas.scaleRatio}` : ''}
        </span>

        {/* 轻量 CAD 命令行胶囊（输入 M / CO / RO / SC / DI 回车，激活时展示实时步骤指引） */}
        <form
          className={`cad-dock-cmd${cadPrompt?.active ? ' is-active' : ''}`}
          data-cad-cmdbar="1"
          onSubmit={(e) => {
            e.preventDefault();
            submitCadAlias(cadCmdText);
          }}
        >
          <span className="cad-dock-prefix" title="按 / 聚焦 CAD 命令输入">
            {cadPrompt?.active ? 'CAD' : '⌘'}
          </span>
          {cadPrompt?.active ? (
            <span className="cad-dock-prompt" title={cadPrompt.prompt}>
              {cadPrompt.prompt}
            </span>
          ) : (
            <input
              ref={cadCmdInputRef}
              type="text"
              className="cad-dock-input"
              value={cadCmdText}
              onChange={(e) => setCadCmdText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setCadCmdText('');
                  e.currentTarget.blur();
                } else if (e.key === ' ' && cadCmdText.trim()) {
                  e.preventDefault();
                  submitCadAlias(cadCmdText);
                }
              }}
              placeholder="CAD命令 (/) M·CO·RO·SC·MI·O·PL·TR·EX·AA"
              aria-label="CAD 命令输入"
            />
          )}
        </form>

        <button
          type="button"
          data-cad-osnap-btn="1"
          aria-pressed={prefs.osnap}
          title="CAD 几何对象特征点捕捉（端点 / 中点 / 圆心 / 象限点 / 交点，快捷键 F3）"
          onClick={() => setPrefs({ ...prefs, osnap: !prefs.osnap })}
        >
          捕捉
        </button>
        <button
          type="button"
          data-cad-ortho-btn="1"
          aria-pressed={prefs.ortho}
          title="CAD 正交模式（强制水平/垂直 0°/90° 方向锁定，快捷键 F8）"
          onClick={() => setPrefs({ ...prefs, ortho: !prefs.ortho })}
        >
          正交
        </button>
        <button
          type="button"
          data-cad-polar-btn="1"
          aria-pressed={prefs.polar}
          title={`CAD 极轴追踪（按 ${prefs.polarStep ?? 15}° 步进角吸附延长线，快捷键 F10）`}
          onClick={() => setPrefs({ ...prefs, polar: !prefs.polar })}
        >
          极轴
        </button>
        <button type="button" aria-pressed={prefs.snap} title="智能吸附对齐" onClick={() => setPrefs({ ...prefs, snap: !prefs.snap })}>
          吸附
        </button>
        <button
          type="button"
          data-wheel-mode={prefs.wheelMode}
          aria-pressed={prefs.wheelMode === 'zoom'}
          title={prefs.wheelMode === 'zoom' ? '当前：CAD 滚轮直接缩放（点击切换为滚轮平移）' : '当前：滚轮平移、Ctrl+滚轮缩放（点击切换为 CAD 滚轮缩放）'}
          onClick={() => setPrefs({ ...prefs, wheelMode: prefs.wheelMode === 'zoom' ? 'pan' : 'zoom' })}
        >
          {prefs.wheelMode === 'zoom' ? '滚轮:缩放' : '滚轮:平移'}
        </button>
        <button type="button" aria-pressed={prefs.outlineMode} title="轮廓线框视图 (Ctrl+Shift+O)" onClick={() => setPrefs({ ...prefs, outlineMode: !prefs.outlineMode })}>
          线框
        </button>
        <div ref={setZoomDock} />
      </footer>

      {shortcutsOpen && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}

      {uploadOpen && (
        <UploadDialog
          onClose={() => setUploadOpen(false)}
          onUploaded={(asset, aspect) => {
            loadAssets();
            insertAsset(asset, aspect);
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
          initialPageIndex={pageIndex}
          selectedNodes={selectedIds.map((id) => findNode(nodes, id)).filter((n): n is SceneNode => Boolean(n))}
          onClose={() => setExportOpen(false)}
          onLocate={(nodeId) => {
            setExportOpen(false);
            const target = searchIndex(doc).find(hit => !('nodes' in hit.object) && hit.object.id === nodeId);
            if(target) locate(target);
          }}
        />
      )}

      {importOpen && (
        <ImportHubDialog
          onClose={() => setImportOpen(false)}
          onImportFiles={(files) => void handleImportLocalFiles(files)}
          onOpenCad={() => {
            setCadInitialFile(null);
            setCadImportOpen(true);
          }}
          onOpenUploadAsset={() => setUploadOpen(true)}
          onOpenAiReplicate={() => navigate('/ai?mode=replicate')}
          onOpenQrCode={() => setQrOpen(true)}
          onExportDesignFile={handleExportDesignFile}
        />
      )}

      {qrOpen && (
        <QrCodeDialog
          page={page}
          unit={doc.canvas.unit}
          onClose={() => setQrOpen(false)}
          onInsert={(qrNode) => {
            store.commit((d) => withPageNodes(d, [...d.pages[pageIndex].nodes, qrNode], pageIndex), '插入矢量二维码');
            setSelectedIds([qrNode.id]);
            toast('已插入矢量二维码', 'ok');
          }}
        />
      )}

      {pendingDesignImport && (
        <Modal
          title="导入设计源文件"
          onClose={() => setPendingDesignImport(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setPendingDesignImport(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const imported = pendingDesignImport;
                  store.commit(() => imported.document, `替换文档 (${imported.fileName})`);
                  setPageIndex(0);
                  setSelectedIds([]);
                  setManualViewport(false);
                  setPendingDesignImport(null);
                  toast(`已载入「${imported.name || imported.fileName}」，可随时 Ctrl+Z 撤销`, 'ok');
                }}
              >
                替换当前文档
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  const imported = pendingDesignImport;
                  const merged = mergeImportedPages(store.doc, imported.document);
                  store.commit(() => merged.doc, `追加画板 (${imported.fileName})`);
                  setPageIndex(merged.firstAddedIndex);
                  setSelectedIds([]);
                  setManualViewport(false);
                  setPendingDesignImport(null);
                  toast(`已追加 ${merged.addedCount} 个画板到当前设计`, 'ok');
                }}
              >
                追加为新画板（推荐）
              </button>
            </>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div>
              已解析设计源文件 <strong>{pendingDesignImport.fileName}</strong>
              {pendingDesignImport.name ? `（${pendingDesignImport.name}）` : ''}，包含{' '}
              <strong>{pendingDesignImport.document.pages.length}</strong> 个画板。
            </div>
            <div className="hint" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
              推荐选择「追加为新画板」以保留现有内容；两种方式均进入撤销栈，随时可按 Ctrl+Z 回退。
            </div>
          </div>
        </Modal>
      )}

      {cadImportOpen && (
        <CadImportDialog
          page={page}
          docUnit={doc.canvas.unit}
          initialFile={cadInitialFile}
          onClose={() => {
            setCadImportOpen(false);
            setCadInitialFile(null);
          }}
          onCommit={({ fileName, nodes: importedNodes, resizePageTo }) => {
            store.commit((d) => {
              const nextPages = d.pages.map((p, idx) =>
                idx === pageIndex
                  ? {
                      ...p,
                      ...(resizePageTo ? { width: resizePageTo.width, height: resizePageTo.height } : {}),
                      nodes: [...p.nodes, ...importedNodes],
                    }
                  : p,
              );
              return { ...d, pages: nextPages };
            }, `导入 CAD (${fileName})`);
            setSelectedIds(importedNodes.map((n) => n.id));
            toast(`已导入 CAD 图纸「${fileName}」（${importedNodes.length} 个顶层对象/图层组）`, 'ok');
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
