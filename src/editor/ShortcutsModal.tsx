import { Modal } from '../components/ui.tsx';
import { t } from '../lib/i18n.ts';
import { DEFAULT_SHORTCUTS, formatShortcut, getShortcuts, SHORTCUT_ACTIONS, SHORTCUT_GROUP_LABELS } from '../lib/prefs.ts';
import type { ShortcutAction } from '../lib/prefs.ts';

interface Props {
  onClose: () => void;
}

const GROUPS: ShortcutAction['group'][] = ['tools', 'edit', 'view', 'file'];

const STATIC_HINTS: { label: string; keys: string }[] = [
  { label: '等比缩放 / 15° 吸附旋转 / 水平垂直轴向约束', keys: 'Shift + 拖拽' },
  { label: '快速拖拽复制对象 / 绕中心缩放或绘制', keys: 'Alt + 拖拽' },
  { label: '悬停实时测量与相邻对象/画板的间距', keys: 'Alt + 悬停' },
  { label: '临时抓手平移画布', keys: 'Space + 拖拽' },
  { label: '光标锚定缩放画布', keys: 'Ctrl + 滚轮' },
  { label: '拖出自定义标尺零点（双击复位）', keys: '拖拽标尺左上角' },
  { label: '从标尺拖出参考线（拖回标尺删除）', keys: '拖拽标尺' },
  { label: '钢笔拉出三次贝塞尔曲线控制柄', keys: '钢笔按住拖拽' },
  { label: '打开快捷键速查', keys: 'Shift + ?' },
];

export function ShortcutsModal({ onClose }: Props) {
  const map = getShortcuts();

  return (
    <Modal title="快捷键速查" wide onClose={onClose}>
      <div className="shortcuts-grid">
        {GROUPS.map((group) => {
          const items = SHORTCUT_ACTIONS.filter((a) => a.group === group);
          return (
            <section key={group} className="shortcuts-group">
              <h4>{t(SHORTCUT_GROUP_LABELS[group])}</h4>
              <div className="shortcuts-list">
                {items.map((item) => (
                  <div key={item.id} className="shortcut-row">
                    <span>{t(item.labelKey)}</span>
                    <kbd>{formatShortcut(map[item.id] ?? DEFAULT_SHORTCUTS[item.id] ?? '')}</kbd>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
      <section className="shortcuts-group" style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--c-line)' }}>
        <h4>画布交互组合</h4>
        <div className="shortcuts-list shortcuts-list-2col">
          {STATIC_HINTS.map((item) => (
            <div key={item.label} className="shortcut-row">
              <span>{item.label}</span>
              <kbd>{item.keys}</kbd>
            </div>
          ))}
        </div>
      </section>
    </Modal>
  );
}
