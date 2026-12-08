/**
 * 导出弹窗：格式 / 尺寸 / 范围 / 选项 / 预设 / 印前检查 / 任务队列。
 *
 * 对外签名固定（编辑器里直接调用）：
 *   ExportDialog(props: { doc, designName, selectedNodes?, onClose, onLocate?, batchDesigns? })
 *
 * 说明：
 * - 「当前画板」用弹窗内的画板下拉选择，不依赖外部外部切页；打开时从 initialPageIndex 开始
 * - PDF 为图像型（整页栅格化嵌入），UI 上明确标注；PDF 额外提供色彩空间：RGB（默认）或 CMYK（无 ICC 的 DeviceCMYK）
 * - 批量导出逐项串行，失败项可在队列里单独重试
 */
import { pageToSvgString } from '../render/svg.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import type { DesignDocument, SceneNode } from '../shared/design-schema.ts';
import {
  buildSelectionDocument,
  collectExportJobs,
  describeJobs,
  effectiveDocForJob,
  downloadArtifact,
  packageArtifacts,
  renderExportJob,
} from '../export/exporter.ts';
import type { PreflightIssue } from '../export/preflight.ts';
import { runPreflight } from '../export/preflight.ts';
import { deletePreset, loadPresets, savePreset } from '../export/presets.ts';
import { ExportQueue } from '../export/queue.ts';
import type { ExportTaskState } from '../export/queue.ts';
import type { ExportArtifact, ExportFormat, ExportOptions, ExportPreset, ExportRange } from '../export/types.ts';
import type { PdfColorSpace } from '../export/pdf.ts';
import type { DxfVersion } from '../export/dxf.ts';
import { documentWithOutlinedText, findNodesByIds } from '../fonts/outline.ts';
import { loadPrefs as loadAppPrefs } from '../lib/prefs.ts';
import {
  DPI_MAX,
  DPI_MIN,
  FORMAT_META,
  SCALE_OPTIONS,
  clampDpi,
  computeExportSize,
  formatBytes,
  pageTitle,
} from '../export/types.ts';
import { PreflightPanel } from './PreflightPanel.tsx';
import type { FontReplaceRequest } from './PreflightPanel.tsx';
import { CustomSelect, Modal, Seg } from './ui.tsx';

/* ------------------------------------------------------------------ 小部件 */

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 9, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--muted)', letterSpacing: 0.3 }}>{title}</span>
        {hint && <span className="hint">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

function CheckRow({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <label
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 8,
        fontSize: 13,
        color: disabled ? 'var(--muted-2)' : 'var(--ink-2)',
        cursor: disabled ? 'not-allowed' : 'pointer',
        lineHeight: 1.5,
      }}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        style={{ marginTop: 3, flex: 'none' }}
      />
      <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={{ fontWeight: 500 }}>{label}</span>
        {hint && <span className="hint">{hint}</span>}
      </span>
    </label>
  );
}

function ProgressBar({ value }: { value: number }) {
  const percent = Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <div style={{ height: 5, background: 'var(--c-surface-3)', borderRadius: 999, overflow: 'hidden' }}>
      <div style={{ width: `${percent}%`, height: '100%', background: 'var(--brand)', transition: 'width 0.18s ease' }} />
    </div>
  );
}

const TASK_STATUS_META: Record<ExportTaskState['status'], { label: string; color: string }> = {
  pending: { label: '等待中', color: 'var(--muted-2)' },
  running: { label: '导出中', color: 'var(--brand-ink)' },
  done: { label: '完成', color: 'var(--ok)' },
  error: { label: '失败', color: 'var(--danger)' },
};

function StatusDot({ status }: { status: ExportTaskState['status'] }) {
  const meta = TASK_STATUS_META[status];
  return <span style={{ width: 7, height: 7, borderRadius: 999, background: meta.color, flex: 'none' }} />;
}

/* ------------------------------------------------------------------ 主组件 */

export function ExportDialog(props: {
  doc: DesignDocument;
  designName: string;
  initialPageIndex?: number;
  selectedNodes?: SceneNode[];
  onClose: () => void;
  onLocate?: (nodeId: string) => void;
  onReplaceFont?: (req: FontReplaceRequest) => void;
  batchDesigns?: { id: string; name: string; doc: DesignDocument }[];
}): JSX.Element {
  const { doc, designName, selectedNodes, onClose, onLocate, onReplaceFont, batchDesigns } = props;

  const pageCount = Math.max(1, doc.pages.length);
  // px 稿的 1x 就应该是文档像素本身：DPI 只影响位图密度，默认按 96 换算；
  // mm 稿才用文档 DPI（印刷场景）。之前 px 稿沿用文档 DPI=300，导致 1x 被放大 3.1 倍。
  const isPxDoc = doc.canvas.unit === 'px';
  const savedExport = useMemo(() => loadAppPrefs().exportDefaults, []);
  const initialDpi = clampDpi(isPxDoc ? 96 : doc.canvas.dpi || savedExport.dpi || 300);

  const [options, setOptions] = useState<ExportOptions>(() => ({
    format: savedExport.format,
    range: 'page',
    pageIndex: props.initialPageIndex ?? 0,
    scale: savedExport.scale,
    dpi: initialDpi,
    withBleed: savedExport.withBleed,
    cropMarks: false,
    transparent: savedExport.transparent && (savedExport.format === 'png' || savedExport.format === 'svg'),
  }));
  const [dpiText, setDpiText] = useState(String(initialDpi));
  /** PDF 专用：位图色彩空间（RGB 默认；CMYK 为无 ICC 的 DeviceCMYK） */
  const [pdfColorSpace, setPdfColorSpace] = useState<PdfColorSpace>(() => (savedExport.pdfMode === 'cmyk' ? 'cmyk' : 'rgb'));
  /** PDF 专用：真矢量 PDF 模式（使用 svg2pdf 保留路径与 TrimBox/BleedBox） */
  const [vectorPdf, setVectorPdf] = useState(() => savedExport.pdfMode === 'vector');
  /** DXF 专用：仅导出刀版/专色层 */
  const [dxfCutOnly, setDxfCutOnly] = useState(false);
  /** DXF 专用：标准版本（R12 最大兼容 / R2000 原生 LWPOLYLINE+ELLIPSE） */
  const [dxfVersion, setDxfVersion] = useState<DxfVersion>('R12');
  /** DXF 专用：是否附加 ARTBOARD 画板辅助外框 */
  const [dxfIncludeArtboard, setDxfIncludeArtboard] = useState(false);
  /** 导出前把文字转曲（PDF / SVG 有效）；默认关闭 */
  const [outlineEnabled, setOutlineEnabled] = useState(() => savedExport.outlineText);
  const [outlineProgress, setOutlineProgress] = useState<{ done: number; total: number } | null>(null);
  const [batchEnabled, setBatchEnabled] = useState(false);
  const [presets, setPresets] = useState<ExportPreset[]>([]);
  const [presetName, setPresetName] = useState('');
  const [preflightIssues, setPreflightIssues] = useState<PreflightIssue[]>([]);
  const [preflightRunning, setPreflightRunning] = useState(false);
  const [queueStates, setQueueStates] = useState<ExportTaskState[] | null>(null);
  const [packageResult, setPackageResult] = useState<ExportArtifact | null>(null);
  const [runWarnings, setRunWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error' | 'info'; text: string } | null>(null);
  const queueRef = useRef<ExportQueue | null>(null);
  const packageNameRef = useRef(`${designName}-导出`);

  const selectionAvailable = Boolean(selectedNodes && selectedNodes.length > 0);
  const batchAvailable = Boolean(batchDesigns && batchDesigns.length > 0);
  /** 文字转曲只对矢量/印刷交付格式开放（PDF / SVG） */
  const outlineAvailable = options.format === 'pdf' || options.format === 'svg';
  const outlineActive = outlineEnabled && outlineAvailable;
  const effectiveRange: ExportRange =
    options.range === 'selection' && (!selectionAvailable || batchEnabled) ? 'page' : options.range;
  const pageIndex = Math.min(Math.max(0, Math.floor(options.pageIndex)), pageCount - 1);

  const update = <K extends keyof ExportOptions>(key: K, value: ExportOptions[K]): void => {
    setOptions((prev) => ({ ...prev, [key]: value }));
  };

  /* ---------------- 预设加载 ---------------- */
  useEffect(() => {
    setPresets(loadPresets());
  }, []);

  /* ---------------- 状态兜底：范围/透明背景随着可用性变化 ---------------- */
  useEffect(() => {
    if (options.range === 'selection' && (!selectionAvailable || batchEnabled)) {
      setOptions((prev) => ({ ...prev, range: 'page' }));
    }
  }, [options.range, selectionAvailable, batchEnabled]);

  /* ---------------- 印前检查（自动、防抖） ---------------- */
  useEffect(() => {
    let cancelled = false;
    setPreflightRunning(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          let checkDoc = doc;
          let pageIndices: number[];
          if (effectiveRange === 'selection' && selectionAvailable && selectedNodes) {
            try {
              checkDoc = buildSelectionDocument(doc, pageIndex, selectedNodes, options.transparent);
              pageIndices = [0];
            } catch {
              checkDoc = doc;
              pageIndices = [pageIndex];
            }
          } else if (effectiveRange === 'all') {
            pageIndices = doc.pages.map((_, index) => index);
          } else {
            pageIndices = [pageIndex];
          }
          const result = await runPreflight(checkDoc, {
            format: options.format,
            range: effectiveRange,
            pageIndices,
            withBleed: options.withBleed || options.cropMarks,
            dpi: options.dpi,
            scale: options.scale,
            outlineText: outlineActive,
          });
          if (!cancelled) setPreflightIssues(result.issues);
        } catch (error) {
          if (!cancelled) {
            setPreflightIssues([
              {
                level: 'warn',
                code: 'preflight-failed',
                message: `印前检查执行失败：${error instanceof Error ? error.message : String(error)}`,
              },
            ]);
          }
        } finally {
          if (!cancelled) setPreflightRunning(false);
        }
      })();
    }, 260);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [doc, options, effectiveRange, pageIndex, selectionAvailable, selectedNodes, outlineActive]);

  /* ---------------- 输出预览 ---------------- */
  const jobsPreview = useMemo(() => {
    try {
      return collectExportJobs({
        doc,
        designName,
        options,
        selectedNodes,
        batchDesigns,
        batchEnabled,
      });
    } catch {
      return [];
    }
  }, [doc, designName, options, selectedNodes, batchDesigns, batchEnabled]);

  const [previewIndex, setPreviewIndex] = useState(0);
  const previewJob = jobsPreview[Math.min(previewIndex, jobsPreview.length - 1)];
  const output = useMemo(() => previewJob ? effectiveDocForJob(previewJob,options) : null, [previewJob,options]);
  const previewPage = output?.doc.pages[output.pageIndex];
  const previewSvg = useMemo(() => {
    if (!output) return '';
    const { doc: original, pageIndex: i } = output;
    const preview = options.transparent && (options.format === 'png' || options.format === 'svg')
      ? {...original, pages: original.pages.map((p,j) => j===i ? {...p,background:{kind:'none' as const}} : p)}
      : original;
    return pageToSvgString(preview, { pageIndex:i, withBleed:options.withBleed || options.cropMarks, cropMarks:options.cropMarks });
  }, [output, options.transparent, options.format, options.withBleed, options.cropMarks]);
  const previewUrl = useMemo(
    () => (previewSvg ? URL.createObjectURL(new Blob([previewSvg], { type: 'image/svg+xml' })) : ''),
    [previewSvg],
  );
  useEffect(() => {
    if (!previewUrl) return;
    return () => {
      URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);
  const planned = useMemo(() => {
    try {
      return describeJobs(jobsPreview, options);
    } catch {
      return [];
    }
  }, [jobsPreview, options]);

  const totalEstimate = useMemo(() => planned.reduce((sum, item) => sum + item.estimatedBytes, 0), [planned]);
  const totalEstimateMin = useMemo(() => planned.reduce((sum, item) => sum + (item.estimatedMin ?? item.estimatedBytes), 0), [planned]);
  const totalEstimateMax = useMemo(() => planned.reduce((sum, item) => sum + (item.estimatedMax ?? item.estimatedBytes), 0), [planned]);
  const estimateText = totalEstimateMin === totalEstimateMax ? formatBytes(totalEstimate) : `${formatBytes(totalEstimateMin)} ~ ${formatBytes(totalEstimateMax)}`;

  const sizeInfo = useMemo(() => {
    try {
      if (effectiveRange === 'selection' && selectionAvailable && selectedNodes) {
        const temp = buildSelectionDocument(doc, pageIndex, selectedNodes, options.transparent);
        return computeExportSize(temp, 0, {
          dpi: options.dpi,
          scale: options.scale,
          withBleed: options.withBleed,
          cropMarks: options.cropMarks,
        });
      }
      return computeExportSize(doc, pageIndex, {
        dpi: options.dpi,
        scale: options.scale,
        withBleed: options.withBleed,
        cropMarks: options.cropMarks,
      });
    } catch {
      return null;
    }
  }, [doc, pageIndex, options, effectiveRange, selectionAvailable, selectedNodes]);

  const preflightErrors = preflightIssues.filter((item) => item.level === 'error').length;
  const preflightWarns = preflightIssues.filter((item) => item.level === 'warn').length;

  /* ---------------- 操作 ---------------- */

  const setFormat = (format: ExportFormat): void => {
    setOptions((prev) => ({
      ...prev,
      format,
      // JPG/PDF 不支持透明，切换格式时归一化，避免 UI 状态与产物不一致
      transparent: prev.transparent && (format === 'png' || format === 'svg'),
    }));
    // 色彩空间与矢量模式只对 PDF 有意义；切到其它格式时复位
    if (format !== 'pdf') {
      setPdfColorSpace('rgb');
      setVectorPdf(false);
    }
    if (format !== 'dxf') setDxfCutOnly(false);
    // 文字转曲对 PDF / SVG / DXF 有效，切到纯位图格式时关掉开关
    if (format !== 'pdf' && format !== 'svg' && format !== 'dxf') setOutlineEnabled(false);
  };

  const applyDpiText = (raw: string): void => {
    setDpiText(raw);
    const value = Number(raw);
    if (Number.isFinite(value) && value >= DPI_MIN && value <= DPI_MAX) {
      update('dpi', Math.round(value));
    }
  };

  const commitDpi = (): void => {
    const next = clampDpi(Number(dpiText));
    update('dpi', next);
    setDpiText(String(next));
  };

  const handleSavePreset = (): void => {
    try {
      const next = savePreset(presetName, options, presets);
      setPresets(next);
      setPresetName('');
      setNotice({ kind: 'ok', text: `已保存预设「${presetName.trim()}」` });
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '保存预设失败' });
    }
  };

  const handleApplyPreset = (preset: ExportPreset): void => {
    const next: ExportOptions = {
      ...preset.options,
      pageIndex: Math.min(Math.max(0, preset.options.pageIndex), pageCount - 1),
      transparent: preset.options.transparent && (preset.options.format === 'png' || preset.options.format === 'svg'),
    };
    setOptions(next);
    setDpiText(String(next.dpi));
    if (next.format !== 'pdf' && next.format !== 'svg') setOutlineEnabled(false);
    setNotice({ kind: 'info', text: `已套用预设「${preset.name}」` });
  };

  const handleDeletePreset = (id: string): void => {
    setPresets(deletePreset(id, presets));
  };

  const zipBaseName = (): string =>
    `${designName}-${batchEnabled && batchAvailable ? '批量导出' : effectiveRange === 'all' ? '全部画板' : '导出'}`;

  const startExport = async (): Promise<void> => {
    if (busy) return;
    const runOptions: ExportOptions = { ...options };
    // PDF 才传色彩空间；其它格式浏览器写不了 CMYK 位图，固定走 RGB
    const runColorSpace: PdfColorSpace = options.format === 'pdf' ? pdfColorSpace : 'rgb';
    if (jobsPreview.length === 0) {
      setNotice({ kind: 'error', text: '没有可导出的内容（请检查画板或选中对象）。' });
      return;
    }
    setBusy(true);
    setNotice(null);
    setPackageResult(null);
    setRunWarnings([]);
    setOutlineProgress(null);
    packageNameRef.current = zipBaseName();

    // 文字转曲：逐节点请求本地字体服务把 TextNode 换成 PathNode；失败只提示，不阻断导出
    const outlineNotes: string[] = [];
    let outlineFailed = false;
    let exportDoc = doc;
    let exportBatchDesigns = batchDesigns;
    let exportSelectedNodes = selectedNodes;
    const wantOutline = outlineEnabled && (options.format === 'pdf' || options.format === 'svg');
    if (wantOutline) {
      try {
        const runOutline = async (source: DesignDocument): Promise<DesignDocument> => {
          const result = await documentWithOutlinedText(source, {
            onProgress: (done, total) => setOutlineProgress({ done, total }),
          });
          if (result.outlined > 0) outlineNotes.push(`已转曲 ${result.outlined} 个文字节点`);
          if (result.skipped > 0) outlineNotes.push(`${result.skipped} 个文字节点未转曲，保留原文字`);
          return result.doc;
        };
        exportDoc = await runOutline(doc);
        if (batchEnabled && batchDesigns && batchDesigns.length > 0) {
          const nextBatch: { id: string; name: string; doc: DesignDocument }[] = [];
          for (const design of batchDesigns) nextBatch.push({ ...design, doc: await runOutline(design.doc) });
          exportBatchDesigns = nextBatch;
        }
        // 选区导出的节点要映射到转曲后的文档（id 保持不变，text 已换成 path）
        if (selectedNodes && selectedNodes.length > 0) {
          const mapped = findNodesByIds(exportDoc, selectedNodes.map((node) => node.id));
          if (mapped.length > 0) exportSelectedNodes = mapped;
        }
      } catch (error) {
        exportDoc = doc;
        exportBatchDesigns = batchDesigns;
        exportSelectedNodes = selectedNodes;
        outlineFailed = true;
        outlineNotes.push(`文字转曲失败：${error instanceof Error ? error.message : String(error)}，已改用原稿导出`);
        setNotice({ kind: 'info', text: outlineNotes[outlineNotes.length - 1] });
      } finally {
        setOutlineProgress(null);
      }
    }

    const jobs = collectExportJobs({
      doc: exportDoc,
      designName,
      options: runOptions,
      selectedNodes: exportSelectedNodes,
      batchDesigns: exportBatchDesigns,
      batchEnabled,
    });
    if (jobs.length === 0) {
      setBusy(false);
      setNotice({ kind: 'error', text: '没有可导出的内容（请检查画板或选中对象）。' });
      return;
    }

    const queue = new ExportQueue(
      jobs.map((job) => ({
        id: job.id,
        label: job.label,
        run: (reportProgress) =>
          renderExportJob(job, runOptions, reportProgress, {
            colorSpace: runColorSpace,
            vectorPdf: options.format === 'pdf' && vectorPdf,
            dxfCutOnly: options.format === 'dxf' && dxfCutOnly,
            dxfVersion: options.format === 'dxf' ? dxfVersion : undefined,
            dxfIncludeArtboard: options.format === 'dxf' && dxfIncludeArtboard,
            autoOutlineText: options.format === 'dxf' || (options.format === 'pdf' && vectorPdf),
          }),
      })),
    );
    queueRef.current = queue;
    const unsubscribe = queue.subscribe((snapshot) => setQueueStates(snapshot));
    setQueueStates(queue.snapshot);

    try {
      await queue.runAll();
      const artifacts = queue.artifacts;
      const errors = queue.errors;
      const failedCount = errors.length;
      if (errors.length > 0) {
        setNotice({
          kind: 'error',
          text: `${failedCount} 项导出失败，可在下方队列中单独重试；已成功 ${artifacts.length} 项。`,
        });
      }
      if (artifacts.length > 0) {
        const packaged = await packageArtifacts(artifacts, packageNameRef.current);
        setPackageResult(packaged);
        const warnings = [...uniqueWarnings(artifacts), ...outlineNotes];
        setRunWarnings(warnings);
        if (errors.length === 0 && packaged) {
          downloadArtifact(packaged);
          setNotice({
            kind: outlineFailed ? 'info' : 'ok',
            text: `已导出 ${packaged.filename}（${formatBytes(packaged.bytes)}）${
              warnings.length > 0 ? `，${warnings.length} 条提示` : ''
            }`,
          });
        }
      }
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '导出失败' });
    } finally {
      unsubscribe();
      setBusy(false);
      setQueueStates(queue.snapshot);
    }
  };

  const retryTask = async (taskId: string): Promise<void> => {
    const queue = queueRef.current;
    if (!queue || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await queue.retry(taskId);
      const artifacts = queue.artifacts;
      const errors = queue.errors;
      if (errors.length === 0 && artifacts.length > 0) {
        const packaged = await packageArtifacts(artifacts, packageNameRef.current);
        setPackageResult(packaged);
        setRunWarnings(uniqueWarnings(artifacts));
        setNotice({ kind: 'ok', text: '重试成功，可点击「下载结果」获取完整文件。' });
      } else if (errors.length > 0) {
        setNotice({ kind: 'error', text: `仍有 ${errors.length} 项失败，请检查原因后重试。` });
      }
    } finally {
      setBusy(false);
      setQueueStates(queue.snapshot);
    }
  };

  const doneCount = queueStates ? queueStates.filter((item) => item.status === 'done').length : 0;

  /* ---------------- 渲染 ---------------- */

  const rangeOptions: { value: ExportRange; label: string }[] = [
    { value: 'page', label: '当前画板' },
    { value: 'all', label: '全部画板' },
    ...(selectionAvailable ? [{ value: 'selection' as const, label: '仅选中对象' }] : []),
  ];

  const formatHint = FORMAT_META[options.format].hint;
  const canExport = planned.length > 0 && !busy;

  return (
    <Modal
      title={`导出 · ${designName}`}
      onClose={onClose}
      wide
      footer={
        <>
          <div style={{ marginRight: 'auto', display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
            <span className="hint">
              {busy ? '正在导出，请稍候…' : `将输出 ${planned.length} 个文件 · 预计 ${estimateText}`}
            </span>
            {notice && (
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 500,
                  color: notice.kind === 'error' ? 'var(--danger)' : notice.kind === 'ok' ? 'var(--ok)' : 'var(--muted)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  maxWidth: 420,
                }}
                title={notice.text}
              >
                {notice.text}
              </span>
            )}
          </div>
          {packageResult && (
            <button className="btn" onClick={() => downloadArtifact(packageResult)} disabled={busy}>
              下载结果（{formatBytes(packageResult.bytes)}）
            </button>
          )}
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void startExport()} disabled={!canExport}>
            {busy ? '导出中…' : `导出 ${jobsPreview.length > 1 ? jobsPreview.length+' 项' : previewJob?.pageName ?? '当前画板'} · ${options.format.toUpperCase()}`}
          </button>
        </>
      }
    >
      <div className="delivery-layout"><aside className="delivery-preview"><h3>制作预览</h3>
        {jobsPreview.length > 1 && (
          <CustomSelect
            size="sm"
            ariaLabel="预览输出项"
            value={String(Math.min(previewIndex, jobsPreview.length - 1))}
            options={jobsPreview.map((job, i) => ({ value: String(i), label: job.label }))}
            onChange={(v) => setPreviewIndex(Number(v))}
          />
        )}
        <div className="delivery-sheet">
          {previewUrl && <img src={previewUrl} alt="制作预览" style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />}
        </div>
        {previewPage && <><strong>{previewJob.pageName}</strong><span>成品尺寸 · {previewPage.width} × {previewPage.height} {previewJob.doc.canvas.unit}</span>
        <span>出血 · {options.withBleed || options.cropMarks ? previewJob.doc.canvas.bleed : 0} {previewJob.doc.canvas.unit}</span></>}
      </aside>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div className="form-grid cols-2">
          {/* 格式 */}
          <Section title="格式">
            <Seg
              value={options.format}
              options={(Object.keys(FORMAT_META) as ExportFormat[]).map((format) => ({
                value: format,
                label: FORMAT_META[format].shortLabel,
              }))}
              onChange={setFormat}
            />
            <div className="hint">{formatHint}</div>
            {options.format === 'pdf' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span className="chip active">{vectorPdf ? '真矢量 PDF（保留缩放路径 + 印前框）' : '图像型 PDF（非矢量文字）'}</span>
                  <span className="chip">{pdfColorSpace === 'cmyk' && !vectorPdf ? 'DeviceCMYK · 无 ICC' : 'DeviceRGB · 无 ICC'}</span>
                </div>
                <CheckRow
                  checked={vectorPdf}
                  onChange={setVectorPdf}
                  label="启用真矢量 PDF 输出"
                  hint="保留可无限缩放的矢量路径与 TrimBox/BleedBox；导出时会自动在副本上将文字转曲防中文乱码（原稿文字保持可编辑）。"
                />
                {!vectorPdf && (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span className="hint">色彩空间</span>
                      <Seg
                        value={pdfColorSpace}
                        options={[
                          { value: 'rgb' as PdfColorSpace, label: 'RGB（屏幕/数码印刷）' },
                          { value: 'cmyk' as PdfColorSpace, label: 'CMYK（胶印，无 ICC）' },
                        ]}
                        onChange={setPdfColorSpace}
                      />
                    </div>
                    {pdfColorSpace === 'cmyk' ? (
                      <div className="hint" style={{ color: 'var(--warn)' }}>
                        DeviceCMYK 直接输出，未嵌入 ICC 色彩配置，不同印刷厂的显色可能不一致；需要色彩管理请走 ICC 流程。
                      </div>
                    ) : (
                      <div className="hint">DeviceRGB 输出，屏幕/数码印刷直接可用；不嵌入 ICC 色彩配置。</div>
                    )}
                  </>
                )}
              </div>
            )}
            {options.format === 'dxf' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span className="chip active">
                    {dxfVersion === 'R2000' ? 'R2000 (AC1015 · LWPOLYLINE + ELLIPSE)' : 'R12 (AC1009 · 激光/雕刻机最大兼容)'}
                  </span>
                  <span className="chip">原生 CIRCLE · 圆角 bulge · 0.05mm 曲线容差</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span className="hint">CAD 版本</span>
                  <Seg<DxfVersion>
                    value={dxfVersion}
                    options={[
                      { value: 'R12', label: 'DXF R12（最大兼容）' },
                      { value: 'R2000', label: 'DXF R2000（轻量现代）' },
                    ]}
                    onChange={setDxfVersion}
                  />
                </div>
                <CheckRow
                  checked={dxfCutOnly}
                  onChange={setDxfCutOnly}
                  label="仅导出刀版 / 折痕 / 雕刻 / 专色工艺层"
                  hint="只输出 CUTCONTOUR / SCORE / ENGRAVE / REGMARK 及专色路径；未勾选时自动将文字转曲（含 OTF/Kerning）并输出全量矢量切割路径。"
                />
                {!dxfCutOnly && (
                  <CheckRow
                    checked={dxfIncludeArtboard}
                    onChange={setDxfIncludeArtboard}
                    label="附加画板参考外框（ARTBOARD 图层）"
                    hint="便于在 AutoCAD / CorelDRAW 中快速校对成品尺寸与裁切边距。"
                  />
                )}
              </div>
            )}
            {options.format === 'jpg' && <div className="hint">JPG 为有损压缩（质量 92%），透明区域自动填白。</div>}
          </Section>

          {/* 尺寸与精度 */}
          <Section title="尺寸与精度" hint="倍率 × DPI 共同决定输出像素">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Seg
                value={String(options.scale)}
                options={SCALE_OPTIONS.map((scale) => ({ value: String(scale), label: `${scale}x` }))}
                onChange={(value) => update('scale', Number(value))}
              />
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="hint">DPI</span>
                <input
                  className="input"
                  type="number"
                  min={DPI_MIN}
                  max={DPI_MAX}
                  step={1}
                  value={dpiText}
                  onChange={(event) => applyDpiText(event.target.value)}
                  onBlur={commitDpi}
                  style={{ width: 92, height: 30 }}
                  aria-label="输出 DPI"
                />
              </div>
            </div>
            <div className="chip-row">
              {[72, 150, 300, 600].map((presetDpi) => (
                <button
                  key={presetDpi}
                  className={`chip ${options.dpi === presetDpi ? 'active' : ''}`}
                  style={{ border: 0, cursor: 'pointer' }}
                  onClick={() => {
                    update('dpi', presetDpi);
                    setDpiText(String(presetDpi));
                  }}
                  title={`输出 ${presetDpi} DPI`}
                >
                  {presetDpi}
                </button>
              ))}
              <span className="hint" style={{ alignSelf: 'center' }}>
                {isPxDoc
                  ? `px 稿默认 96 DPI（1x = 文档像素），可填 ${DPI_MIN}–${DPI_MAX}`
                  : `默认文档 DPI ${clampDpi(doc.canvas.dpi || 300)}，可填 ${DPI_MIN}–${DPI_MAX}`}
              </span>
            </div>
            {sizeInfo && (
              <div
                style={{
                  border: '1px solid var(--line)',
                  background: 'var(--glass)',
                  borderRadius: 8,
                  padding: '9px 11px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                  fontSize: 12.3,
                  color: 'var(--ink-2)',
                }}
              >
                <div>
                  输出像素 <b>{sizeInfo.width} × {sizeInfo.height} px</b>
                  {sizeInfo.withBleed ? '（含出血）' : ''}
                  {sizeInfo.withBleed ? `，成品 ${sizeInfo.innerWidth} × ${sizeInfo.innerHeight} px` : ''}
                </div>
                <div>
                  物理尺寸 {sizeInfo.mmWidth.toFixed(1)} × {sizeInfo.mmHeight.toFixed(1)} mm · 按 {options.dpi} DPI 换算
                  {isPxDoc ? '（px 稿，物理尺寸随 DPI 变化）' : ''}
                </div>
                {isPxDoc && Math.max(doc.canvas.width, doc.canvas.height) >= 2000 ? (
                  <div className="hint" style={{ marginTop: 4 }}>
                    这是 px 单位稿件：要按 350×120cm 这类物理尺寸交付，建议新建时选 mm 单位，否则尺寸会随 DPI 变化。
                  </div>
                ) : null}
                {options.format === 'pdf' && (
                  <div>
                    PDF 页面 {sizeInfo.widthPt.toFixed(1)} × {sizeInfo.heightPt.toFixed(1)} pt
                    （{sizeInfo.mmWidth.toFixed(1)} × {sizeInfo.mmHeight.toFixed(1)} mm）
                  </div>
                )}
                <div className="hint">预计体积 {estimateText}（按内容复杂度估算区间，{planned.length} 个文件）</div>
              </div>
            )}
          </Section>
        </div>

        <div className="form-grid cols-2">
          {/* 范围 */}
          <Section title="范围" hint={selectionAvailable ? `已选中 ${selectedNodes?.length ?? 0} 个对象` : '选中对象后可导出选区'}>
            <Seg value={effectiveRange} options={rangeOptions} onChange={(value) => update('range', value)} />
            {effectiveRange === 'page' && pageCount > 1 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="hint">当前画板</span>
                <CustomSelect
                  size="sm"
                  ariaLabel="选择当前画板"
                  style={{ width: 180 }}
                  value={String(pageIndex)}
                  options={doc.pages.map((page, index) => ({
                    value: String(index),
                    label: `${index + 1}. ${pageTitle(page, index)}`,
                  }))}
                  onChange={(v) => update('pageIndex', Number(v))}
                />
              </div>
            )}
            {effectiveRange === 'all' && (
              <div className="hint">
                共 {planned.length} 个画板，逐个导出后打包为 ZIP
                {batchEnabled && batchAvailable ? '（批量模式：每个设计稿内的全部画板）' : ''}.
              </div>
            )}
            {effectiveRange === 'selection' && (
              <div className="hint">只导出选中对象：画板尺寸取选区包围盒向外取整，背景跟随透明背景选项。</div>
            )}
          </Section>

          {/* 选项 */}
          <Section title="选项">
            <CheckRow
              checked={options.withBleed}
              onChange={(next) => update('withBleed', next)}
              label="包含出血"
              hint={`文档出血 ${doc.canvas.bleed ?? 0} 单位；出血会画在成品尺寸之外`}
            />
            <CheckRow
              checked={options.cropMarks}
              onChange={(next) => update('cropMarks', next)}
              label="绘制裁切线"
              hint="裁切线画在出血区，需要配合包含出血"
            />
            <CheckRow
              checked={options.transparent}
              onChange={(next) => update('transparent', next)}
              disabled={options.format !== 'png' && options.format !== 'svg'}
              label="透明背景"
              hint={
                options.format === 'png' || options.format === 'svg'
                  ? '仅 PNG / SVG 有效；画板背景将被移除'
                  : '仅 PNG / SVG 有效，JPG / PDF 自动铺白底'
              }
            />
            {outlineAvailable && (
              <CheckRow
                checked={outlineEnabled}
                onChange={setOutlineEnabled}
                disabled={busy}
                label="文字转曲（推荐用于印刷交付）"
                hint="转曲后文字不可再编辑，但不会再因缺字体跑版；支持 TTF/OTF/TTC 多字面与 GPOS/kern 字距调整。"
              />
            )}
            {outlineActive && outlineProgress && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span className="hint">
                  正在把文字转成轮廓 {outlineProgress.done}/{outlineProgress.total} 个节点…
                </span>
                <ProgressBar value={outlineProgress.total > 0 ? outlineProgress.done / outlineProgress.total : 0} />
              </div>
            )}
          </Section>
        </div>

        {/* 输出预览 */}
        <Section title="输出预览" hint={`共 ${planned.length} 个文件`}>
          <div
            style={{
              border: '1px solid var(--line)',
              borderRadius: 8,
              padding: '8px 11px',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              fontSize: 12.3,
              color: 'var(--ink-2)',
            }}
          >
            {planned.length === 0 ? (
              <span className="hint">当前范围没有可输出的文件。</span>
            ) : (
              <>
                {planned.slice(0, 5).map((item) => (
                  <div key={item.filename} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.filename}
                    </span>
                    <span className="hint" style={{ flex: 'none' }}>
                      {item.width}×{item.height} · {estimateText === '' ? '' : item.estimatedMin === item.estimatedMax ? formatBytes(item.estimatedBytes) : `${formatBytes(item.estimatedMin)} ~ ${formatBytes(item.estimatedMax)}`}
                    </span>
                  </div>
                ))}
                {planned.length > 5 && <span className="hint">…另有 {planned.length - 5} 个文件</span>}
              </>
            )}
          </div>
        </Section>

        {/* 多设计批量 */}
        {batchAvailable && (
          <Section title="多设计批量导出" hint="外部传入的设计稿列表">
            <CheckRow
              checked={batchEnabled}
              onChange={setBatchEnabled}
              label={`把 ${batchDesigns?.length ?? 0} 个设计稿一起导出`}
              hint="逐项导出后统一打包 ZIP；印前检查只覆盖当前设计稿。"
            />
            {batchEnabled && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, border: '1px solid var(--line)', borderRadius: 8, padding: '8px 11px' }}>
                {(batchDesigns ?? []).map((design) => (
                  <div key={design.id} style={{ display: 'flex', gap: 8, fontSize: 12.3, color: 'var(--ink-2)' }}>
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{design.name}</span>
                    <span className="hint" style={{ flex: 'none' }}>{design.doc.pages.length} 个画板</span>
                  </div>
                ))}
              </div>
            )}
          </Section>
        )}

        {/* 预设 */}
        <Section title="导出预设" hint="保存在本机浏览器 localStorage">
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              className="input"
              placeholder="预设名称，如「印刷 300DPI」"
              value={presetName}
              onChange={(event) => setPresetName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && presetName.trim()) handleSavePreset();
              }}
              style={{ flex: 1 }}
              maxLength={40}
            />
            <button className="btn" onClick={handleSavePreset} disabled={!presetName.trim()}>
              保存当前选项
            </button>
          </div>
          {presets.length === 0 ? (
            <span className="hint">还没有预设；调好参数后保存，下次可一键套用。</span>
          ) : (
            <div className="chip-row">
              {presets.map((preset) => (
                <span key={preset.id} className="chip" style={{ gap: 4, height: 27 }}>
                  <button
                    className="btn btn-ghost btn-sm"
                    style={{ height: 23, padding: '0 5px', fontWeight: 600 }}
                    onClick={() => handleApplyPreset(preset)}
                    title={`套用：${FORMAT_META[preset.options.format].shortLabel} / ${preset.options.dpi} DPI / ${preset.options.scale}x`}
                  >
                    {preset.name}
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    style={{ height: 23, padding: '0 4px', color: 'var(--muted)' }}
                    onClick={() => handleDeletePreset(preset.id)}
                    aria-label={`删除预设 ${preset.name}`}
                    title="删除预设"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </Section>

        {/* 印前检查 */}
        <Section title="印前检查" hint="修改选项后自动重新检查">
          <PreflightPanel
            issues={preflightIssues}
            running={preflightRunning}
            onLocate={onLocate}
            onReplaceFont={
              onReplaceFont
                ? (req) => {
                    onReplaceFont(req);
                    setNotice({
                      kind: 'ok',
                      text: req.applyAll
                        ? `已将全稿同字体文本一键替换为「${req.toLabel}」，印前检查正在重新验证…`
                        : `已将该文本字体替换为「${req.toLabel}」，印前检查正在重新验证…`,
                    });
                  }
                : undefined
            }
          />
          {!preflightRunning && preflightErrors > 0 && (
            <div className="hint" style={{ color: 'var(--danger)' }}>
              存在 {preflightErrors} 项错误、{preflightWarns} 项警告；仍可导出，但建议先处理。
            </div>
          )}
        </Section>

        {/* 队列 */}
        {queueStates && queueStates.length > 0 && (
          <Section title="导出队列" hint={`${doneCount}/${queueStates.length} 完成`}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {queueStates.map((task) => {
                const meta = TASK_STATUS_META[task.status];
                return (
                  <div key={task.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.4 }}>
                      <StatusDot status={task.status} />
                      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{task.label}</span>
                      <span style={{ color: meta.color, flex: 'none', fontSize: 12 }}>{meta.label}</span>
                      {task.status === 'error' && (
                        <button className="btn btn-sm" onClick={() => void retryTask(task.id)} disabled={busy}>
                          重试
                        </button>
                      )}
                    </div>
                    {task.status === 'running' && <ProgressBar value={task.progress} />}
                    {task.error && <div style={{ fontSize: 11.8, color: 'var(--danger)', lineHeight: 1.5 }}>{task.error}</div>}
                  </div>
                );
              })}
            </div>
            {runWarnings.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                {runWarnings.slice(0, 4).map((warning) => (
                  <span key={warning} className="hint" style={{ color: 'var(--warn)' }}>
                    · {warning}
                  </span>
                ))}
              </div>
            )}
          </Section>
        )}
      </div>
      </div>
    </Modal>
  );
}

function uniqueWarnings(artifacts: ExportArtifact[]): string[] {
  return [...new Set(artifacts.flatMap((artifact) => artifact.warnings ?? []))].slice(0, 12);
}
