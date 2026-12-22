import { Body, Controller, Post, RawBodyRequest, Req, Res } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { PilotAccounts, sha256, webSessionSeconds } from '../pilot/pilot-accounts';
import { replyAsync } from '../pilot/pilot-client.controller';
import { PilotError } from '../pilot/transaction';
import { peerKey } from '../peer-limit';
import { isSecure, peerAddress } from '../request-security';
import { Settings } from '../settings';
import { AdminAccounts } from './admin-accounts';
import { readCookie, sameOrigin, sessionCookie, setCookie, WebAuth } from './web-auth';

type Body = Record<string, unknown> | undefined;

function field(body: Body, name: string): string {
  return typeof body?.[name] === 'string' ? body[name] : '';
}

// Đăng nhập quản trị bằng username/password và đổi mật khẩu (src/web/admin-accounts.ts).
// Cùng cookie phiên __Host-pc-web với đăng nhập Discord; đăng xuất dùng chung /pilot/logout.
@Controller('api/web')
export class AdminLoginController {
  constructor(
    private readonly settings: Settings,
    private readonly admins: AdminAccounts,
    private readonly accounts: PilotAccounts,
    private readonly auth: WebAuth,
  ) {}

  @Post('login')
  login(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse, @Body() body: Body) {
    return replyAsync(response, async () => {
      if (!isSecure(request, this.settings.proxySecret)) throw new PilotError(403, 'HTTPS required');
      if (!sameOrigin(request)) throw new PilotError(403, 'cross-origin request');
      if ((request.rawBody?.length ?? 0) > 1024) throw new PilotError(413, 'request too large');
      const identity = await this.admins.login(peerKey(peerAddress(request, this.settings.proxySecret)), field(body, 'username').trim(), field(body, 'password'));
      // Đăng nhập lại thay phiên cũ của trình duyệt này (nếu có).
      const old = readCookie(request, sessionCookie);
      if (old) this.accounts.endWebSession(old);
      setCookie(response, sessionCookie, this.accounts.createWebSession(identity), webSessionSeconds);
      const user = this.admins.find(identity);
      return { must_change: user?.mustChange ?? false };
    });
  }

  @Post('password')
  password(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse, @Body() body: Body) {
    return replyAsync(response, async () => {
      const user = this.auth.require(request, undefined, true);
      if (user.kind !== 'local' || !user.username) throw new PilotError(403, 'Chỉ tài khoản quản trị username/password đổi mật khẩu ở đây');
      if ((request.rawBody?.length ?? 0) > 1024) throw new PilotError(413, 'request too large');
      const token = readCookie(request, sessionCookie) ?? '';
      await this.admins.changePassword(user.username, field(body, 'current'), field(body, 'next'), sha256(token));
      return { ok: true };
    });
  }
}
