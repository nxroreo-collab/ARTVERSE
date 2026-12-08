/**
 * 印前检查结果面板：按 error / warn / info 分组展示，元素级问题支持「定位到元素」。
 *
 * 只负责展示，不跑检查（检查在 ExportDialog 里自动触发）。
 */
import { useMemo, useState } from 'react';
import type { PreflightIssue, PreflightLevel } from '../export/preflight.ts';

export interface FontReplaceRequest {
  nodeId?: string;
  fromFamily: string;
  toFamily: string;
  toLabel: string;
  applyAll: boolean;
}

interface LevelMeta {
  label: string;
  color: string;
  bg: string;
  mark: string;
}

const LEVEL_META: Record<PreflightLevel, LevelMeta> = {
  error: { label: '错误', color: 'var(--danger)', bg: 'var(--danger-weak)', mark: '✕' },
  warn: { label: '警告', color: 'var(--warn)', bg: 'var(--warn-weak)', mark: '!' },
  info: { label: '提示', color: 'var(--brand-ink)', bg: 'var(--brand-weak)', mark: 'i' },
};

const LEVELS: PreflightLevel[] = ['error', 'warn', 'info'];

export function PreflightPanel({
  issues,
  running,
  onLocate,
  onReplaceFont,
}: {
  issues: PreflightIssue[];
  running?: boolean;
  onLocate?: (nodeId: string) => void;
  onReplaceFont?: (req: FontReplaceRequest) => void;
}) {
  const [selectedTargets, setSelectedTargets] = useState<Record<string, string>>({});
  const groups = useMemo(
    () =>
      LEVELS.map((level) => ({
        level,
        meta: LEVEL_META[level],
        items: issues.filter((item) => item.level === level),
      })).filter((group) => group.items.length > 0),
    [issues],
  );

  const counts = useMemo(
    () => ({
      error: issues.filter((item) => item.level === 'error').length,
      warn: issues.filter((item) => item.level === 'warn').length,
      info: issues.filter((item) => item.level === 'info').length,
    }),
    [issues],
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink-2)' }}>印前检查</span>
        {running ? (
          <span className="hint" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span className="spinner" style={{ width: 12, height: 12 }} /> 正在检查…
          </span>
        ) : (
          <>
            <span className="chip" style={{ color: 'var(--danger)', background: 'var(--danger-weak)' }}>
              错误 {counts.error}
            </span>
            <span className="chip" style={{ color: 'var(--warn)', background: 'var(--warn-weak)' }}>
              警告 {counts.warn}
            </span>
            <span className="chip" style={{ color: 'var(--brand-ink)', background: 'var(--brand-weak)' }}>
              提示 {counts.info}
            </span>
          </>
        )}
      </div>

      {!running && issues.length === 0 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '9px 11px',
            borderRadius: 8,
            background: 'var(--ok-weak)',
            color: 'var(--ok)',
            fontSize: 12.5,
          }}
        >
          <span style={{ fontWeight: 700 }}>✓</span> 未发现明显问题，可以导出。
        </div>
      )}

      {issues.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 260, overflowY: 'auto', paddingRight: 2 }}>
          {groups.map((group) => (
            <div key={group.level} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: group.meta.color }}>
                <span
                  style={{
                    width: 16,
                    height: 16,
                    borderRadius: 999,
                    background: group.meta.bg,
                    color: group.meta.color,
                    display: 'inline-grid',
                    placeItems: 'center',
                    fontSize: 10.5,
                    fontWeight: 700,
                    flex: 'none',
                  }}
                >
                  {group.meta.mark}
                </span>
                {group.meta.label}（{group.items.length}）
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {group.items.map((item, index) => {
                  const rowKey = `${item.code}-${item.nodeId ?? 'page'}-${index}`;
                  const fix = item.fontFix;
                  const candidates = fix?.suggestedFonts ?? [];
                  const chosenFamily =
                    selectedTargets[rowKey] && candidates.some((c) => c.fontFamily === selectedTargets[rowKey])
                      ? selectedTargets[rowKey]
                      : (candidates[0]?.fontFamily ?? '');
                  const chosenOption = candidates.find((c) => c.fontFamily === chosenFamily) ?? candidates[0];

                  return (
                    <div
                      key={rowKey}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        padding: '6px 8px',
                        borderRadius: 7,
                        background: 'var(--c-surface-2)',
                        border: '1px solid var(--line)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                        <div style={{ flex: 1, fontSize: 12.3, lineHeight: 1.55, color: 'var(--ink-2)' }}>{item.message}</div>
                        {item.nodeId && onLocate && (
                          <button
                            className="btn btn-sm"
                            onClick={() => onLocate(item.nodeId as string)}
                            title="在画布中选中并定位到该元素"
                            style={{ flex: 'none' }}
                          >
                            定位
                          </button>
                        )}
                      </div>
                      {fix && onReplaceFont && candidates.length > 0 && chosenOption && (
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            flexWrap: 'wrap',
                            paddingTop: 5,
                            borderTop: '1px dashed var(--line)',
                          }}
                        >
                          <span className="hint" style={{ fontSize: 11.2, flex: 'none' }}>
                            一键替换：
                          </span>
                          <select
                            aria-label="选择替代字体"
                            value={chosenOption.fontFamily}
                            onChange={(e) =>
                              setSelectedTargets((prev) => ({
                                ...prev,
                                [rowKey]: e.target.value,
                              }))
                            }
                            style={{
                              height: 24,
                              fontSize: 11.5,
                              borderRadius: 5,
                              border: '1px solid var(--line)',
                              background: 'var(--c-surface)',
                              color: 'var(--ink)',
                              padding: '0 6px',
                              maxWidth: 190,
                            }}
                          >
                            {candidates.map((cand) => (
                              <option key={cand.fontFamily} value={cand.fontFamily}>
                                {cand.name}
                                {cand.format ? ` (${cand.format.toUpperCase()})` : ''}
                                {cand.hasKerning ? ' · 字距' : ''}
                              </option>
                            ))}
                          </select>
                          {item.nodeId && (
                            <button
                              className="btn btn-sm"
                              style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
                              onClick={() =>
                                onReplaceFont({
                                  nodeId: item.nodeId,
                                  fromFamily: fix.currentFamily,
                                  toFamily: chosenOption.fontFamily,
                                  toLabel: chosenOption.name,
                                  applyAll: false,
                                })
                              }
                            >
                              替换此项
                            </button>
                          )}
                          <button
                            className="btn btn-sm"
                            style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
                            title="将整份文档中使用相同字体的文本全部替换为所选字体（支持 Ctrl+Z 撤销）"
                            onClick={() =>
                              onReplaceFont({
                                nodeId: item.nodeId,
                                fromFamily: fix.currentFamily,
                                toFamily: chosenOption.fontFamily,
                                toLabel: chosenOption.name,
                                applyAll: true,
                              })
                            }
                          >
                            全稿替换
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
