// Hàm thuần dùng chung cho các trang SPA. Không đụng DOM để test được bằng node:test
// (biên dịch cùng tsconfig gốc, xem test/web-format.test.ts).
import { currentLang, t, TextKey } from './i18n';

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

export type AdminTab = 'overview' | 'sessions' | 'fleet' | 'grants' | 'users' | 'finance' | 'logs' | 'device-logs' | 'crashes' | 'updates';

// Mỗi mục quản trị có đường dẫn riêng (/app/admin/fleet...) để mở lại/gửi link được.
// logs, device-logs, crashes, updates là menu "Công cụ server" (trước đây là trang HTML /admin/*).
export function adminTab(path: string): AdminTab | undefined {
  const tab = /^\/app\/admin\/(overview|sessions|fleet|grants|users|finance|logs|device-logs|crashes|updates)\/?$/.exec(path)?.[1];
  return tab as AdminTab | undefined;
}

// Đường dẫn thật cần mở: /app/ về trang của vai trò, /app/admin về mục đầu tiên.
export function canonicalPath(path: string, roles: Role[]): string {
  const target = path === '/app' || path === '/app/' ? homePath(roles) : path;
  return target === '/app/admin' || target === '/app/admin/' ? '/app/admin/overview' : target;
}

// Link tray mở lúc chưa đăng nhập: chỉ nhớ đúng dạng server tạo ra (/owner), không nhận URL tùy ý.
export function returnPath(saved: string | null, roles: Role[]): string | undefined {
  return saved && roles.includes('owner') && /^\/app\/host\?pc=[^&#/\\]+(&action=clean)?$/.test(saved) ? saved : undefined;
}

// Discord ID dài 17–20 số: rút gọn để đọc nhanh, bản đầy đủ để ở title.
export function shortId(id: string): string {
  return id.length > 10 ? `${id.slice(0, 4)}…${id.slice(-4)}` : id;
}

// Tiền luôn là VND. Dấu cách không ngắt dòng để đơn vị luôn đi cùng số.
export function formatVnd(value: number): string {
  const vi = currentLang() === 'vi';
  return new Intl.NumberFormat(vi ? 'vi-VN' : 'en-US').format(Math.round(value)) + (vi ? '\u00a0đ' : '\u00a0VND');
}

// Dấu ngăn cách cho ô nhập số (NumberInput), cùng kiểu với formatVnd.
export function numberSeparators(): { thousandSeparator: string; decimalSeparator: string } {
  return currentLang() === 'vi' ? { thousandSeparator: '.', decimalSeparator: ',' } : { thousandSeparator: ',', decimalSeparator: '.' };
}

// Giờ luôn theo Việt Nam. Bản en/zh ghi rõ GMT+7 vì người đọc có thể ở nơi khác.
export function formatTime(ms: number): string {
  if (!ms) return '—';
  const lang = currentLang();
  if (lang !== 'vi') {
    return new Date(ms).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-GB', {
      year: 'numeric', month: lang === 'zh' ? 'numeric' : 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Ho_Chi_Minh',
    }) + ' GMT+7';
  }
  return new Date(ms).toLocaleString('vi-VN', { hour12: false, timeZone: 'Asia/Ho_Chi_Minh' });
}

// Bản ngắn cho bảng: "16:11 18/12"; tiếng Anh viết tên tháng để không lẫn ngày với tháng.
export function formatShort(ms: number): string {
  if (!ms) return '—';
  const lang = currentLang();
  if (lang !== 'vi') {
    return new Date(ms).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-GB', {
      month: lang === 'zh' ? 'numeric' : 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Ho_Chi_Minh',
    });
  }
  return new Date(ms).toLocaleString('vi-VN', {
    hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', hour12: false, timeZone: 'Asia/Ho_Chi_Minh',
  });
}

// Dòng log: cần giây để đối chiếu với log trên máy, "16:11:05 18-12".
const clockFormat = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', day: '2-digit', month: '2-digit', hour12: false, timeZone: 'Asia/Ho_Chi_Minh',
});
export function formatClock(ms: number): string {
  return ms ? clockFormat.format(new Date(ms)) : '—';
}

const phaseKeys: Record<string, TextKey> = {
  '': 'phase.ended', arming: 'phase.arming', armed: 'phase.armed', committing: 'phase.committing', running: 'phase.running',
  cleanup: 'phase.cleanup', dirty: 'phase.dirty',
};

export function phaseLabel(phase: string): string {
  return Object.hasOwn(phaseKeys, phase) ? t(phaseKeys[phase]) : phase;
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
    { label: t('check.connection'), ok: pc.online, text: t(pc.online ? 'check.online' : 'check.offline') },
    { label: 'Sunshine', ok: !!pc.sunshine_version, pending: pc.online && !pc.sunshine_version,
      text: pc.sunshine_version ? t('check.installed', { version: pc.sunshine_version }) : t(pc.online ? 'check.installing' : 'check.notInstalled') },
    { label: 'GPU', ok: /nvidia|geforce|rtx|gtx/i.test(pc.gpu), text: pc.gpu || t('check.noGpu') },
    { label: t('check.route'), ok: pc.connect_mode === 'public' || pc.connect_mode === 'tailscale',
      pending: pc.online && !pc.connect_mode,
      text: pc.connect_mode === 'tailscale' ? 'Tailscale' : t(pc.connect_mode === 'public' ? 'check.publicIp' : pc.connect_mode ? 'check.noRoute' : 'check.checking') },
    { label: t('check.renting'), ok: pc.enabled, text: t(pc.enabled ? 'check.open' : 'check.closed') },
  ];
}
