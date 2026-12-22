import { Body, Controller, Get, Post, Query, RawBodyRequest, Req, Res } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { DiscordOAuth } from '../pilot/discord-oauth';
import { PilotAccounts, sha256, webSessionSeconds } from '../pilot/pilot-accounts';
import { PilotHosts } from '../pilot/pilot-hosts';
import { send } from '../pilot/pilot-client.controller';
import { PilotError } from '../pilot/transaction';
import { PeerRateLimit } from '../peer-limit';
import { isSecure } from '../request-security';
import { Settings } from '../settings';
import { connectCSP, connectPage } from './connect-page';
import { readCookie, sameOrigin, sessionCookie, setCookie, stateCookie } from './web-auth';

// Đăng nhập web bằng Discord (port từ pc-server/pilot_web.go), giữ nguyên đường dẫn
// /pilot/login, /pilot/callback, /pilot/connect mà tray và cấu hình Discord đang dùng.
@Controller()
export class WebLoginController {
  // Mỗi lần gọi ghi một dòng vào DB nên phải giới hạn; 60/phút dư cho nhiều người sau một NAT.
  private readonly limit = new PeerRateLimit(60);

  constructor(
    private readonly settings: Settings,
    private readonly discord: DiscordOAuth,
    private readonly accounts: PilotAccounts,
    private readonly hosts: PilotHosts,
  ) {}

  @Get('pilot/login')
  loginPage(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    this.begin(request, response);
  }

  @Post('pilot/login')
  loginFromTray(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse, @Body() body: Record<string, unknown> | undefined) {
    if ((request.rawBody?.length ?? 0) > 2048) return send(response, 400, 'invalid host proof');
    const proof = typeof body?.proof === 'string' && /^[0-9a-fA-F]{64}$/.test(body.proof) ? Buffer.from(body.proof, 'hex') : undefined;
    if (!proof) return send(response, 400, 'invalid host proof');
    this.begin(request, response, sha256(proof));
  }

  @Get('pilot/callback')
  async callback(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Query() query: Record<string, unknown>) {
    const redirect = this.redirect();
    if (!isSecure(request, this.settings.proxySecret)) return send(response, 403, 'HTTPS required');
    if (!redirect) return send(response, 503, 'Discord web login unavailable');
    const state = readCookie(request, stateCookie);
    if (!state || state !== query.state) return send(response, 403, 'invalid login state');
    setCookie(response, stateCookie, '', 0);
    let flow;
    try {
      flow = this.accounts.takeWebLogin(state);
    } catch {
      return send(response, 503, 'database unavailable');
    }
    if (!flow) return send(response, 403, 'login expired');

    let result = 'error';
    try {
      const code = query.code;
      if (typeof code !== 'string' || !code) {
        result = 'cancelled';
        return send(response, 401, 'Đăng nhập đã hủy. Bạn có thể thử lại từ tray.');
      }
      let discord: string;
      try {
        discord = await this.discord.identity(code, flow.verifier, redirect);
      } catch {
        return send(response, 401, 'Discord login failed');
      }
      const { token, agent } = this.accounts.completeWebLogin(discord, flow.claim);
      result = 'linked';
      setCookie(response, sessionCookie, token, webSessionSeconds);
      response.statusCode = 303;
      response.setHeader('Location', agent ? '/app/host?new=' + encodeURIComponent(agent) : '/app/');
      response.end();
    } catch (error) {
      if (error instanceof PilotError) {
        if (error.status === 403) result = 'denied';
        send(response, error.status, error.message);
      } else {
        send(response, 503, 'database unavailable');
      }
    } finally {
      // Tray hiện kết quả đăng nhập (đã liên kết / bị từ chối / hủy) qua pilot.status.
      if (flow.claim) {
        try {
          this.hosts.saveTrayLogin(flow.claim, result);
        } catch {
          // Không chặn phản hồi cho trình duyệt khi không lưu được kết quả cho tray.
        }
      }
    }
  }

  @Get('pilot/connect')
  connect(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    if (!isSecure(request, this.settings.proxySecret)) return send(response, 403, 'HTTPS required');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', connectCSP);
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(connectPage);
  }

  @Post('pilot/logout')
  logout(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    if (!isSecure(request, this.settings.proxySecret) || !sameOrigin(request)) return send(response, 403, 'forbidden');
    const token = readCookie(request, sessionCookie);
    try {
      if (token) this.accounts.endWebSession(token);
    } catch {
      return send(response, 503, 'database unavailable');
    }
    setCookie(response, sessionCookie, '', 0);
    send(response, 204, null);
  }

  // Đường dẫn cũ của server Go: tray mở /owner, quản trị quen /admin/pilot.
  @Get('owner')
  // Tray kèm pc/action để mở đúng PC; chỉ chuyển tiếp giá trị hợp lệ, bỏ mọi tham số khác.
  owner(@Res() response: ServerResponse, @Query('pc') pc: unknown, @Query('action') action: unknown) {
    const query = typeof pc === 'string' && pc && pc.length <= 128 && !/[\u0000-\u001f]/.test(pc)
      ? '?pc=' + encodeURIComponent(pc) + (action === 'clean' ? '&action=clean' : '') : '';
    this.redirectTo(response, '/app/host' + query);
  }

  @Get('admin/pilot')
  adminPilot(@Res() response: ServerResponse) {
    this.redirectTo(response, '/app/admin');
  }

  private begin(request: IncomingMessage, response: ServerResponse, claim?: Buffer) {
    const redirect = this.redirect();
    if (!isSecure(request, this.settings.proxySecret) || !sameOrigin(request)) return send(response, 403, 'forbidden');
    if (!redirect) return send(response, 503, 'Discord web login unavailable');
    let flow;
    try {
      this.limit.require(request, response, this.settings.proxySecret);
      flow = this.accounts.startWebLogin(claim);
    } catch (error) {
      if (error instanceof PilotError) return send(response, error.status, 'Đăng nhập quá nhiều lần. Đợi 1 phút rồi thử lại.');
      return send(response, 503, 'database unavailable');
    }
    setCookie(response, stateCookie, flow.state, 180);
    const challenge = createHash('sha256').update(flow.verifier).digest('base64url');
    this.redirectTo(response, this.discord.authorizeUrl(flow.state, challenge, redirect));
  }

  private redirect(): string | undefined {
    return this.discord.configured ? this.settings.discord.webRedirect : undefined;
  }

  private redirectTo(response: ServerResponse, location: string) {
    response.statusCode = 303;
    response.setHeader('Location', location);
    response.setHeader('Cache-Control', 'no-store');
    response.end();
  }
}
