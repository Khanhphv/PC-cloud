import { Injectable } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { Database } from '../database';

export type CrashSource = 'agent' | 'client';
export const crashDetailLimit = 16 * 1024; // ký tự
export const crashesPerDevice = 50;
// Trần chung: ai cũng đăng ký được thiết bị, nên giới hạn theo thiết bị thôi thì vẫn làm đầy ổ được. Tính riêng
// từng nguồn để thiết bị giả của app không đẩy mất báo cáo của agent.
export const crashesPerSource = 2500;
export const crashRetentionDays = 90;
export const crashPageSize = 50;

export interface CrashInput { version: string; title: string; detail: string; at: number }
export interface CrashGroup {
  id: number; source: CrashSource; title: string; reports: number; devices: number; versions: string[]; first_at: number; last_at: number;
}
export interface CrashReport { id: number; device_id: string; name: string; version: string; at: number; detail: string }

export interface CrashPage { source: CrashSource; title: string; items: CrashReport[]; next: number | null }

// Bỏ ký tự điều khiển (trừ xuống dòng, tab) và cắt độ dài.
function clean(value: string, limit: number, singleLine = false): string {
  const text = value.replace(singleLine ? /[\u0000-\u001f\u007f]+/g : /[\u0000-\u0008\u000b-\u001f\u007f]+/g, singleLine ? ' ' : '');
  return [...text.slice(0, limit * 2)].slice(0, limit).join('').trim();
}

// Đọc body {version,title,detail,at}; sai dạng trả undefined. at (Unix giây) do máy khách ghi nên không
// tin hoàn toàn: ở tương lai hoặc quá cũ thì lấy lúc nhận.
export function parseCrash(body: Record<string, unknown> | undefined, now = Math.floor(Date.now() / 1000)): CrashInput | undefined {
  const { version, title, detail, at } = body ?? {};
  if (typeof version !== 'string' || typeof title !== 'string' || typeof detail !== 'string' || !Number.isSafeInteger(at)) return undefined;
  const input = { version: clean(version, 32, true), title: clean(title, 200, true), detail: clean(detail, crashDetailLimit), at: Number(at) };
  if (!input.version || !input.title) return undefined;
  if (input.at > now || input.at < now - crashRetentionDays * 86400) input.at = now;
  return input;
}

@Injectable()
export class CrashReports {
  private readonly db: DatabaseSync;

  constructor(database: Database) {
    this.db = database.connection;
  }

  // Gửi lại cùng một báo cáo (mất phản hồi 204) không tạo dòng thứ hai: UNIQUE(source,device_id,at,title).
  save(source: CrashSource, device: string, crash: CrashInput, now = Math.floor(Date.now() / 1000)) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`INSERT INTO crash_reports(source,device_id,version,title,detail,at,recv_at) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT DO NOTHING`).run(source, device, crash.version, crash.title, crash.detail, crash.at, now);
      this.db.prepare(`DELETE FROM crash_reports WHERE source=?1 AND device_id=?2 AND id NOT IN
        (SELECT id FROM crash_reports WHERE source=?1 AND device_id=?2 ORDER BY id DESC LIMIT ${crashesPerDevice})`).run(source, device);
      this.db.prepare(`DELETE FROM crash_reports WHERE source=?1 AND id<=
        (SELECT id FROM crash_reports WHERE source=?1 ORDER BY recv_at DESC,id DESC LIMIT 1 OFFSET ${crashesPerSource})`).run(source);
      for (const each of ['agent', 'client']) {
        this.db.prepare('DELETE FROM crash_reports WHERE source=? AND recv_at<?').run(each, now - crashRetentionDays * 86400);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // Gom theo nơi crash, tối đa 100 nhóm mới nhất mỗi nguồn; id của nhóm là báo cáo mới nhất.
  groups(): CrashGroup[] {
    const query = this.db.prepare(`
      SELECT max(id) AS id,source,title,count(*) AS reports,count(DISTINCT device_id) AS devices,
        json_group_array(DISTINCT version) AS versions,min(at) AS first_at,max(at) AS last_at
      FROM crash_reports WHERE source=? GROUP BY source,title ORDER BY last_at DESC,id DESC LIMIT 100
    `);
    const rows = ['agent', 'client'].flatMap((source) => query.all(source)).sort((a, b) => Number(b.last_at) - Number(a.last_at)) as unknown as Array<Omit<CrashGroup, 'versions'> & { versions: string }>;
    return rows.map((row) => ({ ...row, versions: (JSON.parse(row.versions) as string[]).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })) }));
  }

  // Các báo cáo cùng nhóm với báo cáo id, mới nhất trước.
  reports(id: number, before = Number.MAX_SAFE_INTEGER): CrashPage | undefined {
    const group = this.db.prepare('SELECT source,title FROM crash_reports WHERE id=?').get(id);
    if (!group) return undefined;
    const rows = this.db.prepare(`
      SELECT r.id,r.device_id,coalesce(a.hostname,c.name,'') AS name,r.version,r.at,r.detail
      FROM crash_reports r LEFT JOIN agents a ON r.source='agent' AND a.agent_id=r.device_id
        LEFT JOIN clients c ON r.source='client' AND c.client_id=r.device_id
      WHERE r.source=? AND r.title=? AND r.id<? ORDER BY r.id DESC LIMIT ?
    `).all(group.source, group.title, before, crashPageSize + 1) as unknown as CrashReport[];
    const items = rows.slice(0, crashPageSize);
    return { source: group.source as CrashSource, title: String(group.title), items, next: rows.length > crashPageSize ? items[items.length - 1].id : null };
  }
}
