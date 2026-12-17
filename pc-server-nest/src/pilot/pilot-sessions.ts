import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AgentSocket } from '../agent-socket';
import { Database } from '../database';
import { AttemptEvents } from './attempt-events';
import { PilotHosts } from './pilot-hosts';
import { PilotError, transaction } from './transaction';

export type SessionAction = '' | 'reserve' | 'cancel' | 'frame' | 'resume';

// Hạn chờ hình đầu sau khi giữ máy (ms).
const waitForFrameMs = 120_000;

interface PilotState {
  agent: string;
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
  ) {
    this.db = database.connection;
  }

  // PC đang mở cho thuê và sẵn sàng; minutes = lượt thử còn lại của người thuê (0 nếu đã dùng/chưa cấp).
  offers(renter: string, now = Date.now()) {
    const rows = this.db.prepare(`SELECT a.agent_id,
        CASE WHEN EXISTS(SELECT 1 FROM pilot_sessions used WHERE used.renter=g.renter AND used.agent=g.agent AND used.deadline>0)
          THEN 0 ELSE coalesce(g.minutes,0) END AS minutes,
        coalesce(nullif(p.name,''),a.hostname,a.agent_id) AS name, p.price
      FROM agents a JOIN pilot_pcs p ON p.agent=a.agent_id LEFT JOIN pilot_grants g ON g.renter=? AND g.agent=a.agent_id
      WHERE p.enabled=1 AND p.owner IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM pilot_leases l WHERE l.agent=a.agent_id)
        AND NOT EXISTS(SELECT 1 FROM pilot_sessions s WHERE s.agent=a.agent_id AND (s.deadline>? OR (s.deadline=0 AND s.wait_until>?)))
      ORDER BY a.agent_id`).all(renter, now, now);
    return rows.filter((row) => this.isReady(String(row.agent_id))).map((row) => ({
      agent: String(row.agent_id), minutes: Number(row.minutes), name: String(row.name), price: Number(row.price),
    }));
  }

  execute(input: { renter: string; method: 'GET' | 'POST'; action: SessionAction; agent?: string; attempt?: string; catalog?: boolean }) {
    let leaseChanged = '';
    const result = transaction(this.db, () => {
      const out = this.step(input);
      leaseChanged = out.leaseChanged;
      return out.response;
    });
    // Chỉ đẩy sau khi commit: lệnh đọc lại lease từ DB.
    if (leaseChanged) this.sockets.pushPilotLease(leaseChanged);
    return result;
  }

  private step(input: { renter: string; method: 'GET' | 'POST'; action: SessionAction; agent?: string; attempt?: string; catalog?: boolean }) {
    const { renter, action } = input;
    const target = input.agent ?? '';
    const queryAttempt = input.attempt ?? '';
    const now = Date.now();
    const withCatalog = input.method === 'GET' && !!input.catalog;

    // Ưu tiên phiên đang chạy, rồi lượt chưa dùng. Yêu cầu giữ 1 PC cụ thể chọn đúng lượt đó.
    const grant = this.db.prepare(`SELECT g.agent,g.minutes FROM pilot_grants g
      LEFT JOIN pilot_sessions s ON s.renter=g.renter AND s.agent=g.agent
      LEFT JOIN pilot_leases l ON l.attempt=s.attempt
      WHERE g.renter=? AND (?='' OR g.agent=? OR l.phase='committing' OR s.deadline>? OR (s.deadline=0 AND s.wait_until>?))
      ORDER BY CASE WHEN l.phase='committing' OR s.deadline>? OR (s.deadline=0 AND s.wait_until>?) THEN 0
                    WHEN s.deadline IS NULL OR s.deadline=0 THEN 1 ELSE 2 END,
               CASE WHEN s.attempt=? THEN 0 ELSE 1 END, g.rowid LIMIT 1`)
      .get(renter, target, target, now, now, now, now, queryAttempt);
    if (!grant) {
      if (withCatalog) return { leaseChanged: '', response: { status: 'empty', offers: this.offers(renter, now) } };
      throw new PilotError(403, 'no grant');
    }
    const agent = String(grant.agent);
    const minutes = Number(grant.minutes);

    const session = this.db.prepare('SELECT attempt,minutes,wait_until,deadline FROM pilot_sessions WHERE renter=? AND agent=?')
      .get(renter, agent);
    const s: PilotState = { agent, attempt: '', deadline: 0, status: 'available' };
    let duration = 0;
    if (session) {
      s.attempt = String(session.attempt);
      s.deadline = Number(session.deadline);
      duration = Number(session.minutes);
      const wait = Number(session.wait_until);
      s.status = s.deadline > now ? 'active' : s.deadline > 0 ? 'expired' : wait > now ? 'pending' : 'available';
    }

    const leaseRow = this.db.prepare('SELECT attempt,phase,until_ms FROM pilot_leases WHERE agent=?').get(agent);
    const lease = { attempt: String(leaseRow?.attempt ?? ''), phase: String(leaseRow?.phase ?? ''), until: Number(leaseRow?.until_ms ?? 0) };
    if (lease.attempt) {
      if (action && (lease.attempt !== s.attempt || lease.phase === 'cleanup' || lease.phase === 'dirty')) {
        throw new PilotError(409, 'host awaiting cleanup');
      }
      if (lease.attempt === s.attempt) {
        if ((lease.phase === 'arming' || lease.phase === 'armed') && now >= lease.until) {
          if (action) throw new PilotError(410, 'waiting deadline expired');
          s.status = 'cleanup';
        } else if (lease.phase === 'arming' || lease.phase === 'committing') {
          s.status = lease.phase;
        } else if ((lease.phase === 'cleanup' || lease.phase === 'dirty') && s.status !== 'expired') {
          s.status = 'cleanup';
        }
      }
    }
    if (target && target !== agent) throw new PilotError(409, 'another PC is reserved');

    let leaseChanged = '';
    switch (action) {
      case '':
        break;
      case 'reserve':
        if (s.status === 'expired') throw new PilotError(410, 'trial expired');
        if (s.status === 'available') {
          if (!this.isReady(agent)) throw new PilotError(409, 'host no longer ready');
          if (!this.db.prepare('SELECT 1 FROM pilot_pcs WHERE agent=? AND owner IS NOT NULL AND enabled=1').get(agent)) {
            throw new PilotError(409, 'PC closed for rental');
          }
          if (this.db.prepare('SELECT 1 FROM pilot_sessions WHERE agent=? AND renter<>? AND (deadline>? OR (deadline=0 AND wait_until>?))')
            .get(agent, renter, now, now)) throw new PilotError(409, 'host busy');
          s.attempt = randomBytes(16).toString('hex');
          s.status = 'arming';
          this.db.prepare('INSERT OR REPLACE INTO pilot_sessions(renter,agent,attempt,minutes,wait_until) VALUES(?,?,?,?,?)')
            .run(renter, agent, s.attempt, minutes, now + waitForFrameMs);
          this.db.prepare('INSERT INTO pilot_leases VALUES(?,?,?,?)').run(agent, s.attempt, 'arming', now + waitForFrameMs);
          this.events.record(s.attempt, agent, 'client', 'reserve', `giữ máy, lượt ${minutes} phút`);
          leaseChanged = agent;
        }
        break;
      case 'cancel':
        if (!lease.attempt || lease.attempt !== queryAttempt || lease.attempt !== s.attempt ||
            (lease.phase !== 'armed' && lease.phase !== 'arming')) throw new PilotError(409, 'stale attempt');
        this.db.prepare("UPDATE pilot_leases SET phase='cleanup' WHERE attempt=?").run(s.attempt);
        this.events.record(s.attempt, agent, 'client', 'cancel', 'người thuê hủy trước khi có hình');
        s.status = 'cleanup';
        leaseChanged = agent;
        break;
      case 'frame':
      case 'resume':
        if (s.status === 'expired') throw new PilotError(410, 'trial expired');
        if (!s.attempt || s.attempt !== queryAttempt) throw new PilotError(409, 'stale attempt');
        if (action === 'resume' && s.status === 'arming') break;
        if (action === 'frame') {
          if (s.status === 'pending' && lease.phase === 'armed') {
            this.db.prepare("UPDATE pilot_leases SET phase='committing',until_ms=? WHERE attempt=?").run(now + duration * 60_000, s.attempt);
            this.events.record(s.attempt, agent, 'client', 'frame', `hình đầu, hạn ${duration} phút`);
            s.status = 'committing';
            leaseChanged = agent;
          } else if (s.status !== 'committing' && s.status !== 'active') {
            throw new PilotError(409, 'host has not armed the wait limit');
          }
        } else {
          this.events.record(s.attempt, agent, 'client', 'resume', 'kết nối lại');
        }
        break;
      default:
        throw new PilotError(404, 'not found');
    }

    let response: object = s;
    if ((action === 'resume' || action === 'reserve') && (s.status === 'active' || s.status === 'pending')) {
      const host = this.hosts.ready(agent, (id) => this.sockets.live(id));
      if (!host) throw new PilotError(503, 'host unavailable');
      if (!host.ready) throw new PilotError(409, 'host offline');
      response = { ...s, host };
    }
    if (withCatalog) response = { ...s, offers: this.offers(renter, now) };
    return { leaseChanged, response };
  }

  // Ghép nối Moonlight cho lần kết nối đang giữ: chỉ khi host đã cài hạn (armed/running).
  pairTarget(deviceTokenHash: Buffer, attempt: string): string | undefined {
    const row = this.db.prepare(`SELECT l.agent FROM pilot_leases l JOIN pilot_sessions s USING(agent,attempt)
      JOIN pilot_logins t USING(renter) JOIN pilot_discord_accounts a USING(renter,discord_id)
      WHERE t.token_hash=? AND t.expires>unixepoch() AND l.attempt=? AND l.phase IN ('armed','running') AND l.until_ms>?`)
      .get(deviceTokenHash, attempt, Date.now());
    return row ? String(row.agent) : undefined;
  }

  // Cấp khóa Headscale cho client chỉ trong lần kết nối đang giữ đúng PC đó.
  headscaleAllowed(deviceTokenHash: Buffer, agent: string, attempt: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM pilot_leases l JOIN pilot_sessions s USING(agent,attempt)
      JOIN pilot_grants g USING(renter,agent) JOIN pilot_logins t USING(renter) JOIN pilot_discord_accounts a USING(renter,discord_id)
      WHERE t.token_hash=? AND t.expires>unixepoch() AND l.agent=? AND l.attempt=?
        AND l.phase IN ('armed','running') AND l.until_ms>unixepoch('subsec')*1000`).get(deviceTokenHash, agent, attempt);
  }

  // Lịch sử phiên của người thuê (khu /me trên web).
  history(renter: string) {
    return this.db.prepare(`SELECT s.agent, coalesce(nullif(p.name,''),a.hostname,s.agent) AS name, s.attempt, s.minutes,
        s.wait_until, s.deadline, coalesce(l.phase,'') AS phase
      FROM pilot_sessions s LEFT JOIN pilot_pcs p ON p.agent=s.agent LEFT JOIN agents a ON a.agent_id=s.agent
      LEFT JOIN pilot_leases l ON l.attempt=s.attempt WHERE s.renter=? ORDER BY s.wait_until DESC`).all(renter);
  }

  // Mọi phiên (khu quản trị): đang chạy trước, rồi gần nhất.
  all(limit = 200) {
    return this.db.prepare(`SELECT s.attempt, s.agent, coalesce(nullif(p.name,''),a.hostname,s.agent) AS name,
        coalesce(d.discord_id,'') AS discord_id, s.minutes, s.wait_until, s.deadline,
        coalesce(l.phase,'') AS phase, coalesce(l.until_ms,0) AS until_ms
      FROM pilot_sessions s LEFT JOIN pilot_discord_accounts d USING(renter) LEFT JOIN pilot_leases l ON l.attempt=s.attempt
      LEFT JOIN pilot_pcs p ON p.agent=s.agent LEFT JOIN agents a ON a.agent_id=s.agent
      ORDER BY (l.phase IS NOT NULL) DESC, max(s.wait_until, s.deadline) DESC LIMIT ?`).all(limit);
  }

  private isReady(agent: string): boolean {
    return !!this.hosts.ready(agent, (id) => this.sockets.live(id))?.ready;
  }
}
