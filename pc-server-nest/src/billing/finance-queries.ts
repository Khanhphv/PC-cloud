import { Injectable } from '@nestjs/common';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { Database } from '../database';
import { FeeRates } from './fee-rates';
import { Rentals } from './rentals';

type Row = Record<string, unknown>;
export interface Page { items: Row[]; next: number | null }

const pageSize = 50;
const pcName = "coalesce(nullif(p.name,''),a.hostname,r.agent)";
const pcJoin = 'LEFT JOIN pilot_pcs p ON p.agent=r.agent LEFT JOIN agents a ON a.agent_id=r.agent';
// ref của bút toán về một lần thuê luôn bắt đầu bằng mã lần kết nối (32 ký tự).
const rentalOf = 'LEFT JOIN rentals r ON r.attempt=substr(l.ref,1,32)';

// Phần chỉ đọc cho web (/api/web). Mỗi hàm nhận Discord ID từ phiên đăng nhập, không từ tham số của
// người thuê hay chủ máy.
@Injectable()
export class FinanceQueries {
  private readonly db: DatabaseSync;

  constructor(database: Database, private readonly rentals: Rentals, private readonly fees: FeeRates) {
    this.db = database.connection;
  }

  // ---- Người thuê ----

  // Tiền vào ví: nạp, hoàn tiền, điều chỉnh. Không trả nội dung chuyển khoản gốc hay tên quản trị.
  renterEntries(discord: string, before: number): Page {
    return this.page(`SELECT l.id, l.kind, l.amount, l.created_ms AS at, CASE WHEN l.kind='topup' THEN '' ELSE l.note END AS reason,
        coalesce(b.bank,'') AS bank, coalesce(b.reference,'') AS reference, CASE WHEN r.id IS NULL THEN '' ELSE ${pcName} END AS name
      FROM ledger l LEFT JOIN bank_transactions b ON l.kind='topup' AND b.ledger_ref=l.ref ${rentalOf} ${pcJoin}
      WHERE l.book='renter' AND l.account=? AND l.kind IN ('topup','refund','adjust') AND l.id<? ORDER BY l.id DESC`, discord, before);
  }

  renterRentals(discord: string, before: number): Page {
    return this.page(`SELECT r.id, r.attempt, ${pcName} AS name, r.status, r.price, r.minutes, r.hold, r.used_minutes, r.charged, r.refunded,
        r.created_ms, r.started_ms, r.ended_ms, r.end_reason
      FROM rentals r ${pcJoin} WHERE r.renter=? AND r.id<? ORDER BY r.id DESC`, discord, before);
  }

  // Lượt miễn phí: chỉ còn lần gần nhất ở mỗi PC (pilot_sessions ghi đè khi giữ lại).
  freeSessions(discord: string): Row[] {
    return this.db.prepare(`SELECT s.attempt, coalesce(nullif(p.name,''),a.hostname,s.agent) AS name, s.minutes, s.wait_until, s.deadline,
        coalesce(l.phase,'') AS phase
      FROM pilot_sessions s JOIN pilot_discord_accounts d USING(renter) LEFT JOIN pilot_pcs p ON p.agent=s.agent
      LEFT JOIN agents a ON a.agent_id=s.agent LEFT JOIN pilot_leases l ON l.attempt=s.attempt
      WHERE d.discord_id=? AND NOT EXISTS(SELECT 1 FROM rentals r WHERE r.attempt=s.attempt) ORDER BY s.wait_until DESC`).all(discord);
  }

  // ---- Chủ máy ----

  ownerSummary(discord: string, now = Date.now()) {
    const vietnam = new Date(now + 7 * 3600_000);
    const month = Date.UTC(vietnam.getUTCFullYear(), vietnam.getUTCMonth(), 1) - 7 * 3600_000;
    return this.db.prepare(`SELECT coalesce(sum(amount),0) AS owed,
        coalesce(sum(CASE WHEN kind<>'payout' THEN amount END),0) AS earned,
        coalesce(sum(CASE WHEN kind<>'payout' AND created_ms>=? THEN amount END),0) AS earned_month,
        coalesce(-sum(CASE WHEN kind='payout' THEN amount END),0) AS paid
      FROM ledger WHERE book='owner' AND account=?`).get(month, discord)!;
  }

  // Không trả danh tính người thuê.
  ownerEntries(discord: string, before: number): Page {
    return this.page(`SELECT l.id, l.kind, l.amount, l.created_ms AS at, l.note AS reason, coalesce(r.agent,'') AS agent,
        CASE WHEN r.id IS NULL THEN '' ELSE ${pcName} END AS name,
        coalesce(r.used_minutes,0) AS used_minutes, coalesce(r.charged,0) AS charged, coalesce(r.fee,0) AS fee
      FROM ledger l ${rentalOf} ${pcJoin} WHERE l.book='owner' AND l.account=? AND l.id<? ORDER BY l.id DESC`, discord, before);
  }

  // ---- Quản trị ----

  summary() {
    return {
      ...this.db.prepare(`SELECT
        (SELECT coalesce(sum(amount),0) FROM ledger WHERE book='renter') AS wallets,
        (SELECT coalesce(sum(hold),0) FROM rentals WHERE status='held') AS held,
        (SELECT coalesce(sum(amount),0) FROM ledger WHERE book='owner') AS owed,
        (SELECT coalesce(sum(fee-refunded+owner_refunded),0) FROM rentals) AS platform,
        (SELECT count(*) FROM bank_transactions WHERE status IN ('unmatched','review')) AS bank_pending,
        (SELECT count(*) FROM rentals WHERE flagged=1) AS flagged`).get()!,
      enabled: this.rentals.enabled,
      // Tỷ lệ áp dụng cho phiên giữ máy từ giờ; phiên cũ giữ tỷ lệ đã chụp của nó.
      fee_bps: this.fees.current('platform')?.bps ?? null,
    };
  }

  // Lịch sử đổi phí, mới nhất trước. Không có cột tiền nên không lẫn với sổ cái.
  feeHistory(before: number): Page {
    return this.page("SELECT id,kind,bps,created_by,note,created_ms FROM fee_rates WHERE kind='platform' AND id<? ORDER BY id DESC", before);
  }

  // Số việc chờ quản trị: giao dịch chưa rõ và phiên cần xem.
  pending(): number {
    return Number(this.db.prepare(`SELECT (SELECT count(*) FROM bank_transactions WHERE status IN ('unmatched','review'))
      + (SELECT count(*) FROM rentals WHERE flagged=1) AS count`).get()!.count);
  }

  bank(pendingOnly: boolean, before: number): Page {
    return this.page(`SELECT id,account,reference,amount,content,bank,paid_at,status,reason,coalesce(discord,'') AS discord,
        handled_by,handled_ms,created_ms FROM bank_transactions
      WHERE ${pendingOnly ? "status IN ('unmatched','review')" : '1'} AND id<? ORDER BY id DESC`, before);
  }

  // Mọi ví có tiền hoặc từng có bút toán, kể cả người đã bị thu hồi quyền thuê.
  wallets(): Row[] {
    return this.db.prepare(`SELECT account AS discord_id, sum(amount) AS balance,
        coalesce((SELECT sum(hold) FROM rentals r WHERE r.renter=l.account AND r.status='held'),0) AS held,
        EXISTS(SELECT 1 FROM pilot_discord_accounts d WHERE d.discord_id=l.account) AS active
      FROM ledger l WHERE book='renter' GROUP BY account ORDER BY balance DESC, account`).all();
  }

  owners(): Row[] {
    return this.db.prepare(`SELECT account AS discord_id, sum(amount) AS owed,
        coalesce(sum(CASE WHEN kind<>'payout' THEN amount END),0) AS earned,
        coalesce(-sum(CASE WHEN kind='payout' THEN amount END),0) AS paid,
        coalesce(max(CASE WHEN kind='payout' THEN created_ms END),0) AS paid_at
      FROM ledger WHERE book='owner' GROUP BY account ORDER BY owed DESC, account`).all();
  }

  entries(book: 'renter' | 'owner', discord: string, before: number): Page {
    return this.page(`SELECT id,kind,amount,ref,created_by,note,created_ms FROM ledger
      WHERE book=? AND account=? AND id<? ORDER BY id DESC`, book, discord, before);
  }

  adminRentals(flaggedOnly: boolean, before: number): Page {
    return this.page(`SELECT r.*, ${pcName} AS name FROM rentals r ${pcJoin}
      WHERE ${flaggedOnly ? 'r.flagged=1' : '1'} AND r.id<? ORDER BY r.id DESC`, before);
  }

  adminRental(attempt: string): Row | undefined {
    return this.db.prepare(`SELECT r.*, ${pcName} AS name FROM rentals r ${pcJoin} WHERE r.attempt=?`).get(attempt);
  }

  private page(sql: string, ...values: SQLInputValue[]): Page {
    const rows = this.db.prepare(`${sql} LIMIT ${pageSize + 1}`).all(...values);
    const items = rows.slice(0, pageSize);
    return { items, next: rows.length > pageSize ? Number(items.at(-1)!.id) : null };
  }
}
