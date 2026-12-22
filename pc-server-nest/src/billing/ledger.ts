import { Injectable } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { Database } from '../database';
import { PilotError } from '../pilot/transaction';

// Sổ của người thuê (ví) và sổ của chủ máy (tiền nền tảng còn nợ). Một Discord ID có thể có cả hai.
export type Book = 'renter' | 'owner';
export type EntryKind = 'topup' | 'charge' | 'refund' | 'adjust' | 'earning' | 'payout';

export interface LedgerEntry {
  book: Book;
  account: string; // Discord ID
  kind: EntryKind;
  amount: number; // VND, số nguyên khác 0; dương = cộng cho tài khoản
  ref: string; // giao dịch ngân hàng, mã lần kết nối hoặc mã yêu cầu; không trùng trong cùng (book, kind)
  by?: string; // người làm khi là thao tác tay của quản trị
  note?: string;
}

export interface LedgerRow extends Required<LedgerEntry> {
  id: number;
  createdMs: number;
}

// Loại bút toán hợp lệ của từng sổ và dấu bắt buộc (0 = dấu nào cũng được).
const signs: Record<Book, Partial<Record<EntryKind, -1 | 0 | 1>>> = {
  renter: { topup: 1, charge: -1, refund: 1, adjust: 0 },
  owner: { earning: 1, payout: -1, refund: -1, adjust: 0 },
};

// Sổ cái chỉ thêm: số dư luôn là tổng các bút toán, không lưu riêng. Trigger trong DB chặn
// UPDATE/DELETE, nên sửa sai bằng bút toán 'adjust' hoặc 'refund' mới.
@Injectable()
export class Ledger {
  private readonly db: DatabaseSync;

  constructor(database: Database) {
    this.db = database.connection;
  }

  // Ghi 1 bút toán. Gửi lại đúng bút toán đã ghi trả false và không cộng/trừ thêm (webhook gửi lại,
  // bấm hai lần). Cùng ref mà khác tài khoản/số tiền là lỗi thật, không được im lặng bỏ qua.
  // Gọi được trong transaction của nơi gọi: ghi nhiều bút toán liên quan thì phải bọc transaction().
  append(entry: LedgerEntry): boolean {
    const sign = signs[entry.book]?.[entry.kind];
    if (sign === undefined) throw new Error(`invalid ledger kind ${entry.book}/${entry.kind}`);
    if (!Number.isSafeInteger(entry.amount) || entry.amount === 0 || (sign !== 0 && Math.sign(entry.amount) !== sign)) {
      throw new Error(`invalid ledger amount for ${entry.book}/${entry.kind}`);
    }
    if (!entry.account || !entry.ref) throw new Error('ledger account and ref are required');
    const added = this.db.prepare(`INSERT INTO ledger(book,account,kind,amount,ref,created_by,note,created_ms)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(book,kind,ref) DO NOTHING`)
      .run(entry.book, entry.account, entry.kind, entry.amount, entry.ref, entry.by ?? '', entry.note ?? '', Date.now()).changes;
    if (added) return true;
    const existing = this.db.prepare('SELECT account,amount FROM ledger WHERE book=? AND kind=? AND ref=?')
      .get(entry.book, entry.kind, entry.ref);
    if (existing?.account !== entry.account || Number(existing.amount) !== entry.amount) {
      throw new PilotError(409, 'Mã này đã ghi sổ với số tiền khác. Xem lại sổ cái trước khi ghi thêm');
    }
    return false;
  }

  balance(book: Book, account: string): number {
    return Number(this.db.prepare('SELECT coalesce(sum(amount),0) AS total FROM ledger WHERE book=? AND account=?')
      .get(book, account)!.total);
  }

  // Bút toán mới nhất trước, tối đa 200 dòng. before: id của dòng cuối trang trước.
  entries(book: Book, account: string, limit = 50, before = Number.MAX_SAFE_INTEGER): LedgerRow[] {
    return this.db.prepare(`SELECT id,kind,amount,ref,created_by,note,created_ms FROM ledger
      WHERE book=? AND account=? AND id<? ORDER BY id DESC LIMIT ?`).all(book, account, before, Math.min(Math.max(Math.trunc(limit) || 1, 1), 200)).map((row) => ({
      id: Number(row.id), book, account, kind: row.kind as EntryKind, amount: Number(row.amount), ref: String(row.ref),
      by: String(row.created_by), note: String(row.note), createdMs: Number(row.created_ms),
    }));
  }
}
