import { currentLang } from './lib/i18n';

// Gọi API JSON của server (/api/web/*). Cookie phiên gửi kèm tự động (cùng origin);
// Sec-Fetch-Site do trình duyệt gắn nên server chặn được request từ origin khác.
export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch('/api/web' + path, {
    method, credentials: 'same-origin',
    // Lỗi trả về theo ngôn ngữ của khu đang mở (khu quản trị luôn tiếng Việt), thắng cookie pc_lang.
    headers: { 'X-PC-Lang': currentLang(), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  // Phiên web hết hạn (8 giờ) khi trang đang mở. /me và trang đăng nhập tự xử lý 401.
  if (response.status === 401 && path !== '/me' && location.pathname !== '/app/login') location.assign('/app/login');
  if (!response.ok) throw new ApiError(response.status, text.trim() || response.statusText);
  return (text ? JSON.parse(text) : null) as T;
}

export async function logout() {
  await fetch('/pilot/logout', { method: 'POST', credentials: 'same-origin' });
  location.href = '/app/login';
}
