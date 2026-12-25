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

  // Sự kiện gần nhất của 1 PC, mới nhất trước (khung chi tiết ở Đội máy).
  recentForAgent(agent: string, limit = 20) {
    return this.db.prepare(`SELECT attempt, source, kind, detail, at_ms FROM attempt_events
      WHERE agent=? ORDER BY id DESC LIMIT ?`).all(agent, limit);
  }

  // Các lần kết nối của ngày hôm nay theo giờ Việt Nam (trang Tổng quan). Tính từ timeline chứ không
  // từ pilot_sessions, vì giữ lại cùng PC sau khi hủy thì dòng phiên cũ bị ghi đè.
  today(now = Date.now()) {
    const hourMs = 3600_000;
    const offset = 7 * hourMs;
    const start = Math.floor((now + offset) / (24 * hourMs)) * 24 * hourMs - offset;
    // Dấu + ở e.kind: xem PilotSessions.all.
    const rows = this.db.prepare(`SELECT min(r.at_ms) AS reserved_at,
        (SELECT min(e.at_ms) FROM attempt_events e WHERE e.attempt=r.attempt AND +e.kind='frame') AS frame_at,
        EXISTS(SELECT 1 FROM attempt_events e WHERE e.attempt=r.attempt AND e.kind IN ('cancel','end','stop','revoke')) AS stopped,
        EXISTS(SELECT 1 FROM pilot_leases l WHERE l.attempt=r.attempt AND l.phase IN ('arming','armed')) AS waiting
      FROM attempt_events r WHERE r.kind='reserve' AND r.at_ms>=? GROUP BY r.attempt`).all(start);
    const day = { hours: Array.from({ length: 24 }, () => ({ framed: 0, failed: 0 })), framed: 0, failed: 0, canceled: 0, waiting: 0, first_frame_ms: 0 };
    let elapsed = 0;
    for (const row of rows) {
      const reserved = Number(row.reserved_at);
      const hour = day.hours[Math.min(23, Math.floor((reserved - start) / hourMs))];
      if (row.frame_at != null) {
        day.framed++;
        hour.framed++;
        elapsed += Number(row.frame_at) - reserved;
      } else if (Number(row.waiting)) day.waiting++;
      else if (Number(row.stopped)) day.canceled++;
      else {
        day.failed++;
        hour.failed++;
      }
    }
    if (day.framed) day.first_frame_ms = Math.round(elapsed / day.framed);
    return day;
  }

  // Xóa sự kiện cũ hơn 90 ngày để bảng không phình mãi.
  prune(now = Date.now()) {
    this.db.prepare('DELETE FROM attempt_events WHERE at_ms<?').run(now - 90 * 86400_000);
  }
}
