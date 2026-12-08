import { memo, useEffect, useRef, useState } from 'react';
import { Icon } from '../components/ui.tsx';
import { getShortcutDisplay, getShortcuts } from '../lib/prefs.ts';
import { TableGridPicker } from './canvas/TableGridPicker.tsx';
import type { Tool } from './types.ts';

export interface EditorToolDockProps {
  tool: Tool;
  dimMenuOpen: boolean;
  onSelectTool: (t: Tool) => void;
  onInsertTableGrid?: (rows: number, cols: number) => void;
  onToggleDimMenu: () => void;
  onAddDimension: (mode: 'h' | 'v' | 'both' | 'callout') => void;
}

interface SubToolItem {
  tool: Tool;
  icon: string;
  label: string;
  desc: string;
  key: string;
}

interface ToolGroupDef {
  id: string;
  title: string;
  items: SubToolItem[];
}

type DimMode = 'h' | 'v' | 'both' | 'callout';

const TOOL_GROUPS: ToolGroupDef[] = [
  {
    id: 'select',
    title: '选择工具',
    items: [{ tool: 'select', icon: 'cursor', label: '选择 / 移动', desc: '点选、框选与变换对象', key: 'V' }],
  },
  {
    id: 'shapes',
    title: '形状与线条',
    items: [
      { tool: 'rect', icon: 'square', label: '矩形', desc: '单击两步或拖拽绘制矩形', key: 'R' },
      { tool: 'ellipse', icon: 'circle', label: '椭圆', desc: '绘制椭圆与正圆', key: 'O' },
      { tool: 'polygon', icon: 'hexagon', label: '多边形 / 星形', desc: '正多边形与多角星', key: 'Y' },
      { tool: 'line', icon: 'line', label: '直线', desc: '支持正交 (F8) 与定长定角', key: 'L' },
    ],
  },
  {
    id: 'paths',
    title: '路径与矢量',
    items: [
      { tool: 'pen', icon: 'pen', label: '钢笔', desc: '精确贝塞尔曲线与折线', key: 'P' },
      { tool: 'pencil', icon: 'pencil', label: '自由铅笔', desc: '手绘自动拟合平滑路径', key: 'N' },
      { tool: 'shapebuilder', icon: 'layers', label: '形状生成器', desc: '划过合并 / Alt 扣除区域', key: 'S' },
    ],
  },
  {
    id: 'brushes',
    title: '画笔与像素',
    items: [
      { tool: 'brush', icon: 'brush', label: '压感矢量画笔', desc: '有机变宽矢量笔触', key: 'B' },
      { tool: 'pixelBrush', icon: 'palette', label: '像素画笔', desc: '原生像素层自由涂绘', key: 'M' },
      { tool: 'pixelEraser', icon: 'eraser', label: '像素橡皮擦', desc: '擦除像素绘图层内容', key: 'E' },
    ],
  },
  {
    id: 'text',
    title: '文字工具',
    items: [{ tool: 'text', icon: 'text', label: '文字', desc: 'Word 式富文本编辑与排版', key: 'T' }],
  },
];

const MEDIA_GROUP: SubToolItem[] = [
  { tool: 'image', icon: 'image', label: '图片占位框', desc: '绘制图片容器框', key: 'I' },
  { tool: 'eyedropper', icon: 'eyedropper', label: '吸管取色', desc: '拾取画布任意颜色', key: 'K' },
];

const DIM_ITEMS: { mode: DimMode; label: string; desc: string; key: string }[] = [
  { mode: 'both', label: '水平 + 垂直双向标注', desc: '一键生成双轴工程标注', key: 'DIM' },
  { mode: 'h', label: '水平尺寸标注', desc: '标注对象或画板水平宽度', key: 'DLI' },
  { mode: 'v', label: '垂直尺寸标注', desc: '标注对象或画板垂直高度', key: 'DIMV' },
  { mode: 'callout', label: '工艺引出线标注', desc: '添加材质/工艺说明引线', key: '' },
];

const REMEMBER_KEY = 'artverse.psDock.activeTools.v2';
const LONG_PRESS_MS = 280;

function loadRemembered(): Record<string, string> {
  try {
    const raw = localStorage.getItem(REMEMBER_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function saveRemembered(next: Record<string, string>): void {
  try {
    localStorage.setItem(REMEMBER_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

/**
 * 画布底部中央悬浮工具坞（纯正 Photoshop 点按/长按逻辑）：
 * - 短按（点按）：立即选中/执行该槽位当前显示的功能，绝不误弹子菜单
 * - 长按（按住 280ms）或右键：平滑展开该分组的子工具菜单（支持按住滑选松手即切）
 */
export const EditorToolDock = memo(function EditorToolDock({
  tool,
  dimMenuOpen,
  onSelectTool,
  onInsertTableGrid,
  onToggleDimMenu,
  onAddDimension,
}: EditorToolDockProps) {
  const dockRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const pressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const longPressOpenedRef = useRef(false);

  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [holdingId, setHoldingId] = useState<string | null>(null);
  const [remembered, setRemembered] = useState<Record<string, string>>(() => loadRemembered());
  const shortcutMap = getShortcuts();
  const toolKey = (id: Tool, fallback: string) => getShortcutDisplay(id, shortcutMap) || fallback;

  // 外部通过快捷键或命令切换工具时，同步记忆该分组最近使用的子工具
  useEffect(() => {
    for (const g of TOOL_GROUPS) {
      if (g.items.length > 1 && g.items.some((it) => it.tool === tool)) {
        setRemembered((prev) => {
          if (prev[g.id] === tool) return prev;
          const next = { ...prev, [g.id]: tool };
          saveRemembered(next);
          return next;
        });
      }
    }
    if (MEDIA_GROUP.some((it) => it.tool === tool)) {
      setRemembered((prev) => {
        if (prev.media === tool) return prev;
        const next = { ...prev, media: tool };
        saveRemembered(next);
        return next;
      });
    }
  }, [tool]);

  // 同步外部 dimMenuOpen
  const effectiveOpenMenu = dimMenuOpen ? 'dim' : openMenu;

  const closeAllMenus = () => {
    setOpenMenu(null);
    if (dimMenuOpen) onToggleDimMenu();
  };

  // 点击工具坞外部或按 Esc 关闭弹出菜单
  useEffect(() => {
    if (!effectiveOpenMenu) return;
    const onDown = (e: PointerEvent) => {
      if (dockRef.current && dockRef.current.contains(e.target as Node)) return;
      setOpenMenu(null);
      if (dimMenuOpen) onToggleDimMenu();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenu(null);
        if (dimMenuOpen) onToggleDimMenu();
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [dimMenuOpen, effectiveOpenMenu, onToggleDimMenu]);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  const cancelHold = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pressOriginRef.current = null;
    setHoldingId(null);
  };

  const beginHold = (e: React.PointerEvent, menuId: string) => {
    if (e.button !== 0) return;
    cancelHold();
    longPressOpenedRef.current = false;
    pressOriginRef.current = { x: e.clientX, y: e.clientY };
    setHoldingId(menuId);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      longPressOpenedRef.current = true;
      setHoldingId(null);
      if (menuId === 'dim') {
        setOpenMenu(null);
        if (!dimMenuOpen) onToggleDimMenu();
      } else {
        if (dimMenuOpen) onToggleDimMenu();
        setOpenMenu(menuId);
      }
    }, LONG_PRESS_MS);
  };

  const handleHoldMove = (e: React.PointerEvent) => {
    const origin = pressOriginRef.current;
    if (!origin || timerRef.current === null) return;
    if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 8) {
      cancelHold();
    }
  };

  const openMenuByRightClick = (e: React.MouseEvent, menuId: string) => {
    e.preventDefault();
    cancelHold();
    if (menuId === 'dim') {
      setOpenMenu(null);
      onToggleDimMenu();
    } else {
      if (dimMenuOpen) onToggleDimMenu();
      setOpenMenu((prev) => (prev === menuId ? null : menuId));
    }
  };

  const pickGroupTool = (groupId: string, nextTool: Tool) => {
    setRemembered((prev) => {
      const next = { ...prev, [groupId]: nextTool };
      saveRemembered(next);
      return next;
    });
    onSelectTool(nextTool);
    closeAllMenus();
  };

  const pickDimMode = (mode: DimMode) => {
    setRemembered((prev) => {
      const next = { ...prev, dim: mode };
      saveRemembered(next);
      return next;
    });
    setOpenMenu(null);
    onAddDimension(mode);
  };

  const activeMediaItem =
    MEDIA_GROUP.find((m) => m.tool === tool) ??
    MEDIA_GROUP.find((m) => m.tool === remembered.media) ??
    MEDIA_GROUP[0];
  const isMediaActive = MEDIA_GROUP.some((m) => m.tool === tool);

  const activeDimMode: DimMode =
    (DIM_ITEMS.find((d) => d.mode === remembered.dim)?.mode as DimMode | undefined) ?? 'both';
  const activeDimLabel = DIM_ITEMS.find((d) => d.mode === activeDimMode)?.label ?? '工程尺寸标注';

  return (
    <div
      ref={dockRef}
      className="floating-tool-dock ps-tool-dock"
      role="toolbar"
      aria-label="绘图工具"
      onPointerDown={(e) => e.stopPropagation()}
    >
      {TOOL_GROUPS.map((group, idx) => {
        const isMulti = group.items.length > 1;
        const activeInGroup = group.items.find((it) => it.tool === tool);
        const currentItem =
          activeInGroup ??
          group.items.find((it) => it.tool === remembered[group.id]) ??
          group.items[0];
        const isActive = Boolean(activeInGroup);
        const isOpen = effectiveOpenMenu === group.id;
        const isHolding = holdingId === group.id;

        return (
          <div key={group.id} className="ps-tool-slot">
            {(idx === 1 || group.id === 'text') && <span className="dock-sep" />}
            <button
              type="button"
              className={`tool-btn${isActive ? ' active' : ''}${isMulti ? ' has-sub' : ''}${isOpen ? ' menu-open' : ''}${isHolding ? ' is-holding' : ''}`}
              aria-expanded={isMulti ? isOpen : undefined}
              title={
                isMulti
                  ? `${currentItem.label} (${toolKey(currentItem.tool, currentItem.key)}) · 点按直接使用，长按或右键切换${group.title}`
                  : `${currentItem.label} (${toolKey(currentItem.tool, currentItem.key)})`
              }
              onPointerDown={(e) => {
                if (isMulti) beginHold(e, group.id);
              }}
              onPointerMove={isMulti ? handleHoldMove : undefined}
              onPointerUp={cancelHold}
              onPointerCancel={cancelHold}
              onPointerLeave={() => {
                if (!longPressOpenedRef.current) cancelHold();
              }}
              onContextMenu={(e) => {
                if (isMulti) openMenuByRightClick(e, group.id);
              }}
              onClick={() => {
                if (longPressOpenedRef.current) {
                  longPressOpenedRef.current = false;
                  return;
                }
                closeAllMenus();
                onSelectTool(currentItem.tool);
              }}
            >
              <Icon name={currentItem.icon} size={22} />
              <span className="tool-key" aria-hidden="true">
                {toolKey(currentItem.tool, currentItem.key)}
              </span>
              {isMulti && <span className="ps-corner-tri" aria-hidden="true" />}
              {isMulti && isHolding && <span className="ps-hold-bar" aria-hidden="true" />}
            </button>

            {isMulti && isOpen && (
              <div className="ps-tool-flyout" role="menu" aria-label={group.title}>
                <div className="ps-flyout-title">{group.title}</div>
                {group.items.map((sub) => (
                  <button
                    key={sub.tool}
                    type="button"
                    role="menuitem"
                    className={`ps-flyout-item${tool === sub.tool ? ' active' : ''}`}
                    onPointerUp={(e) => {
                      if (e.button === 0 && longPressOpenedRef.current) {
                        longPressOpenedRef.current = false;
                        pickGroupTool(group.id, sub.tool);
                      }
                    }}
                    onClick={() => pickGroupTool(group.id, sub.tool)}
                  >
                    <span className="ps-flyout-ico">
                      <Icon name={sub.icon} size={20} />
                    </span>
                    <span className="ps-flyout-text">
                      <strong>{sub.label}</strong>
                      <small>{sub.desc}</small>
                    </span>
                    <kbd className="ps-flyout-key">{toolKey(sub.tool, sub.key)}</kbd>
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}

      {/* 表格槽位：点按直接激活画布拉框画表，长按或右键展开 8×8 网格快选 */}
      <div className="ps-tool-slot">
        <button
          type="button"
          className={`tool-btn has-sub${tool === 'table' ? ' active' : ''}${effectiveOpenMenu === 'table' ? ' menu-open' : ''}${holdingId === 'table' ? ' is-holding' : ''}`}
          aria-expanded={effectiveOpenMenu === 'table'}
          title="绘制表格 (TB) · 点按在画布拖拽画表，长按或右键展开 8×8 快捷网格"
          onPointerDown={(e) => beginHold(e, 'table')}
          onPointerMove={handleHoldMove}
          onPointerUp={cancelHold}
          onPointerCancel={cancelHold}
          onPointerLeave={() => {
            if (!longPressOpenedRef.current) cancelHold();
          }}
          onContextMenu={(e) => openMenuByRightClick(e, 'table')}
          onClick={() => {
            if (longPressOpenedRef.current) {
              longPressOpenedRef.current = false;
              return;
            }
            closeAllMenus();
            onSelectTool('table');
          }}
        >
          <Icon name="grid" size={22} />
          <span className="tool-key" aria-hidden="true">
            TB
          </span>
          <span className="ps-corner-tri" aria-hidden="true" />
          {holdingId === 'table' && <span className="ps-hold-bar" aria-hidden="true" />}
        </button>

        {effectiveOpenMenu === 'table' && (
          <div className="ps-tool-flyout ps-table-flyout">
            <TableGridPicker
              onPick={(rows, cols) => {
                closeAllMenus();
                onInsertTableGrid?.(rows, cols);
              }}
              onDrawOnCanvas={() => {
                closeAllMenus();
                onSelectTool('table');
              }}
            />
          </div>
        )}
      </div>

      {/* 媒体与取色槽位：点按直接使用当前工具，长按或右键切换子工具或导入 */}
      <div className="ps-tool-slot">
        <span className="dock-sep" />
        <button
          type="button"
          className={`tool-btn has-sub${isMediaActive ? ' active' : ''}${effectiveOpenMenu === 'media' ? ' menu-open' : ''}${holdingId === 'media' ? ' is-holding' : ''}`}
          aria-expanded={effectiveOpenMenu === 'media'}
          title={`${activeMediaItem.label} (${toolKey(activeMediaItem.tool, activeMediaItem.key)}) · 点按直接使用，长按或右键切换图片/吸管`}
          onPointerDown={(e) => beginHold(e, 'media')}
          onPointerMove={handleHoldMove}
          onPointerUp={cancelHold}
          onPointerCancel={cancelHold}
          onPointerLeave={() => {
            if (!longPressOpenedRef.current) cancelHold();
          }}
          onContextMenu={(e) => openMenuByRightClick(e, 'media')}
          onClick={() => {
            if (longPressOpenedRef.current) {
              longPressOpenedRef.current = false;
              return;
            }
            closeAllMenus();
            onSelectTool(activeMediaItem.tool);
          }}
        >
          <Icon name={activeMediaItem.icon} size={22} />
          <span className="tool-key" aria-hidden="true">
            {toolKey(activeMediaItem.tool, activeMediaItem.key)}
          </span>
          <span className="ps-corner-tri" aria-hidden="true" />
          {holdingId === 'media' && <span className="ps-hold-bar" aria-hidden="true" />}
        </button>

        {effectiveOpenMenu === 'media' && (
          <div className="ps-tool-flyout" role="menu" aria-label="媒体与取色">
            <div className="ps-flyout-title">媒体与取色</div>
            {MEDIA_GROUP.map((sub) => (
              <button
                key={sub.tool}
                type="button"
                role="menuitem"
                className={`ps-flyout-item${tool === sub.tool ? ' active' : ''}`}
                onPointerUp={(e) => {
                  if (e.button === 0 && longPressOpenedRef.current) {
                    longPressOpenedRef.current = false;
                    pickGroupTool('media', sub.tool);
                  }
                }}
                onClick={() => pickGroupTool('media', sub.tool)}
              >
                <span className="ps-flyout-ico">
                  <Icon name={sub.icon} size={20} />
                </span>
                <span className="ps-flyout-text">
                  <strong>{sub.label}</strong>
                  <small>{sub.desc}</small>
                </span>
                <kbd className="ps-flyout-key">{sub.key}</kbd>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 工程尺寸标注槽位：点按直接执行当前标注模式，长按或右键切换模式 */}
      <div className="ps-tool-slot">
        <button
          type="button"
          className={`tool-btn has-sub${effectiveOpenMenu === 'dim' ? ' menu-open' : ''}${holdingId === 'dim' ? ' is-holding' : ''}`}
          title={`${activeDimLabel} · 点按立即添加，长按或右键切换标注类型`}
          aria-expanded={effectiveOpenMenu === 'dim'}
          onPointerDown={(e) => beginHold(e, 'dim')}
          onPointerMove={handleHoldMove}
          onPointerUp={cancelHold}
          onPointerCancel={cancelHold}
          onPointerLeave={() => {
            if (!longPressOpenedRef.current) cancelHold();
          }}
          onContextMenu={(e) => openMenuByRightClick(e, 'dim')}
          onClick={() => {
            if (longPressOpenedRef.current) {
              longPressOpenedRef.current = false;
              return;
            }
            closeAllMenus();
            onAddDimension(activeDimMode);
          }}
        >
          <Icon name="dimension" size={22} />
          <span className="ps-corner-tri" aria-hidden="true" />
          {holdingId === 'dim' && <span className="ps-hold-bar" aria-hidden="true" />}
        </button>

        {effectiveOpenMenu === 'dim' && (
          <div className="ps-tool-flyout" role="menu" aria-label="工程标注工具">
            <div className="ps-flyout-title">工程尺寸标注</div>
            {DIM_ITEMS.map((item) => (
              <button
                key={item.mode}
                type="button"
                role="menuitem"
                className={`ps-flyout-item${activeDimMode === item.mode ? ' active' : ''}`}
                onPointerUp={(e) => {
                  if (e.button === 0 && longPressOpenedRef.current) {
                    longPressOpenedRef.current = false;
                    pickDimMode(item.mode);
                  }
                }}
                onClick={() => pickDimMode(item.mode)}
              >
                <span className="ps-flyout-ico">
                  <Icon name="dimension" size={20} />
                </span>
                <span className="ps-flyout-text">
                  <strong>{item.label}</strong>
                  <small>{item.desc}</small>
                </span>
                {item.key && <kbd className="ps-flyout-key">{item.key}</kbd>}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
