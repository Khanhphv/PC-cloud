import { createHmac } from 'node:crypto';
import { matchingToken } from '../request-security';
import type { BankTransfer } from './bank-transactions';

// Định dạng dữ liệu của SePay (developer.sepay.vn): webhook và GET /v2/transactions đặt tên trường
// khác nhau cho cùng một giao dịch.

type Fields = Record<string, unknown>;

const maxClockSkewSeconds = 300;
const datePattern = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

// Chữ ký HMAC-SHA256 trên đúng các byte đã nhận: "{timestamp}.{body}".
export function validSignature(secret: string, body: Buffer, signature: unknown, timestamp: unknown, now = Date.now()): boolean {
  if (typeof signature !== 'string' || typeof timestamp !== 'string' || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > maxClockSkewSeconds) return false;
  return matchingToken(signature.toLowerCase(), 'sha256=' + createHmac('sha256', secret).update(timestamp + '.').update(body).digest('hex'));
}

// undefined: không phải tiền vào tài khoản nhận (tiền ra, tài khoản khác cùng công ty) nên bỏ qua.
// Dữ liệu sai dạng thì ném lỗi.
export function fromWebhook(data: Fields, account: string): BankTransfer | undefined {
  return transfer({
    source: 'webhook', externalId: data.id, incoming: data.transferType === 'in', account: data.accountNumber, amount: data.transferAmount,
    reference: data.referenceCode, content: data.content, code: data.code, bank: data.gateway, paidAt: data.transactionDate,
  }, account);
}

export function fromApi(data: Fields, account: string): BankTransfer | undefined {
  return transfer({
    source: 'api', externalId: data.id, incoming: data.transfer_type === 'in', account: data.account_number, amount: apiAmount(data.amount_in),
    reference: data.reference_number, content: data.transaction_content, code: data.code, bank: data.bank_brand_name, paidAt: data.transaction_date,
  }, account);
}

// API có thể trả số tiền dạng chuỗi "50000.00". Phần lẻ khác 0 thì để nguyên cho transfer() báo sai dạng.
function apiAmount(value: unknown): unknown {
  return typeof value === 'string' && /^\d{1,13}(\.0+)?$/.test(value) ? Number(value) : value;
}

function transfer(raw: Fields & { source: BankTransfer['source'] }, account: string): BankTransfer | undefined {
  if (!raw.incoming || raw.account !== account) return undefined;
  const { externalId, amount, paidAt } = raw;
  const id = Number.isSafeInteger(externalId) ? String(externalId) : externalId;
  if (typeof id !== 'string' || !id || id.length > 64) throw new Error('invalid SePay id');
  if (!Number.isSafeInteger(amount) || (amount as number) <= 0) throw new Error('invalid SePay amount');
  if (typeof paidAt !== 'string' || !datePattern.test(paidAt)) throw new Error('invalid SePay date');
  return {
    source: raw.source, externalId: id, account, amount: amount as number, paidAt,
    reference: text(raw.reference, 100), content: text(raw.content, 500), code: text(raw.code, 50), bank: text(raw.bank, 50),
  };
}

function text(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

// Thời điểm theo giờ Việt Nam, dạng SePay dùng để lọc.
export function vietnamTime(ms: number): string {
  return new Date(ms + 7 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
}
