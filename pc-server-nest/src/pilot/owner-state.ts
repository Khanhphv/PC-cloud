import type { DatabaseSync } from 'node:sqlite';

// PC rời chủ cũ: lời nhắc Discord và lần tự chuyển mạng là của người đó, chủ mới bắt đầu lại từ đầu.
export function forgetOwnerState(db: DatabaseSync, agent: string) {
  db.prepare('DELETE FROM owner_alerts WHERE agent=?').run(agent);
  db.prepare('DELETE FROM tailnet_switches WHERE agent=?').run(agent);
}
