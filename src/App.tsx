import { LogoLockup } from './components/Logo.tsx';
import { NavLink, Outlet, Route, Routes } from 'react-router-dom';
import { Suspense, lazy, useEffect, useState } from 'react';
import { Icon, Loading } from './components/ui.tsx';
import { AuthGate } from './components/AuthGate.tsx';
import { applyTheme, applyUiPrefs, loadPrefs, savePrefs } from './lib/prefs.ts';
import type { ThemeMode } from './lib/prefs.ts';
import { Dashboard } from './pages/Dashboard.tsx';
import { Projects } from './pages/Projects.tsx';
import { ProjectDetail } from './pages/ProjectDetail.tsx';
import { Templates } from './pages/Templates.tsx';
import { Assets } from './pages/Assets.tsx';
import { Settings } from './pages/Settings.tsx';
import { ShareView } from './pages/ShareView.tsx';
import { ReviewPage } from './pages/ReviewPage.tsx';
import { ComingSoon, NotFound } from './pages/ComingSoon.tsx';

// 仅对重型编辑器与生态工坊按需懒加载，保证常规导航零闪烁且首屏隔离 1MB+ 编辑器/几何/PDF 依赖
const BatchPage = lazy(() => import('./pages/BatchPage.tsx').then((m) => ({ default: m.BatchPage })));
const AiStudio = lazy(() => import('./pages/AiStudio.tsx').then((m) => ({ default: m.AiStudio })));
const BrandCenter = lazy(() => import('./pages/BrandCenter.tsx').then((m) => ({ default: m.BrandCenter })));
const OpenApiPage = lazy(() => import('./pages/OpenApiPage.tsx').then((m) => ({ default: m.OpenApiPage })));
const EditorPage = lazy(() => import('./editor/EditorPage.tsx').then((m) => ({ default: m.EditorPage })));

const NAV_GROUPS: { group: string; items: { to: string; label: string; icon: string; soon?: boolean }[] }[] = [
  {
    group: '创作',
    items: [
      { to: '/', label: '工作台', icon: 'home' },
      { to: '/projects', label: '项目管理', icon: 'folder' },
      { to: '/templates', label: '模板库', icon: 'layout' },
      { to: '/batch', label: '批量设计', icon: 'grid' },
      { to: '/assets', label: '素材库', icon: 'image' },
    ],
  },
  {
    group: '智能与生态',
    items: [
      { to: '/ai', label: 'AI 设计', icon: 'sparkles' },
      { to: '/brand', label: '品牌中心', icon: 'palette' },
      { to: '/openapi', label: '开放平台', icon: 'plug' },
    ],
  },
  {
    group: '系统',
    items: [{ to: '/settings', label: '设置', icon: 'settings' }],
  },
];

const THEME_LABEL: Record<ThemeMode, string> = { light: '浅色外观', dark: '深色外观', system: '跟随系统' };

function Shell() {
  const [theme, setTheme] = useState<ThemeMode>(() => loadPrefs().theme);

  function cycleTheme() {
    const order: ThemeMode[] = ['light', 'dark', 'system'];
    const next = order[(order.indexOf(theme) + 1) % order.length];
    const prefs = loadPrefs();
    savePrefs({ ...prefs, theme: next });
    applyTheme(next);
    setTheme(next);
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <LogoLockup size={40} />
        </div>

        <nav className="nav">
          {NAV_GROUPS.map((g) => (
            <div key={g.group}>
              <div className="nav-group-title">{g.group}</div>
              {g.items.map((item) => (
                <NavLink key={item.to} to={item.to} end={item.to === '/'} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
                  <span className="nav-icon">
                    <Icon name={item.icon} size={16} />
                  </span>
                  <span>{item.label}</span>
                  {item.soon && <span className="soon">待接入</span>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          <button type="button" className="theme-switch-btn" onClick={cycleTheme} title="切换界面外观">
            <span>{THEME_LABEL[theme]}</span>
            <Icon name={theme === 'dark' ? 'moon' : 'sun'} size={14} />
          </button>
          <div>
            全能创作版 <b>v2.0</b>
          </div>
          <div>数据保存在本机工作区 data/</div>
        </div>
      </aside>

      <main className="main">
        <Suspense fallback={<Loading text="正在加载模块…" />}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  );
}

export function App() {
  // 启动时套用已保存的主题与界面密度/动效偏好
  useEffect(() => {
    try {
      const p = loadPrefs();
      applyTheme(p.theme);
      applyUiPrefs(p);
    } catch {
      /* 忽略 */
    }
  }, []);

  return (
    <Suspense fallback={<Loading text="正在加载界面…" />}>
      <Routes>
        <Route element={<AuthGate><Shell /></AuthGate>}>
          <Route index element={<Dashboard />} />
          <Route path="projects" element={<Projects />} />
          <Route path="projects/:projectId" element={<ProjectDetail />} />
          <Route path="templates" element={<Templates />} />
          <Route path="assets" element={<Assets />} />
          <Route path="settings" element={<Settings />} />
          <Route path="review/:designId" element={<ReviewPage />} />
          <Route path="ai" element={<AiStudio />} />
          <Route path="brand" element={<BrandCenter />} />
          <Route path="batch" element={<BatchPage />} />
          <Route path="openapi" element={<OpenApiPage />} />
          <Route path="coming-soon" element={<ComingSoon module="ai" />} />
          <Route path="*" element={<NotFound />} />
        </Route>
        <Route path="editor/:designId" element={<AuthGate><EditorPage /></AuthGate>} />
        <Route path="share/:token" element={<ShareView />} />
      </Routes>
    </Suspense>
  );
}
