import { NavLink, Outlet, Route, Routes } from 'react-router-dom';
import { useEffect } from 'react';
import { Icon } from './components/ui.tsx';
import { applyTheme, loadPrefs } from './lib/prefs.ts';
import { Dashboard } from './pages/Dashboard.tsx';
import { Projects } from './pages/Projects.tsx';
import { ProjectDetail } from './pages/ProjectDetail.tsx';
import { Templates } from './pages/Templates.tsx';
import { Assets } from './pages/Assets.tsx';
import { ComingSoon, NotFound } from './pages/ComingSoon.tsx';
import { Settings } from './pages/Settings.tsx';
import { ShareView } from './pages/ShareView.tsx';
import { ReviewPage } from './pages/ReviewPage.tsx';
import { EditorPage } from './editor/EditorPage.tsx';

const NAV_GROUPS: { group: string; items: { to: string; label: string; icon: string; soon?: boolean }[] }[] = [
  {
    group: '创作',
    items: [
      { to: '/', label: '工作台', icon: 'home' },
      { to: '/projects', label: '项目管理', icon: 'folder' },
      { to: '/templates', label: '模板库', icon: 'layout' },
      { to: '/assets', label: '素材库', icon: 'image' },
    ],
  },
  {
    group: '后续版本',
    items: [
      { to: '/ai', label: 'AI 设计', icon: 'sparkles', soon: true },
      { to: '/brand', label: '品牌中心', icon: 'palette', soon: true },
      { to: '/batch', label: '批量设计', icon: 'grid', soon: true },
      { to: '/openapi', label: '开放平台', icon: 'plug', soon: true },
    ],
  },
  {
    group: '系统',
    items: [{ to: '/settings', label: '设置', icon: 'settings' }],
  },
];

function Shell() {
  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">绘</div>
          <div className="brand-text">
            <div className="brand-name">绘界 ARTVERSE</div>
            <div className="brand-sub">LOCAL EDITION</div>
          </div>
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
          <div>
            本地单人版 <b>v0.7</b>
          </div>
          <div>数据保存在本机 data/ 目录</div>
        </div>
      </aside>

      <main className="main">
        <Outlet />
      </main>
    </div>
  );
}

export function App() {
  // 启动时套用已保存的主题（深色/跟随系统）
  useEffect(() => {
    try {
      applyTheme(loadPrefs().theme);
    } catch {
      /* 忽略 */
    }
  }, []);

  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Dashboard />} />
        <Route path="projects" element={<Projects />} />
        <Route path="projects/:projectId" element={<ProjectDetail />} />
        <Route path="templates" element={<Templates />} />
        <Route path="assets" element={<Assets />} />
        <Route path="settings" element={<Settings />} />
        <Route path="review/:designId" element={<ReviewPage />} />
        <Route path="ai" element={<ComingSoon module="ai" />} />
        <Route path="brand" element={<ComingSoon module="brand" />} />
        <Route path="batch" element={<ComingSoon module="batch" />} />
        <Route path="openapi" element={<ComingSoon module="openapi" />} />
        <Route path="*" element={<NotFound />} />
      </Route>
      <Route path="editor/:designId" element={<EditorPage />} />
      <Route path="share/:token" element={<ShareView />} />
    </Routes>
  );
}
