import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AgentSocket } from '../agent-socket';
import { Quote, rentalPackages, Rentals } from '../billing/rentals';
import { Database } from '../database';
import { Settings } from '../settings';
import { AttemptEvents } from './attempt-events';
import { openPaidGrant, tooManyAwaitingCleanup } from './paid-reserve';
import { PilotHosts } from './pilot-hosts';
import { confirmOverdue, endSessions, reopenTrial } from './pilot-leases';
import { PilotError, transaction } from './transaction';

export type SessionAction = '' | 'reserve' | 'cancel' | 'frame' | 'resume' | 'takeover' | 'end';

// Lượt thử tự động khi bật đăng ký tự do: closed = tắt hoặc không phải tài khoản Discord;
// available = còn lượt (chưa nhận, hoặc đã giữ máy mà chưa lên hình và máy đã dọn xong, hoặc TrialWatch đã trả lại lượt);
// reserved = đang giữ máy chờ hình; cleanup = chờ chủ máy dọn trước khi chuyển PC khác;
// used = đã lên hình (hoặc bị ngắt), hết lượt.
export type TrialStatus = 'closed' | 'available' | 'reserved' | 'cleanup' | 'used';

// Khách làm được gì với một PC trong danh sách: dùng lượt thử, thuê trả tiền, hoặc không được kèm lý do.
export type OfferMode = 'trial' | 'rent' | 'none';
export type OfferReason = '' | 'own_pc' | 'cleanup_limit' | 'trial_waiting' | 'trial_used' | 'no_trial';

// Phiên còn sống: đang giữ máy, chờ hình hoặc đang chơi.
const liveStatuses = ['arming', 'pending', 'committing', 'active'];

// Phiên s đang do thiết bị khác giữ. Thiết bị đó đã đăng xuất hoặc hết hạn đăng nhập thì không tính, và phiên có
// từ trước khi có cột device thì ai tiếp tục trước là người đó giữ.
const heldElsewhere = `(s.device IS NOT NULL AND s.device<>? AND EXISTS(SELECT 1 FROM pilot_logins d
  WHERE d.token_hash=s.device AND d.renter=s.renter AND d.expires>unixepoch()))`;

// Hạn chờ hình đầu sau khi giữ máy (ms).
const waitForFrameMs = 120_000;
// Hình đầu tới sát hạn chờ hơn mức này thì từ chối: lệnh cài hạn chơi tới host sau hạn sẽ bị host bỏ qua vĩnh viễn
// (stale lease transition), PC bận tới hết phiên mà không ai chơi được.
const frameMarginMs = 5_000;

export interface SessionInput {
  // device: token_hash của lần đăng nhập đang gọi. Mỗi phiên chỉ một thiết bị giữ (docs/design-decisions.md).
  renter: string; device: Buffer; method: 'GET' | 'POST'; action: SessionAction; agent?: string; attempt?: string; catalog?: boolean;
  // Có minutes khi giữ máy nghĩa là thuê trả tiền; price là giá đ/giờ app đang hiện.
  minutes?: number; price?: number;
}

// Tên PC và GPU do chủ máy hoặc agent đặt. App cũ hiểu thẻ HTML trong đó (tự tải ảnh từ địa chỉ lạ).
function plainName(value: unknown): string {
  return String(value).replace(/[<>]/g, '');
}

interface PilotState {
  agent: string;
  // Tên PC và thời lượng của lượt, để app hiện màn phiên khi PC không còn trong danh sách.
  name: string;
  minutes: number;
  attempt: string;
  deadline: number;
  status: string;
}

// Phiên thuê pilot của app client (port từ pc-server/pilot_sessions.go, giữ nguyên API
// /api/v1/pilot/session và các mã HTTP để pc-client hiện tại chạy không cần sửa).
@Injectable()
export class PilotSessions {
  private readonly db: DatabaseSync;

  constructor(
    database: Database,
    private readonly hosts: PilotHosts,
    private readonly sockets: AgentSocket,
    private readonly events: AttemptEvents,
    private readonly settings: Settings,
    private readonly rentals: Rentals,
  ) {
    this.db = database.connection;
  }

  // 1 lượt thử tự động cho mỗi tài khoản Discord (docs/design-decisions.md § Đăng ký tự do).
  trial(renter: string, now = Date.now()): { status: TrialStatus; agent?: string; trialRenter?: string } {
    if (!this.settings.openSignup) return { status: 'closed' };
    const row = this.db.prepare(`SELECT t.renter AS trial_renter, t.agent, t.used, s.attempt, s.deadline, s.wait_until,
        (SELECT l.phase FROM pilot_leases l WHERE l.attempt=s.attempt) AS phase
      FROM pilot_discord_accounts a
      LEFT JOIN pilot_signup_trials t ON t.discord=a.discord_id
      LEFT JOIN pilot_sessions s ON s.renter=t.renter AND s.agent=t.agent
      WHERE a.renter=?`).get(renter);
    if (!row) return { status: 'closed' };
    if (row.agent === null) return { status: 'available' };
    const claimed = { agent: String(row.agent), trialRenter: String(row.trial_renter) };
    if (Number(row.used)) return { status: 'used', ...claimed };
    if (row.attempt === null) return { status: 'available', ...claimed };
    // Đã có hình đầu (deadline chốt khi host xác nhận 'committing') là hết lượt.
    if (Number(row.deadline) > 0 || row.phase === 'committing' || row.phase === 'running') return { status: 'used', ...claimed };
    // Đã hủy hoặc hết hạn chờ: chờ máy dọn xong mới chuyển lượt sang PC khác. Chờ lâu thì TrialWatch trả lại lượt.
    if (row.phase === 'cleanup' || row.phase === 'dirty') return { status: 'cleanup', ...claimed };
    if (Number(row.wait_until) > now) return { status: 'reserved', ...claimed };
    if (row.phase !== null) return { status: 'cleanup', ...claimed };
    return { status: 'available', ...claimed };
  }

  // Nhận (hoặc chuyển) lượt thử tự động sang PC agent cho người thuê chưa có lượt ở PC đó.
  // Gọi trong transaction của step(); reserve lỗi sau đó thì rollback luôn lượt vừa nhận.
  private claimTrial(renter: string, agent: string, now: number): boolean {
    const trial = this.trial(renter, now);
    if (trial.status === 'cleanup') throw new PilotError(409, 'trial awaiting cleanup', 'trial_waiting');
    if (trial.status !== 'available') return false;
    const pc = this.db.prepare('SELECT minutes FROM pilot_pcs WHERE agent=? AND owner IS NOT NULL AND enabled=1').get(agent);
    if (!pc) throw new PilotError(409, 'PC closed for rental', 'pc_closed');
    // Chuyển PC: bỏ lượt chưa dùng ở PC cũ để không thành 2 lượt. Giữ dòng pilot_sessions làm lịch sử.
    if (trial.agent && trial.trialRenter) {
      this.db.prepare('DELETE FROM pilot_grants WHERE renter=? AND agent=?').run(trial.trialRenter, trial.agent);
    }
    // Dòng phiên cũ ở PC này đã xong hẳn mà có hạn (thuê trả tiền, host báo muộn là đã nhận hạn) sẽ làm lượt thử bị coi
    // là đã dùng. Lịch sử còn ở rentals và attempt_events.
    this.db.prepare(`DELETE FROM pilot_sessions WHERE renter=? AND agent=?
      AND NOT EXISTS(SELECT 1 FROM rentals r WHERE r.attempt=pilot_sessions.attempt AND r.status='held')
      AND NOT EXISTS(SELECT 1 FROM pilot_leases l WHERE l.attempt=pilot_sessions.attempt)`).run(renter, agent);
    this.db.prepare(`INSERT INTO pilot_signup_trials(discord,renter,agent)
      SELECT discord_id,renter,? FROM pilot_discord_accounts WHERE renter=?
      ON CONFLICT(discord) DO UPDATE SET renter=excluded.renter, agent=excluded.agent`).run(agent, renter);
    this.db.prepare('INSERT INTO pilot_grants VALUES(?,?,?)').run(renter, agent, Number(pc.minutes));
    return true;
  }

  // PC đang mở cho thuê, sẵn sàng và không có người ngồi tại máy; minutes = lượt thử còn lại của người thuê (0 nếu đã dùng/chưa cấp).
  // Còn lượt thử tự động thì PC chưa cấp hiện thời lượng mặc định của PC.
  offers(renter: string, now = Date.now()) {
    const turn = this.trial(renter, now).status;
    const trial = turn === 'available';
    const discord = this.discord(renter);
    const limited = this.rentals.enabled && !!discord && tooManyAwaitingCleanup(this.db, discord);
    const rows = this.db.prepare(`SELECT a.agent_id,
        CASE WHEN EXISTS(SELECT 1 FROM pilot_sessions used WHERE used.renter=g.renter AND used.agent=g.agent AND used.deadline>0)
          THEN 0 ELSE coalesce(g.minutes,0) END AS minutes,
        g.renter IS NULL AS ungranted, p.minutes AS pc_minutes,
        coalesce(nullif(p.name,''),a.hostname,a.agent_id) AS name, p.price, p.owner, coalesce(a.connect_mode,'') AS connect_mode, coalesce(a.gpu_name,'') AS gpu, coalesce(a.ram_mb,0) AS ram_mb,
        (SELECT m.rtt_avg_ms FROM metrics m WHERE m.agent_id=a.agent_id ORDER BY m.ts DESC LIMIT 1) AS rtt
      FROM agents a JOIN pilot_pcs p ON p.agent=a.agent_id LEFT JOIN pilot_grants g ON g.renter=? AND g.agent=a.agent_id
      WHERE p.enabled=1 AND p.owner IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM pilot_leases l WHERE l.agent=a.agent_id)
        AND NOT EXISTS(SELECT 1 FROM pilot_sessions s WHERE s.agent=a.agent_id AND (s.deadline>? OR (s.deadline=0 AND s.wait_until>?)))
      ORDER BY a.agent_id`).all(renter, now, now);
    return rows.filter((row) => this.isReady(String(row.agent_id)) && !this.hosts.inUse(String(row.agent_id))).map((row) => {
      const minutes = trial && Number(row.ungranted) ? Number(row.pc_minutes) : Number(row.minutes);
      const price = Number(row.price);
      const paid = !!discord && !!this.rentals.offer(discord, String(row.agent_id), now);
      // Còn lượt thử ở máy này thì dùng trước: openPaidGrant cũng từ chối thuê trả tiền khi còn lượt.
      const mode: OfferMode = minutes > 0 ? 'trial' : paid && !limited ? 'rent' : 'none';
      const reason: OfferReason = mode !== 'none' ? '' : paid ? 'cleanup_limit'
        : this.rentals.enabled && row.owner === discord ? 'own_pc'
        : turn === 'cleanup' || turn === 'reserved' ? 'trial_waiting' : turn === 'used' ? 'trial_used' : 'no_trial';
      return {
        agent: String(row.agent_id), minutes, name: plainName(row.name), price, gpu: plainName(row.gpu),
        ram_mb: Number(row.ram_mb),
        // tailscale: app cài Tailscale trước khi giữ máy, để thời gian cài không ăn vào hạn chờ hình.
        connect_mode: String(row.connect_mode),
        // RTT host → server: thẻ PC của app ước tính độ trễ theo số này (chưa đo khách ↔ host).
        rtt_ms: row.rtt == null ? null : Math.round(Number(row.rtt)),
        mode, reason,
        // Thuê trả tiền được không, và các gói. Tắt thanh toán thì không có field này.
        ...(this.rentals.enabled ? { paid, packages: paid ? rentalPackages(price) : [] } : {}),
      };
    });
  }

  // Phần chỉ có khi mở màn chọn máy: danh sách PC, lượt thử, số dư ví.
  private catalog(renter: string, now: number) {
    const discord = this.discord(renter);
    return {
      offers: this.offers(renter, now), trial: this.trial(renter, now).status,
      ...(this.rentals.enabled && discord ? { wallet: this.rentals.wallet(discord) } : {}),
    };
  }

  private discord(renter: string): string | undefined {
    const row = this.db.prepare('SELECT discord_id FROM pilot_discord_accounts WHERE renter=?').get(renter);
    return row ? String(row.discord_id) : undefined;
  }

  // Phiên trả tiền đã chốt: lượt của nó đã xóa nên trả biên nhận. Yêu cầu Kết thúc gửi lại (app mất
  // mạng lúc bấm) cũng thành công, để app thôi gửi.
  private finished(input: SessionInput, now: number) {
    const receipt = this.rentals.receipt(this.discord(input.renter), input.attempt ?? '');
    if (!receipt || input.action === 'reserve') return undefined;
    // Còn 'held' mà đã dừng: đang chờ host xác nhận mới biết trừ hay trả tiền.
    // GET kèm mã mà không xin danh sách là hỏi biên nhận: luôn trả đúng phiên đó, không trả lượt ở PC khác.
    const asked = input.method === 'GET' && !input.catalog && receipt.started_at > 0;
    if (receipt.status === 'held' && !asked && !(receipt.ended_at && input.action === 'end')) return undefined;
    if (input.action !== '' && input.action !== 'end') throw new PilotError(410, 'session ended');
    const { agent, minutes, until, status, ended_at: ended } = receipt;
    const response = {
      agent, name: this.pcName(agent), minutes, attempt: input.attempt, deadline: ended || until,
      status: status !== 'held' ? 'expired' : ended || now >= until ? 'cleanup' : 'active', rental: receipt,
      ...(status === 'held' && !ended && now < until && this.heldElsewhere(input.renter, input.device, input.attempt ?? '') ? { other_device: true } : {}),
    };
    return input.method === 'GET' && input.catalog ? { ...response, ...this.catalog(input.renter, now) } : response;
  }

  private pcName(agent: string): string {
    const pc = this.db.prepare(`SELECT coalesce(nullif(p.name,''),a.hostname,a.agent_id) AS name
      FROM agents a LEFT JOIN pilot_pcs p ON p.agent=a.agent_id WHERE a.agent_id=?`).get(agent);
    return plainName(pc?.name ?? agent);
  }

  execute(input: SessionInput) {
    let leaseChanged = '';
    const result = transaction(this.db, () => {
      const out = this.step(input);
      leaseChanged = out.leaseChanged;
      return out.response;
    });
    // Chỉ đẩy sau khi commit: lệnh đọc lại lease từ DB.
    if (leaseChanged) this.sockets.pushPilotLease(leaseChanged);
    // Giờ server, để app tính đúng thời gian còn lại khi đồng hồ máy khách lệch.
    return { ...result, now: Date.now() };
  }

  private step(input: SessionInput): { leaseChanged: string; response: object } {
    const { renter, action } = input;
    const target = input.agent ?? '';
    const queryAttempt = input.attempt ?? '';
    const now = Date.now();
    const withCatalog = input.method === 'GET' && !!input.catalog;
    // App gửi lại Kết thúc sau khi đổi tài khoản: nói rõ để app giữ yêu cầu cho đúng người, không coi là đã xong.
    // Phiên trả tiền so theo Discord ID: thu hồi rồi mời lại thì mã người thuê nội bộ (renter) đã đổi.
    if (action === 'end' && this.db.prepare(`SELECT 1 FROM pilot_sessions WHERE attempt=?1 AND renter<>?2
        AND NOT EXISTS(SELECT 1 FROM rentals WHERE attempt=?1)
        UNION ALL SELECT 1 FROM rentals WHERE attempt=?1 AND renter IS NOT ?3`).get(queryAttempt, renter, this.discord(renter) ?? null)) {
      throw new PilotError(403, 'session of another account', 'session_other_account');
    }
    const finished = this.finished(input, now);
    if (finished) return { leaseChanged: '', response: finished };

    let quote: Quote | undefined;
    if (action === 'reserve' && input.minutes !== undefined) {
      quote = openPaidGrant(this.db, this.rentals, {
        renter, discord: this.discord(renter), agent: target, minutes: input.minutes, price: input.price ?? NaN,
      }, now);
    }

    // Ưu tiên phiên đang chạy, rồi lượt chưa dùng. Yêu cầu giữ 1 PC cụ thể chọn đúng lượt đó.
    const findGrant = () => this.db.prepare(`SELECT g.agent,g.minutes FROM pilot_grants g
      LEFT JOIN pilot_sessions s ON s.renter=g.renter AND s.agent=g.agent
      LEFT JOIN pilot_leases l ON l.attempt=s.attempt
      WHERE g.renter=? AND (?='' OR g.agent=? OR l.phase='committing' OR s.deadline>? OR (s.deadline=0 AND s.wait_until>?))
      ORDER BY CASE WHEN l.phase='committing' OR s.deadline>? OR (s.deadline=0 AND s.wait_until>?) THEN 0
                    WHEN s.deadline IS NULL OR s.deadline=0 THEN 1 ELSE 2 END,
               CASE WHEN s.attempt=? THEN 0 ELSE 1 END, g.rowid LIMIT 1`)
      .get(renter, target, target, now, now, now, now, queryAttempt);
    let grant = findGrant();
    // Đăng ký tự do: giữ 1 PC chưa được cấp thì dùng lượt thử tự động.
    if (!grant && action === 'reserve' && target && this.claimTrial(renter, target, now)) grant = findGrant();
    if (!grant) {
      if (withCatalog) return { leaseChanged: '', response: { status: 'empty', ...this.catalog(renter, now) } };
      // Lần giữ máy mà lượt đã được trả lại (host từ chối, chờ dọn quá lâu): phiên đã dừng, không phải mất quyền thuê (403).
      // App đang chờ host nhận 410 thì báo "PC chưa sẵn sàng kịp, lượt vẫn còn" rồi về danh sách.
      if (action && action !== 'reserve' && this.db.prepare('SELECT 1 FROM pilot_sessions WHERE renter=? AND attempt=?').get(renter, queryAttempt)) {
        if (action === 'end') throw new PilotError(409, 'stale attempt');
        throw new PilotError(410, 'waiting deadline expired');
      }
      throw new PilotError(403, 'no grant');
    }
    const agent = String(grant.agent);
    const minutes = Number(grant.minutes);

    const session = this.db.prepare(`SELECT s.attempt,s.minutes,s.wait_until,s.deadline,s.device IS ? AS mine,${heldElsewhere} AS elsewhere
      FROM pilot_sessions s WHERE s.renter=? AND s.agent=?`).get(input.device, input.device, renter, agent);
    const s: PilotState = { agent, name: this.pcName(agent), minutes, attempt: '', deadline: 0, status: 'available' };
    let duration = 0;
    if (session) {
      s.attempt = String(session.attempt);
      s.deadline = Number(session.deadline);
      duration = Number(session.minutes);
      s.minutes = duration;
      const wait = Number(session.wait_until);
      s.status = s.deadline > now ? 'active' : s.deadline > 0 ? 'expired' : wait > now ? 'pending' : 'available';
    }

    const leaseRow = this.db.prepare('SELECT attempt,phase,until_ms FROM pilot_leases WHERE agent=?').get(agent);
    const lease = { attempt: String(leaseRow?.attempt ?? ''), phase: String(leaseRow?.phase ?? ''), until: Number(leaseRow?.until_ms ?? 0) };
    if (lease.attempt) {
      if (action && (lease.attempt !== s.attempt || lease.phase === 'cleanup' || lease.phase === 'dirty')) {
        throw new PilotError(409, 'host awaiting cleanup', 'pc_cleaning');
      }
      if (lease.attempt === s.attempt) {
        if ((lease.phase === 'arming' || lease.phase === 'armed') && now >= lease.until - (action === 'frame' ? frameMarginMs : 0)) {
          if (action) throw new PilotError(410, 'waiting deadline expired');
          s.status = 'cleanup';
        } else if (lease.phase === 'arming' || lease.phase === 'committing') {
          s.status = lease.phase;
        } else if ((lease.phase === 'cleanup' || lease.phase === 'dirty') && s.status !== 'expired') {
          s.status = 'cleanup';
        }
      }
    }
    if (target && target !== agent) throw new PilotError(409, 'another PC is reserved', 'other_pc_reserved');

    const live = liveStatuses.includes(s.status);
    const elsewhere = live && !!session?.elsewhere;
    if (elsewhere && action && action !== 'takeover') throw new PilotError(409, 'session on another device', 'session_elsewhere');
    // Thiết bị đang tiếp tục phiên là thiết bị giữ phiên. Host chỉ ngắt thiết bị cũ khi thiết bị này ghép nối xong.
    const claim = () => {
      if (session?.mine) return;
      this.db.prepare('UPDATE pilot_sessions SET device=? WHERE attempt=?').run(input.device, s.attempt);
      this.events.record(s.attempt, agent, 'client', 'takeover', elsewhere ? 'người thuê chuyển phiên sang thiết bị khác' : 'phiên tiếp tục ở lần đăng nhập mới');
    };

    let leaseChanged = '';
    switch (action) {
      case '':
        break;
      case 'takeover':
        if (s.status === 'expired') throw new PilotError(410, 'trial expired');
        if (!live || s.attempt !== queryAttempt) throw new PilotError(409, 'stale attempt');
        claim();
        this.rentals.touch(s.attempt, now); // có thời gian kết nối, không bị coi là đã bỏ máy
        break;
      case 'reserve':
        if (s.status === 'expired') throw new PilotError(410, 'trial expired');
        if (s.status === 'available') {
          if (!this.isReady(agent)) throw new PilotError(409, 'host no longer ready', 'pc_not_ready');
          if (!this.db.prepare('SELECT 1 FROM pilot_pcs WHERE agent=? AND owner IS NOT NULL AND enabled=1').get(agent)) {
            throw new PilotError(409, 'PC closed for rental', 'pc_closed');
          }
          if (this.db.prepare('SELECT 1 FROM pilot_sessions WHERE agent=? AND renter<>? AND (deadline>? OR (deadline=0 AND wait_until>?))')
            .get(agent, renter, now, now)) throw new PilotError(409, 'host busy', 'pc_taken');
          if (this.hosts.inUse(agent)) throw new PilotError(409, 'host in use', 'pc_owner_active');
          s.attempt = randomBytes(16).toString('hex');
          s.minutes = minutes;
          s.status = 'arming';
          this.db.prepare('INSERT OR REPLACE INTO pilot_sessions(renter,agent,attempt,minutes,wait_until,device) VALUES(?,?,?,?,?,?)')
            .run(renter, agent, s.attempt, minutes, now + waitForFrameMs, input.device);
          this.db.prepare('INSERT INTO pilot_leases VALUES(?,?,?,?)').run(agent, s.attempt, 'arming', now + waitForFrameMs);
          if (quote) this.rentals.hold(s.attempt, quote, now + waitForFrameMs, now);
          this.events.record(s.attempt, agent, 'client', 'reserve', quote
            ? `giữ máy ${minutes} phút, giữ ${quote.hold} đ` : `giữ máy, lượt ${minutes} phút`);
          leaseChanged = agent;
        } else {
          claim();
        }
        break;
      case 'cancel':
        if (!lease.attempt || lease.attempt !== queryAttempt || lease.attempt !== s.attempt ||
            (lease.phase !== 'armed' && lease.phase !== 'arming')) throw new PilotError(409, 'stale attempt');
        endSessions(this.db, [s.attempt]);
        this.db.prepare("UPDATE pilot_leases SET phase='cleanup' WHERE attempt=?").run(s.attempt);
        this.events.record(s.attempt, agent, 'client', 'cancel', 'người thuê hủy trước khi có hình');
        this.rentals.finish(s.attempt, 'cancel', now);
        s.status = 'cleanup';
        leaseChanged = agent;
        break;
      case 'end': {
        // Người thuê bấm "Kết thúc phiên": trả PC ngay như khi hết hạn (đã có hình thì lượt tính là đã dùng).
        if (!s.attempt || s.attempt !== queryAttempt || lease.attempt !== s.attempt ||
            !['arming', 'armed', 'committing', 'running'].includes(lease.phase)) throw new PilotError(409, 'stale attempt');
        // Có hình đã lâu mà host không nhận hạn: app đã mất hình, bấm Kết thúc sớm hay để job tự kết thúc đều không mất lượt.
        const unconfirmed = confirmOverdue(this.db, s.attempt, now);
        endSessions(this.db, [s.attempt], unconfirmed);
        this.db.prepare("UPDATE pilot_leases SET phase='cleanup' WHERE attempt=?").run(s.attempt);
        this.events.record(s.attempt, agent, 'client', 'end', 'người thuê kết thúc phiên');
        this.rentals.finish(s.attempt, 'end', now);
        if (unconfirmed) reopenTrial(this.db, s.attempt);
        s.deadline = Number(this.db.prepare('SELECT deadline FROM pilot_sessions WHERE attempt=?').get(s.attempt)?.deadline ?? 0);
        s.status = s.deadline > 0 ? 'expired' : 'cleanup';
        leaseChanged = agent;
        break;
      }
      case 'frame':
      case 'resume':
        if (s.status === 'expired') throw new PilotError(410, 'trial expired');
        if (!s.attempt || s.attempt !== queryAttempt) throw new PilotError(409, 'stale attempt');
        // Hết hạn chờ hình và máy đã tự mở lại: không còn phiên để nối.
        if (action === 'resume' && s.status === 'available') throw new PilotError(410, 'waiting deadline expired');
        if (action === 'resume') claim();
        // App hỏi mỗi giây trong lúc chờ host: chỉ là đọc trạng thái, chưa phải kết nối lại.
        if (action === 'resume' && (s.status === 'arming' || s.status === 'committing')) break;
        if (action === 'frame') {
          if (s.status === 'pending' && lease.phase === 'armed') {
            this.db.prepare("UPDATE pilot_leases SET phase='committing',until_ms=? WHERE attempt=?").run(now + duration * 60_000, s.attempt);
            // Lượt thử tự động ở PC này: lên hình là hết lượt.
            this.db.prepare('UPDATE pilot_signup_trials SET used=1 WHERE renter=? AND agent=?').run(renter, agent);
            this.rentals.start(s.attempt, now + duration * 60_000, now);
            this.events.record(s.attempt, agent, 'client', 'frame', `hình đầu, hạn ${duration} phút`);
            s.status = 'committing';
            leaseChanged = agent;
          } else if (s.status !== 'committing' && s.status !== 'active') {
            throw new PilotError(409, 'host has not armed the wait limit');
          }
        } else {
          this.events.record(s.attempt, agent, 'client', 'resume', 'kết nối lại');
          this.rentals.touch(s.attempt, now);
        }
        break;
      default:
        throw new PilotError(404, 'not found');
    }

    const rental = this.rentals.receipt(this.discord(renter), s.attempt);
    let response: object = rental ? { ...s, rental } : s;
    if ((action === 'resume' || action === 'reserve') && (s.status === 'active' || s.status === 'pending')) {
      const host = this.hosts.ready(agent, (id) => this.sockets.live(id));
      if (!host) throw new PilotError(503, 'host unavailable');
      if (!host.ready) throw new PilotError(409, 'host offline');
      response = { ...response, host };
    }
    // Chỉ lời đọc trạng thái mới tới đây khi thiết bị khác đang giữ phiên.
    if (elsewhere && !action) response = { ...response, other_device: true };
    if (withCatalog) response = { ...response, ...this.catalog(renter, now) };
    return { leaseChanged, response };
  }

  // Nhịp chơi và Giữ máy chỉ nhận từ thiết bị đang giữ phiên: nhịp muộn của thiết bị cũ không được tính tiền.
  requireDevice(renter: string, device: Buffer, attempt: string) {
    if (this.heldElsewhere(renter, device, attempt)) throw new PilotError(409, 'session on another device', 'session_elsewhere');
  }

  private heldElsewhere(renter: string, device: Buffer, attempt: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM pilot_sessions s WHERE s.renter=? AND s.attempt=? AND ${heldElsewhere}`).get(renter, attempt, device);
  }

  // Ghép nối Moonlight cho lần kết nối đang giữ: chỉ khi host đã cài hạn (armed/running) và đúng thiết bị giữ phiên.
  // Host xóa thiết bị ghép nối trước đó, nên ai ghép nối được là người duy nhất vào được máy.
  pairTarget(deviceTokenHash: Buffer, attempt: string): string | undefined {
    const row = this.db.prepare(`SELECT l.agent FROM pilot_leases l JOIN pilot_sessions s USING(agent,attempt)
      JOIN pilot_logins t USING(renter) JOIN pilot_discord_accounts a USING(renter,discord_id)
      WHERE t.token_hash=? AND t.expires>unixepoch() AND l.attempt=? AND l.phase IN ('armed','running') AND l.until_ms>?
        AND (s.device IS NULL OR s.device=t.token_hash)`)
      .get(deviceTokenHash, attempt, Date.now());
    return row ? String(row.agent) : undefined;
  }

  // Cấp khóa Headscale cho client chỉ trong lần kết nối đang giữ đúng PC đó.
  headscaleAllowed(deviceTokenHash: Buffer, agent: string, attempt: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM pilot_leases l JOIN pilot_sessions s USING(agent,attempt)
      JOIN pilot_grants g USING(renter,agent) JOIN pilot_logins t USING(renter) JOIN pilot_discord_accounts a USING(renter,discord_id)
      WHERE t.token_hash=? AND t.expires>unixepoch() AND l.agent=? AND l.attempt=?
        AND l.phase IN ('armed','running') AND l.until_ms>unixepoch('subsec')*1000
        AND (s.device IS NULL OR s.device=t.token_hash)`).get(deviceTokenHash, agent, attempt);
  }

  // Lịch sử phiên của người thuê (khu /me trên web).
  history(renter: string) {
    return this.db.prepare(`SELECT s.agent, coalesce(nullif(p.name,''),a.hostname,s.agent) AS name, s.attempt, s.minutes,
        s.wait_until, s.deadline, coalesce(l.phase,'') AS phase
      FROM pilot_sessions s LEFT JOIN pilot_pcs p ON p.agent=s.agent LEFT JOIN agents a ON a.agent_id=s.agent
      LEFT JOIN pilot_leases l ON l.attempt=s.attempt WHERE s.renter=? ORDER BY s.wait_until DESC`).all(renter);
  }

  // Mọi phiên (khu quản trị): đang chạy trước, rồi gần nhất. reserved_at/frame_at/ended_by lấy từ
  // timeline (attempt_events, giữ 90 ngày) nên là 0/'' với phiên cũ hơn. ended_by: sự kiện làm
  // phiên dừng (cancel|end|stop|revoke|expired|lost|refused), để phân biệt khách hủy với không lên hình.
  all(limit = 200) {
    return this.db.prepare(`SELECT s.attempt, s.agent, coalesce(nullif(p.name,''),a.hostname,s.agent) AS name,
        coalesce(d.discord_id,'') AS discord_id, s.minutes, s.wait_until, s.deadline,
        coalesce(l.phase,'') AS phase, coalesce(l.until_ms,0) AS until_ms,
        coalesce((SELECT min(e.at_ms) FROM attempt_events e WHERE e.attempt=s.attempt AND e.kind='reserve'),0) AS reserved_at,
        coalesce((SELECT min(e.at_ms) FROM attempt_events e WHERE e.attempt=s.attempt AND e.kind='frame'),0) AS frame_at,
        coalesce((SELECT e.kind FROM attempt_events e WHERE e.attempt=s.attempt
          AND e.kind IN ('cancel','end','stop','revoke','expired','lost','refused') ORDER BY e.id LIMIT 1),'') AS ended_by
      FROM pilot_sessions s LEFT JOIN pilot_discord_accounts d USING(renter) LEFT JOIN pilot_leases l ON l.attempt=s.attempt
      LEFT JOIN pilot_pcs p ON p.agent=s.agent LEFT JOIN agents a ON a.agent_id=s.agent
      ORDER BY (l.phase IS NOT NULL) DESC, max(s.wait_until, s.deadline) DESC LIMIT ?`).all(limit);
  }

  private isReady(agent: string): boolean {
    return !!this.hosts.ready(agent, (id) => this.sockets.live(id))?.ready;
  }
}
