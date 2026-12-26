import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { DatabaseSync } from 'node:sqlite';
import { billingSchema, pilotSchema, schema } from './schema';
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
        this.connection.exec(schema + pilotSchema + billingSchema);
        const columns = new Set(this.connection.prepare('PRAGMA table_info(agents)').all().map((column) => column.name));
        const additions = [
          ['host_json', 'TEXT'], ['connect_mode', 'TEXT'], ['connect_addr', 'TEXT'],
          ['connect_checked', 'INTEGER'], ['connect_detail', 'TEXT'],
        ];
        for (const [name, type] of additions) {
          if (!columns.has(name)) this.connection.exec(`ALTER TABLE agents ADD COLUMN ${name} ${type}`);
        }
        // pilot_pcs.created: lúc agent đăng ký (giây), để dọn PC chưa ai kích hoạt.
        const pcColumns = new Set(this.connection.prepare('PRAGMA table_info(pilot_pcs)').all().map((column) => column.name));
        if (!pcColumns.has('created')) this.connection.exec('ALTER TABLE pilot_pcs ADD COLUMN created INTEGER NOT NULL DEFAULT 0');
        // pilot_pcs.auto_clean: chủ máy cho agent tự dọn desktop sau phiên. Bật sẵn, kể cả PC có từ trước.
        if (!pcColumns.has('auto_clean')) this.connection.exec('ALTER TABLE pilot_pcs ADD COLUMN auto_clean INTEGER NOT NULL DEFAULT 1');
        // pilot_sessions.device: thiết bị (token_hash của pilot_logins) đang giữ phiên. Phiên có từ trước: NULL.
        const sessionColumns = new Set(this.connection.prepare('PRAGMA table_info(pilot_sessions)').all().map((column) => column.name));
        if (!sessionColumns.has('device')) this.connection.exec('ALTER TABLE pilot_sessions ADD COLUMN device BLOB');
        // metrics.encoding: xem src/billing/encoder-signal.ts. Dòng cũ để trống, nghĩa là không biết.
        const metricColumns = new Set(this.connection.prepare('PRAGMA table_info(metrics)').all().map((column) => column.name));
        if (!metricColumns.has('encoding')) this.connection.exec('ALTER TABLE metrics ADD COLUMN encoding INTEGER');
        // rentals.fee_id: dòng fee_rates đã chụp lúc giữ máy (src/billing/fee-rates.ts). Phiên trước khi có bảng: NULL.
        const rentalColumns = new Set(this.connection.prepare('PRAGMA table_info(rentals)').all().map((column) => column.name));
        if (!rentalColumns.has('fee_id')) this.connection.exec('ALTER TABLE rentals ADD COLUMN fee_id INTEGER');
        // Giá thuê là số nguyên VND; trước đây form nhận cả số lẻ.
        this.connection.exec('UPDATE pilot_pcs SET price=round(price) WHERE price<>round(price)');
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
