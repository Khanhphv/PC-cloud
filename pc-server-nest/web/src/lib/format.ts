// Hàm thuần dùng chung cho các trang SPA. Không đụng DOM để test được bằng node:test
// (biên dịch cùng tsconfig gốc, xem test/web-format.test.ts).

export type Role = 'admin' | 'owner' | 'renter';

// Trang mở đầu sau khi đăng nhập: ưu tiên việc hằng ngày của vai trò.
export function homePath(roles: Role[]): string {
  if (roles.includes('admin')) return '/app/admin';
  if (roles.includes('owner')) return '/app/host';
  if (roles.includes('renter')) return '/app/me';
  return '/app/login';
}

// Khu nào được mở theo vai trò; server vẫn kiểm tra lại từng API.
export function allowedSection(path: string, roles: Role[]): boolean {
  if (path.startsWith('/app/admin')) return roles.includes('admin');
  if (path.startsWith('/app/host')) return roles.includes('owner');
  if (path.startsWith('/app/me')) return roles.includes('renter');
  return true;
}

export function formatVnd(value: number): string {
  return new Intl.NumberFormat('vi-VN').format(Math.round(value)) + ' đ';
}

export function formatTime(ms: number): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('vi-VN', { hour12: false, timeZone: 'Asia/Ho_Chi_Minh' });
}

export function formatRemaining(untilMs: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((untilMs - now) / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} giờ ${minutes % 60} phút` : `${minutes} phút ${seconds % 60} giây`;
}

const phaseLabels: Record<string, string> = {
  arming: 'Đang giữ máy', armed: 'Chờ hình đầu', committing: 'Đang bắt đầu', running: 'Đang chơi',
  cleanup: 'Đang dọn máy', dirty: 'Chờ chủ máy xác nhận sạch',
};

export function phaseLabel(phase: string): string {
  return phaseLabels[phase] ?? (phase || 'Đã kết thúc');
}

const stateLabels: Record<string, string> = {
  offline: 'Offline', renting: 'Đang cho thuê', needs_action: 'Cần xử lý', closed: 'Tắt cho thuê', ready: 'Sẵn sàng',
};

export function stateLabel(state: string): string {
  return stateLabels[state] ?? state;
}

// Trạng thái 1 phiên trong lịch sử, theo cùng quy tắc với server (pilot-sessions.ts).
export function sessionLabel(row: { deadline: number; wait_until: number; phase: string }, now = Date.now()): string {
  if (row.phase) return phaseLabel(row.phase);
  if (row.deadline > now) return 'Đang chơi';
  if (row.deadline > 0) return 'Đã dùng';
  if (row.wait_until > now) return 'Chờ hình đầu';
  return 'Chưa dùng';
}

export function validDiscordId(value: string): boolean {
  return /^[1-9][0-9]{0,19}$/.test(value.trim());
}

// Mã chống gửi trùng khi cấp lượt (server bỏ qua yêu cầu cùng mã).
export function requestId(random: () => number = Math.random): string {
  let id = '';
  while (id.length < 24) id += Math.floor(random() * 36).toString(36);
  return id;
}

export interface ReadinessCheck { label: string; ok: boolean; pending?: boolean; text: string }

// Danh sách "sẵn sàng cho thuê" trên thẻ PC của chủ máy: từng điều kiện người thuê cần.
export function readiness(pc: {
  online: boolean; sunshine_version: string; gpu: string; connect_mode: string; enabled: boolean;
}): ReadinessCheck[] {
  return [
    { label: 'Kết nối', ok: pc.online, text: pc.online ? 'Online' : 'PC đang tắt hoặc mất mạng' },
    { label: 'Sunshine', ok: !!pc.sunshine_version, pending: pc.online && !pc.sunshine_version,
      text: pc.sunshine_version ? 'Đã cài ' + pc.sunshine_version : pc.online ? 'Đang cài…' : 'Chưa cài' },
    { label: 'GPU', ok: /nvidia|geforce|rtx|gtx/i.test(pc.gpu), text: pc.gpu || 'Chưa nhận' },
    { label: 'Đường vào', ok: pc.connect_mode === 'public' || pc.connect_mode === 'tailscale',
      pending: pc.online && !pc.connect_mode,
      text: pc.connect_mode === 'public' ? 'IP public' : pc.connect_mode === 'tailscale' ? 'Tailscale' : pc.connect_mode ? 'Chưa có' : 'Đang kiểm tra…' },
    { label: 'Cho thuê', ok: pc.enabled, text: pc.enabled ? 'Đang mở' : 'Chưa bật' },
  ];
}
