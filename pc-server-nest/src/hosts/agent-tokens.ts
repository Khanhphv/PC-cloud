import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Database } from '../database';
import { sha256 } from '../pilot/pilot-accounts';

// Token sống 24h; agent tự xin lại khi còn dưới nửa hạn (pc-agent/enroll.go).
export const agentTokenSeconds = 24 * 3600;
// Giữ vài token gần nhất của mỗi agent: token cũ vẫn dùng được tới hạn trong lúc agent đổi token.
const tokensPerAgent = 3;

export const agentIdPattern = /^[A-Za-z0-9._-]{1,128}$/;

// Token riêng của từng agent cho WebSocket /ws (thay AGENT_TOKEN dùng chung).
// Chỉ lưu sha256; thu hồi = xóa mọi token của agent.
@Injectable()
export class AgentTokens {
  private readonly db: DatabaseSync;

  constructor(database: Database) {
    this.db = database.connection;
  }

  issue(agent: string): { token: string; expires: number } {
    const token = randomBytes(32).toString('hex');
    const expires = Math.floor(Date.now() / 1000) + agentTokenSeconds;
    this.db.prepare('DELETE FROM agent_tokens WHERE expires<=unixepoch()').run();
    this.db.prepare('INSERT INTO agent_tokens(hash,agent,expires) VALUES(?,?,?)').run(sha256(token), agent, expires);
    this.db.prepare(`DELETE FROM agent_tokens WHERE agent=?1 AND hash NOT IN
      (SELECT hash FROM agent_tokens WHERE agent=?1 ORDER BY expires DESC LIMIT ${tokensPerAgent})`).run(agent);
    return { token, expires };
  }

  // authorization: header "Bearer <64 hex>". Token phải còn hạn và đúng agent.
  verify(authorization: string | undefined, agent: string): boolean {
    const match = authorization?.match(/^Bearer ([0-9a-f]{64})$/);
    if (!match) return false;
    return !!this.db.prepare('SELECT 1 FROM agent_tokens WHERE hash=? AND agent=? AND expires>unixepoch()')
      .get(sha256(match[1]), agent);
  }

  revoke(agent: string) {
    this.db.prepare('DELETE FROM agent_tokens WHERE agent=?').run(agent);
  }
}
