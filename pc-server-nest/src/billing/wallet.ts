import { Injectable } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Database } from '../database';
import { discordIdPattern } from '../settings';
import { Ledger } from './ledger';

// Tiền tố mã nạp, phải khớp "Cấu trúc mã thanh toán" khai báo ở SePay (tiền tố PCC, hậu tố 8 ký tự).
export const walletCodePrefix = 'PCC';
// Bỏ 0/O, 1/I/L vì khách có thể phải chép tay mã vào nội dung chuyển khoản.
const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const walletCodePattern = new RegExp(`^${walletCodePrefix}[${alphabet}]{8}$`);

// Mọi chuỗi giống mã nạp trong nội dung chuyển khoản. Bỏ khoảng trắng vì ngân hàng có thể ngắt dòng
// giữa mã; tìm chồng nhau vì chữ đứng trước có thể trông như phần đầu của mã. Có đúng mã của ai
// không thì phải tra bảng wallet_codes.
export function walletCodesIn(...texts: string[]): string[] {
  const search = new RegExp(`(?=(${walletCodePrefix}[${alphabet}]{8}))`, 'g');
  return [...new Set(texts.flatMap((text) => [...text.replace(/\s+/g, '').toUpperCase().matchAll(search)].map((match) => match[1])))];
}

export function randomWalletCode(): string {
  let code = walletCodePrefix;
  for (let i = 0; i < 8; i++) code += alphabet[randomInt(alphabet.length)];
  return code;
}

// Ví người thuê, khóa theo Discord ID (không theo mã renter: thu hồi rồi mời lại sinh mã renter mới,
// tiền thì phải còn nguyên). Số dư nằm ở sổ cái.
@Injectable()
export class Wallet {
  private readonly db: DatabaseSync;

  constructor(database: Database, private readonly ledger: Ledger) {
    this.db = database.connection;
  }

  balance(discord: string): number {
    return this.ledger.balance('renter', discord);
  }

  // Mã nạp cố định của tài khoản, tạo ở lần hỏi đầu tiên. Không hết hạn: chuyển khoản lại bằng nội
  // dung cũ vẫn vào đúng ví.
  code(discord: string, random = randomWalletCode): string {
    if (!discordIdPattern.test(discord)) throw new Error('wallet requires a Discord account');
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = this.db.prepare('SELECT code FROM wallet_codes WHERE discord=?').get(discord);
      if (row) return String(row.code);
      // Trùng mã của người khác thì không ghi gì, vòng sau thử mã mới.
      this.db.prepare('INSERT INTO wallet_codes(discord,code) VALUES(?,?) ON CONFLICT DO NOTHING').run(discord, random());
    }
    throw new Error('could not allocate a wallet code');
  }

  accountForCode(code: string): string | undefined {
    const row = this.db.prepare('SELECT discord FROM wallet_codes WHERE code=?').get(code.toUpperCase());
    return row ? String(row.discord) : undefined;
  }
}
