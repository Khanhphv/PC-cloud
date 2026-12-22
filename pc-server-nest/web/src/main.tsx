import '@fontsource/be-vietnam-pro/400.css';
import '@fontsource/be-vietnam-pro/500.css';
import '@fontsource/be-vietnam-pro/600.css';
import '@fontsource/be-vietnam-pro/700.css';
import '@fontsource/fraunces/600.css';
import '@fontsource/fraunces/700.css';
import '@fontsource/jetbrains-mono/400.css';
import { MantineProvider } from '@mantine/core';
import '@mantine/core/styles.css';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, ApiError } from './api';
import { adminTab, allowedSection, canonicalPath, returnPath } from './lib/format';
import { AdminPage } from './pages/Admin';
import { HostPage } from './pages/Host';
import { RevenuePage } from './pages/HostRevenue';
import { LandingPage } from './pages/Landing';
import { ForcePasswordPage, LoginPage } from './pages/Login';
import { RenterPage } from './pages/Renter';
import { Me, navigate, Shell } from './shell';
import './styles.css';
import { cssVariables, theme } from './theme';
import { Notice } from './ui';

const returnKey = 'pc-cloud-return';

function App() {
  const [path, setPath] = useState(location.pathname);
  const [me, setMe] = useState<Me | null>();

  useEffect(() => {
    const update = () => setPath(location.pathname);
    addEventListener('popstate', update);
    return () => removeEventListener('popstate', update);
  }, []);

  useEffect(() => {
    api<Me>('/me').then((account) => {
      // Đăng nhập xong server luôn về /app/: mở lại PC mà tray đã chỉ tới.
      const back = location.pathname === '/app/' && returnPath(sessionStorage.getItem(returnKey), account.roles);
      sessionStorage.removeItem(returnKey);
      if (back) navigate(back, true);
      setMe(account);
    }, (error) => {
      if (location.pathname === '/app/host') sessionStorage.setItem(returnKey, location.pathname + location.search);
      setMe(null);
      if (!(error instanceof ApiError) || error.status !== 401) console.warn('Không tải được tài khoản', error);
    });
  }, []);

  const target = me ? canonicalPath(path, me.roles) : path;
  useEffect(() => { if (target !== path) navigate(target + location.search, true); }, [target, path]);

  if (me === undefined) return <p className="loading">Đang tải…</p>;
  if (me === null || path === '/app/login') return <LoginPage signedIn={!!me} noRoles={!!me && me.roles.length === 0} />;
  if (me.must_change) return <ForcePasswordPage />;
  if (target !== path) return null;

  const tab = adminTab(path);
  return (
    <Shell me={me} path={path}>
      {!allowedSection(path, me.roles) ? <Notice message={{ ok: false, text: 'Tài khoản không có quyền vào khu này.' }} />
        : tab ? <AdminPage tab={tab} local={me.kind === 'local'} />
        : /^\/app\/host\/revenue\/?$/.test(path) ? <RevenuePage />
        : path.startsWith('/app/host') ? <HostPage />
        : path.startsWith('/app/me') ? <RenterPage owner={me.roles.includes('owner')} />
        : <Notice message={{ ok: false, text: 'Không tìm thấy trang.' }} />}
    </Shell>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MantineProvider theme={theme} cssVariablesResolver={cssVariables} forceColorScheme="light">
      {location.pathname === '/' ? <LandingPage /> : <App />}
    </MantineProvider>
  </StrictMode>,
);
