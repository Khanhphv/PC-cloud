import { Injectable } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { Database } from '../database';

export type EventSource = 'server' | 'host' | 'client' | 'owner' | 'admin';

// Timeline sự kiện của 1 lần kết nối pilot (mã attempt), gom từ server, host (agent
// xác nhận lease), client (giữ máy, hình đầu, ghép nối) và thao tác của chủ máy/quản trị.
// Dùng để nghiệm thu và tra lỗi: "lần kết nối X đã đi tới bước nào, lúc nào".
@Injectable()
export class AttemptEvents {
  private readonly db: DatabaseSync;

  constructor(database: Database) {
    this.db = database.connection;
    this.prune();
  }

  record(attempt: string, agent: string, source: EventSource, kind: string, detail = '') {
    if (!attempt) return;
    this.db.prepare('INSERT INTO attempt_events(attempt,agent,source,kind,detail,at_ms) VALUES(?,?,?,?,?,?)')
      .run(attempt, agent, source, kind, detail.slice(0, 500), Date.now());
  }

  list(attempt: string) {
    return this.db.prepare(`SELECT source, kind, detail, at_ms, agent FROM attempt_events
      WHERE attempt=? ORDER BY id LIMIT 500`).all(attempt);
  }

  // Xóa sự kiện cũ hơn 90 ngày để bảng không phình mãi.
  prune(now = Date.now()) {
    this.db.prepare('DELETE FROM attempt_events WHERE at_ms<?').run(now - 90 * 86400_000);
  }
}
