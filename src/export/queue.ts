/**
 * 导出任务队列：批量导出时逐项串行处理，暴露可订阅的状态列表。
 *
 * 只负责「排队 + 状态 + 失败重试」，不关心具体格式：
 * 每个任务通过 `run(reportProgress)` 返回一个产物，队列负责收集产物供 ZIP 打包。
 */
import type { ExportArtifact } from './types.ts';

export type ExportTaskStatus = 'pending' | 'running' | 'done' | 'error';

export interface ExportTaskState {
  id: string;
  label: string;
  status: ExportTaskStatus;
  /** 0–1 */
  progress: number;
  error?: string;
}

export interface ExportTaskDefinition {
  id: string;
  label: string;
  run: (reportProgress: (progress: number) => void) => Promise<ExportArtifact>;
}

export type ExportQueueListener = (snapshot: ExportTaskState[]) => void;

export class ExportQueue {
  private readonly definitions: ExportTaskDefinition[];
  private readonly states: ExportTaskState[];
  private readonly collected = new Map<string, ExportArtifact[]>();
  private readonly listeners = new Set<ExportQueueListener>();
  private busy = false;

  constructor(definitions: ExportTaskDefinition[]) {
    this.definitions = definitions;
    this.states = definitions.map((definition) => ({
      id: definition.id,
      label: definition.label,
      status: 'pending',
      progress: 0,
    }));
  }

  get snapshot(): ExportTaskState[] {
    return this.states.map((state) => ({ ...state }));
  }

  /** 按任务顺序拉平所有已成功产物 */
  get artifacts(): ExportArtifact[] {
    return this.definitions.flatMap((definition) => this.collected.get(definition.id) ?? []);
  }

  get errors(): ExportTaskState[] {
    return this.snapshot.filter((state) => state.status === 'error');
  }

  /** 总进度：已完成任务算 1，运行中任务按内部进度，未开始算 0 */
  get overallProgress(): number {
    if (this.states.length === 0) return 0;
    const sum = this.states.reduce((total, state) => {
      if (state.status === 'done') return total + 1;
      if (state.status === 'running') return total + state.progress;
      return total;
    }, 0);
    return sum / this.states.length;
  }

  get isRunning(): boolean {
    return this.busy;
  }

  subscribe(listener: ExportQueueListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  artifactsFor(taskId: string): ExportArtifact[] {
    return this.collected.get(taskId) ?? [];
  }

  /** 串行跑完所有尚未成功的任务（已有 done/error 的会跳过，error 需显式 retry） */
  async runAll(): Promise<ExportTaskState[]> {
    if (this.busy) return this.snapshot;
    this.busy = true;
    try {
      for (const definition of this.definitions) {
        const state = this.findState(definition.id);
        if (state.status !== 'pending') continue;
        await this.execute(definition.id);
      }
    } finally {
      this.busy = false;
      this.emit();
    }
    return this.snapshot;
  }

  /** 重试单个失败任务 */
  async retry(taskId: string): Promise<ExportTaskState | null> {
    const state = this.findState(taskId);
    if (state.status === 'running') return { ...state };
    if (this.busy) return null;
    const definition = this.definitions.find((item) => item.id === taskId);
    if (!definition) return null;
    this.busy = true;
    try {
      await this.execute(taskId);
    } finally {
      this.busy = false;
      this.emit();
    }
    return this.findState(taskId);
  }

  private findState(taskId: string): ExportTaskState {
    const state = this.states.find((item) => item.id === taskId);
    if (!state) throw new Error(`未知导出任务：${taskId}`);
    return state;
  }

  private report(taskId: string, progress: number): void {
    const state = this.findState(taskId);
    state.progress = Math.min(1, Math.max(0, progress));
    this.emit();
  }

  private async execute(taskId: string): Promise<void> {
    const definition = this.definitions.find((item) => item.id === taskId);
    const state = this.findState(taskId);
    if (!definition) return;
    this.collected.delete(taskId);
    state.status = 'running';
    state.progress = 0;
    delete state.error;
    this.emit();
    try {
      const artifact = await definition.run((progress) => this.report(taskId, progress));
      this.collected.set(taskId, [artifact]);
      state.status = 'done';
      state.progress = 1;
    } catch (err) {
      state.status = 'error';
      state.progress = 0;
      state.error = err instanceof Error ? err.message : String(err);
    }
    this.emit();
  }

  private emit(): void {
    const snapshot = this.snapshot;
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // 单个订阅者报错不影响队列
      }
    }
  }
}

export function createExportQueue(definitions: ExportTaskDefinition[]): ExportQueue {
  return new ExportQueue(definitions);
}
