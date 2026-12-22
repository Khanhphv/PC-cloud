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
const activePhases = "('arming','armed','committing','running')";

// Lệnh lease bền giữa server và host (port từ pc-server/pilot_lease.go):
//   arming → (host cài hạn chờ hình) armed → (có hình đầu) committing → (host cài hạn ngắt) running
//   hết hạn / hủy / thu hồi → cleanup → (host ngắt stream + thu hồi ghép nối) dirty → (chủ máy xác nhận sạch) xóa lease.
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
        this.db.prepare('UPDATE pilot_sessions SET deadline=? WHERE agent=? AND attempt=? AND deadline=0').run(lease.until!, agent, lease.attempt!);
        this.rentals.confirm(lease.attempt!);
      }
      // Phiên trả tiền dừng trước khi host xác nhận hạn: giờ mới biết phải trừ hay trả lại tiền.
      if (next === 'dirty') this.rentals.settle(lease.attempt!);
    });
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
    return transaction(this.db, () => {
      const lease = this.db.prepare(`SELECT agent FROM pilot_leases WHERE attempt=? AND phase IN ${activePhases}`).get(attempt);
      if (!lease) return undefined;
      endSessions(this.db, [attempt]);
      this.db.prepare("UPDATE pilot_leases SET phase='cleanup' WHERE attempt=?").run(attempt);
      this.events.record(attempt, String(lease.agent), source, reason, detail);
      this.rentals.finish(attempt, reason);
      return String(lease.agent);
    });
  }
}

// Kết thúc phiên ngay (ngắt/thu hồi), gọi TRƯỚC khi đổi lease sang cleanup: phiên đã có
// hình (lease committing/running) thì hạn = bây giờ (lượt đã dùng), phiên chưa có hình thì
// hết hạn chờ (lượt còn nguyên). Nếu không, PC bị ẩn khỏi danh sách tới hết hạn cũ dù đã dọn.
export function endSessions(db: DatabaseSync, attempts: string[]) {
  const now = Date.now();
  for (const attempt of attempts) {
    const started = !!db.prepare("SELECT 1 FROM pilot_leases WHERE attempt=? AND phase IN ('committing','running')").get(attempt);
    if (started) {
      db.prepare('UPDATE pilot_sessions SET deadline=? WHERE attempt=? AND (deadline=0 OR deadline>?)').run(now, attempt, now);
    } else {
      db.prepare('UPDATE pilot_sessions SET deadline=? WHERE attempt=? AND deadline>?').run(now, attempt, now);
      db.prepare('UPDATE pilot_sessions SET wait_until=? WHERE attempt=? AND deadline=0 AND wait_until>?').run(now, attempt, now);
    }
  }
}
