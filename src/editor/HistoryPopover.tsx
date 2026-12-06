import { Icon } from '../components/ui.tsx';
import type { EditorStore } from './store.ts';

interface Props {
  store: EditorStore;
  onClose: () => void;
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function HistoryPopover({ store, onClose }: Props) {
  const timeline = [...store.pastEntries, store.currentEntry, ...store.futureEntries];
  const currentIndex = store.pastEntries.length;

  return (
    <div className="history-popover" role="dialog" aria-label="编辑历史记录">
      <div className="history-popover-head">
        <span>历史记录（{timeline.length}）</span>
        <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose} aria-label="关闭历史记录">
          <Icon name="x" size={12} />
        </button>
      </div>
      <div className="history-popover-list">
        {timeline.map((item, idx) => {
          const isCurrent = idx === currentIndex;
          const isFuture = idx > currentIndex;
          return (
            <button
              key={`${idx}-${item.at}`}
              type="button"
              className={`history-item ${isCurrent ? 'current' : ''} ${isFuture ? 'future' : ''}`}
              onClick={() => {
                store.jumpToHistory(idx);
                onClose();
              }}
            >
              <span className="history-step-dot" />
              <span className="history-step-label">{item.label}</span>
              <span className="history-step-time">{formatTime(item.at)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
