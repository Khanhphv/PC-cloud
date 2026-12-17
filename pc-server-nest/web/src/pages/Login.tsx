import { logout } from '../api';

export function LoginPage({ signedIn, noRoles }: { signedIn: boolean; noRoles: boolean }) {
  if (noRoles) {
    return (
      <main className="login">
        <h1>PC Cloud</h1>
        <p>Tài khoản Discord này không còn quyền nào (lời mời đã bị thu hồi). Liên hệ quản trị nếu cần.</p>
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
    </main>
  );
}
