import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { Database } from './database';

export const metricsRetentionDays = 30;
const hourMs = 3600_000;

// Xóa bảng metrics cũ hơn 30 ngày (~2,7 MB mỗi PC mỗi ngày). Bảng network_tests giữ nguyên: ít dòng,
// và lần đo cuối của PC còn dùng để hiện đường mạng.
@Injectable()
export class MetricsRetention implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly db: DatabaseSync;
  private readonly logger = new Logger(MetricsRetention.name);
  private timer?: NodeJS.Timeout;

  constructor(database: Database) {
    this.db = database.connection;
  }

  onApplicationBootstrap() {
    this.schedule(60_000);
  }

  onModuleDestroy() {
    clearTimeout(this.timer);
  }

  // Xóa 1 lô, trả số dòng đã xóa. Dựa vào id tăng theo lúc nhận (recv_at) nên chỉ đọc `batch` dòng
  // đầu bảng, không quét cả bảng và không cần index riêng.
  prune(now = Math.floor(Date.now() / 1000), batch = 2000): number {
    const cutoff = now - metricsRetentionDays * 86400;
    return Number(this.db.prepare(`DELETE FROM metrics WHERE recv_at<?1 AND id IN
      (SELECT id FROM metrics ORDER BY id LIMIT ?2)`).run(cutoff, batch).changes);
  }

  // Còn dữ liệu cũ thì nghỉ ngắn rồi xóa tiếp, để các request khác chen vào giữa hai lô.
  private schedule(delay: number) {
    this.timer = setTimeout(() => {
      let next = hourMs;
      try {
        if (this.prune() > 0) next = 100;
      } catch {
        this.logger.warn('Không xóa được số liệu cũ, thử lại sau 1 giờ');
      }
      this.schedule(next);
    }, delay);
    this.timer.unref();
  }
}
