// Cách đọc dữ liệu tiền trên web (hàm thuần, test ở test/web-money.test.ts).
import { formatVnd, numberSeparators, phaseLabel } from './format';
import { t, TextKey } from './i18n';

export type MoneyTone = 'green' | 'blue' | 'yellow' | 'red' | 'gray';

// ---- Danh sách nhiều trang, tự làm mới trang đầu ----

export interface PageOf<T> { items: T[]; next: number | null }

// Ghép trang đầu vừa tải lại với các trang cũ đã mở. Trang đầu là dữ liệu mới nhất trong khoảng id của
// nó; dòng cũ hơn thì giữ lại, kể cả dòng vừa bị dòng mới đẩy ra khỏi trang đầu.
export function mergeFirst<T extends { id: number }>(seen: PageOf<T> | undefined, first: PageOf<T>): PageOf<T> {
  const last = first.items.at(-1);
  if (!seen || first.next === null || !last) return first;
  // Hơn một trang dòng mới (vd máy vừa ngủ dậy): giữa hai phần có chỗ chưa tải, ghép vào là mất dòng.
  if (!seen.items.length || last.id > seen.items[0].id) return first;
  const older = seen.items.filter((item) => item.id < last.id);
  return older.length ? { items: [...first.items, ...older], next: seen.next } : first;
}

// Nối trang kế tiếp (before = seen.next lúc tải).
export function mergeOlder<T extends { id: number }>(seen: PageOf<T>, before: number, page: PageOf<T>): PageOf<T> {
  if (seen.next !== before) return seen; // đã tải trang này rồi hoặc danh sách vừa làm lại từ đầu
  return { items: [...seen.items, ...page.items.filter((item) => item.id < before)], next: page.next };
}

// ---- Nhập tiền ----

// Số tiền dán từ nơi khác: "500,000 VND", "+1.500.000đ", "50000.00". Tiền luôn là số nguyên nên dấu chấm
// và phẩy chỉ là dấu ngăn hàng nghìn, trừ đuôi ".00". Không đọc chắc được thì undefined.
export function pastedAmount(text: string): number | undefined {
  const value = text.replace(/\s|đ|₫|vnđ|vnd/gi, '').replace(/[.,]0{1,2}$/, '');
  if (!/^[+-]?(\d+|\d{1,3}(\.\d{3})+|\d{1,3}(,\d{3})+)$/.test(value)) return undefined;
  const amount = Number(value.replace(/[.,]/g, ''));
  return Number.isSafeInteger(amount) ? amount : undefined;
}

// ---- Nạp tiền ----

export function topupError(amount: string | number, min: number, max: number): string | undefined {
  const value = Number(amount);
  if (amount === '' || !Number.isSafeInteger(value) || value < min || value > max) return t('money.range', { min: formatVnd(min), max: formatVnd(max) });
}

export interface Entry { id: number; kind: string; amount: number }

export function lastEntry(entries: readonly Entry[]): number {
  return entries.reduce((max, entry) => Math.max(max, entry.id), 0);
}

// Tổng tiền nạp về kể từ lúc mở khung nạp tiền (since: id bút toán mới nhất lúc đó).
export function received(entries: readonly Entry[], since: number): number {
  return entries.reduce((sum, entry) => entry.kind === 'topup' && entry.id > since ? sum + entry.amount : sum, 0);
}

// ---- Bút toán ----

const entryKeys: Record<string, TextKey> = {
  topup: 'entry.topup', charge: 'entry.charge', refund: 'entry.refund', adjust: 'entry.adjust', earning: 'entry.earning', payout: 'entry.payout',
};

export function entryLabel(kind: string): string {
  return Object.hasOwn(entryKeys, kind) ? t(entryKeys[kind]) : kind;
}

export function formatSigned(amount: number): string {
  return amount > 0 ? '+' + formatVnd(amount) : formatVnd(amount);
}

// ---- Phí nền tảng ----

// Phần vạn → "2,5%" (en/zh: "2.5%"). Hiện số lẻ chỉ khi có.
export function formatPercent(bps: number): string {
  const whole = Math.floor(bps / 100);
  const rest = bps % 100;
  return rest ? `${whole}${numberSeparators().decimalSeparator}${String(rest).padStart(2, '0').replace(/0$/, '')}%` : `${whole}%`;
}

// Ô nhập phần trăm phí: cùng luật với server (0-100, tối đa 2 số lẻ). Nhận cả dấu phẩy; normalizePercent
// đổi về dấu chấm trước khi gửi.
export function normalizePercent(text: string): string {
  return text.trim().replace(',', '.');
}

export function percentError(text: string): string | undefined {
  const value = normalizePercent(text);
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(value);
  if (!match || Number(value) > 100) return 'Từ 0 đến 100, tối đa 2 số lẻ';
}

// ---- Phiên thuê ----

export interface RentalRow {
  status: string; minutes: number; used_minutes: number; hold: number; charged: number; refunded: number; started_ms: number; ended_ms: number; end_reason: string;
}

export function rentalStatus(rental: Pick<RentalRow, 'status' | 'started_ms' | 'ended_ms'>): { tone: MoneyTone; label: string } {
  // Phiên đã dừng, server còn chờ máy xác nhận rồi mới trừ tiền.
  if (rental.status === 'held' && rental.ended_ms) return { tone: 'gray', label: t('rental.settling') };
  if (rental.status === 'held') return rental.started_ms ? { tone: 'blue', label: t('phase.running') } : { tone: 'gray', label: t('phase.arming') };
  return { tone: 'gray', label: t(rental.status === 'settled' ? 'phase.ended' : 'rental.notCharged') };
}

// Vì sao phiên kết thúc. self: người đang đọc chính là người thuê.
export function endReason(rental: Pick<RentalRow, 'status' | 'started_ms' | 'end_reason'>, self: boolean): string {
  if (rental.status === 'held') return '';
  const who = t(self ? 'end.you' : 'end.customer');
  switch (rental.end_reason) {
    case 'cancel': return t('end.canceled', { who });
    case 'end': return t(rental.started_ms ? 'end.ended' : 'end.canceled', { who });
    case 'stop': case 'revoke': return t('end.stopped');
    case 'expired': return t(rental.started_ms ? 'end.timeUp' : 'end.waitExpired');
    case 'refused': return t('end.refused');
    case 'lost': return t(rental.started_ms ? 'end.lost' : 'end.lostBefore');
    default: return '';
  }
}

export function rentalMinutes(rental: Pick<RentalRow, 'status' | 'minutes' | 'used_minutes'>): string {
  return rental.status === 'held' ? t('rental.booked', { count: rental.minutes })
    : t('rental.used', { used: rental.used_minutes, count: rental.minutes });
}

export function rentalMoney(rental: Pick<RentalRow, 'status' | 'hold' | 'charged' | 'refunded'>): { text: string; note: string } {
  if (rental.status === 'held') return { text: formatVnd(rental.hold), note: t('rental.held') };
  return { text: formatVnd(rental.charged), note: rental.refunded ? t('rental.refunded', { amount: formatVnd(rental.refunded) }) : '' };
}

export interface FreeRow { minutes: number; wait_until: number; deadline: number; phase: string }

// Lượt miễn phí. Việc dọn máy sau phiên là của chủ máy, với người thuê thì phiên đã kết thúc.
export function freeStatus(free: FreeRow, now = Date.now()): { tone: MoneyTone; label: string } {
  if (['arming', 'armed', 'committing', 'running'].includes(free.phase) && (!free.deadline || free.deadline > now)) {
    return { tone: free.phase === 'arming' || free.phase === 'armed' ? 'gray' : 'blue', label: phaseLabel(free.phase) };
  }
  return { tone: 'gray', label: t(free.deadline ? 'phase.ended' : 'rental.noPicture') };
}

// Lúc bắt đầu, để xếp chung với phiên trả tiền. Lần chưa lên hình chỉ còn mốc hết hạn chờ. Kết thúc sớm
// thì deadline là lúc kết thúc, nên chặn dưới bằng lúc giữ máy (hạn chờ luôn là 2 phút).
export function freeStart(free: FreeRow): number {
  return free.deadline ? Math.max(free.deadline - free.minutes * 60_000, free.wait_until - 120_000) : free.wait_until;
}

// ---- Quản trị ----

export function bankStatus(status: string): { tone: MoneyTone; label: string } {
  if (status === 'credited') return { tone: 'green', label: 'Đã cộng ví' };
  if (status === 'unmatched') return { tone: 'yellow', label: 'Chưa rõ của ai' };
  if (status === 'review') return { tone: 'yellow', label: 'Cần kiểm tra' };
  return { tone: 'gray', label: 'Đã bỏ qua' };
}

export const maxManual = 100_000_000;

// Khớp với kiểm tra ở src/billing/finance-admin.ts.
export function manualError(amount: string | number, max = maxManual): string | undefined {
  const value = Number(amount);
  if (amount === '' || !Number.isSafeInteger(value) || value === 0) return 'Nhập số tiền';
  if (value < 0) return 'Số tiền phải lớn hơn 0';
  if (value > max) return 'Tối đa ' + formatVnd(max);
}

export function reasonError(reason: string): string | undefined {
  const length = reason.trim().length;
  return length < 3 || length > 200 ? 'Cần từ 3 đến 200 ký tự' : undefined;
}
