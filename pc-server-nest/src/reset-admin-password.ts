import { Database } from './database';
import { defaultAdmin, resetAdminPassword } from './web/admin-accounts';
import { Settings } from './settings';

// Quên mật khẩu tài khoản quản trị web: đặt mật khẩu ngẫu nhiên mới (tạo tài khoản nếu chưa có),
// in ra màn hình, bắt đổi ở lần đăng nhập sau và đăng xuất mọi phiên của tài khoản đó.
// Chạy trong container đang chạy server (cùng DB):
//
//   docker compose exec server node dist/src/reset-admin-password.js [username]

export async function resetFromCli(databasePath: string, username = defaultAdmin): Promise<string> {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(username)) throw new Error('Tên đăng nhập không hợp lệ: ' + username);
  const database = new Database(new Settings('reset', 'reset', databasePath));
  try {
    return await resetAdminPassword(database.connection, username);
  } finally {
    database.onApplicationShutdown();
  }
}

if (require.main === module) {
  const username = process.argv[2] ?? defaultAdmin;
  resetFromCli(process.env.PC_SERVER_DB ?? 'data/pc-server-nest.db', username).then((password) => {
    console.log(`Mật khẩu mới của ${username}: ${password}  (đăng nhập /app/login rồi đổi ngay)`);
  }, (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
