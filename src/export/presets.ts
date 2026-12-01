/**
 * 导出预设：把常用导出参数存进 localStorage，可命名、套用、删除。
 *
 * 持久化格式带版本号；解析失败或字段非法时静默丢弃坏数据，不让导出面板因此崩溃。
 */
import type { ExportFormat, ExportOptions, ExportPreset, ExportRange } from './types.ts';
import { DPI_MAX, DPI_MIN, clampDpi, clampScale } from './types.ts';

const STORAGE_KEY = 'artverse.export.presets.v1';
const MAX_PRESETS = 40;
const MAX_NAME_LENGTH = 40;

const FORMATS: ExportFormat[] = ['svg', 'png', 'jpg', 'pdf'];
const RANGES: ExportRange[] = ['page', 'all', 'selection'];

function makeId(): string {
  return `preset_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function normalizeOptions(raw: unknown): ExportOptions | null {
  if (!isRecord(raw)) return null;
  const format = FORMATS.includes(raw.format as ExportFormat) ? (raw.format as ExportFormat) : null;
  const range = RANGES.includes(raw.range as ExportRange) ? (raw.range as ExportRange) : null;
  if (!format || !range) return null;
  const dpi = clampDpi(Number(raw.dpi));
  return {
    format,
    range,
    pageIndex: Math.max(0, Math.floor(Number(raw.pageIndex) || 0)),
    scale: clampScale(Number(raw.scale) || 1),
    dpi: Math.min(DPI_MAX, Math.max(DPI_MIN, dpi)),
    withBleed: Boolean(raw.withBleed),
    cropMarks: Boolean(raw.cropMarks),
    // JPG/PDF 不支持透明，存预设时也归一化，避免套用后行为不一致
    transparent: Boolean(raw.transparent) && (format === 'png' || format === 'svg'),
  };
}

function normalizePreset(raw: unknown): ExportPreset | null {
  if (!isRecord(raw)) return null;
  const options = normalizeOptions(raw.options);
  if (!options) return null;
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, MAX_NAME_LENGTH) : '';
  if (!name) return null;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : makeId(),
    name,
    options,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
  };
}

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** 读取全部预设（按创建时间倒序，同名的后写入覆盖） */
export function loadPresets(): ExportPreset[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const presets: ExportPreset[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      const preset = normalizePreset(item);
      if (!preset || seen.has(preset.name)) continue;
      seen.add(preset.name);
      presets.push(preset);
    }
    return presets.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, MAX_PRESETS);
  } catch {
    return [];
  }
}

function persist(presets: ExportPreset[]): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(presets.slice(0, MAX_PRESETS)));
  } catch {
    // 存储配额满 / 隐私模式：静默失败，内存中的预设仍然可用
  }
}

/**
 * 保存预设（同名覆盖）。返回最新列表。
 * @throws 名称为空时抛错，交给 UI 提示。
 */
export function savePreset(name: string, options: ExportOptions, existing?: ExportPreset[]): ExportPreset[] {
  const cleanName = name.trim().slice(0, MAX_NAME_LENGTH);
  if (!cleanName) throw new Error('预设名称不能为空');
  const current = existing ?? loadPresets();
  const others = current.filter((preset) => preset.name !== cleanName);
  const preset: ExportPreset = {
    id: makeId(),
    name: cleanName,
    options: normalizeOptions(options) ?? options,
    createdAt: new Date().toISOString(),
  };
  const next = [preset, ...others].slice(0, MAX_PRESETS);
  persist(next);
  return next;
}

export function deletePreset(id: string, existing?: ExportPreset[]): ExportPreset[] {
  const current = existing ?? loadPresets();
  const next = current.filter((preset) => preset.id !== id);
  persist(next);
  return next;
}

export function clearPresets(): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
