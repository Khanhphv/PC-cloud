import { Injectable } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { Database } from '../database';
import type { LiveHost } from '../hosts/host-directory.use-case';
import { Settings } from '../settings';
import { inUseSeconds, PilotHosts } from './pilot-hosts';

// Agent chuyển mạng mất tối đa khoảng 3 phút, cộng một lượt kiểm tra 5 phút.
const replySeconds = 10 * 60;

// PC đang cho thuê mà Tailscale ở mạng khác: bảo agent chuyển sang mạng PC Cloud, không hỏi chủ máy (người dùng duyệt
// 2026-12-30). Mỗi PC chỉ một lần: hỏng, hoặc chủ máy chuyển lại mạng của họ, thì chỉ nhắn chủ máy (owner-alerts.ts).
// Lưu trong DB vì server khởi động lại sau mỗi lần deploy.
@Injectable()
export class TailnetSwitch {
  private readonly db: DatabaseSync;

  constructor(database: Database, private readonly settings: Settings, private readonly hosts: PilotHosts) {
    this.db = database.connection;
  }

  // Còn tự chuyển được, có thể phải chờ chủ máy rời máy. PC không đo được chuột phím thì không bao giờ chắc là không có
  // ai ngồi. Chưa có bot thì không chuyển: chuyển xong phải báo được cho chủ máy.
  pending(agent: string, live: LiveHost | undefined): boolean {
    const { hostKey, loginServer } = this.settings.headscale;
    return this.settings.tailnetSwitch && !!this.settings.discord.botToken && !!hostKey && !!loginServer && !!live?.secure && !!live.health?.can_switch_tailnet &&
      !!this.db.prepare(`SELECT 1 FROM pilot_pcs WHERE agent=? AND owner IS NOT NULL AND enabled=1
        AND agent NOT IN (SELECT agent FROM tailnet_switches)`).get(agent) && this.hosts.measuredIdle(agent)?.idle !== -1;
  }

  // Nhận lượt chuyển duy nhất của PC này. true thì phải gửi lệnh ngay. Khác inUse: chưa có số đo (agent vừa khởi động)
  // nghĩa là chưa biết có ai ngồi máy, nên chưa chuyển.
  claim(agent: string, live: LiveHost | undefined): boolean {
    if (!this.pending(agent, live) || (this.hosts.measuredIdle(agent)?.idle ?? 0) < inUseSeconds) return false;
    return this.db.prepare(`INSERT INTO tailnet_switches(agent,asked) SELECT ?1,unixepoch()
      WHERE NOT EXISTS(SELECT 1 FROM pilot_leases WHERE agent=?1) ON CONFLICT DO NOTHING`).run(agent).changes === 1;
  }

  // Lệnh chưa ra khỏi server, hoặc agent thấy có người vừa ngồi vào máy: chưa tính là một lần.
  unclaim(agent: string) {
    this.db.prepare('DELETE FROM tailnet_switches WHERE agent=? AND joined=0').run(agent);
  }

  askedAt(agent: string): number {
    return Number(this.db.prepare('SELECT asked FROM tailnet_switches WHERE agent=?').get(agent)?.asked ?? 0);
  }

  joined(agent: string) {
    this.db.prepare('UPDATE tailnet_switches SET joined=unixepoch() WHERE agent=? AND joined=0').run(agent);
  }

  // PC lên mạng PC Cloud ngay sau khi được bảo chuyển mà không có tin trả lời của agent.
  joinedWithoutReply(agent: string) {
    this.db.prepare('UPDATE tailnet_switches SET joined=unixepoch() WHERE agent=? AND joined=0 AND told=0 AND asked>unixepoch()-?').run(agent, replySeconds);
  }

  // Agent không chuyển: không có gì để báo chủ máy, kể cả khi sau đó họ tự vào mạng PC Cloud.
  notMoved(agent: string) {
    this.db.prepare('UPDATE tailnet_switches SET told=1 WHERE agent=? AND joined=0').run(agent);
  }

  // PC vừa được chuyển mà chưa báo chủ máy.
  untold(): { agent: string; owner: string; name: string }[] {
    return this.db.prepare(`SELECT p.agent, p.owner, coalesce(nullif(p.name,''),a.hostname,p.agent) AS name
      FROM tailnet_switches s JOIN pilot_pcs p USING(agent) JOIN agents a ON a.agent_id=p.agent
      WHERE s.joined>0 AND s.told=0 AND p.owner IS NOT NULL`).all() as { agent: string; owner: string; name: string }[];
  }

  told(agent: string) {
    this.db.prepare('UPDATE tailnet_switches SET told=1 WHERE agent=?').run(agent);
  }
}
