import { Injectable } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { Database } from '../database';
import { AttemptEvents } from '../pilot/attempt-events';
import { PilotError } from '../pilot/transaction';
import { Settings } from '../settings';
import { encoderBase, encoderIdle, lastEncoding } from './encoder-signal';
import { FeeRates } from './fee-rates';
import { Ledger } from './ledger';

export type EndReason = 'cancel' | 'end' | 'stop' | 'revoke' | 'expired' | 'lost' | 'refused';

// Khách mất nhịp bao lâu thì coi là đã thoát; cũng là thời gian chờ host xác nhận trước khi trả tiền.
export const lostAfterMs = 10 * 60_000;
// App báo 30 giây một lần: nhịp cuối trong khoảng này thì coi như dùng máy tới đúng lúc kết thúc.
const freshMs = 45_000;
// Stream đủ lâu để GPU (15 giây một mẫu) chắc chắn phải thấy khách ít nhất một lần.
const seenByGpuMs = 60_000;

export interface Quote { agent: string; discord: string; owner: string; price: number; minutes: number; hold: number; encoderBase: number }

interface Rental {
  attempt: string; agent: string; renter: string; owner: string; price: number; fee_bps: number; minutes: number; hold: number;
  until_ms: number; started_ms: number; confirmed: number; ended_ms: number; end_reason: string;
  alive_ms: number; resumed_ms: number; used_until: number; holding: number; enc_base: number; status: string; used_minutes: number; charged: number; refunded: number;
}

// Các gói thời lượng app cho chọn. quote() nhận mọi bội số 30 phút, để app cũ (danh sách ghi cứng) vẫn thuê được.
const packageMinutes = [30, 60, 90, 120, 180, 240, 360, 480];

export const rentalCost = (price: number, minutes: number) => Math.ceil(price * minutes / 60);

// Gói kèm số tiền giữ trước: app hiện đúng số này, không tự tính.
export const rentalPackages = (price: number) => packageMinutes.map((minutes) => ({ minutes, hold: rentalCost(price, minutes) }));

// Thuê trả tiền (docs/payments-plan.md § Thuê trả tiền). Tiền giữ là dòng 'held' ở đây, không nằm trong
// sổ cái; chỉ khi chốt mới ghi sổ. Các hàm ghi đều gọi trong transaction của nơi gọi.
@Injectable()
export class Rentals {
  private readonly db: DatabaseSync;

  constructor(
    database: Database, private readonly settings: Settings, private readonly ledger: Ledger, private readonly events: AttemptEvents,
    private readonly fees: FeeRates,
  ) {
    this.db = database.connection;
  }

  get enabled(): boolean {
    return !!this.settings.payments;
  }

  wallet(discord: string) {
    const balance = this.ledger.balance('renter', discord);
    const held = Number(this.db.prepare("SELECT coalesce(sum(hold),0) AS held FROM rentals WHERE renter=? AND status='held'").get(discord)!.held);
    return { balance, held, available: balance - held };
  }

  // PC thuê trả tiền được không, với người này. Không có tín hiệu GPU thì không tính tiền công bằng
  // được khi app mất mạng, nên chưa cho thuê.
  offer(discord: string, agent: string, now = Date.now()): { price: number; owner: string; encoderBase: number } | undefined {
    const pc = this.db.prepare('SELECT price,owner FROM pilot_pcs WHERE agent=? AND owner IS NOT NULL AND enabled=1').get(agent);
    const price = Number(pc?.price);
    if (!this.enabled || !pc || !Number.isSafeInteger(price) || price <= 0 || pc.owner === discord) return undefined;
    const base = encoderBase(this.db, agent, now);
    return base === undefined ? undefined : { price, owner: String(pc.owner), encoderBase: base };
  }

  // Kiểm tra trước khi giữ máy. price là giá app đang hiện cho khách.
  quote(discord: string, agent: string, minutes: number, price: number, now = Date.now()): Quote {
    if (!Number.isInteger(minutes) || minutes < 30 || minutes > 480 || minutes % 30) throw new PilotError(400, 'invalid minutes', 'minutes_invalid');
    const offer = this.offer(discord, agent, now);
    if (!offer) throw new PilotError(409, 'PC not available for paid rental', 'paid_unavailable');
    if (offer.price !== price) throw new PilotError(409, 'price changed', 'price_changed');
    const hold = rentalCost(price, minutes);
    if (this.wallet(discord).available < hold) throw new PilotError(402, 'insufficient balance', 'balance_low');
    return { agent, discord, minutes, hold, ...offer };
  }

  // Chụp tỷ lệ phí hiện hành vào dòng thuê: về sau chốt tiền và hoàn tiền chỉ đọc fee_bps ở đây, không đọc
  // lại bảng phí, nên quản trị đổi phí giữa chừng không đổi số tiền của phiên này.
  hold(attempt: string, quote: Quote, until: number, now = Date.now()) {
    const fee = this.fees.require('platform');
    this.db.prepare(`INSERT INTO rentals(attempt,agent,renter,owner,price,fee_bps,fee_id,minutes,hold,enc_base,until_ms,created_ms,status)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'held')`).run(attempt, quote.agent, quote.discord, quote.owner, quote.price,
      fee.bps, fee.id, quote.minutes, quote.hold, quote.encoderBase, until, now);
  }

  // Có hình đầu: bắt đầu tính giờ.
  start(attempt: string, until: number, now = Date.now()) {
    this.db.prepare(`UPDATE rentals SET started_ms=?1,alive_ms=?1,used_until=?1,until_ms=?2 WHERE attempt=?3 AND status='held' AND started_ms=0`)
      .run(now, until, attempt);
  }

  // Host xác nhận đã cài hạn ngắt. Chưa có xác nhận này thì không trừ tiền.
  confirm(attempt: string) {
    this.db.prepare("UPDATE rentals SET confirmed=1 WHERE attempt=? AND status='held' AND started_ms>0").run(attempt);
  }

  // App kết nối lại: đếm lại thời gian mất nhịp. Không phải bằng chứng đang chơi (có thể không lên hình
  // được), nên không đụng alive_ms: nếu không, khoảng nghỉ trước đó bị tính tiền.
  touch(attempt: string, now = Date.now()) {
    this.db.prepare("UPDATE rentals SET resumed_ms=? WHERE attempt=? AND status='held' AND started_ms>0 AND ended_ms=0").run(now, attempt);
  }

  // Nhịp của app. Mốc thời gian luôn là giờ server. 410: phiên đã dừng, app thôi gửi.
  alive(discord: string, attempt: string, state: string | undefined, now = Date.now()) {
    if (state !== 'streaming' && state !== 'holding') throw new PilotError(400, 'invalid state');
    const rental = this.find(attempt);
    if (rental?.renter !== discord || (rental.status === 'held' && !rental.started_ms)) throw new PilotError(409, 'stale attempt');
    if (rental.status !== 'held' || rental.ended_ms || now >= rental.until_ms) throw new PilotError(410, 'session ended');
    // Giữ máy: app ở ngoài stream nên không biết host còn sống không, observe() mới tính tiền phần này.
    this.db.prepare('UPDATE rentals SET alive_ms=?1,used_until=CASE WHEN ?2 THEN used_until ELSE ?1 END,holding=?2 WHERE attempt=?3')
      .run(now, Number(state === 'holding'), attempt);
    return { status: 'active', deadline: rental.until_ms };
  }

  // Phiên dừng: gọi ngay sau khi lease sang cleanup. Lần đầu tiên quyết định lý do và thời điểm.
  finish(attempt: string, reason: EndReason, now = Date.now()) {
    this.db.prepare(`UPDATE rentals SET ended_ms=min(?,until_ms),end_reason=? WHERE attempt=? AND status='held' AND ended_ms=0`)
      .run(now, reason, attempt);
    this.settle(attempt, now);
  }

  // Nơi duy nhất trừ hoặc trả tiền giữ. Gọi bao nhiêu lần cũng được: chỉ dòng 'held' đã dừng mới xử lý.
  settle(attempt: string, now = Date.now()) {
    const rental = this.find(attempt);
    if (rental?.status !== 'held') return;
    // Host offline thì không ai chuyển lease sang cleanup: hết hạn là dừng.
    const ended = rental.ended_ms || (now >= rental.until_ms ? rental.until_ms : 0);
    if (!ended) return;
    const reason = rental.end_reason || 'expired';
    if (!rental.started_ms) return this.close(rental, 'released', ended, reason, 0, false, now);
    if (!rental.confirmed) {
      const phase = this.db.prepare('SELECT phase FROM pilot_leases WHERE attempt=?').get(attempt)?.phase;
      if (phase === 'dirty' || now >= ended + lostAfterMs) this.close(rental, 'released', ended, reason, 0, true, now);
      return;
    }
    const used = this.usedUntil(rental, ended);
    const minutes = Math.min(rental.minutes, Math.max(1, Math.ceil((used - rental.started_ms) / 60_000)));
    // Khoảng trống dài mà không tự kết thúc được là host hoặc server mất mạng: quản trị nên xem.
    this.close(rental, 'settled', ended, reason, minutes, reason !== 'lost' && ended - used > lostAfterMs, now);
  }

  // Cập nhật bằng chứng khách đang dùng máy. online: host đang kết nối (Giữ máy chỉ tính khi host còn đó).
  observe(attempt: string, online: boolean, now = Date.now()) {
    const rental = this.find(attempt);
    if (rental?.status !== 'held' || !rental.started_ms || rental.ended_ms || now >= rental.until_ms) return;
    const used = rental.holding && online ? now : lastEncoding(this.db, rental.agent, rental.enc_base, rental.used_until, now);
    if (used > rental.used_until) this.db.prepare('UPDATE rentals SET used_until=? WHERE attempt=?').run(used, attempt);
  }

  // Khách đã thoát: 10 phút không có nhịp app và GPU không mã hóa gì suốt 10 phút đó. since: lúc server khởi
  // động, để khoảng server tắt không bị tính là khách im lặng.
  lost(attempt: string, since: number, now = Date.now()): boolean {
    const rental = this.find(attempt);
    if (rental?.status !== 'held' || !rental.started_ms || rental.ended_ms || rental.holding) return false;
    if (now - Math.max(rental.alive_ms, rental.resumed_ms, rental.used_until, since) < lostAfterMs) return false;
    // Host chưa xác nhận hạn thì app đã đóng stream từ lâu và không trừ đồng nào: chỉ còn việc trả tiền giữ.
    if (!rental.confirmed) return true;
    if (!encoderIdle(this.db, rental.agent, now - lostAfterMs, now)) return false;
    // Khách đã stream đủ lâu mà GPU chưa từng thấy: bộ đếm của máy này luôn là 0, số 0 không nói lên gì.
    // Phiên ngắn hơn (app sập ngay sau hình đầu) thì chưa kịp có mẫu, vẫn kết thúc để trả máy và tiền giữ.
    return rental.alive_ms - rental.started_ms < seenByGpuMs ||
      lastEncoding(this.db, rental.agent, rental.enc_base, rental.started_ms, now) > 0;
  }

  open(): Array<{ attempt: string; agent: string }> {
    return this.db.prepare("SELECT attempt,agent FROM rentals WHERE status='held' ORDER BY id").all()
      .map((row) => ({ attempt: String(row.attempt), agent: String(row.agent) }));
  }

  // Phần người thuê được xem. undefined: không phải phiên trả tiền của người này.
  receipt(discord: string | undefined, attempt: string) {
    const rental = attempt ? this.find(attempt) : undefined;
    if (!rental || rental.renter !== discord) return undefined;
    const { status, price, minutes, hold, charged } = rental;
    return {
      agent: rental.agent, status, price, minutes, hold, charged, refunded: rental.refunded, used_minutes: rental.used_minutes,
      started_at: rental.started_ms, ended_at: rental.ended_ms, end_reason: rental.end_reason,
      holding: rental.holding === 1, until: rental.until_ms,
    };
  }

  private find(attempt: string): Rental | undefined {
    return this.db.prepare('SELECT * FROM rentals WHERE attempt=?').get(attempt) as unknown as Rental | undefined;
  }

  private usedUntil(rental: Rental, ended: number): number {
    if (ended - (rental.holding ? rental.used_until : rental.alive_ms) <= freshMs) return ended;
    return Math.min(ended, Math.max(rental.used_until, lastEncoding(this.db, rental.agent, rental.enc_base, rental.used_until, ended)));
  }

  private close(rental: Rental, status: 'settled' | 'released', ended: number, reason: string, usedMinutes: number, flagged: boolean, now: number) {
    const { attempt } = rental;
    const charged = Math.min(rental.hold, rentalCost(rental.price, usedMinutes));
    const fee = Math.floor(charged * rental.fee_bps / 10_000);
    const earning = charged - fee;
    this.db.prepare(`UPDATE rentals SET status=?,ended_ms=?,end_reason=?,used_minutes=?,charged=?,fee=?,earning=?,flagged=?,settled_ms=?
      WHERE attempt=?`).run(status, ended, reason, usedMinutes, charged, fee, earning, Number(flagged), now, attempt);
    if (charged) this.ledger.append({ book: 'renter', account: rental.renter, kind: 'charge', amount: -charged, ref: attempt });
    if (earning) this.ledger.append({ book: 'owner', account: rental.owner, kind: 'earning', amount: earning, ref: attempt });
    // Bỏ lượt tạo riêng cho lần thuê này, nếu không nó thành lượt miễn phí. Quản trị đã cấp lượt mới ở
    // PC đó thì dòng phiên không còn, nên không xóa nhầm.
    this.db.prepare(`DELETE FROM pilot_grants WHERE EXISTS(SELECT 1 FROM pilot_sessions s
      WHERE s.attempt=? AND s.renter=pilot_grants.renter AND s.agent=pilot_grants.agent)`).run(attempt);
    this.events.record(attempt, rental.agent, 'server', 'settle', charged
      ? `trừ ${charged} đ cho ${usedMinutes} phút, trả lại ${rental.hold - charged} đ` : `trả lại toàn bộ ${rental.hold} đ`);
  }
}
