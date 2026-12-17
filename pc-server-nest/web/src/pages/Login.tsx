import { FormEvent, useState } from 'react';
import { api, ApiError, logout } from '../api';
import { ChangePasswordForm } from './Password';

// Đăng nhập quản trị bằng username/password (POST /api/web/login), cùng cookie phiên với Discord.
function AdminLoginForm() {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/login', 'POST', { username: username.trim(), password });
      location.href = '/app/';
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Không đăng nhập được');
      setBusy(false);
    }
  };

  return (
    <form className="login-form" onSubmit={(event) => void submit(event)}>
      <label>Tên đăng nhập
        <input autoComplete="username" required value={username} onChange={(e) => setUsername(e.target.value)} />
      </label>
      <label>Mật khẩu
        <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <button type="submit" disabled={busy}>Đăng nhập quản trị</button>
      {error && <p className="notice error" role="status">{error}</p>}
    </form>
  );
}

export function LoginPage({ signedIn, noRoles }: { signedIn: boolean; noRoles: boolean }) {
  if (noRoles) {
    return (
      <main className="login">
        <h1>PC Cloud</h1>
        <p>Tài khoản này không còn quyền nào (lời mời đã bị thu hồi). Liên hệ quản trị nếu cần.</p>
        <button type="button" onClick={() => void logout()}>Đăng xuất</button>
      </main>
    );
  }
  return (
    <main className="login">
      <h1>PC Cloud</h1>
      <p>Đăng nhập bằng tài khoản Discord đã được quản trị mời (người thuê, chủ máy hoặc quản trị).</p>
      {signedIn ? <a className="button" href="/app/">Vào trang quản lý</a>
        : <a className="button" href="/pilot/login">Đăng nhập bằng Discord</a>}
      <p className="hint">Chủ máy liên kết PC mới bằng nút đăng nhập trên biểu tượng PC Cloud ở khay hệ thống của PC đó.</p>
      {!signedIn && (
        <details className="login-admin">
          <summary>Quản trị đăng nhập bằng mật khẩu</summary>
          <AdminLoginForm />
        </details>
      )}
    </main>
  );
}

// Tài khoản quản trị còn mật khẩu ban đầu: server chặn mọi API khác cho tới khi đổi.
export function ForcePasswordPage() {
  return (
    <main className="login">
      <h1>Đổi mật khẩu quản trị</h1>
      <p>Đây là lần đăng nhập đầu (hoặc mật khẩu vừa được đặt lại). Đặt mật khẩu mới để tiếp tục.</p>
      <ChangePasswordForm onDone={() => { location.href = '/app/'; }} />
      <button type="button" className="ghost" onClick={() => void logout()}>Đăng xuất</button>
    </main>
  );
}
