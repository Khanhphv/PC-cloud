import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, ApiError, logout } from './api';
import { allowedSection, homePath, Role } from './lib/format';
import { AdminPage } from './pages/Admin';
import { HostPage } from './pages/Host';
import { ForcePasswordPage, LoginPage } from './pages/Login';
import { RenterPage } from './pages/Renter';
import './styles.css';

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

// Router tối giản theo pathname: chỉ có 4 trang, không cần thư viện router.
function navigate(path: string) {
  history.pushState(null, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}

function App() {
  const [path, setPath] = useState(location.pathname);
  const [me, setMe] = useState<Me | null>();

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

  if (me === undefined) return <p className="loading">Đang tải…</p>;
  if (me === null || path === '/app/login') return <LoginPage signedIn={!!me} noRoles={!!me && me.roles.length === 0} />;
  if (me.must_change) return <ForcePasswordPage />;

  const target = path === '/app' || path === '/app/' ? homePath(me.roles) : path;
  if (target !== path) {
    queueMicrotask(() => navigate(target));
    return null;
  }
  const visible = sections.filter((section) => me.roles.includes(section.role));

  return (
    <>
      <header className="topbar">
        <strong className="brand">PC Cloud</strong>
        <nav>
          {visible.map((section) => (
            <a key={section.path} href={section.path} aria-current={path.startsWith(section.path) ? 'page' : undefined}
              onClick={(event) => { event.preventDefault(); navigate(section.path); }}>{section.label}</a>
          ))}
        </nav>
        <span className="account">{me.kind === 'local' ? 'Quản trị ' + me.username : 'Discord ' + me.discord_id}</span>
        <button className="ghost" onClick={() => void logout()}>Đăng xuất</button>
      </header>
      <main>
        {!allowedSection(path, me.roles) ? <p className="notice error">Tài khoản không có quyền vào khu này.</p>
          : path.startsWith('/app/admin') ? <AdminPage local={me.kind === 'local'} />
          : path.startsWith('/app/host') ? <HostPage />
          : path.startsWith('/app/me') ? <RenterPage />
          : <p className="notice error">Không tìm thấy trang.</p>}
      </main>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
