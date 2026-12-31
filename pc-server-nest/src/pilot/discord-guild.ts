import { Injectable, Logger } from '@nestjs/common';
import { Settings } from '../settings';
import { callDiscord } from './discord-bot';

// outside: Discord xác nhận người này không ở trong server. unknown: không hỏi được (Discord lỗi, bot cấu hình sai).
export type Membership = 'member' | 'outside' | 'unknown';

const memberFreshMs = 5 * 60_000;
const otherFreshMs = 30_000; // vừa bấm link mời thì trang chủ máy phải thấy sớm
const unknownMember = 10007; // mã lỗi của Discord

// Server Discord của PC Cloud (DISCORD_GUILD_ID). Bot chỉ nhắn riêng được cho người ở chung server, nên chủ máy phải ở
// trong đó thì mới kích hoạt được PC. Bỏ trống = không bắt buộc.
@Injectable()
export class DiscordGuild {
  private readonly logger = new Logger(DiscordGuild.name);
  private readonly known = new Map<string, { value: Membership; until: number }>();

  constructor(private readonly settings: Settings) {}

  get required(): boolean {
    return !!this.settings.discord.guild;
  }

  get invite(): string {
    return this.settings.discord.invite ?? '';
  }

  // Thêm người vừa đăng nhập (scope guilds.join) vào server. Bot cần quyền Create Invite.
  async add(user: string, access: string): Promise<Membership> {
    const reply = await callDiscord(this.settings, 'PUT', this.path(user), { access_token: access });
    if (reply.status === 201 || reply.status === 204) return this.remember(user, 'member');
    this.logger.warn('Không thêm được chủ máy vào server Discord: ' + reply.detail);
    // Có thể họ đã tự vào bằng link mời. Chưa vào mà Discord đang lỗi thì không phải tại họ: coi như chưa biết. Còn lại
    // (bị cấm, đủ số server, không cấp quyền, bot thiếu Create Invite) thì link mời là cách để vào.
    const current = await this.ask(user);
    const outage = reply.status === 0 || reply.status === 429 || reply.status >= 500;
    return current === 'outside' && outage ? 'unknown' : current;
  }

  async membership(user: string): Promise<Membership> {
    const known = this.known.get(user);
    return known && known.until > Date.now() ? known.value : this.ask(user);
  }

  private async ask(user: string): Promise<Membership> {
    const reply = await callDiscord(this.settings, 'GET', this.path(user));
    if (reply.status === 200) return this.remember(user, 'member');
    if (reply.status === 404 && reply.body?.code === unknownMember) return this.remember(user, 'outside');
    this.logger.warn('Không kiểm tra được chủ máy trong server Discord, xem DISCORD_GUILD_ID và bot: ' + reply.detail);
    return this.remember(user, 'unknown');
  }

  private remember(user: string, value: Membership): Membership {
    if (this.known.size >= 10_000) this.known.clear();
    this.known.set(user, { value, until: Date.now() + (value === 'member' ? memberFreshMs : otherFreshMs) });
    return value;
  }

  private path(user: string): string {
    return `/guilds/${this.settings.discord.guild}/members/${user}`;
  }
}
