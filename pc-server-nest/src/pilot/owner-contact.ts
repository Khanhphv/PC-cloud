import { Injectable } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { Database } from '../database';
import { Delivery, DiscordBot } from './discord-bot';
import { DiscordGuild } from './discord-guild';

// Có nhắn riêng được cho chủ máy không, để trang chủ máy nhắc họ sửa. outside: chưa vào server Discord của PC Cloud.
// blocked: ở trong server mà lần nhắn gần nhất vẫn bị từ chối, thường do tắt tin nhắn từ thành viên server.
// Không đặt DISCORD_GUILD_ID thì luôn ok: không có link mời để đưa họ.
export type ContactState = 'ok' | 'outside' | 'blocked';

@Injectable()
export class OwnerContact {
  private readonly db: DatabaseSync;

  constructor(database: Database, private readonly bot: DiscordBot, private readonly guild: DiscordGuild) {
    this.db = database.connection;
  }

  async message(owner: string, content: string): Promise<Delivery> {
    const result = await this.bot.message(owner, content);
    if (result === 'sent') this.db.prepare('DELETE FROM owner_unreachable WHERE discord=?').run(owner);
    if (result === 'refused' && this.guild.required && await this.guild.membership(owner) === 'member') this.db.prepare('INSERT INTO owner_unreachable VALUES(?) ON CONFLICT DO NOTHING').run(owner);
    return result;
  }

  async state(owner: string): Promise<ContactState> {
    if (!this.guild.required) return 'ok';
    if (await this.guild.membership(owner) === 'outside') {
      // Rời server rồi vào lại thì coi như nhắn được, không bắt sửa thêm cài đặt.
      this.db.prepare('DELETE FROM owner_unreachable WHERE discord=?').run(owner);
      return 'outside';
    }
    return this.db.prepare('SELECT 1 FROM owner_unreachable WHERE discord=?').get(owner) ? 'blocked' : 'ok';
  }
}
