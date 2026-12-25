import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Database } from '../database';
import { sha256 } from '../pilot/pilot-accounts';

export const mcpTokenDays = 90;
export const mcpTokenMaxDays = 365;
const lastUsedStepSeconds = 60;

export interface McpToken { id: number; name: string; created: number; expires: number; last_used: number }

// Token chỉ đọc cho AI của quản trị. Tách hẳn khỏi API_TOKEN (ra lệnh được cho máy): token này chỉ có /mcp nhận,
// và /mcp chỉ có công cụ đọc. Chỉ lưu sha256, thu hồi = xóa dòng. Cấp bằng src/mcp-token.ts.
@Injectable()
export class McpTokens {
  private readonly db: DatabaseSync;

  constructor(database: Database) {
    this.db = database.connection;
  }

  issue(name: string, days = mcpTokenDays): { id: number; token: string; expires: number } {
    if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u.test(name)) throw new Error('Tên token chỉ gồm chữ, số, dấu cách . _ - (tối đa 40 ký tự)');
    if (!Number.isInteger(days) || days < 1 || days > mcpTokenMaxDays) throw new Error(`Số ngày phải từ 1 đến ${mcpTokenMaxDays}`);
    const token = 'pcmcp_' + randomBytes(32).toString('hex');
    const now = Math.floor(Date.now() / 1000);
    const expires = now + days * 86400;
    const { lastInsertRowid } = this.db.prepare('INSERT INTO mcp_tokens(name,hash,created,expires) VALUES(?,?,?,?)')
      .run(name, sha256(token), now, expires);
    return { id: Number(lastInsertRowid), token, expires };
  }

  // authorization: header "Bearer pcmcp_<64 hex>".
  verify(authorization: string | undefined): McpToken | undefined {
    const match = authorization?.match(/^Bearer (pcmcp_[0-9a-f]{64})$/);
    if (!match) return undefined;
    const row = this.db.prepare('SELECT id,name,created,expires,last_used FROM mcp_tokens WHERE hash=? AND expires>unixepoch()')
      .get(sha256(match[1])) as unknown as McpToken | undefined;
    if (!row) return undefined;
    try {
      this.db.prepare('UPDATE mcp_tokens SET last_used=unixepoch() WHERE id=? AND last_used<=unixepoch()-?').run(row.id, lastUsedStepSeconds);
    } catch {
      // Không ghi được (ổ đầy) là lúc quản trị cần xem tình trạng nhất: bỏ qua, chỉ thiếu mốc lần dùng cuối.
    }
    return row;
  }

  list(): McpToken[] {
    return this.db.prepare('SELECT id,name,created,expires,last_used FROM mcp_tokens ORDER BY id').all() as unknown as McpToken[];
  }

  revoke(id: number): boolean {
    return this.db.prepare('DELETE FROM mcp_tokens WHERE id=?').run(id).changes === 1;
  }
}
