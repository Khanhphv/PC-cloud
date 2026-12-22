import { Injectable, Logger } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { Database } from '../database';
import { transaction } from '../pilot/transaction';
import { Ledger } from './ledger';
import { Wallet, walletCodesIn } from './wallet';

// Một khoản tiền vào, đã đọc từ webhook hoặc API của SePay (src/billing/sepay.ts).
export interface BankTransfer {
  source: 'webhook' | 'api';
  // Mã của SePay. Webhook dùng số nguyên, API dùng UUID cho cùng một giao dịch nên không so chéo được.
  externalId: string;
  account: string; // tài khoản nhận
  reference: string; // mã tham chiếu của ngân hàng, có thể trống
  amount: number;
  content: string;
  code: string; // mã nạp SePay tự tách, có thể trống
  bank: string;
  paidAt: string; // YYYY-MM-DD HH:mm:ss, giờ Việt Nam
}

export type TransferResult = 'credited' | 'unmatched' | 'review' | 'duplicate';

const sameTransferMs = 10 * 60_000;

function time(paidAt: string): number {
  return Date.parse(paidAt.replace(' ', 'T') + '+07:00');
}

// Ghi tiền vào và cộng ví. Webhook và đối soát đều đi qua record() nên một giao dịch chỉ cộng một
// lần dù tới từ cả hai nguồn, theo thứ tự nào. Không chắc thì để 'review' cho quản trị, không tự cộng.
@Injectable()
export class BankTransactions {
  private readonly db: DatabaseSync;
  private readonly logger = new Logger(BankTransactions.name);

  constructor(database: Database, private readonly ledger: Ledger, private readonly wallet: Wallet) {
    this.db = database.connection;
  }

  record(transfer: BankTransfer): TransferResult {
    const { result, id } = transaction(this.db, () => this.save(transfer));
    if (result === 'unmatched' || result === 'review') {
      this.logger.warn(`Giao dịch ngân hàng #${id} chưa cộng vào ví (${result}), cần quản trị xử lý`);
    }
    return result;
  }

  private save(transfer: BankTransfer): { result: TransferResult; id: number } {
    const { account, reference, amount, content, paidAt } = transfer;
    const column = transfer.source === 'webhook' ? 'webhook_id' : 'api_id';
    const known = this.db.prepare(`SELECT id FROM bank_transactions WHERE ${column}=?`).get(transfer.externalId);
    if (known) return { result: 'duplicate', id: Number(known.id) };

    const owners = new Set(walletCodesIn(transfer.code, content)
      .map((code) => this.wallet.accountForCode(code)).filter((discord) => discord !== undefined));
    const discord = owners.size === 1 ? [...owners][0] : null;
    const sameReference = reference
      ? this.db.prepare('SELECT 1 FROM bank_transactions WHERE account=? AND reference=?').get(account, reference) : undefined;

    // Dòng đã ghi từ nguồn kia và chưa gắn mã của nguồn này: có thể là chính giao dịch này.
    const others = this.db.prepare(`SELECT id,reference,status,content,paid_at,discord FROM bank_transactions
      WHERE account=? AND amount=? AND ${column} IS NULL`).all(account, amount);
    // Cùng nội dung, hoặc cùng người nạp (hai nguồn có thể ghi nội dung khác nhau), và sát giờ.
    const alike = others.filter((row) => (row.content === content || (discord && row.discord === discord)) && Math.abs(time(String(row.paid_at)) - time(paidAt)) <= sameTransferMs);
    // Khớp theo mã tham chiếu; một bên thiếu mã thì lấy dòng giống nhất.
    const twin = (reference ? others.find((row) => row.reference === reference) : undefined) ??
      alike.find((row) => !reference || row.reference === '');
    if (twin) {
      this.db.prepare(`UPDATE bank_transactions SET ${column}=? WHERE id=?`).run(transfer.externalId, twin.id);
      // Lần báo trước thiếu mã tham chiếu nên chưa cộng, nguồn này có mã: giờ cộng được.
      if (reference && twin.reference === '' && twin.status === 'review' && !sameReference && discord) {
        this.db.prepare("UPDATE bank_transactions SET reference=?,status='credited',reason='',discord=? WHERE id=?").run(reference, discord, twin.id);
        this.credit(Number(twin.id), discord, transfer);
        return { result: 'credited', id: Number(twin.id) };
      }
      return { result: 'duplicate', id: Number(twin.id) };
    }

    let reason = '';
    if (!reference) reason = 'thiếu mã tham chiếu ngân hàng';
    else if (sameReference) reason = 'trùng mã tham chiếu với giao dịch khác';
    // SePay không cam kết mã tham chiếu và nội dung ở webhook và API giống nhau.
    else if (alike.length) reason = 'có thể trùng giao dịch đã ghi từ nguồn khác';
    else if (owners.size > 1) reason = 'nội dung có mã nạp của nhiều người';
    const result = reason ? 'review' : discord ? 'credited' : 'unmatched';

    const { lastInsertRowid } = this.db.prepare(`INSERT INTO bank_transactions
      (account,reference,amount,content,bank,paid_at,${column},status,reason,discord,created_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
      .run(account, reference, amount, content, transfer.bank, paidAt, transfer.externalId, result, reason, discord, Date.now());
    if (discord && result === 'credited') this.credit(Number(lastInsertRowid), discord, transfer);
    return { result, id: Number(lastInsertRowid) };
  }

  private credit(id: number, discord: string, { account, reference, amount }: BankTransfer) {
    const ref = `sepay:${account}:${reference}`;
    this.ledger.append({ book: 'renter', account: discord, kind: 'topup', amount, ref });
    this.db.prepare('UPDATE bank_transactions SET ledger_ref=? WHERE id=?').run(ref, id);
  }
}
