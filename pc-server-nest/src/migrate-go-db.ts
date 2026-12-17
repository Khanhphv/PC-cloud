import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Database } from './database';
import { HostsSqlite } from './hosts/hosts-sqlite';
import { Settings } from './settings';

// Chuyển dữ liệu từ server Go cũ (pc-server/data/pcdata.db) sang server Nest.
// Bảng pilot_* giữ nguyên tên/cột nên chỉ cần bản sao nhất quán (VACUUM INTO, an toàn cả
// khi DB nguồn đang ở chế độ WAL) rồi để Nest tự thêm cột/bảng còn thiếu khi mở.
// Dừng tiến trình ghi của server Go trước khi chạy để không mất dữ liệu ghi sau bản sao.
//
//   node dist/src/migrate-go-db.js /old/pcdata.db /data/pcdata.db

const countedTables = [
  'agents', 'clients', 'pilot_owners', 'pilot_discord_accounts', 'pilot_pcs', 'pilot_grants', 'pilot_sessions', 'pilot_leases',
];

export function migrateGoDatabase(source: string, target: string): Record<string, number> {
  if (!existsSync(source)) throw new Error('Không thấy DB nguồn: ' + source);
  if (existsSync(target)) throw new Error('DB đích đã tồn tại, không ghi đè: ' + target);

  const legacy = new DatabaseSync(source, { readOnly: true });
  try {
    // Bản Go rất cũ khóa pilot_grants chỉ theo renter; server Go mới đã tự nâng cấp khi khởi động.
    const pk = legacy.prepare("SELECT pk FROM pragma_table_info('pilot_grants') WHERE name='agent'").get();
    if (pk && Number(pk.pk) === 0) throw new Error('pilot_grants còn khóa cũ: chạy server Go bản mới 1 lần để nâng cấp trước khi chuyển');
    const before = counts(legacy);
    legacy.prepare('VACUUM INTO ?').run(target);

    // Mở bằng đúng lớp của server để chạy migration (cột agents, bảng pilot, pairing v2).
    const settings = new Settings('migration', 'migration', target);
    const database = new Database(settings);
    try {
      new HostsSqlite(database, settings);
      const after = counts(database.connection);
      for (const table of countedTables) {
        if ((before[table] ?? 0) !== after[table]) throw new Error(`Số dòng ${table} lệch sau khi chuyển: ${before[table]} → ${after[table]}`);
      }
      return after;
    } finally {
      database.onApplicationShutdown();
    }
  } finally {
    legacy.close();
  }
}

function counts(db: DatabaseSync): Record<string, number> {
  const result: Record<string, number> = {};
  for (const table of countedTables) {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
    result[table] = exists ? Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n) : 0;
  }
  return result;
}

if (require.main === module) {
  const [source, target] = process.argv.slice(2);
  if (!source || !target) {
    console.error('Cách dùng: node dist/src/migrate-go-db.js <DB server Go> <DB mới cho server Nest>');
    process.exitCode = 2;
  } else {
    try {
      console.log(JSON.stringify(migrateGoDatabase(source, target), null, 2));
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  }
}
