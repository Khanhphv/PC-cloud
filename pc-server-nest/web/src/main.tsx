import AppLayout from '@cloudscape-design/components/app-layout';
import BreadcrumbGroup from '@cloudscape-design/components/breadcrumb-group';
import { I18nProvider } from '@cloudscape-design/components/i18n';
import enMessages from '@cloudscape-design/components/i18n/messages/all.en';
import SideNavigation, { SideNavigationProps } from '@cloudscape-design/components/side-navigation';
import SplitPanel from '@cloudscape-design/components/split-panel';
import TopNavigation from '@cloudscape-design/components/top-navigation';
import { applyMode, Mode } from '@cloudscape-design/global-styles';
import '@cloudscape-design/global-styles/index.css';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, ApiError, logout } from './api';
import { allowedSection, homePath, Role } from './lib/format';
import { AdminPage } from './pages/Admin';
import { HostPage } from './pages/Host';
import { ForcePasswordPage, LoginPage } from './pages/Login';
import { RenterPage } from './pages/Renter';
import './styles.css';
import { Notice, SplitContent, SplitPanelContext } from './ui';

// Luôn tối, đồng bộ với app client PC Cloud (FluentWinUI3 dark).
applyMode(Mode.Dark);

interface Me {
  discord_id: string | null;
  roles: Role[];
  kind: 'discord' | 'local';
  username: string | null;
  must_change: boolean;
}

const sections: Array<{ path: string; role: Role; label: string }> = [
  { path: '/app/me', role: 'renter', label: 'Thuê máy' },
  { path: '/app/host', role: 'owner', label: 'PC của tôi' },
  { path: '/app/admin', role: 'admin', label: 'Quản trị' },
];

// Trang render từ server (không thuộc SPA): mở bằng điều hướng thường.
const adminTools: SideNavigationProps.Item[] = [
  { type: 'link', text: 'Log server', href: '/admin/logs' },
  { type: 'link', text: 'Log thiết bị', href: '/admin/logs/devices' },
  { type: 'link', text: 'Cập nhật', href: '/admin/updates' },
];

// Router tối giản theo pathname: chỉ có 4 trang, không cần thư viện router.
function navigate(path: string, replace = false) {
  if (replace) history.replaceState(null, '', path);
  else history.pushState(null, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}

// Link trong SPA thì đổi trang tại chỗ, link /admin/* thì để trình duyệt tải trang.
function follow(event: CustomEvent<{ href?: string }>) {
  const href = event.detail.href;
  if (!href?.startsWith('/app/')) return;
  event.preventDefault();
  navigate(href);
}

function App() {
  const [path, setPath] = useState(location.pathname);
  const [me, setMe] = useState<Me | null>();
  // Màn hẹp (điện thoại) thì menu trái đóng sẵn, không phủ lên nội dung.
  const [navOpen, setNavOpen] = useState(() => matchMedia('(min-width: 689px)').matches);
  const [split, setSplit] = useState<SplitContent | null>(null);

  useEffect(() => {
    const update = () => setPath(location.pathname);
    addEventListener('popstate', update);
    return () => removeEventListener('popstate', update);
  }, []);

  useEffect(() => {
    api<Me>('/me').then(setMe, (error) => {
      setMe(null);
      if (!(error instanceof ApiError) || error.status !== 401) console.warn('Không tải được tài khoản', error);
    });
  }, []);

  // Đổi khu thì đóng panel của khu cũ.
  useEffect(() => setSplit(null), [path]);

  if (me === undefined) return <p className="loading">Đang tải…</p>;
  if (me === null || path === '/app/login') return <LoginPage signedIn={!!me} noRoles={!!me && me.roles.length === 0} />;
  if (me.must_change) return <ForcePasswordPage />;

  const target = path === '/app' || path === '/app/' ? homePath(me.roles) : path;
  if (target !== path) {
    queueMicrotask(() => navigate(target, true));
    return null;
  }
  const visible = sections.filter((section) => me.roles.includes(section.role));
  const current = visible.find((section) => path.startsWith(section.path));
  const account = me.kind === 'local' ? 'Quản trị ' + me.username : 'Discord ' + me.discord_id;
  const navItems: SideNavigationProps.Item[] = visible.map((section) => ({ type: 'link', text: section.label, href: section.path }));
  if (me.roles.includes('admin')) navItems.push({ type: 'divider' }, { type: 'section', text: 'Công cụ server', items: adminTools });

  return (
    <SplitPanelContext.Provider value={setSplit}>
      <div id="top-nav">
        <TopNavigation
          identity={{ href: '/app/', title: 'PC Cloud', onFollow: (event) => { event.preventDefault(); navigate('/app/'); } }}
          utilities={[{
            type: 'menu-dropdown', text: account, iconName: 'user-profile',
            items: [{ id: 'logout', text: 'Đăng xuất' }],
            onItemClick: ({ detail }) => { if (detail.id === 'logout') void logout(); },
          }]}
          i18nStrings={{ overflowMenuTriggerText: 'Thêm', overflowMenuTitleText: 'Tất cả' }}
        />
      </div>
      <AppLayout
        headerSelector="#top-nav"
        toolsHide
        navigationOpen={navOpen}
        onNavigationChange={({ detail }) => setNavOpen(detail.open)}
        navigation={
          <SideNavigation header={{ href: '/app/', text: 'PC Cloud' }} activeHref={current?.path} items={navItems} onFollow={follow} />
        }
        breadcrumbs={current && (
          <BreadcrumbGroup items={[{ text: 'PC Cloud', href: '/app/' }, { text: current.label, href: current.path }]} onFollow={follow} />
        )}
        splitPanel={split ? <SplitPanel header={split.header} hidePreferencesButton>{split.content}</SplitPanel> : undefined}
        splitPanelOpen={!!split}
        onSplitPanelToggle={({ detail }) => { if (!detail.open) setSplit(null); }}
        splitPanelPreferences={{ position: 'side' }}
        content={
          !allowedSection(path, me.roles) ? <Notice message={{ ok: false, text: 'Tài khoản không có quyền vào khu này.' }} />
            : path.startsWith('/app/admin') ? <AdminPage local={me.kind === 'local'} />
            : path.startsWith('/app/host') ? <HostPage />
            : path.startsWith('/app/me') ? <RenterPage />
            : <Notice message={{ ok: false, text: 'Không tìm thấy trang.' }} />
        }
      />
    </SplitPanelContext.Provider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider locale="en" messages={[enMessages]}>
      <App />
    </I18nProvider>
  </StrictMode>,
);
