import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { AgentSocket } from '../agent-socket';
import { Database } from '../database';
import { PilotLeases } from '../pilot/pilot-leases';
import { transaction } from '../pilot/transaction';
import { Rentals } from './rentals';

const tickMs = 30_000;

// Mỗi 30 giây xem các phiên trả tiền chưa chốt: ghi nhận khách còn dùng máy, kết thúc phiên khách đã
// bỏ, và chốt tiền khi hết hạn mà host offline. Chạy cả khi đã tắt thanh toán để không kẹt tiền giữ.
@Injectable()
export class RentalWatch implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly db: DatabaseSync;
  private readonly logger = new Logger(RentalWatch.name);
  private since = Date.now();
  private timer?: NodeJS.Timeout;

  constructor(database: Database, private readonly rentals: Rentals, private readonly leases: PilotLeases, private readonly sockets: AgentSocket) {
    this.db = database.connection;
  }

  onApplicationBootstrap() {
    this.since = Date.now();
    this.timer = setInterval(() => this.tick(), tickMs);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  tick(now = Date.now(), since = this.since) {
    for (const { attempt, agent } of this.rentals.open()) {
      try {
        transaction(this.db, () => {
          this.rentals.observe(attempt, this.sockets.isOnline(agent), now);
          this.rentals.settle(attempt, now);
        });
        if (this.rentals.lost(attempt, since, now) && this.leases.lose(attempt)) this.sockets.pushPilotLease(agent);
      } catch {
        this.logger.warn(`Không xử lý được phiên trả tiền ${attempt}, thử lại sau 30 giây`);
      }
    }
  }
}
