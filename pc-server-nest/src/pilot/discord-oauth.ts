import { Injectable } from '@nestjs/common';
import { Settings } from '../settings';

// Redirect cố định của app client: trình duyệt quay về listener cục bộ của PC Cloud.
export const clientRedirect = 'http://127.0.0.1:47831/discord/callback';
export const verifierPattern = /^[A-Za-z0-9_-]{43,128}$/;

// Đổi mã OAuth (PKCE) lấy Discord user ID. Chỉ cần scope identify, thêm guilds.join khi chủ máy kích hoạt PC
// (discord-guild.ts).
@Injectable()
export class DiscordOAuth {
  constructor(private readonly settings: Settings) {}

  get configured(): boolean {
    return !!this.settings.discord.clientId && !!this.settings.discord.secret;
  }

  get clientId(): string {
    return this.settings.discord.clientId ?? '';
  }

  authorizeUrl(state: string, challenge: string, redirect: string, joinGuild = false): string {
    const query = new URLSearchParams({
      response_type: 'code', state, scope: joinGuild ? 'identify guilds.join' : 'identify', client_id: this.clientId, redirect_uri: redirect,
      code_challenge_method: 'S256', code_challenge: challenge,
    });
    return 'https://discord.com/oauth2/authorize?' + query.toString();
  }

  // access: token của người dùng, chỉ dùng ngay để thêm họ vào server; không lưu, không ghi log.
  async identity(code: string, verifier: string, redirect: string): Promise<{ id: string; access: string }> {
    const api = this.settings.discord.apiBase ?? 'https://discord.com/api/v10';
    const basic = Buffer.from(this.clientId + ':' + (this.settings.discord.secret ?? '')).toString('base64');
    const token = await fetch(api + '/oauth2/token', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
      headers: { Authorization: 'Basic ' + basic, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', redirect_uri: redirect, code, code_verifier: verifier }),
    });
    const access = token.status === 200 ? (await limitedJson(token))?.access_token : undefined;
    if (typeof access !== 'string' || !access) throw new Error('Discord denied exchange');
    const me = await fetch(api + '/users/@me', {
      redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { Authorization: 'Bearer ' + access },
    });
    const id = me.status === 200 ? (await limitedJson(me))?.id : undefined;
    if (typeof id !== 'string' || !/^[1-9][0-9]{0,19}$/.test(id)) throw new Error('Discord identity unavailable');
    return { id, access };
  }
}

async function limitedJson(response: Response): Promise<Record<string, unknown> | undefined> {
  const text = await response.text();
  if (text.length > 16384) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
