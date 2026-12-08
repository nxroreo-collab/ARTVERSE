import { useEffect, useState } from 'react';
import { Modal } from '../components/ui.tsx';
import { t } from '../lib/i18n.ts';
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTIONS,
  SHORTCUT_GROUP_LABELS,
  SHORTCUT_GROUP_ORDER,
  formatShortcut,
  getShortcuts,
  resolveShortcutLabel,
  subscribeShortcuts,
} from '../lib/prefs.ts';

interface Props {
  onClose: () => void;
}

/** 纯鼠标 / 拖拽类画布交互手势（键盘快捷键已全部统一收归注册中心） */
const GESTURE_HINTS: { label: string; keys: string }[] = [
  { label: '拖拽本地图片 / SVG / DXF / 源文件直接导入', keys: '拖拽到画布' },
  { label: '方向键微移选中对象（1px / 10px）', keys: '↑↓←→ / Shift+方向键' },
  { label: '等比缩放 / 15° 吸附旋转 / 水平垂直轴向约束', keys: 'Shift + 拖拽' },
  { label: '快速拖拽复制对象 / 绕中心缩放或绘制', keys: 'Alt + 拖拽' },
  { label: '悬停实时测量与相邻对象/画板的间距', keys: 'Alt + 悬停' },
  { label: '临时抓手平移画布', keys: 'Space + 拖拽' },
  { label: '光标锚定缩放画布', keys: 'Ctrl + 滚轮' },
  { label: '从标尺拖出参考线（拖回标尺删除）', keys: '拖拽标尺' },
  { label: '拖出自定义标尺零点（双击复位）', keys: '拖拽标尺左上角' },
  { label: '钢笔拉出三次贝塞尔曲线控制柄', keys: '钢笔按住拖拽' },
  { label: '唤出 CAD 命令行输入（与画布快捷键分离）', keys: '/' },
  { label: 'CAD 对象捕捉 / 网格 / 正交 / 极轴开关', keys: 'F3 / F7 / F8 / F10' },
];

export function ShortcutsModal({ onClose }: Props) {
  const [, setVersion] = useState(0);
  useEffect(() => subscribeShortcuts(() => setVersion((v) => v + 1)), []);

  const map = getShortcuts();

  return (
    <Modal title="快捷键速查" wide onClose={onClose}>
      <div className="shortcuts-grid">
        {SHORTCUT_GROUP_ORDER.map((group) => {
          const items = SHORTCUT_ACTIONS.filter((a) => a.group === group);
          if (items.length === 0) return null;
          return (
            <section key={group} className="shortcuts-group">
              <h4>{t(SHORTCUT_GROUP_LABELS[group])}</h4>
              <div className="shortcuts-list">
                {items.map((item) => (
                  <div key={item.id} className="shortcut-row">
                    <span>{resolveShortcutLabel(item, t)}</span>
                    <kbd>{formatShortcut(map[item.id] ?? DEFAULT_SHORTCUTS[item.id] ?? '')}</kbd>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
      <section className="shortcuts-group" style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--c-line)' }}>
        <h4>画布交互手势与辅助键</h4>
        <div className="shortcuts-list shortcuts-list-2col">
          {GESTURE_HINTS.map((item) => (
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
