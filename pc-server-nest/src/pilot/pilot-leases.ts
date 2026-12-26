import { Injectable } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { Rentals } from '../billing/rentals';
import { Database } from '../database';
import { AttemptEvents, EventSource } from './attempt-events';
import { transaction } from './transaction';

export interface LeaseCommand {
  attempt: string;
  phase: string;
  until: number;
  committed?: number;
}

// Phase cần agent xác nhận → phase sau khi agent xác nhận.
const nextPhase: Record<string, string> = { arming: 'armed', committing: 'running', cleanup: 'dirty' };
// Có hình đầu mà quá mức này host vẫn chưa xác nhận hạn thì không còn ai chơi: app tự đóng stream khi hỏi mãi không có
// hạn (submitFrame ở pilotapi.cpp, tối đa ~140 giây), và host ngắt theo hạn chờ hình cũ (120 giây).
const unconfirmedMs = 3 * 60_000;
// Host xác nhận trong vài giây khi còn kết nối. Khách bấm Kết thúc sau mức này mà vẫn chưa có xác nhận là host lỗi.
const slowConfirmMs = 60_000;
const activePhases = "('arming','armed','committing','running')";

// Lệnh lease bền giữa server và host (port từ pc-server/pilot_lease.go):
//   arming → (host cài hạn chờ hình) armed → (có hình đầu) committing → (host cài hạn ngắt) running
//   hết hạn / hủy / thu hồi → cleanup → (host ngắt stream + thu hồi ghép nối) dirty → (agent tự dọn xong, hoặc chủ máy xác nhận sạch) xóa lease.
//   Chưa thiết bị nào từng ghép nối thì không ai vào được máy: host dọn xong là xóa lease luôn, không cần chủ máy.
// Server gửi lại lệnh mỗi lần agent báo host.health cho tới khi agent xác nhận.
@Injectable()
export class PilotLeases {
  private readonly db: DatabaseSync;

  constructor(database: Database, private readonly events: AttemptEvents, private readonly rentals: Rentals) {
    this.db = database.connection;
  }

  // Lệnh cần gửi xuống agent (nếu có), sau khi đưa lease quá hạn sang cleanup.
  // PC đang trong một phiên thuê (giữ máy hoặc đang chơi), chưa sang dọn máy.
  renting(agent: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM pilot_leases WHERE agent=? AND phase IN ('arming','armed','committing','running')").get(agent);
  }

  pending(agent: string): LeaseCommand | undefined {
    transaction(this.db, () => {
      const expired = this.db.prepare(`UPDATE pilot_leases SET phase='cleanup' WHERE agent=? AND phase IN ${activePhases}
        AND until_ms<=? RETURNING attempt`).all(agent, Date.now());
      for (const row of expired) {
        this.events.record(String(row.attempt), agent, 'server', 'expired', 'hết hạn, chuyển sang dọn máy');
        this.rentals.finish(String(row.attempt), 'expired');
      }
    });
    const row = this.db.prepare(`SELECT attempt,phase,until_ms FROM pilot_leases WHERE agent=?
      AND phase IN ('arming','committing','cleanup')`).get(agent);
    return row ? { attempt: String(row.attempt), phase: String(row.phase), until: Number(row.until_ms) } : undefined;
  }

  // Agent xác nhận đã thực thi lệnh. Chỉ khớp đúng attempt/phase/until đang lưu: xác nhận
  // cũ (sau khi mất kết nối, khởi động lại) không đổi được phiên mới.
  confirm(agent: string, ack: unknown) {
    const lease = ack as Partial<LeaseCommand> | undefined;
    if (typeof lease?.attempt !== 'string' || typeof lease.phase !== 'string' || !Number.isInteger(lease.until)) {
      throw new Error('invalid lease ack');
    }
    const next = nextPhase[lease.phase];
    if (!next) return;
    transaction(this.db, () => {
      const changed = this.db.prepare('UPDATE pilot_leases SET phase=? WHERE agent=? AND attempt=? AND phase=? AND until_ms=?')
        .run(next, agent, lease.attempt!, lease.phase!, lease.until!).changes;
      if (changed !== 1) return;
      this.events.record(lease.attempt!, agent, 'host', next, `host xác nhận ${lease.phase}`);
      // Lượt chỉ tính là đã dùng khi host đã cài hạn ngắt (running), hoặc dọn máy sau khi
      // host đã nhận đúng hạn đó (committed == until).
      if (next === 'running') {
        this.rentals.confirm(lease.attempt!);
        this.db.prepare('UPDATE pilot_sessions SET deadline=? WHERE agent=? AND attempt=?').run(lease.until!, agent, lease.attempt!);
      } else if (next === 'dirty' && lease.committed === lease.until) {
        // Xác nhận running bị mất nhưng host đã nhận hạn: tính lượt đã dùng. Không ghi đè
        // hạn đã có (quản trị ngắt sớm đặt hạn = lúc ngắt).
        this.db.prepare('UPDATE pilot_sessions SET deadline=? WHERE agent=? AND attempt=? AND deadline=0').run(Math.min(lease.until!, Date.now()), agent, lease.attempt!);
        this.rentals.confirm(lease.attempt!);
        // Lượt thử đã trả vì tưởng host không nhận hạn: tính lại là đã dùng, trừ khi khách đã dùng nó ở máy khác.
        this.db.prepare(`INSERT INTO pilot_signup_trials(discord,renter,agent,used)
          SELECT a.discord_id,s.renter,s.agent,1 FROM pilot_sessions s JOIN pilot_discord_accounts a USING(renter)
          WHERE s.attempt=? AND EXISTS(SELECT 1 FROM attempt_events e WHERE e.attempt=s.attempt AND e.kind='trial_release')
          ON CONFLICT(discord) DO NOTHING`).run(lease.attempt!);
      }
      // Phiên trả tiền dừng trước khi host xác nhận hạn: giờ mới biết phải trừ hay trả lại tiền.
      if (next !== 'dirty') return;
      this.rentals.settle(lease.attempt!);
      if (lease.committed !== lease.until && this.untouched(lease.attempt!)) {
        this.db.prepare('DELETE FROM pilot_leases WHERE attempt=?').run(lease.attempt!);
        this.db.prepare('UPDATE pilot_sessions SET wait_until=min(wait_until,?) WHERE attempt=?').run(Date.now(), lease.attempt!);
        this.events.record(lease.attempt!, agent, 'server', 'auto_clean', 'chưa ai vào máy, tự mở lại cho thuê');
      }
    });
  }

  // Chưa ai vào được desktop trong lần giữ máy này: chưa gửi yêu cầu ghép nối nào xuống host (PilotClientController.pair ghi
  // pair_request trước khi gửi) và chưa có hình. Sự kiện cũ bị xóa sau 90 ngày, nên phải còn dòng reserve thì việc
  // không thấy ghép nối mới có nghĩa.
  private untouched(attempt: string): boolean {
    const seen = this.db.prepare(`SELECT coalesce(sum(kind='reserve'),0) AS reserved, coalesce(sum(kind IN ('pair_request','pair','frame')),0) AS entered
      FROM attempt_events WHERE attempt=?`).get(attempt)!;
    return Number(seen.reserved) > 0 && Number(seen.entered) === 0;
  }

  // Host báo không thực hiện được lệnh (pilot.lease-error). true: đúng lệnh đang chờ, không phải báo cáo cũ gửi bù.
  refused(agent: string, report: { attempt: string; phase: string; until: number }): boolean {
    return !!this.db.prepare('SELECT 1 FROM pilot_leases WHERE agent=? AND attempt=? AND phase=? AND until_ms=?')
      .get(agent, report.attempt, report.phase, report.until);
  }

  // Host từ chối liên tiếp một lệnh. Lệnh giữ máy: dừng luôn và trả lượt, khách không phải chờ hết 120 giây.
  // Lệnh dọn: chỉ ghi lại, server vẫn gửi lại tới khi host dọn được.
  reject(agent: string, attempt: string, phase: string, error: string) {
    transaction(this.db, () => {
      this.events.record(attempt, agent, 'host', 'refused', `host không thực hiện được ${phase}: ${error}`);
      if (phase !== 'arming' || !this.halt(attempt, 'server', 'refused', 'host không mở được phiên, dừng giữ máy')) return;
      returnTrial(this.db, this.events, attempt);
    });
  }

  // Các phiên đã lên hình mà host không xác nhận hạn (thường do mất mạng đúng lúc đó): kết thúc, không giữ khách tới
  // hết thời lượng. Lượt thử được trả theo cùng luật với máy chờ dọn (TrialWatch). Trả về các PC cần đẩy lệnh.
  dropUnconfirmed(now = Date.now()): string[] {
    const rows = this.db.prepare(`SELECT l.agent,l.attempt FROM pilot_leases l JOIN pilot_sessions s USING(agent,attempt)
      WHERE l.phase='committing' AND l.until_ms-s.minutes*60000<=?`).all(now - unconfirmedMs);
    for (const row of rows) {
      transaction(this.db, () => {
        const attempt = String(row.attempt);
        if (this.halt(attempt, 'server', 'lost', 'host không xác nhận hạn phiên sau khi có hình', true)) reopenTrial(this.db, attempt);
      });
    }
    return rows.map((row) => String(row.agent));
  }

  // Quản trị ngắt phiên đang chạy. Trả về PC cần đẩy lệnh ngay.
  stop(attempt: string): string | undefined {
    return this.interrupt(attempt, 'admin', 'stop', 'quản trị ngắt phiên');
  }

  // Phiên trả tiền mà khách đã thoát hẳn (src/billing/rental-watch.ts): kết thúc như khách bấm Kết thúc.
  lose(attempt: string): string | undefined {
    return this.interrupt(attempt, 'server', 'lost', 'khách mất kết nối 10 phút, tự kết thúc');
  }

  private interrupt(attempt: string, source: EventSource, reason: 'stop' | 'lost', detail: string): string | undefined {
    return transaction(this.db, () => this.halt(attempt, source, reason, detail));
  }

  // Gọi trong transaction. Trả về PC vừa chuyển sang dọn máy.
  private halt(attempt: string, source: EventSource, reason: 'stop' | 'lost' | 'refused', detail: string, unconfirmed = false): string | undefined {
    const lease = this.db.prepare(`SELECT agent FROM pilot_leases WHERE attempt=? AND phase IN ${activePhases}`).get(attempt);
    if (!lease) return undefined;
    endSessions(this.db, [attempt], unconfirmed);
    this.db.prepare("UPDATE pilot_leases SET phase='cleanup' WHERE attempt=?").run(attempt);
    this.events.record(attempt, String(lease.agent), source, reason, detail);
    this.rentals.finish(attempt, reason);
    return String(lease.agent);
  }
}

// Kết thúc phiên ngay (ngắt/thu hồi), gọi TRƯỚC khi đổi lease sang cleanup: phiên đã có
// hình (lease committing/running) thì hạn = bây giờ (lượt đã dùng), phiên chưa có hình thì
// hết hạn chờ (lượt còn nguyên). Nếu không, PC bị ẩn khỏi danh sách tới hết hạn cũ dù đã dọn.
// unconfirmed: có hình nhưng host không nhận hạn, coi như chưa có hình. Host báo lại là đã nhận thì confirm() tính lượt.
export function endSessions(db: DatabaseSync, attempts: string[], unconfirmed = false) {
  const now = Date.now();
  for (const attempt of attempts) {
    const started = !!db.prepare("SELECT 1 FROM pilot_leases WHERE attempt=? AND phase IN ('committing','running')").get(attempt);
    if (started && !unconfirmed) {
      db.prepare('UPDATE pilot_sessions SET deadline=? WHERE attempt=? AND (deadline=0 OR deadline>?)').run(now, attempt, now);
    } else {
      db.prepare('UPDATE pilot_sessions SET deadline=? WHERE attempt=? AND deadline>?').run(now, attempt, now);
      db.prepare('UPDATE pilot_sessions SET wait_until=? WHERE attempt=? AND deadline=0 AND wait_until>?').run(now, attempt, now);
    }
  }
}

// Lên hình đã lâu mà host vẫn chưa xác nhận hạn.
export function confirmOverdue(db: DatabaseSync, attempt: string, now: number): boolean {
  return !!db.prepare(`SELECT 1 FROM pilot_leases l JOIN pilot_sessions s USING(agent,attempt)
    WHERE l.attempt=? AND l.phase='committing' AND l.until_ms-s.minutes*60000<=?`).get(attempt, now - slowConfirmMs);
}

// Phiên kết thúc khi host chưa từng xác nhận hạn: lượt thử coi như chưa dùng, và chờ dọn máy như lần giữ máy bị bỏ (đi
// cùng endSessions unconfirmed). Không trả ngay: khách có thể tự làm host mất mạng rồi báo có hình để khóa từng máy một.
export function reopenTrial(db: DatabaseSync, attempt: string) {
  db.prepare(`UPDATE pilot_signup_trials SET used=0 WHERE (renter,agent)=(SELECT renter,agent FROM pilot_sessions WHERE attempt=?1)
    AND NOT EXISTS(SELECT 1 FROM rentals WHERE attempt=?1)`).run(attempt);
}

// Trả lại lượt thử tự động của lần giữ máy này; lượt quản trị cấp tay và phiên trả tiền thì không đụng. Bỏ cả lượt lẫn
// dòng nhận lượt: còn dòng nhận lượt thì về sau khách thuê trả tiền PC này sẽ bị tính là đã dùng lượt thử. Dòng
// pilot_sessions giữ lại làm lịch sử.
export function returnTrial(db: DatabaseSync, events: AttemptEvents, attempt: string) {
  const row = db.prepare(`SELECT t.renter,t.agent FROM pilot_signup_trials t JOIN pilot_sessions s USING(renter,agent)
    WHERE s.attempt=? AND NOT EXISTS(SELECT 1 FROM rentals r WHERE r.attempt=s.attempt)`).get(attempt);
  if (!row) return;
  const [renter, agent] = [String(row.renter), String(row.agent)];
  db.prepare('DELETE FROM pilot_grants WHERE renter=? AND agent=?').run(renter, agent);
  db.prepare('DELETE FROM pilot_signup_trials WHERE renter=? AND agent=?').run(renter, agent);
  events.record(attempt, agent, 'server', 'trial_release', 'trả lại lượt thử cho người thuê');
}
