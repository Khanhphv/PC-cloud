import { Injectable } from '@nestjs/common';
import { Database } from '../database';

@Injectable()
export class AdminSqlite {
  constructor(private readonly db: Database) {}

  grant(client: string, agent: string) {
    this.db.connection.prepare(`
      INSERT INTO client_host_access(client_id,agent_id,granted_at)
      SELECT client_id,agent_id,unixepoch() FROM clients,agents
      WHERE client_id=? AND agent_id=? AND clients.revoked_at IS NULL
      ON CONFLICT(client_id,agent_id) DO UPDATE SET granted_at=excluded.granted_at,revoked_at=NULL
      WHERE client_host_access.revoked_at IS NOT NULL
    `).run(client, agent);
  }

  revoke(client: string, agent: string) {
    this.db.connection.prepare(`
      UPDATE client_host_access SET revoked_at=unixepoch()
      WHERE client_id=? AND agent_id=? AND revoked_at IS NULL
    `).run(client, agent);
  }

  clients() {
    return this.db.connection.prepare('SELECT client_id,name,revoked_at FROM clients ORDER BY name,client_id').all();
  }

  grants() {
    return this.db.connection.prepare('SELECT client_id,agent_id FROM client_host_access WHERE revoked_at IS NULL').all();
  }

  attempts() {
    return this.db.connection.prepare(`
      SELECT p.client_id,coalesce(c.name,'') AS name,p.agent_id,coalesce(a.hostname,'') AS hostname,
        p.created_at,p.status,coalesce(p.moonlight_result,'') AS result
      FROM pair_attempts p LEFT JOIN clients c ON c.client_id=p.client_id
        LEFT JOIN agents a ON a.agent_id=p.agent_id
      ORDER BY p.created_at DESC,p.attempt_id DESC LIMIT 100
    `).all();
  }

  // Danh sách thiết bị đã gửi log, kèm tên người đọc được (hostname của agent, tên client).
  logSources() {
    return this.db.connection.prepare(`
      SELECT d.source,d.device_id,coalesce(a.hostname,c.name,'') AS name,count(*) AS lines,max(d.recv_at) AS last_seen
      FROM device_logs d LEFT JOIN agents a ON d.source='agent' AND a.agent_id=d.device_id
        LEFT JOIN clients c ON d.source='client' AND c.client_id=d.device_id
      GROUP BY d.source,d.device_id ORDER BY last_seen DESC
    `).all() as Array<{ source: string; device_id: string; name: string; lines: number; last_seen: number }>;
  }

  // Một trang log của thiết bị, mới nhất trước; before: id của dòng cũ nhất đã có; q: lọc chứa chuỗi.
  deviceLogPage(source: string, id: string, before?: number, q = '', limit = deviceLogPageSize): { items: DeviceLogLine[]; next: number | null } {
    // instr chứ không LIKE: log do máy ngoài gửi, LIKE '%aaa…b%' trên dòng toàn chữ a chạy hàng giây. Cả hai chỉ bỏ qua hoa thường ASCII.
    const rows = this.db.connection.prepare(`
      SELECT id,recv_at AS at,line FROM device_logs
      WHERE source=? AND device_id=? AND id<? AND instr(lower(line),lower(?))>0
      ORDER BY id DESC LIMIT ?
    `).all(source, id, before ?? Number.MAX_SAFE_INTEGER, q.slice(0, 200), limit + 1) as unknown as DeviceLogLine[];
    const items = rows.slice(0, limit);
    return { items, next: rows.length > limit ? items[items.length - 1].id : null };
  }
}

export const deviceLogPageSize = 500;
export interface DeviceLogLine { id: number; at: number; line: string }
