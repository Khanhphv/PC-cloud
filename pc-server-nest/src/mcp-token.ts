import { Database } from './database';
import { mcpTokenDays, McpTokens } from './mcp/mcp-tokens';
import { Settings } from './settings';

// Cấp, xem, thu hồi token chỉ đọc cho AI của quản trị (route /mcp). Chạy trong container đang chạy server (cùng DB):
//
//   docker compose exec server node dist/src/mcp-token.js create <tên> [số ngày]
//   docker compose exec server node dist/src/mcp-token.js list
//   docker compose exec server node dist/src/mcp-token.js revoke <id>
//
// Token chỉ in ra một lần lúc cấp.
const usage = 'Cách dùng: mcp-token.js create <tên> [số ngày] | list | revoke <id>';

const day = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);

export function mcpTokenCli(databasePath: string, args: string[]): string {
  const [command, value, days, ...rest] = args;
  if (rest.length) throw new Error(usage);
  const database = new Database(new Settings('cli', databasePath));
  try {
    const tokens = new McpTokens(database);
    if (command === 'create' && value) {
      const issued = tokens.issue(value, days === undefined ? mcpTokenDays : Number(days));
      return `Token #${issued.id} "${value}", hết hạn ${day(issued.expires)} (chỉ hiện một lần):\n${issued.token}`;
    }
    if (command === 'list' && !value) {
      return tokens.list().map((token) => `#${token.id} "${token.name}" cấp ${day(token.created)}, `
        + (token.expires * 1000 <= Date.now() ? 'ĐÃ HẾT HẠN ' : 'hết hạn ') + day(token.expires)
        + ', dùng lần cuối ' + (token.last_used ? day(token.last_used) : 'chưa bao giờ')).join('\n') || 'Chưa có token nào';
    }
    if (command === 'revoke' && value && days === undefined) {
      if (!tokens.revoke(Number(value))) throw new Error('Không có token #' + value);
      return `Đã thu hồi token #${value}`;
    }
    throw new Error(usage);
  } finally {
    database.onApplicationShutdown();
  }
}

if (require.main === module) {
  try {
    console.log(mcpTokenCli(process.env.PC_SERVER_DB ?? 'data/pc-server-nest.db', process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
