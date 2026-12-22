import { Injectable } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { Database } from '../database';
import { AttemptEvents } from '../pilot/attempt-events';
import { PilotError, transaction } from '../pilot/transaction';
import { Book, Ledger } from './ledger';
import { Rentals } from './rentals';

// request: mã do trang web sinh một lần cho mỗi lần mở form. Bấm hai lần hoặc gửi lại thì cùng mã nên
// chỉ ghi một lần; cùng mã mà khác nội dung thì sổ cái báo 409. by: người làm (Discord ID hoặc local:tên).
export interface ManualEntry { request: string; amount: number; reason: string; by: string }

const maxAmount = 100_000_000;

function valid({ request, amount, reason }: ManualEntry, allowNegative = false) {
  if (!/^[A-Za-z0-9-]{16,80}$/.test(request)) throw new PilotError(400, 'Mã yêu cầu không hợp lệ');
  if (!Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > maxAmount || (amount < 0 && !allowNegative)) {
    throw new PilotError(400, 'Số tiền không hợp lệ');
  }
  validReason(reason);
}

function validReason(reason: string) {
  if (reason.length < 3 || reason.length > 200) throw new PilotError(400, 'Cần ghi lý do từ 3 đến 200 ký tự');
}

// Thao tác tiền bằng tay của quản trị. Không sửa số dư trực tiếp: mỗi thao tác là một bút toán mới có
// người làm và lý do.
@Injectable()
export class FinanceAdmin {
  private readonly db: DatabaseSync;

  constructor(database: Database, private readonly ledger: Ledger, private readonly rentals: Rentals, private readonly events: AttemptEvents) {
    this.db = database.connection;
  }

  // Gán khoản chưa khớp (hoặc nghi trùng, hoặc đã lỡ bỏ qua) cho một người thuê.
  creditTransfer(id: number, discord: string, by: string) {
    transaction(this.db, () => {
      const row = this.transfer(id);
      if (row.status === 'credited') {
        if (row.discord === discord) return;
        throw new PilotError(409, 'Giao dịch đã cộng cho người khác');
      }
      this.requireAccount('renter', discord);
      const ref = 'bank:' + id;
      this.ledger.append({ book: 'renter', account: discord, kind: 'topup', amount: Number(row.amount), ref, by, note: 'quản trị gán giao dịch' });
      this.db.prepare("UPDATE bank_transactions SET status='credited',discord=?,ledger_ref=?,handled_by=?,handled_ms=? WHERE id=?")
        .run(discord, ref, by, Date.now(), id);
    });
  }

  ignoreTransfer(id: number, reason: string, by: string) {
    validReason(reason);
    transaction(this.db, () => {
      const { status } = this.transfer(id);
      if (status === 'credited') throw new PilotError(409, 'Giao dịch đã cộng vào ví');
      if (status === 'ignored') return;
      this.db.prepare("UPDATE bank_transactions SET status='ignored',reason=?,handled_by=?,handled_ms=? WHERE id=?").run(reason, by, Date.now(), id);
    });
  }

  // Cộng hoặc trừ ví người thuê / số tiền còn nợ chủ máy. Không trừ vào phần đang giữ cho phiên thuê.
  adjust(book: Book, discord: string, entry: ManualEntry) {
    valid(entry, true);
    transaction(this.db, () => {
      this.requireAccount(book, discord);
      const { amount, by, reason: note } = entry;
      if (!this.ledger.append({ book, account: discord, kind: 'adjust', amount, ref: 'adjust:' + entry.request, by, note })) return;
      if (amount < 0 && book === 'renter' && this.rentals.wallet(discord).available < 0) throw new PilotError(409, 'Ví không đủ số dư khả dụng');
    });
  }

  // Hoàn tiền một phiên đã trừ, một hoặc nhiều lần. Phần chủ máy bị trừ theo đúng tỷ lệ đã chia; tính
  // trên tổng đã hoàn nên hoàn nhiều lần không lệch vì làm tròn, hoàn hết thì chủ máy về đúng 0.
  refund(attempt: string, entry: ManualEntry) {
    valid(entry);
    transaction(this.db, () => {
      const rental = this.db.prepare('SELECT agent,renter,owner,status,charged,earning,refunded,owner_refunded FROM rentals WHERE attempt=?').get(attempt);
      if (!rental) throw new PilotError(404, 'Không tìm thấy phiên trả tiền');
      if (rental.status !== 'settled') throw new PilotError(409, 'Phiên chưa trừ tiền');
      const { amount, by, reason: note } = entry;
      const ref = `${attempt}:${entry.request}`;
      if (!this.ledger.append({ book: 'renter', account: String(rental.renter), kind: 'refund', amount, ref, by, note })) return;
      const charged = Number(rental.charged);
      const refunded = Number(rental.refunded) + amount;
      if (refunded > charged) throw new PilotError(409, 'Tổng tiền hoàn vượt quá số đã trừ');
      const ownerRefunded = Math.floor(Number(rental.earning) * refunded / charged);
      const share = ownerRefunded - Number(rental.owner_refunded);
      if (share) this.ledger.append({ book: 'owner', account: String(rental.owner), kind: 'refund', amount: -share, ref, by, note });
      this.db.prepare('UPDATE rentals SET refunded=?,owner_refunded=? WHERE attempt=?').run(refunded, ownerRefunded, attempt);
      this.events.record(attempt, String(rental.agent), 'admin', 'refund', `hoàn ${amount} đ: ${note}`);
    });
  }

  // Bỏ cờ "cần xem" sau khi quản trị đã kiểm phiên.
  reviewed(attempt: string, by: string) {
    transaction(this.db, () => {
      const rental = this.db.prepare('SELECT agent,flagged FROM rentals WHERE attempt=?').get(attempt);
      if (!rental) throw new PilotError(404, 'Không tìm thấy phiên trả tiền');
      if (!rental.flagged) return;
      this.db.prepare('UPDATE rentals SET flagged=0 WHERE attempt=?').run(attempt);
      this.events.record(attempt, String(rental.agent), 'admin', 'reviewed', 'đã xem: ' + by);
    });
  }

  // Ghi nhận đã chuyển khoản cho chủ máy (chuyển tay ngoài hệ thống). reason: mã giao dịch ngân hàng.
  payout(discord: string, entry: ManualEntry) {
    valid(entry);
    transaction(this.db, () => {
      this.requireAccount('owner', discord);
      if (!this.ledger.append({
        book: 'owner', account: discord, kind: 'payout', amount: -entry.amount, ref: 'payout:' + entry.request, by: entry.by, note: entry.reason,
      })) return;
      if (this.ledger.balance('owner', discord) < 0) throw new PilotError(409, 'Số tiền vượt quá số còn nợ chủ máy');
    });
  }

  private transfer(id: number) {
    const row = Number.isSafeInteger(id) ? this.db.prepare('SELECT status,amount,discord FROM bank_transactions WHERE id=?').get(id) : undefined;
    if (!row) throw new PilotError(404, 'Không tìm thấy giao dịch');
    return row;
  }

  // Chặn gõ nhầm Discord ID. Người đã bị thu hồi quyền vẫn còn ví nên vẫn nhận được tiền.
  private requireAccount(book: Book, discord: string) {
    const known = book === 'renter'
      ? this.db.prepare(`SELECT 1 FROM pilot_discord_accounts WHERE discord_id=?1 UNION SELECT 1 FROM wallet_codes WHERE discord=?1
          UNION SELECT 1 FROM ledger WHERE book='renter' AND account=?1`).get(discord)
      : this.db.prepare(`SELECT 1 FROM pilot_owners WHERE discord=?1 UNION SELECT 1 FROM ledger WHERE book='owner' AND account=?1`).get(discord);
    if (!known) throw new PilotError(404, book === 'renter' ? 'Không tìm thấy người thuê này' : 'Không tìm thấy chủ máy này');
  }
}
