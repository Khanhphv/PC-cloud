import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Database } from '../database';
import { randomText } from '../pilot/pilot-accounts';
import { PilotError, transaction } from '../pilot/transaction';

// Tài khoản quản trị đăng nhập bằng username/password (thay PC_CLOUD_ADMIN_DISCORD_ID).
// Lần đầu khởi động trên DB chưa có tài khoản nào: tạo `admin` với mật khẩu ngẫu nhiên, in ra
// log đúng 1 lần, bắt đổi ở lần đăng nhập đầu. Quên mật khẩu: reset-admin-password.ts.
// Phiên web dùng chung pilot_web_sessions với Discord; danh tính lưu dạng `local:<username>`
// (Discord ID chỉ gồm chữ số nên không trùng được).

export const defaultAdmin = 'admin';
export const localPrefix = 'local:';
export const minPasswordLength = 12;

const scryptParams = { N: 16384, r: 8, p: 1 };
const keyLength = 32;
// Chống dò mật khẩu: sai quá số lần trong cửa sổ thì khóa IP đó một lúc.
const maxFailures = 5;
const lockMs = 15 * 60_000;

function derive(password: string, salt: Buffer, params = scryptParams): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, { ...params, maxmem: 64 * 1024 * 1024 }, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  const { N, r, p } = scryptParams;
  return ['scrypt', N, r, p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, n, r, p, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const key = await derive(password, Buffer.from(salt, 'base64'), { N: Number(n), r: Number(r), p: Number(p) });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

export function generatePassword(): string {
  return randomText(12); // 16 ký tự base64url
}

// Đặt mật khẩu ngẫu nhiên mới (tạo tài khoản nếu chưa có), bắt đổi ở lần đăng nhập sau và
// xóa mọi phiên web của tài khoản. Dùng cho script reset; trả về mật khẩu để in ra.
export async function resetAdminPassword(db: DatabaseSync, username = defaultAdmin): Promise<string> {
  const password = generatePassword();
  const hash = await hashPassword(password);
  transaction(db, () => {
    db.prepare(`INSERT INTO web_admin_accounts(username,password_hash,must_change) VALUES(?,?,1)
      ON CONFLICT(username) DO UPDATE SET password_hash=excluded.password_hash,must_change=1,updated=unixepoch()`).run(username, hash);
    db.prepare('DELETE FROM pilot_web_sessions WHERE discord=?').run(localPrefix + username);
  });
  return password;
}

export interface LocalAdmin {
  username: string;
  mustChange: boolean;
}

@Injectable()
export class AdminAccounts implements OnApplicationBootstrap {
  private readonly db: DatabaseSync;
  private readonly failures = new Map<string, { count: number; first: number; until: number }>();

  constructor(database: Database) {
    this.db = database.connection;
  }

  async onApplicationBootstrap() {
    await this.ensureDefault();
  }

  // Tạo admin mặc định khi chưa có tài khoản nào. Trả về mật khẩu nếu vừa tạo.
  async ensureDefault(): Promise<string | undefined> {
    if (Number(this.db.prepare('SELECT count(*) AS n FROM web_admin_accounts').get()?.n)) return undefined;
    const password = generatePassword();
    const hash = await hashPassword(password);
    const created = this.db.prepare(
      'INSERT INTO web_admin_accounts(username,password_hash,must_change) VALUES(?,?,1) ON CONFLICT DO NOTHING',
    ).run(defaultAdmin, hash).changes;
    if (!created) return undefined;
    console.warn(`Tài khoản quản trị mặc định: ${defaultAdmin} / ${password} — đăng nhập /app/login rồi đổi mật khẩu ngay.`);
    return password;
  }

  // Danh tính `local:<username>` từ phiên web → tài khoản còn tồn tại.
  find(identity: string): LocalAdmin | undefined {
    if (!identity.startsWith(localPrefix)) return undefined;
    const username = identity.slice(localPrefix.length);
    const row = this.db.prepare('SELECT must_change FROM web_admin_accounts WHERE username=?').get(username);
    return row ? { username, mustChange: Number(row.must_change) === 1 } : undefined;
  }

  // Kiểm tra username/password. peer: IP người gọi (đếm lần sai). Đúng → trả danh tính phiên.
  async login(peer: string, username: string, password: string): Promise<string> {
    this.attempt('ip:' + peer);
    const row = username && password && username.length <= 64 && password.length <= 256
      ? this.db.prepare('SELECT password_hash FROM web_admin_accounts WHERE username=?').get(username)
      : undefined;
    // Không có tài khoản vẫn tính hash để thời gian phản hồi không lộ username tồn tại hay không.
    const ok = await verifyPassword(password ?? '', row ? String(row.password_hash) : await this.dummyHash());
    if (!row || !ok) throw new PilotError(401, 'Sai tên đăng nhập hoặc mật khẩu', 'login_wrong');
    this.failures.delete('ip:' + peer);
    return localPrefix + username;
  }

  // Tính 1 lượt thử TRƯỚC khi kiểm tra mật khẩu (đồng bộ, trước mọi await) để request gửi
  // song song không cùng đọc bộ đếm cũ mà né được khóa; đúng mật khẩu thì xóa bộ đếm.
  private attempt(key: string) {
    const now = Date.now();
    const entry = this.failures.get(key);
    if (entry && entry.until > now) throw new PilotError(429, 'Sai quá nhiều lần, thử lại sau 15 phút', 'login_locked');
    // Đếm lại từ đầu khi lượt đầu tiên đã quá cửa sổ hoặc vừa hết khóa.
    const fresh = !entry || now - entry.first >= lockMs || entry.until !== 0;
    const count = (fresh ? 0 : entry.count) + 1;
    this.failures.set(key, { count, first: fresh ? now : entry.first, until: count >= maxFailures ? now + lockMs : 0 });
    this.prune(now);
  }

  // Đổi mật khẩu; xóa các phiên web khác của tài khoản (giữ phiên hiện tại: keepHash = sha256 token).
  async changePassword(username: string, current: string, next: string, keepHash: Buffer) {
    if (typeof next !== 'string' || next.length < minPasswordLength || next.length > 256) {
      throw new PilotError(400, `Mật khẩu mới cần ${minPasswordLength}–256 ký tự`, 'password_length', { min: minPasswordLength });
    }
    if (next === current) throw new PilotError(400, 'Mật khẩu mới phải khác mật khẩu cũ', 'password_same');
    // Phiên bị lộ cũng không dò được mật khẩu hiện tại: dùng chung cơ chế khóa, theo tài khoản.
    this.attempt('change:' + username);
    const row = this.db.prepare('SELECT password_hash FROM web_admin_accounts WHERE username=?').get(username);
    if (!row || !(await verifyPassword(current ?? '', String(row.password_hash)))) {
      throw new PilotError(403, 'Mật khẩu hiện tại không đúng', 'password_wrong');
    }
    this.failures.delete('change:' + username);
    const hash = await hashPassword(next);
    transaction(this.db, () => {
      this.db.prepare('UPDATE web_admin_accounts SET password_hash=?,must_change=0,updated=unixepoch() WHERE username=?').run(hash, username);
      this.db.prepare('DELETE FROM pilot_web_sessions WHERE discord=? AND hash<>?').run(localPrefix + username, keepHash);
    });
  }

  private dummy?: Promise<string>;
  private dummyHash() {
    this.dummy ??= hashPassword(randomText());
    return this.dummy;
  }

  private prune(now: number) {
    if (this.failures.size < 10_000) return;
    for (const [peer, entry] of this.failures) if (entry.until <= now && now - entry.first >= lockMs) this.failures.delete(peer);
  }
}
