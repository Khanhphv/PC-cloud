import type { DatabaseSync } from 'node:sqlite';
import type { Quote, Rentals } from '../billing/rentals';
import { PilotError } from './transaction';

// Mỗi lần giữ máy rồi bỏ là chủ máy phải vào xác nhận dọn. Cho phép 2 máy, để gặp máy lỗi vẫn đổi được máy
// khác, nhưng một ví nhỏ không khóa được cả đội máy bằng cách giữ rồi hủy lần lượt.
const maxAwaitingCleanup = 2;

// Tính cả phiên có hình mà host không xác nhận hạn: tiền được trả đủ nên không được dùng để khóa từng máy một.
// Host tự từ chối mở phiên thì không phải khách bỏ máy: không tính.
export function tooManyAwaitingCleanup(db: DatabaseSync, discord: string): boolean {
  const { waiting } = db.prepare(`SELECT count(*) AS waiting FROM rentals r JOIN pilot_leases l USING(attempt)
    WHERE r.renter=? AND r.confirmed=0 AND r.end_reason<>'refused' AND l.phase IN ('cleanup','dirty')`).get(discord)!;
  return Number(waiting) >= maxAwaitingCleanup;
}

// Chuẩn bị giữ máy trả tiền: kiểm tra giá và số dư rồi tạo lượt (pilot_grants) riêng cho lần thuê này,
// để phần giữ máy, ghép nối và cấp khóa Headscale phía sau chạy y như lượt thử. Gọi trong transaction
// của step(): bước sau lỗi thì lượt cũng mất theo. undefined: app gửi lại yêu cầu đã giữ máy thành công.
export function openPaidGrant(db: DatabaseSync, rentals: Rentals, input: {
  renter: string; discord?: string; agent: string; minutes: number; price: number;
}, now: number): Quote | undefined {
  const { renter, discord, agent, minutes, price } = input;
  if (!agent || !discord) throw new PilotError(400, 'invalid rental');
  const active = db.prepare(`SELECT s.agent, r.minutes, r.price FROM pilot_grants g JOIN pilot_sessions s USING(renter,agent)
    LEFT JOIN pilot_leases l USING(attempt) LEFT JOIN rentals r USING(attempt)
    WHERE g.renter=? AND (l.phase='committing' OR s.deadline>? OR (s.deadline=0 AND s.wait_until>?))`).get(renter, now, now);
  if (active) {
    if (active.agent === agent && active.minutes === minutes && active.price === price) return undefined;
    throw new PilotError(409, 'another session is active', 'session_active');
  }
  if (db.prepare(`SELECT 1 FROM pilot_grants g LEFT JOIN pilot_sessions s USING(renter,agent)
    WHERE g.renter=? AND g.agent=? AND coalesce(s.deadline,0)=0`).get(renter, agent)) throw new PilotError(409, 'free trial still available on this PC', 'trial_left');
  if (tooManyAwaitingCleanup(db, discord)) throw new PilotError(409, 'too many PCs awaiting cleanup', 'cleanup_limit');
  const quote = rentals.quote(discord, agent, minutes, price, now);
  db.prepare('DELETE FROM pilot_sessions WHERE renter=? AND agent=?').run(renter, agent);
  db.prepare('INSERT INTO pilot_grants VALUES(?,?,?) ON CONFLICT(renter,agent) DO UPDATE SET minutes=excluded.minutes').run(renter, agent, minutes);
  return quote;
}
