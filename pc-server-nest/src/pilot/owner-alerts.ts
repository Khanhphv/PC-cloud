import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { AgentSocket } from '../agent-socket';
import { Database } from '../database';
import { Settings } from '../settings';
import { DiscordBot } from './discord-bot';
import { OwnerContact } from './owner-contact';
import { PcView, PilotHosts } from './pilot-hosts';
import { TailnetSwitch } from './tailnet-switch';

const tickMs = 60_000;
// Lỗi phải kéo dài chừng này mới nhắn: phần lớn tự hết sau một, hai lượt agent kiểm tra (5 phút một lượt).
const lastingSeconds = 15 * 60;
const repeatSeconds = 24 * 60 * 60;
// PC mất kết nối ngắn hơn mức này coi như không gián đoạn.
const offlineSeconds = 5 * 60;
// Kênh quản trị cũng từ chối (sai ID, bot chưa được vào): thử lại thưa thôi, chờ người sửa cấu hình.
const refusedRetrySeconds = 60 * 60;
// Chỉ những lỗi chủ máy tự sửa được, theo advice_code của pcStatus (pilot-hosts.ts).
const alertCodes = new Set(['other_tailnet', 'clean_desktop', 'host_refused', 'check_firewall', 'check_sunshine']);

// Nhắn Discord cho chủ máy khi PC đang cho thuê cần họ xử lý. Mỗi đợt lỗi một tin, cùng một lỗi tối đa một tin mỗi ngày.
// Không nhắn riêng được thì báo vào kênh quản trị. Chưa đặt DISCORD_BOT_TOKEN thì không làm gì.
@Injectable()
export class OwnerAlerts implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly db: DatabaseSync;
  private readonly logger = new Logger(OwnerAlerts.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly retryAt = new Map<string, number>();

  constructor(
    database: Database, private readonly settings: Settings, private readonly bot: DiscordBot, private readonly hosts: PilotHosts,
    private readonly tailnet: TailnetSwitch, private readonly sockets: AgentSocket, private readonly contact: OwnerContact,
  ) {
    this.db = database.connection;
  }

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.tick(), tickMs);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async tick(now = Math.floor(Date.now() / 1000)) {
    if (!this.bot.configured || this.running) return; // Discord chậm thì lượt sau không được gửi trùng
    this.running = true;
    try {
      for (const pc of this.hosts.allPcs((id) => this.sockets.live(id))) {
        const code = this.track(pc, now);
        if (code && await this.deliver(pc, code, problemText(pc, this.webOrigin), now)) {
          this.db.prepare('UPDATE owner_alerts SET notified=? WHERE agent=? AND code=?').run(now, pc.agent, code);
        }
      }
      for (const pc of this.tailnet.untold()) {
        if (await this.deliver(pc, 'switched', switchedText(pc.name), now)) this.tailnet.told(pc.agent);
      }
    } catch {
      this.logger.warn('Không gửi được lời nhắc cho chủ máy, thử lại sau 1 phút');
    } finally {
      this.running = false;
    }
  }

  // Ghi lỗi đang có từ lúc nào. Trả về mã lỗi nếu tới lúc nhắn.
  private track(pc: PcView, now: number): string {
    // PC tắt: không biết lỗi còn hay hết. Chưa nhắn thì đếm lại từ đầu khi PC bật, nhắn rồi thì giữ để không nhắn lại mỗi sáng.
    // Riêng sai mạng Tailscale không tự hết khi tắt máy và phải chờ tới một ngày: không đếm lại, không thì PC tắt mỗi tối
    // không bao giờ tới lúc nhắn.
    if (pc.state === 'offline') {
      if (now - pc.last_seen > offlineSeconds) this.db.prepare("UPDATE owner_alerts SET since=0 WHERE agent=? AND notified<since AND code<>'other_tailnet'").run(pc.agent);
      return '';
    }
    const live = this.sockets.live(pc.agent);
    if (!live?.health) return ''; // vừa nối lại, chưa biết tình trạng
    const code = pc.owner && pc.enabled && pc.state === 'needs_action' && alertCodes.has(pc.advice_code) ? pc.advice_code : '';
    this.db.prepare('UPDATE owner_alerts SET since=0 WHERE agent=? AND code<>? AND since>0').run(pc.agent, code);
    if (!code) return '';
    this.db.prepare(`INSERT INTO owner_alerts(agent,code,since) VALUES(?1,?2,?3)
      ON CONFLICT(agent,code) DO UPDATE SET since=?3 WHERE since=0`).run(pc.agent, code, now);
    const row = this.db.prepare('SELECT since,notified FROM owner_alerts WHERE agent=? AND code=?').get(pc.agent, code)!;
    const [since, notified] = [Number(row.since), Number(row.notified)];
    // Còn chờ chủ máy rời máy để tự chuyển mạng thì chưa làm phiền, nhưng không chờ mãi. Vừa bảo agent chuyển thì đợi nó xong.
    const tailnet = code === 'other_tailnet';
    const lasting = tailnet && this.tailnet.pending(pc.agent, live) ? repeatSeconds : lastingSeconds;
    const from = tailnet ? Math.max(since, this.tailnet.askedAt(pc.agent)) : since;
    if (tailnet && live.foreignSince === undefined) return ''; // trạng thái lưu từ lần kết nối trước, chờ agent kiểm lại
    return now - from >= lasting && notified < since && now - notified >= repeatSeconds ? code : '';
  }

  // true: xong, không gửi lại nữa.
  private async deliver(pc: { agent: string; owner: string; name: string }, code: string, content: string, now: number): Promise<boolean> {
    const key = pc.agent + ' ' + code;
    if (now < (this.retryAt.get(key) ?? 0)) return false;
    this.retryAt.delete(key);
    const result = await this.contact.message(pc.owner, content);
    if (result !== 'refused') return result === 'sent';
    const channel = this.settings.discord.adminChannel;
    if (!channel) {
      this.logger.warn(`Không nhắn riêng được cho chủ của ${pc.name}, chưa đặt kênh quản trị`);
      return true;
    }
    const reported = await this.bot.toChannel(channel, `Không nhắn riêng được cho chủ máy <@${pc.owner}>. Nội dung:\n${content}`);
    if (reported === 'refused') {
      this.logger.error('Discord không cho gửi vào kênh quản trị: kiểm tra DISCORD_ADMIN_CHANNEL_ID và quyền của bot trong kênh đó');
      this.retryAt.set(key, now + refusedRetrySeconds);
    }
    return reported === 'sent';
  }

  private get webOrigin(): string {
    const redirect = this.settings.discord.webRedirect;
    return redirect ? new URL(redirect).origin : '';
  }
}

// Tên PC do chủ máy đặt: để trong ô mã cho Discord không hiểu thành liên kết hay định dạng.
function quoted(name: string): string {
  return '`' + name.replace(/[`\s]+/g, ' ').trim().slice(0, 100) + '`';
}

function problemText(pc: PcView, origin: string): string {
  return `PC ${quoted(pc.name)} đang ẩn với khách thuê và cần bạn xử lý.\n${pc.advice}` + (origin ? `\nXem PC: ${origin}/app/host` : '');
}

function switchedText(name: string): string {
  return `Tailscale trên PC ${quoted(name)} vừa được chuyển sang mạng PC Cloud để khách thuê vào được.\n` +
    'Tài khoản Tailscale cũ của bạn vẫn còn trên PC: bấm biểu tượng Tailscale ở khay hệ thống rồi chọn tài khoản đó để chuyển lại. ' +
    'PC Cloud không tự chuyển lần nữa, nhưng PC sẽ ẩn với khách khi ở mạng khác.';
}
