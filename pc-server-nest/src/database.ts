import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { DatabaseSync } from 'node:sqlite';
import { pilotSchema, schema } from './schema';
import { Settings } from './settings';

@Injectable()
export class Database implements OnApplicationShutdown {
  readonly connection: DatabaseSync;

  constructor(settings: Settings) {
    this.connection = new DatabaseSync(settings.databasePath);
    try {
      this.connection.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;');
      this.connection.exec('BEGIN IMMEDIATE');
      try {
        this.connection.exec(schema + pilotSchema);
        const columns = new Set(this.connection.prepare('PRAGMA table_info(agents)').all().map((column) => column.name));
        const additions = [
          ['host_json', 'TEXT'], ['connect_mode', 'TEXT'], ['connect_addr', 'TEXT'],
          ['connect_checked', 'INTEGER'], ['connect_detail', 'TEXT'],
        ];
        for (const [name, type] of additions) {
          if (!columns.has(name)) this.connection.exec(`ALTER TABLE agents ADD COLUMN ${name} ${type}`);
        }
        seedAdmins(this.connection, settings.options.adminDiscordIds ?? []);
        this.connection.exec('COMMIT');
      } catch (error) {
        this.connection.exec('ROLLBACK');
        throw error;
      }
    } catch (error) {
      this.connection.close();
      throw error;
    }
  }

  onApplicationShutdown() {
    this.connection.close();
  }
}

// Admin mặc định theo PC_CLOUD_ADMIN_DISCORD_ID: thêm ID mới (không ghi đè admin đã có, kể cả
// người thêm qua web) và bỏ admin seed từ cấu hình cũ không còn trong biến. Bỏ ID khỏi biến rồi
// khởi động lại là cách thu hồi quen thuộc (ví dụ tài khoản Discord bị lộ), nên phải giữ hiệu lực.
// Ngoại lệ: không xoá nếu sau đó bảng trống, để không khoá mọi người khỏi /app/admin.
export function seedAdmins(db: DatabaseSync, ids: string[]) {
  const seed = db.prepare("INSERT INTO pilot_admins(discord,added_by) VALUES(?,'env') ON CONFLICT DO NOTHING");
  for (const id of ids) seed.run(id);
  const stale = "added_by='env' AND discord NOT IN (SELECT value FROM json_each(?))";
  const list = JSON.stringify(ids);
  const removed = db.prepare(`SELECT discord FROM pilot_admins WHERE ${stale}`).all(list).map((row) => String(row.discord));
  if (!removed.length) return;
  const left = Number(db.prepare(`SELECT count(*) AS n FROM pilot_admins WHERE NOT (${stale})`).get(list)?.n);
  if (!left) {
    console.warn(`Giữ quản trị cũ ${removed.join(', ')}: PC_CLOUD_ADMIN_DISCORD_ID trống và không còn quản trị nào khác.`);
    return;
  }
  db.prepare(`DELETE FROM pilot_admins WHERE ${stale}`).run(list);
  console.warn(`Đã bỏ quyền quản trị ${removed.join(', ')}: không còn trong PC_CLOUD_ADMIN_DISCORD_ID.`);
}
