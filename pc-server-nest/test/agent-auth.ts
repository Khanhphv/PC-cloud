import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// Cấp token agent thẳng trong DB cho test (bỏ qua luồng kích hoạt Discord, test riêng ở pilot.test.ts).
// expiresIn âm = token đã hết hạn.
export function issueAgentToken(database: string | DatabaseSync, agent: string, expiresIn = 3600): string {
  const db = typeof database === 'string' ? new DatabaseSync(database) : database;
  try {
    const token = randomBytes(32).toString('hex');
    db.prepare('INSERT INTO agent_tokens(hash,agent,expires) VALUES(?,?,unixepoch()+?)')
      .run(createHash('sha256').update(token).digest(), agent, expiresIn);
    return token;
  } finally {
    if (typeof database === 'string') db.close();
  }
}
