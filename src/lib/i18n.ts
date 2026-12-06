/**
 * 极简 i18n：中英文字典 + `t(key, fallback?)`。
 *
 * 语言从 prefs 读取（localStorage）。切换语言后：
 * - 当前会重新渲染的页面（比如设置页本身）立即生效；
 * - 其它已挂载的页面不会自动重渲染，刷新或重新进入即可。
 *   这是刻意的简单实现：不引入 i18n 框架、不做全局状态订阅。
 */
import type { Lang } from './prefs.ts';
import { loadPrefs } from './prefs.ts';

export const LANGS: { value: Lang; label: string }[] = [
  { value: 'zh', label: '中文' },
  { value: 'en', label: 'English' },
];

const ZH: Record<string, string> = {
  /* 侧边导航 */
  'nav.group.create': '创作',
  'nav.group.soon': '后续版本',
  'nav.workbench': '工作台',
  'nav.projects': '项目管理',
  'nav.templates': '模板库',
  'nav.assets': '素材库',
  'nav.ai': 'AI 设计',
  'nav.brand': '品牌中心',
  'nav.batch': '批量设计',
  'nav.openapi': '开放平台',
  'nav.settings': '系统设置',
  'nav.soon': '待接入',

  /* 通用按钮 */
  'common.new': '新建',
  'common.save': '保存',
  'common.cancel': '取消',
  'common.delete': '删除',
  'common.edit': '编辑',
  'common.confirm': '确定',
  'common.close': '关闭',
  'common.search': '搜索',
  'common.upload': '上传',
  'common.export': '导出',
  'common.copy': '复制',
  'common.copied': '已复制',

  /* 项目状态 */
  'status.planning': '规划中',
  'status.in_progress': '进行中',
  'status.review': '待审阅',
  'status.done': '已完成',
  'status.archived': '已归档',

  /* 设置页：页头与分区 */
  'settings.title': '设置',
  'settings.desc': '外观、语言、编辑器偏好、快捷键与本地数据备份。修改会立即保存在本机。',
  'settings.section.appearance': '外观',
  'settings.section.appearance.desc': '选择界面主题；「跟随系统」会随操作系统的深浅色设置自动切换。',
  'settings.theme': '主题',
  'settings.theme.light': '浅色',
  'settings.theme.dark': '深色',
  'settings.theme.system': '跟随系统',
  'settings.theme.applied': '已切换主题',
  'settings.showWelcome': '显示欢迎提示',
  'settings.showWelcome.hint': '打开工作台时显示新手引导提示。',
  'settings.section.language': '语言',
  'settings.section.language.desc': '界面语言。当前页立即生效，其它已打开的页面需要刷新。',
  'settings.lang.applied': '已切换语言，其它页面刷新后生效',

  /* 设置页：编辑器 */
  'settings.section.editor': '编辑器',
  'settings.section.editor.desc': '新建稿件的默认规格，以及撤销与自动保存的默认行为。',
  'settings.defaultCanvas': '默认新建规格',
  'settings.defaultCanvas.hint': '「新建设计」默认选中的画布；自由画布不限定尺寸。',
  'settings.undoDepth': '撤销步数',
  'settings.undoDepth.hint': '20~200 步，越大越占内存。',
  'settings.autosave': '自动保存间隔',
  'settings.autosave.hint': '0 表示关闭；开启时范围 5~120 秒。',
  'settings.autosave.seconds': '秒',
  'settings.autosave.off': '关闭',
  'settings.saved': '已保存',
  'settings.on': '开启',
  'settings.off': '关闭',
  'settings.valueClamped': '取值已调整到允许范围',

  /* 设置页：快捷键 */
  'settings.section.shortcuts': '快捷键',
  'settings.section.shortcuts.desc': '点击某一行后按下新的组合键完成修改；按 Esc 取消捕获。',
  'settings.shortcut.col.action': '操作',
  'settings.shortcut.col.binding': '当前键位',
  'settings.shortcut.col.reset': '重置',
  'settings.shortcut.capturing': '按下新的按键…（Esc 取消）',
  'settings.shortcut.restoreAll': '全部恢复默认',
  'settings.shortcut.restored': '已恢复默认键位',
  'settings.shortcut.saved': '快捷键已更新',
  'settings.shortcut.conflict': '键位冲突',
  'settings.shortcut.group.tools': '工具',
  'settings.shortcut.group.edit': '编辑',
  'settings.shortcut.group.view': '视图',
  'settings.shortcut.group.file': '文件',

  /* 快捷键动作名 */
  'shortcut.select': '选择工具',
  'shortcut.rect': '矩形',
  'shortcut.ellipse': '椭圆',
  'shortcut.line': '直线',
  'shortcut.text': '文字',
  'shortcut.image': '图片',
  'shortcut.pen': '钢笔',
  'shortcut.polygon': '多边形',
  'shortcut.pencil': '自由铅笔',
  'shortcut.brush': '压感矢量画笔',
  'shortcut.pixelBrush': '像素画笔',
  'shortcut.pixelEraser': '像素橡皮擦',
  'shortcut.shapebuilder': '形状生成器',
  'shortcut.eyedropper': '吸管取色',
  'shortcut.commandPalette': '全局命令面板',
  'shortcut.aiCopilot': 'AI 局部副驾',
  'shortcut.save': '保存',
  'shortcut.export': '导出',
  'shortcut.undo': '撤销',
  'shortcut.redo': '重做',
  'shortcut.group': '编组',
  'shortcut.ungroup': '取消编组',
  'shortcut.clipMask': '创建剪贴蒙版',
  'shortcut.duplicate': '复制副本',
  'shortcut.copy': '复制',
  'shortcut.paste': '粘贴',
  'shortcut.pasteInPlace': '原位粘贴',
  'shortcut.selectAll': '全选',
  'shortcut.delete': '删除',
  'shortcut.flipH': '水平翻转',
  'shortcut.flipV': '垂直翻转',
  'shortcut.find': '查找设计内容',
  'shortcut.fit': '适应画布',
  'shortcut.zoom100': '缩放 100%',
  'shortcut.toggleRulers': '显示 / 隐藏标尺',
  'shortcut.toggleGuides': '显示 / 隐藏参考线',
  'shortcut.lockGuides': '锁定 / 解锁参考线',
  'shortcut.toggleGrid': '显示 / 隐藏网格',
  'shortcut.toggleOutline': '轮廓线框视图',

  /* 设置页：数据与备份 */
  'settings.section.data': '数据与备份',
  'settings.section.data.desc': '所有数据都存在本机。备份包是一个 zip，内含数据库文件与上传的素材。',
  'settings.data.dir': '数据目录',
  'settings.data.dir.hint': '数据库与上传素材都保存在这里；拷走这个目录也等于备份。',
  'settings.data.loading': '读取中…',
  'settings.data.unknown': '未知（/api/health 未返回）',
  'settings.data.healthFailed': '无法读取服务信息',
  'settings.data.download': '下载完整备份',
  'settings.data.download.hint': '打包 data/artverse.db 与 data/uploads/ 后下载 zip。',
  'settings.data.restore': '从备份恢复',
  'settings.data.restore.hint': '选择 .zip 备份包上传；会先备份当前数据，再覆盖数据库与上传素材。',
  'settings.data.reset': '清空所有数据',
  'settings.data.reset.hint': '会先备份到 data/backup-<时间戳>/，再清空数据库与上传素材。',
  'settings.backup.downloading': '正在打包备份…',
  'settings.backup.done': '备份已开始下载',
  'settings.backup.failed': '备份失败',
  'settings.restore.uploading': '正在上传并恢复…',
  'settings.restore.badFile': '请选择 .zip 备份包',
  'settings.restore.tooLarge': '备份包不能超过 200MB',
  'settings.restore.confirm.title': '确认从备份恢复',
  'settings.restore.confirm.body': '将用备份包「{file}」覆盖当前数据库与上传素材。当前数据会先自动备份到 data/backup-<时间戳>/。确定继续？',
  'settings.restore.confirm.ok': '覆盖并恢复',
  'settings.restore.done': '恢复完成，需要重启服务才生效',
  'settings.restore.failed': '恢复失败',
  'settings.restore.needRestart': '数据库连接仍指向旧数据页缓存，必须重启服务（Ctrl+C 后重新 npm start）才会真正生效。',
  'settings.reset.confirm.title': '清空所有数据',
  'settings.reset.confirm.body': '会先自动备份当前数据，然后清空数据库记录与上传素材。此操作不可撤销。请输入 RESET 以确认。',
  'settings.reset.confirm.ok': '确认清空',
  'settings.reset.working': '正在清空…',
  'settings.reset.done': '数据已清空，建议重启服务',
  'settings.reset.failed': '清空失败',
  'settings.reset.needRestart': '数据已清空。建议重启服务，以便重新初始化内置模板与示例素材。',
  'settings.confirm': '确定',
  'settings.cancel': '取消',

  /* 设置页：关于 */
  'settings.section.about': '关于',
  'settings.section.about.desc': '版本、技术栈、数据存放位置与已知限制。',
  'settings.about.version': '版本',
  'settings.about.stack': '技术栈',
  'settings.about.stack.value': 'React 19 + Vite 6（前端） / Express 5 + node:sqlite（本地服务） / Node 26 直接运行 TypeScript',
  'settings.about.data': '数据存放位置',
  'settings.about.data.value': '数据库 data/artverse.db，上传素材 data/uploads/，备份与恢复的临时目录也在 data/ 下。全部是本机文件，不上传云端。',
  'settings.about.limits': '已知限制',
  'settings.about.limits.1': '本地单人版：无登录、无多端同步、无云备份与协作。',
  'settings.about.limits.2': '备份包兼容本工具产出的 STORE zip，也兼容常见 deflate zip；不再支持其它压缩算法。',
  'settings.about.limits.3': '恢复/清空数据后，服务里的数据库连接仍指向旧文件，必须重启服务才真正生效。',
  'settings.about.limits.4': '导出功能由独立模块提供，尚未接入本设置页。',
  'settings.about.limits.5': '主题、语言与快捷键保存在浏览器 localStorage；换浏览器或清缓存会丢失。',
  'settings.about.restart': '重启方式：在服务终端按 Ctrl+C，然后重新执行 npm start。',
};

const EN: Record<string, string> = {
  /* Sidebar */
  'nav.group.create': 'Create',
  'nav.group.soon': 'Coming later',
  'nav.workbench': 'Workbench',
  'nav.projects': 'Projects',
  'nav.templates': 'Templates',
  'nav.assets': 'Assets',
  'nav.ai': 'AI Design',
  'nav.brand': 'Brand Center',
  'nav.batch': 'Batch Design',
  'nav.openapi': 'Open Platform',
  'nav.settings': 'Settings',
  'nav.soon': 'Soon',

  /* Common buttons */
  'common.new': 'New',
  'common.save': 'Save',
  'common.cancel': 'Cancel',
  'common.delete': 'Delete',
  'common.edit': 'Edit',
  'common.confirm': 'OK',
  'common.close': 'Close',
  'common.search': 'Search',
  'common.upload': 'Upload',
  'common.export': 'Export',
  'common.copy': 'Copy',
  'common.copied': 'Copied',

  /* Project status */
  'status.planning': 'Planning',
  'status.in_progress': 'In progress',
  'status.review': 'In review',
  'status.done': 'Done',
  'status.archived': 'Archived',

  /* Settings: header and sections */
  'settings.title': 'Settings',
  'settings.desc': 'Appearance, language, editor defaults, shortcuts and local backups. Changes are saved on this machine immediately.',
  'settings.section.appearance': 'Appearance',
  'settings.section.appearance.desc': 'Pick the interface theme. "System" follows your OS light/dark setting automatically.',
  'settings.theme': 'Theme',
  'settings.theme.light': 'Light',
  'settings.theme.dark': 'Dark',
  'settings.theme.system': 'System',
  'settings.theme.applied': 'Theme applied',
  'settings.showWelcome': 'Show welcome hint',
  'settings.showWelcome.hint': 'Show the getting-started hint on the workbench.',
  'settings.section.language': 'Language',
  'settings.section.language.desc': 'UI language. Applies immediately on this page; other open pages need a refresh.',
  'settings.lang.applied': 'Language changed; refresh other pages to apply',

  /* Settings: editor */
  'settings.section.editor': 'Editor',
  'settings.section.editor.desc': 'Default canvas preset for new designs, plus undo and autosave defaults.',
  'settings.defaultCanvas': 'Default canvas preset',
  'settings.defaultCanvas.hint': 'Preselected when creating a design. The freeform canvas has no fixed size.',
  'settings.undoDepth': 'Undo steps',
  'settings.undoDepth.hint': '20–200 steps; more steps use more memory.',
  'settings.autosave': 'Autosave interval',
  'settings.autosave.hint': '0 disables it; enabled range is 5–120 seconds.',
  'settings.autosave.seconds': 's',
  'settings.autosave.off': 'Off',
  'settings.saved': 'Saved',
  'settings.on': 'On',
  'settings.off': 'Off',
  'settings.valueClamped': 'Value adjusted to the allowed range',

  /* Settings: shortcuts */
  'settings.section.shortcuts': 'Shortcuts',
  'settings.section.shortcuts.desc': 'Click a row, then press the new key combination. Press Esc to cancel.',
  'settings.shortcut.col.action': 'Action',
  'settings.shortcut.col.binding': 'Shortcut',
  'settings.shortcut.col.reset': 'Reset',
  'settings.shortcut.capturing': 'Press new keys… (Esc to cancel)',
  'settings.shortcut.restoreAll': 'Restore all defaults',
  'settings.shortcut.restored': 'Default shortcuts restored',
  'settings.shortcut.saved': 'Shortcut updated',
  'settings.shortcut.conflict': 'Conflicting shortcuts',
  'settings.shortcut.group.tools': 'Tools',
  'settings.shortcut.group.edit': 'Edit',
  'settings.shortcut.group.view': 'View',
  'settings.shortcut.group.file': 'File',

  /* Shortcut action names */
  'shortcut.select': 'Select tool',
  'shortcut.rect': 'Rectangle',
  'shortcut.ellipse': 'Ellipse',
  'shortcut.line': 'Line',
  'shortcut.text': 'Text',
  'shortcut.image': 'Image',
  'shortcut.pen': 'Pen',
  'shortcut.polygon': 'Polygon',
  'shortcut.pencil': 'Freehand pencil',
  'shortcut.brush': 'Vector pressure brush',
  'shortcut.pixelBrush': 'Pixel brush',
  'shortcut.pixelEraser': 'Pixel eraser',
  'shortcut.shapebuilder': 'Shape builder',
  'shortcut.eyedropper': 'Eyedropper',
  'shortcut.commandPalette': 'Command palette',
  'shortcut.aiCopilot': 'AI copilot',
  'shortcut.save': 'Save',
  'shortcut.export': 'Export',
  'shortcut.undo': 'Undo',
  'shortcut.redo': 'Redo',
  'shortcut.group': 'Group',
  'shortcut.ungroup': 'Ungroup',
  'shortcut.clipMask': 'Create clipping mask',
  'shortcut.duplicate': 'Duplicate',
  'shortcut.copy': 'Copy',
  'shortcut.paste': 'Paste',
  'shortcut.pasteInPlace': 'Paste in place',
  'shortcut.selectAll': 'Select all',
  'shortcut.delete': 'Delete',
  'shortcut.flipH': 'Flip horizontal',
  'shortcut.flipV': 'Flip vertical',
  'shortcut.find': 'Find in design',
  'shortcut.fit': 'Fit canvas',
  'shortcut.zoom100': 'Zoom 100%',
  'shortcut.toggleRulers': 'Toggle rulers',
  'shortcut.toggleGuides': 'Toggle guides',
  'shortcut.lockGuides': 'Lock / unlock guides',
  'shortcut.toggleGrid': 'Toggle grid',
  'shortcut.toggleOutline': 'Outline wireframe mode',

  /* Settings: data and backup */
  'settings.section.data': 'Data & backup',
  'settings.section.data.desc': 'Everything is stored locally. A backup is a zip containing the database file and uploaded assets.',
  'settings.data.dir': 'Data directory',
  'settings.data.dir.hint': 'The database and uploads live here; copying this directory is also a backup.',
  'settings.data.loading': 'Loading…',
  'settings.data.unknown': 'Unknown (/api/health did not return it)',
  'settings.data.healthFailed': 'Cannot read service info',
  'settings.data.download': 'Download full backup',
  'settings.data.download.hint': 'Packs data/artverse.db and data/uploads/ into a zip and downloads it.',
  'settings.data.restore': 'Restore from backup',
  'settings.data.restore.hint': 'Upload a .zip backup; current data is backed up first, then the database and uploads are replaced.',
  'settings.data.reset': 'Clear all data',
  'settings.data.reset.hint': 'Backs up to data/backup-<timestamp>/ first, then clears the database and uploads.',
  'settings.backup.downloading': 'Packing backup…',
  'settings.backup.done': 'Backup download started',
  'settings.backup.failed': 'Backup failed',
  'settings.restore.uploading': 'Uploading and restoring…',
  'settings.restore.badFile': 'Please choose a .zip backup',
  'settings.restore.tooLarge': 'Backup must be smaller than 200MB',
  'settings.restore.confirm.title': 'Restore from backup',
  'settings.restore.confirm.body': 'This will replace the current database and uploads with "{file}". Current data is backed up to data/backup-<timestamp>/ first. Continue?',
  'settings.restore.confirm.ok': 'Overwrite and restore',
  'settings.restore.done': 'Restore complete; restart the service to apply',
  'settings.restore.failed': 'Restore failed',
  'settings.restore.needRestart': 'The database connection still points at the old data pages. Restart the service (Ctrl+C, then npm start) for the restore to take effect.',
  'settings.reset.confirm.title': 'Clear all data',
  'settings.reset.confirm.body': 'Current data is backed up automatically, then all database records and uploads are cleared. This cannot be undone. Type RESET to confirm.',
  'settings.reset.confirm.ok': 'Clear data',
  'settings.reset.working': 'Clearing…',
  'settings.reset.done': 'Data cleared; restarting is recommended',
  'settings.reset.failed': 'Clear failed',
  'settings.reset.needRestart': 'Data cleared. Restart the service to reinitialize built-in templates and sample assets.',
  'settings.confirm': 'OK',
  'settings.cancel': 'Cancel',

  /* Settings: about */
  'settings.section.about': 'About',
  'settings.section.about.desc': 'Version, tech stack, data location and known limitations.',
  'settings.about.version': 'Version',
  'settings.about.stack': 'Tech stack',
  'settings.about.stack.value': 'React 19 + Vite 6 (frontend) / Express 5 + node:sqlite (local service) / Node 26 runs TypeScript directly',
  'settings.about.data': 'Data location',
  'settings.about.data.value': 'Database at data/artverse.db, uploads at data/uploads/; backup temp folders also live under data/. All local files, nothing is uploaded to a cloud.',
  'settings.about.limits': 'Known limitations',
  'settings.about.limits.1': 'Local single-user build: no login, no multi-device sync, no cloud backup or collaboration.',
  'settings.about.limits.2': 'Backup zips from this tool use STORE; common deflate zips are also accepted. Other compression methods are rejected.',
  'settings.about.limits.3': 'After restore/reset the live database connection still points at the old file; the service must be restarted.',
  'settings.about.limits.4': 'Export is provided by a separate module and is not wired into this settings page yet.',
  'settings.about.limits.5': 'Theme, language and shortcuts live in the browser localStorage; another browser or cleared cache loses them.',
  'settings.about.restart': 'To restart: press Ctrl+C in the service terminal, then run npm start again.',
};

const DICTIONARIES: Record<Lang, Record<string, string>> = { zh: ZH, en: EN };

/** 当前语言（从 prefs 读取；每次调用都取最新值，切换后新渲染即生效） */
export function getLang(): Lang {
  try {
    return loadPrefs().lang;
  } catch {
    return 'zh';
  }
}

/**
 * 取文案：`t('settings.title')`；key 不存在时用 fallback，再退回 key 本身。
 * 英文缺条目时回落到中文，保证不会出现空字符串。
 */
export function t(key: string, fallback?: string): string {
  const lang = getLang();
  const dict = DICTIONARIES[lang];
  const value = dict[key] ?? DICTIONARIES.zh[key];
  return value ?? fallback ?? key;
}

/** 是否收录了某个 key（调试用） */
export function hasTranslation(key: string): boolean {
  return key in ZH || key in EN;
}
