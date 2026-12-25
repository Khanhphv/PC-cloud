import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { Database } from '../database';
import { AttemptEvents } from './attempt-events';
import { transaction } from './transaction';

const tickMs = 60_000;
// Lượt thử chưa lên hình chỉ chờ PC cũ dọn tới mức này, tính từ lúc hủy hoặc hết hạn chờ hình.
const trialCleanupMs = 2 * 60_000;
// Một tài khoản để lại chừng này PC chờ dọn thì thôi trả lượt sớm, để không khóa lần lượt cả đội máy bằng cách giữ
// rồi hủy. Cùng mức với thuê trả tiền (paid-reserve.ts).
const maxAwaitingCleanup = 2;

// Mỗi phút trả lại lượt thử đang kẹt ở PC chưa dọn xong: việc dọn là của chủ máy, họ bỏ quên hoặc máy mất mạng thì khách
// không phải chịu. Chỉ trả lượt cho khách; PC cũ vẫn ẩn tới khi chủ máy xác nhận sạch.
@Injectable()
export class TrialWatch implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly db: DatabaseSync;
  private readonly logger = new Logger(TrialWatch.name);
  private timer?: NodeJS.Timeout;

  constructor(database: Database, private readonly events: AttemptEvents) {
    this.db = database.connection;
  }

  onApplicationBootstrap() {
    this.timer = setInterval(() => this.tick(), tickMs);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  tick(now = Date.now()) {
    try {
      transaction(this.db, () => this.release(now));
    } catch {
      this.logger.warn('Không trả lại được lượt thử đang chờ dọn máy, thử lại sau 1 phút');
    }
  }

  private release(now: number) {
    // Lượt cũ còn lease nghĩa là PC chưa dọn xong. Đếm mọi PC khách giữ bằng lượt miễn phí rồi bỏ khi chưa có hình.
    const stuck = this.db.prepare(`SELECT t.renter,t.agent,s.attempt FROM pilot_signup_trials t
      JOIN pilot_sessions s USING(renter,agent) JOIN pilot_leases l USING(agent,attempt)
      WHERE t.used=0 AND s.deadline=0 AND s.wait_until<=? AND l.phase NOT IN ('committing','running')
        AND (SELECT count(*) FROM pilot_sessions o JOIN pilot_leases w USING(agent,attempt)
          WHERE o.renter=t.renter AND o.deadline=0 AND NOT EXISTS(SELECT 1 FROM rentals r WHERE r.attempt=o.attempt))<?`)
      .all(now - trialCleanupMs, maxAwaitingCleanup);
    for (const row of stuck) {
      const [renter, agent, attempt] = [String(row.renter), String(row.agent), String(row.attempt)];
      // Bỏ cả lượt lẫn dòng nhận lượt: còn dòng nhận lượt thì về sau khách thuê trả tiền PC này sẽ bị tính là đã dùng
      // lượt thử. Dòng pilot_sessions giữ lại làm lịch sử.
      this.db.prepare('DELETE FROM pilot_grants WHERE renter=? AND agent=?').run(renter, agent);
      this.db.prepare('DELETE FROM pilot_signup_trials WHERE renter=? AND agent=? AND used=0').run(renter, agent);
      this.events.record(attempt, agent, 'server', 'trial_release', 'trả lại lượt thử cho người thuê, PC vẫn chờ dọn');
    }
  }
}
