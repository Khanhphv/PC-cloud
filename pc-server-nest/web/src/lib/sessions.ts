// Cách đọc một phiên thuê ở khu quản trị (hàm thuần, test ở test/web-sessions.test.ts).
import { phaseLabel } from './format';

export type SessionTone = 'green' | 'blue' | 'yellow' | 'red' | 'gray';
export interface SessionRow {
  phase: string; deadline: number; wait_until: number; reserved_at: number; frame_at: number; ended_by: string;
}
export type SessionFilter = 'active' | 'today' | 'noframe' | 'all';

// Phiên không còn lease mà chưa có hạn phiên là chưa lên hình. Phiên cũ mất sự kiện nhưng có hạn vẫn là đã lên hình.
const hadFrame = (s: SessionRow) => s.frame_at > 0 || s.deadline > 0;
const isLive = (phase: string) => ['arming', 'armed', 'committing', 'running'].includes(phase);

export function canStop(s: { phase: string }): boolean {
  return isLive(s.phase);
}

export function sessionStatus(s: SessionRow): { tone: SessionTone; label: string } {
  if (s.phase === 'arming' || s.phase === 'armed') return { tone: 'gray', label: phaseLabel(s.phase) };
  if (isLive(s.phase)) return { tone: 'blue', label: phaseLabel(s.phase) };
  if (s.phase === 'cleanup') return { tone: 'yellow', label: 'Đang dọn máy' };
  if (s.phase === 'dirty') return { tone: 'yellow', label: 'Chờ xác nhận sạch' };
  if (hadFrame(s)) return { tone: 'gray', label: 'Đã kết thúc' };
  if (s.ended_by === 'cancel' || s.ended_by === 'end') return { tone: 'gray', label: 'Khách hủy' };
  if (s.ended_by === 'stop' || s.ended_by === 'revoke') return { tone: 'gray', label: 'Bị ngắt' };
  return { tone: 'red', label: 'Không lên hình' };
}

export function firstFrame(s: SessionRow, now = Date.now()): string {
  if (s.frame_at && s.reserved_at) return formatElapsed(s.frame_at - s.reserved_at).replace(/s$/, ' giây');
  if (s.phase === 'arming' || s.phase === 'armed') return s.reserved_at ? 'đang chờ ' + clock(now - s.reserved_at) : 'đang chờ';
  return hadFrame(s) ? '—' : 'không có hình';
}

// Cột "Còn lại": urgent khi sắp hết giờ (dưới 5 phút).
export function remaining(s: SessionRow, now = Date.now()): { text: string; urgent: boolean } {
  if (s.phase === 'running' || s.phase === 'committing') {
    if (!s.deadline) return { text: '—', urgent: false };
    const left = s.deadline - now;
    return left <= 0 ? { text: 'Đã hết giờ', urgent: true }
      : { text: left < 60_000 ? 'dưới 1 phút' : Math.floor(left / 60_000) + ' phút', urgent: left < 5 * 60_000 };
  }
  if (isLive(s.phase)) return { text: '—', urgent: false };
  return { text: hadFrame(s) ? 'Đã kết thúc' : 'Không trừ lượt', urgent: false };
}

const steps = ['Giữ máy', 'Hình đầu', 'Đang chơi', 'Dọn máy', 'Xác nhận'];

// Thanh tiến trình ở khung timeline: bước nào đã qua; current là bước xa nhất đã tới.
export function sessionSteps(s: SessionRow): Array<{ label: string; done: boolean; current: boolean }> {
  const frame = hadFrame(s) || s.phase === 'committing' || s.phase === 'running';
  const done = [true, frame, frame && s.phase !== 'committing', !isLive(s.phase) && s.phase !== 'cleanup', s.phase === ''];
  const current = s.phase === 'cleanup' ? 3 : done.lastIndexOf(true);
  return steps.map((label, i) => ({ label, done: done[i], current: i === current }));
}

const day = (ms: number) => new Date(ms).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });

export function matchesSession(s: SessionRow, filter: SessionFilter, now = Date.now()): boolean {
  if (filter === 'active') return s.phase !== '';
  if (filter === 'today') return day(s.reserved_at || s.deadline || s.wait_until) === day(now);
  if (filter === 'noframe') return !isLive(s.phase) && !hadFrame(s);
  return true;
}

export function sessionCounts(rows: Array<{ phase: string }>) {
  const count = (...phases: string[]) => rows.filter((row) => phases.includes(row.phase)).length;
  return {
    arming: count('arming'), armed: count('armed'), playing: count('committing', 'running'), cleanup: count('cleanup'), dirty: count('dirty'),
  };
}

export type GrantGroup = 'unused' | 'active' | 'used';

// Trạng thái một lượt thử. Chỉ nhóm 'unused' thu lại được (server kiểm tra lại).
export function grantStatus(g: { phase: string; deadline: number }, now = Date.now()): { group: GrantGroup; tone: SessionTone; label: string } {
  if (isLive(g.phase)) return { group: 'active', tone: g.phase === 'arming' || g.phase === 'armed' ? 'gray' : 'blue', label: phaseLabel(g.phase) };
  if (g.deadline > now) return { group: 'active', tone: 'blue', label: 'Đang chơi' };
  if (g.deadline > 0) return { group: 'used', tone: 'gray', label: 'Đã dùng' };
  if (g.phase) return { group: 'active', tone: 'yellow', label: 'Chờ dọn máy' };
  return { group: 'unused', tone: 'green', label: 'Chưa dùng' };
}

// "4,2s" dưới 1 phút, "16:40" trở lên.
export function formatElapsed(ms: number): string {
  const value = Math.max(0, ms);
  return value < 59_950 ? (value / 1000).toFixed(1).replace('.', ',') + 's' : clock(value);
}

function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const [h, m, s] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
  const pad = (value: number) => String(value).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
