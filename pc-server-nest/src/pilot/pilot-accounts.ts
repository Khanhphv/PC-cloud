import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Rentals } from '../billing/rentals';
import { Database } from '../database';
import { discordIdPattern, Settings } from '../settings';
import { AttemptEvents } from './attempt-events';
import { endSessions } from './pilot-leases';
import { forgetOwnerState } from './owner-state';
import { PilotError, transaction } from './transaction';

export type Role = 'admin' | 'owner' | 'renter';

export const webSessionSeconds = 8 * 3600;
// Đăng nhập app client nhớ 30 ngày, trượt theo lần dùng (gia hạn tối đa 1 lần/ngày để đỡ ghi DB).
export const clientLoginSeconds = 30 * 86400;

export function sha256(value: string | Buffer): Buffer {
  return createHash('sha256').update(value).digest();
}

export function randomText(bytes = 16): string {
  return randomBytes(bytes).toString('base64url');
}

// Tài khoản Discord, vai trò, phiên đăng nhập web/client và lời mời (port từ
// pc-server/pilot_web.go, pilot_admin.go, discord_login.go).
// Vai trò: admin theo pilot_admins, owner theo pilot_owners, renter theo pilot_discord_accounts.
// Một tài khoản có thể có nhiều vai trò. Quản trị username/password: src/web/admin-accounts.ts.
@Injectable()
export class PilotAccounts {
  private readonly db: DatabaseSync;

  constructor(database: Database, private readonly events: AttemptEvents, private readonly settings: Settings,
    private readonly rentals: Rentals) {
    this.db = database.connection;
  }

  roles(discord: string): Role[] {
    const roles: Role[] = [];
    if (this.db.prepare('SELECT 1 FROM pilot_admins WHERE discord=?').get(discord)) roles.push('admin');
    if (this.db.prepare('SELECT 1 FROM pilot_owners WHERE discord=?').get(discord)) roles.push('owner');
    if (this.db.prepare('SELECT 1 FROM pilot_discord_accounts WHERE discord_id=?').get(discord)) roles.push('renter');
    return roles;
  }

  // Bắt đầu đăng nhập web. claim = sha256(proof) khi đăng nhập từ tray để liên kết PC.
  startWebLogin(claim?: Buffer) {
    const state = randomText();
    const verifier = randomText(32) + randomText(32);
    this.db.prepare('DELETE FROM pilot_web_flow WHERE expires<=unixepoch()').run();
    this.db.prepare('INSERT INTO pilot_web_flow VALUES(?,?,?,unixepoch()+180)').run(state, verifier, claim ?? null);
    return { state, verifier };
  }

  takeWebLogin(state: string): { verifier: string; claim?: Buffer } | undefined {
    const row = this.db.prepare(
      'DELETE FROM pilot_web_flow WHERE state=? AND expires>unixepoch() RETURNING verifier,claim',
    ).get(state);
    if (!row) return undefined;
    const claim = row.claim as Uint8Array | null;
    return { verifier: String(row.verifier), claim: claim?.length ? Buffer.from(claim) : undefined };
  }

  // Tạo phiên web sau khi Discord xác nhận danh tính. Đăng nhập từ tray (có claim) chỉ
  // dành cho chủ máy và gắn PC vào tài khoản; đăng nhập thường nhận mọi vai trò.
  // claim: đăng nhập từ tray để kích hoạt PC. Ai đăng nhập Discord cũng được kích hoạt PC của mình
  // (tự cấp vai trò chủ máy, không cần quản trị duyệt), trừ tài khoản quản trị đã bỏ vai trò chủ máy.
  // agent: PC vừa liên kết (để web làm nổi bật).
  completeWebLogin(discord: string, claim?: Buffer): { token: string; roles: Role[]; agent?: string } {
    return transaction(this.db, () => {
      if (!claim) this.ensureRenter(discord);
      let agent: string | undefined;
      if (claim) {
        this.checkActivation(discord, claim);
        this.db.prepare('INSERT INTO pilot_owners VALUES(?) ON CONFLICT DO NOTHING').run(discord);
        const linked = this.db.prepare(
          'UPDATE pilot_pcs SET owner=? WHERE claim=? AND (owner IS NULL OR owner=?) RETURNING agent',
        ).get(discord, claim, discord);
        if (!linked) throw new PilotError(409, 'PC chưa kết nối hoặc đã thuộc tài khoản khác.', 'pc_not_linkable');
        agent = String(linked.agent);
      }
      // Chưa có vai trò vẫn được vào web để tự chọn "Cho thuê máy của tôi" (POST host/join);
      // mọi API theo vai trò vẫn chặn.
      const roles = this.roles(discord);
      return { token: this.createWebSession(discord), roles, agent };
    });
  }

  // Tài khoản này được kích hoạt PC có claim không. own: PC đã là của họ, đây chỉ là đăng nhập lại.
  checkActivation(discord: string, claim: Buffer): { own: boolean } {
    if (this.db.prepare('SELECT 1 FROM pilot_owner_blocked WHERE discord=?').get(discord)) {
      throw new PilotError(403, 'Tài khoản đã bị thu hồi quyền chủ máy.', 'owner_revoked');
    }
    // Chủ đăng nhập lại PC của mình thì không tính là thêm PC, kể cả khi đang vượt trần.
    const own = !!this.db.prepare('SELECT 1 FROM pilot_pcs WHERE owner=? AND claim=?').get(discord, claim);
    const { others } = this.db.prepare('SELECT count(*) AS others FROM pilot_pcs WHERE owner=?').get(discord) as { others: number };
    if (!own && others >= this.settings.maxPcsPerOwner) {
      throw new PilotError(409, `Mỗi tài khoản liên kết tối đa ${this.settings.maxPcsPerOwner} PC. Gỡ PC không dùng trên web hoặc liên hệ quản trị.`,
        'pc_limit', { max: this.settings.maxPcsPerOwner });
    }
    // Kiểm trước khi đưa họ vào server Discord. UPDATE trong completeWebLogin vẫn chống hai người giành một PC.
    if (!this.db.prepare('SELECT 1 FROM pilot_pcs WHERE claim=? AND (owner IS NULL OR owner=?)').get(claim, discord)) {
      throw new PilotError(409, 'PC chưa kết nối hoặc đã thuộc tài khoản khác.', 'pc_not_linkable');
    }
    return { own };
  }

  // Tự nhận vai trò chủ máy từ web ("Cho thuê máy của tôi"), cùng quy tắc với đăng nhập từ tray.
  becomeOwner(discord: string) {
    if (!discordIdPattern.test(discord)) throw new PilotError(403, 'Cần đăng nhập Discord', 'discord_required');
    if (this.db.prepare('SELECT 1 FROM pilot_owner_blocked WHERE discord=?').get(discord)) {
      throw new PilotError(403, 'Tài khoản đã bị thu hồi quyền chủ máy.', 'owner_revoked');
    }
    this.db.prepare('INSERT INTO pilot_owners VALUES(?) ON CONFLICT DO NOTHING').run(discord);
  }

  // Phiên web 8 giờ cho một danh tính (Discord ID hoặc local:<username>). Trả token cho cookie.
  createWebSession(identity: string): string {
    const token = randomText(32);
    this.db.prepare('DELETE FROM pilot_web_sessions WHERE expires<=unixepoch()').run();
    this.db.prepare('INSERT INTO pilot_web_sessions VALUES(?,?,unixepoch()+?)').run(sha256(token), identity, webSessionSeconds);
    return token;
  }

  webIdentity(token: string | undefined): string | undefined {
    if (!token) return undefined;
    const row = this.db.prepare('SELECT discord FROM pilot_web_sessions WHERE hash=? AND expires>unixepoch()').get(sha256(token));
    return row ? String(row.discord) : undefined;
  }

  endWebSession(token: string) {
    this.db.prepare('DELETE FROM pilot_web_sessions WHERE hash=?').run(sha256(token));
  }

  // Đăng ký tự do (PC_CLOUD_OPEN_SIGNUP): tạo tài khoản người thuê cho Discord chưa có vai trò
  // nào, trừ tài khoản đã bị thu hồi. Quản trị/chủ máy muốn thuê thì vẫn phải được mời (tránh
  // chủ máy dùng lượt thử thuê chính PC mình). Gọi trong transaction của nơi gọi.
  private ensureRenter(discord: string) {
    if (!this.settings.openSignup || !discordIdPattern.test(discord)) return;
    if (this.roles(discord).length) return;
    if (this.db.prepare('SELECT 1 FROM pilot_signup_blocked WHERE discord=?').get(discord)) return;
    this.db.prepare('INSERT INTO pilot_discord_accounts(discord_id,renter) VALUES(?,?) ON CONFLICT DO NOTHING').run(discord, randomText());
  }

  // Phiên đăng nhập của app client (token 32 byte, hex) — người thuê đã được mời, hoặc
  // ai cũng được khi bật đăng ký tự do.
  clientLogin(discord: string): string {
    return transaction(this.db, () => {
      this.ensureRenter(discord);
      const account = this.db.prepare('SELECT renter FROM pilot_discord_accounts WHERE discord_id=?').get(discord);
      if (!account) throw new PilotError(403, 'account not invited', 'not_invited');
      const token = randomBytes(32);
      this.db.prepare('DELETE FROM pilot_logins WHERE expires<=unixepoch()').run();
      this.db.prepare('INSERT INTO pilot_logins(token_hash,discord_id,renter,expires) VALUES(?,?,?,unixepoch()+?)')
        .run(sha256(token), discord, String(account.renter), clientLoginSeconds);
      return token.toString('hex');
    });
  }

  renterForDevice(tokenHash: Buffer): string | undefined {
    const row = this.db.prepare(`SELECT a.renter FROM pilot_logins l JOIN pilot_discord_accounts a USING(discord_id,renter)
      WHERE l.token_hash=? AND l.expires>unixepoch()`).get(tokenHash);
    if (!row) return undefined;
    this.db.prepare('UPDATE pilot_logins SET expires=unixepoch()+? WHERE token_hash=? AND expires<unixepoch()+?')
      .run(clientLoginSeconds, tokenHash, clientLoginSeconds - 86400);
    return String(row.renter);
  }

  endClientLogin(tokenHash: Buffer) {
    this.db.prepare('DELETE FROM pilot_logins WHERE token_hash=?').run(tokenHash);
  }

  renterForDiscord(discord: string): string | undefined {
    const row = this.db.prepare('SELECT renter FROM pilot_discord_accounts WHERE discord_id=?').get(discord);
    return row ? String(row.renter) : undefined;
  }

  discordForRenter(renter: string): string | undefined {
    const row = this.db.prepare('SELECT discord_id FROM pilot_discord_accounts WHERE renter=?').get(renter);
    return row ? String(row.discord_id) : undefined;
  }

  // Mời lại cùng tài khoản không tạo bản ghi trùng. legacy: liên kết người thuê cũ
  // (có lượt nhưng chưa gắn Discord) để giữ lượt và hạn đã cấp.
  invite(discord: string, role: 'renter' | 'owner', legacy?: string) {
    if (!discordIdPattern.test(discord)) throw new PilotError(400, 'Discord user ID không hợp lệ');
    transaction(this.db, () => {
      if (role === 'owner') {
        this.db.prepare('DELETE FROM pilot_owner_blocked WHERE discord=?').run(discord);
        this.db.prepare('INSERT INTO pilot_owners VALUES(?) ON CONFLICT DO NOTHING').run(discord);
        return;
      }
      if (legacy && !this.db.prepare('SELECT 1 FROM pilot_grants WHERE renter=?').get(legacy)) {
        throw new PilotError(400, 'Người thuê cũ không tồn tại');
      }
      // Quản trị mời lại người đã bị thu hồi: bỏ chặn tự đăng ký.
      this.db.prepare('DELETE FROM pilot_signup_blocked WHERE discord=?').run(discord);
      const renter = legacy || randomText();
      this.db.prepare('INSERT INTO pilot_discord_accounts(discord_id,renter) VALUES(?,?) ON CONFLICT DO NOTHING').run(discord, renter);
      if (legacy && this.renterForDiscord(discord) !== legacy) throw new PilotError(409, 'Tài khoản đã liên kết khác');
    });
  }

  // Thêm quản trị Discord. by: danh tính admin thực hiện (ghi vào added_by).
  addAdmin(discord: string, by: string) {
    if (!discordIdPattern.test(discord)) throw new PilotError(400, 'Discord user ID không hợp lệ');
    if (this.db.prepare('INSERT INTO pilot_admins(discord,added_by) VALUES(?,?) ON CONFLICT DO NOTHING').run(discord, by).changes) {
      console.warn(`Quản trị ${by} đã thêm quản trị ${discord}.`);
    }
  }

  // Bỏ quyền quản trị Discord. Không cần chặn "quản trị cuối cùng": tài khoản username/password
  // (web_admin_accounts) luôn vào được /app/admin.
  removeAdmin(discord: string, by: string): boolean {
    if (!this.db.prepare('DELETE FROM pilot_admins WHERE discord=?').run(discord).changes) return false;
    console.warn(`Quản trị ${by} đã bỏ quyền quản trị ${discord}.`);
    return true;
  }

  // Thu hồi quyền thuê: ngắt mọi phiên (lease sang cleanup), xóa đăng nhập client, chặn tự
  // đăng ký lại (khi bật đăng ký tự do). Trả về các PC cần đẩy lệnh lease ngay.
  revokeRenter(discord: string): string[] {
    if (!discordIdPattern.test(discord)) throw new PilotError(400, 'Discord user ID không hợp lệ');
    return transaction(this.db, () => {
      const owned = `attempt IN (SELECT s.attempt FROM pilot_sessions s JOIN pilot_discord_accounts a USING(renter) WHERE a.discord_id=?)`;
      const leases = this.db.prepare(`SELECT agent,attempt FROM pilot_leases WHERE phase NOT IN ('cleanup','dirty') AND ${owned}`).all(discord);
      endSessions(this.db, leases.map((lease) => String(lease.attempt)));
      this.db.prepare(`UPDATE pilot_leases SET phase='cleanup' WHERE phase!='dirty' AND ${owned}`).run(discord);
      for (const lease of leases) this.events.record(String(lease.attempt), String(lease.agent), 'admin', 'revoke', 'thu hồi quyền thuê');
      for (const lease of leases) this.rentals.finish(String(lease.attempt), 'revoke');
      this.db.prepare('DELETE FROM pilot_logins WHERE discord_id=?').run(discord);
      this.db.prepare('DELETE FROM pilot_discord_accounts WHERE discord_id=?').run(discord);
      this.db.prepare('INSERT INTO pilot_signup_blocked VALUES(?) ON CONFLICT DO NOTHING').run(discord);
      return leases.map((lease) => String(lease.agent));
    });
  }

  // Bỏ vai trò chủ máy. Chặn khi PC của người đó còn lease (đang thuê hoặc chờ xác nhận sạch),
  // vì sau khi bỏ vai trò không ai xác nhận dọn máy được nữa. PC của người đó bị gỡ (về chưa kích
  // hoạt, tắt cho thuê) và tài khoản không tự nhận lại vai trò được cho tới khi quản trị mời lại.
  // Trả về các PC bị gỡ để nơi gọi thu hồi token + ngắt kết nối; undefined nếu không phải chủ máy.
  removeOwner(discord: string): string[] | undefined {
    return transaction(this.db, () => {
      const busy = this.db.prepare('SELECT 1 FROM pilot_pcs p JOIN pilot_leases l ON l.agent=p.agent WHERE p.owner=?').get(discord);
      if (busy) throw new PilotError(409, 'PC của chủ máy này đang có phiên hoặc chờ xác nhận sạch');
      if (this.db.prepare('DELETE FROM pilot_owners WHERE discord=?').run(discord).changes !== 1) return undefined;
      this.db.prepare('INSERT INTO pilot_owner_blocked VALUES(?) ON CONFLICT DO NOTHING').run(discord);
      this.db.prepare('DELETE FROM owner_unreachable WHERE discord=?').run(discord);
      // Claim cũ đổi ngẫu nhiên (xem PilotHosts.release); đọc trước vì RETURNING trả giá trị mới.
      const pcs = this.db.prepare('SELECT agent,claim FROM pilot_pcs WHERE owner=?').all(discord);
      this.db.prepare('UPDATE pilot_pcs SET owner=NULL,enabled=0,claim=randomblob(32) WHERE owner=?').run(discord);
      for (const pc of pcs) {
        this.db.prepare('DELETE FROM pilot_tray_login WHERE claim=?').run(pc.claim as Uint8Array);
        forgetOwnerState(this.db, String(pc.agent));
      }
      return pcs.map((pc) => String(pc.agent));
    });
  }

  // Cấp lượt thử. request chống gửi trùng form; chỉ thay lượt đã dùng và đã hết hạn.
  grant(request: string, discord: string, agent: string, minutes?: number) {
    if (typeof request !== 'string' || request.length < 16 || request.length > 80 || !agent) {
      throw new PilotError(400, 'PC hoặc thời lượng không hợp lệ');
    }
    transaction(this.db, () => {
      const pc = this.db.prepare('SELECT minutes FROM pilot_pcs WHERE agent=?').get(agent);
      const duration = minutes ?? (pc ? Number(pc.minutes) : NaN);
      if (!Number.isInteger(duration) || duration < 1 || duration > 1440) throw new PilotError(400, 'PC hoặc thời lượng không hợp lệ');
      const row = this.db.prepare('SELECT renter FROM pilot_discord_accounts,agents WHERE discord_id=? AND agent_id=?').get(discord, agent);
      if (!row) throw new PilotError(400, 'Cần người thuê đã mời và PC đã đăng ký');
      const renter = String(row.renter);
      if (this.db.prepare('INSERT INTO pilot_grant_requests VALUES(?) ON CONFLICT DO NOTHING').run(request).changes === 0) return;
      const existing = this.db.prepare(`SELECT 1 FROM pilot_grants g LEFT JOIN pilot_sessions s USING(renter,agent)
        WHERE g.renter=? AND g.agent=? AND (s.deadline IS NULL OR s.deadline=0 OR s.deadline>unixepoch('subsec')*1000)`).get(renter, agent);
      if (existing) throw new PilotError(409, 'PC đã có lượt chưa dùng hoặc phiên đang chạy cho người thuê này');
      this.db.prepare('DELETE FROM pilot_sessions WHERE renter=? AND agent=?').run(renter, agent);
      // Grant ở PC này giờ là của quản trị: tách lượt thử tự động ra để chuyển PC không xóa nhầm.
      this.db.prepare("UPDATE pilot_signup_trials SET agent='' WHERE renter=? AND agent=?").run(renter, agent);
      this.db.prepare('INSERT INTO pilot_grants VALUES(?,?,?) ON CONFLICT(renter,agent) DO UPDATE SET minutes=excluded.minutes')
        .run(renter, agent, duration);
    });
  }

  // Thu lại lượt chưa dùng. Lượt đã lên hình, hoặc còn lease (đang giữ máy/chờ dọn) thì không thu.
  // Giữ dòng pilot_sessions làm lịch sử. Lượt thử tự động bị thu thì coi như hết lượt, nếu không
  // người thuê giữ máy lại là có ngay lượt mới.
  revokeGrant(discord: string, agent: string, by: string) {
    transaction(this.db, () => {
      const grant = this.db.prepare(`SELECT g.renter, coalesce(s.deadline,0) AS deadline,
          EXISTS(SELECT 1 FROM pilot_leases l WHERE l.attempt=s.attempt) AS leased
        FROM pilot_grants g JOIN pilot_discord_accounts a USING(renter) LEFT JOIN pilot_sessions s USING(renter,agent)
        WHERE a.discord_id=? AND g.agent=?`).get(discord, agent);
      if (!grant) throw new PilotError(404, 'Không tìm thấy lượt này');
      if (Number(grant.leased)) throw new PilotError(409, 'Lượt đang được dùng hoặc máy chưa dọn xong');
      if (Number(grant.deadline) > 0) throw new PilotError(409, 'Lượt đã dùng');
      const renter = String(grant.renter);
      this.db.prepare('DELETE FROM pilot_grants WHERE renter=? AND agent=?').run(renter, agent);
      this.db.prepare('UPDATE pilot_signup_trials SET used=1 WHERE renter=? AND agent=?').run(renter, agent);
    });
    console.warn(`Quản trị ${by} đã thu lại lượt thử của ${discord} ở PC ${agent}.`);
  }

  users() {
    const renters = this.db.prepare(`SELECT a.discord_id, a.renter,
        (SELECT count(*) FROM pilot_grants g WHERE g.renter=a.renter) AS grants,
        (SELECT max(expires) FROM pilot_logins l WHERE l.discord_id=a.discord_id) AS client_login_expires
      FROM pilot_discord_accounts a ORDER BY a.discord_id`).all();
    const owners = this.db.prepare(`SELECT o.discord AS discord_id,
        (SELECT count(*) FROM pilot_pcs p WHERE p.owner=o.discord) AS pcs FROM pilot_owners o ORDER BY o.discord`).all();
    const legacy = this.db.prepare(`SELECT DISTINCT g.renter FROM pilot_grants g
      LEFT JOIN pilot_discord_accounts a USING(renter) WHERE a.renter IS NULL ORDER BY g.renter`).all().map((row) => String(row.renter));
    const admins = this.db.prepare('SELECT discord AS discord_id, added_by, created FROM pilot_admins ORDER BY created, discord').all();
    return { renters, owners, legacy, admins, open_signup: this.settings.openSignup };
  }

  // Lượt đã cấp; discord: chỉ lượt của 1 người thuê (khu /me).
  grants(discord?: string) {
    return this.db.prepare(`SELECT a.discord_id, g.agent, g.minutes,
        coalesce(nullif(p.name,''), ag.hostname, g.agent) AS name,
        s.attempt, coalesce(s.deadline,0) AS deadline, coalesce(s.wait_until,0) AS wait_until,
        coalesce((SELECT l.phase FROM pilot_leases l WHERE l.attempt=s.attempt),'') AS phase
      FROM pilot_grants g JOIN pilot_discord_accounts a USING(renter)
      LEFT JOIN pilot_sessions s USING(renter,agent)
      LEFT JOIN pilot_pcs p ON p.agent=g.agent LEFT JOIN agents ag ON ag.agent_id=g.agent
      WHERE (?1 IS NULL OR a.discord_id=?1)
        -- Lượt tạm của phiên trả tiền không phải lượt được cấp.
        AND NOT EXISTS(SELECT 1 FROM rentals r WHERE r.attempt=s.attempt AND r.status='held')
      ORDER BY a.discord_id, g.agent`).all(discord ?? null);
  }
}
