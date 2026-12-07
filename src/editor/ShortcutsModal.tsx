import { Modal } from '../components/ui.tsx';
import { t } from '../lib/i18n.ts';
import { DEFAULT_SHORTCUTS, formatShortcut, getShortcuts, SHORTCUT_ACTIONS, SHORTCUT_GROUP_LABELS } from '../lib/prefs.ts';
import type { ShortcutAction } from '../lib/prefs.ts';

interface Props {
  onClose: () => void;
}

const GROUPS: ShortcutAction['group'][] = ['tools', 'edit', 'view', 'file'];

const STATIC_HINTS: { label: string; keys: string }[] = [
  { label: '打开导入中心（图片 / SVG / CAD / 源文件）', keys: 'Ctrl + Shift + I' },
  { label: '粘贴对象 / 系统截图 / SVG 代码 / 外部文本', keys: 'Ctrl + V' },
  { label: '拖拽本地图片 / SVG / DXF / 源文件直接导入', keys: '拖拽到画布' },
  { label: '放大 / 缩小画布视图', keys: 'Ctrl + = / -' },
  { label: '缩放到当前选中对象', keys: 'Ctrl + 2' },
  { label: '删除选中对象（支持 Delete 与退格键）', keys: 'Delete / Backspace' },
  { label: '等比缩放 / 15° 吸附旋转 / 水平垂直轴向约束', keys: 'Shift + 拖拽' },
  { label: '快速拖拽复制对象 / 绕中心缩放或绘制', keys: 'Alt + 拖拽' },
  { label: '悬停实时测量与相邻对象/画板的间距', keys: 'Alt + 悬停' },
  { label: '临时抓手平移画布', keys: 'Space + 拖拽' },
  { label: '光标锚定缩放画布', keys: 'Ctrl + 滚轮' },
  { label: '拖出自定义标尺零点（双击复位）', keys: '拖拽标尺左上角' },
  { label: '从标尺拖出参考线（拖回标尺删除）', keys: '拖拽标尺' },
  { label: '钢笔拉出三次贝塞尔曲线控制柄', keys: '钢笔按住拖拽' },
  { label: 'CAD 精确移动（专业/轻设计模式下，支持选基点 + 锁方向 + 输数值）', keys: 'M' },
  { label: '聚焦底部 CAD 命令条（M/CO/RO/SC/MI/O/C/PL/F/CHA/TR/EX/AA/DI/DIM）', keys: '/' },
  { label: 'CAD 对象特征点捕捉 / 正交锁定 / 极轴追踪开关', keys: 'F3 / F8 / F10' },
  { label: 'CAD 移动锁轴(X/Y) · 多段线弧/线(A/L/U/C) · 画圆直径(D) · 偏移拐角(J)', keys: 'X / Y / A / D / J' },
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
