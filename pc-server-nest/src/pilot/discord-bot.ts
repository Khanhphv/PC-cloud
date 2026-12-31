import { Injectable, Logger } from '@nestjs/common';
import { Settings } from '../settings';

// sent: đã gửi. refused: Discord từ chối hẳn (người nhận chặn tin, không chung server với bot), gửi lại cũng vậy.
// failed: lỗi tạm thời hoặc sai token, thử lại sau.
export type Delivery = 'sent' | 'refused' | 'failed';

export interface DiscordReply {
  // 0: không gọi được Discord.
  status: number;
  body?: Record<string, unknown>;
  // Một dòng để ghi log. Nội dung lỗi của Discord không chứa token.
  detail: string;
}

// Gọi API Discord bằng token của bot.
export async function callDiscord(settings: Settings, method: string, path: string, body?: object): Promise<DiscordReply> {
  try {
    const response = await fetch((settings.discord.apiBase ?? 'https://discord.com/api/v10') + path, {
      method, redirect: 'manual', signal: AbortSignal.timeout(8000), body: body && JSON.stringify(body),
      headers: {
        Authorization: 'Bot ' + settings.discord.botToken, ...(body ? { 'Content-Type': 'application/json' } : {}),
        'User-Agent': 'DiscordBot (https://pc-gaming.cloud, 1.0)', // Discord bắt buộc dạng này
      },
    });
    const text = await response.text();
    return { status: response.status, body: parsed(text), detail: `${response.status} ${text.slice(0, 200)}` };
  } catch {
    return { status: 0, detail: 'không gọi được Discord' };
  }
}

function parsed(text: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(text) ?? undefined;
  } catch {
    return undefined;
  }
}

// Bot nhắn riêng cho chủ máy hoặc vào kênh quản trị. Khác đăng nhập Discord (discord-oauth.ts): cần token của bot.
@Injectable()
export class DiscordBot {
  private readonly logger = new Logger(DiscordBot.name);

  constructor(private readonly settings: Settings) {}

  get configured(): boolean {
    return !!this.settings.discord.botToken;
  }

  async message(user: string, content: string): Promise<Delivery> {
    const channel = await this.post('/users/@me/channels', { recipient_id: user });
    if (channel.result !== 'sent') return channel.result;
    return typeof channel.body?.id === 'string' && /^[0-9]{1,20}$/.test(channel.body.id) ? this.toChannel(channel.body.id, content) : 'failed';
  }

  async toChannel(channel: string, content: string): Promise<Delivery> {
    // Tên PC do chủ máy đặt nằm trong nội dung: không để nó nhắc tên (@everyone) ai.
    return (await this.post(`/channels/${channel}/messages`, { content, allowed_mentions: { parse: [] } })).result;
  }

  private async post(path: string, body: object): Promise<{ result: Delivery; body?: Record<string, unknown> }> {
    const reply = await callDiscord(this.settings, 'POST', path, body);
    if (reply.status >= 200 && reply.status < 300) return { result: 'sent', body: reply.body };
    this.logger.warn('Không gửi được tin nhắn: ' + reply.detail);
    return { result: [400, 403, 404].includes(reply.status) ? 'refused' : 'failed' };
  }
}
