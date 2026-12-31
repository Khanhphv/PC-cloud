import { Body, Controller, Get, Post, Query, RawBodyRequest, Req, Res } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { DiscordGuild } from '../pilot/discord-guild';
import { DiscordOAuth } from '../pilot/discord-oauth';
import { PilotAccounts, sha256, webSessionSeconds } from '../pilot/pilot-accounts';
import { PilotHosts } from '../pilot/pilot-hosts';
import { failure, send } from '../pilot/pilot-client.controller';
import { PilotError } from '../pilot/transaction';
import { PeerRateLimit } from '../peer-limit';
import { parseLang, rememberLang, requestLang } from '../request-lang';
import { isSecure, readCookie } from '../request-security';
import { Settings } from '../settings';
import { connectCSP, connectPage, joinServerPage } from './connect-page';
import { sameOrigin, sessionCookie, setCookie, stateCookie } from './web-auth';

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
    private readonly guild: DiscordGuild,
  ) {}

  @Get('pilot/login')
  loginPage(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    this.begin(request, response);
  }

  @Post('pilot/login')
  loginFromTray(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse, @Body() body: Record<string, unknown> | undefined) {
    if ((request.rawBody?.length ?? 0) > 2048) return failure(response, new PilotError(400, 'invalid host proof', 'activation_invalid'));
    const proof = typeof body?.proof === 'string' && /^[0-9a-fA-F]{64}$/.test(body.proof) ? Buffer.from(body.proof, 'hex') : undefined;
    if (!proof) return failure(response, new PilotError(400, 'invalid host proof', 'activation_invalid'));
    this.begin(request, response, sha256(proof));
  }

  @Get('pilot/callback')
  async callback(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Query() query: Record<string, unknown>) {
    const redirect = this.redirect();
    if (!isSecure(request, this.settings.proxySecret)) return send(response, 403, 'HTTPS required');
    if (!redirect) return failure(response, new PilotError(503, 'Discord web login unavailable', 'web_login_off'));
    const state = readCookie(request, stateCookie);
    if (!state || state !== query.state) return failure(response, new PilotError(403, 'invalid login state', 'web_login_expired'));
    setCookie(response, stateCookie, '', 0);
    let flow;
    try {
      flow = this.accounts.takeWebLogin(state);
    } catch {
      return failure(response, new PilotError(503, 'database unavailable', 'unavailable'));
    }
    if (!flow) return failure(response, new PilotError(403, 'login expired', 'web_login_expired'));

    let result = 'error';
    try {
      const code = query.code;
      if (typeof code !== 'string' || !code) {
        result = 'cancelled';
        return failure(response, new PilotError(401, 'Đăng nhập đã hủy. Bạn có thể thử lại từ tray.', 'web_login_cancelled'));
      }
      let discord: string;
      let access: string;
      try {
        ({ id: discord, access } = await this.discord.identity(code, flow.verifier, redirect));
      } catch {
        return failure(response, new PilotError(401, 'Discord login failed', 'web_login_failed'));
      }
      if (flow.claim && this.guild.required) {
        const { own } = this.accounts.checkActivation(discord, flow.claim);
        // Chỉ chặn khi Discord xác nhận họ ở ngoài: Discord lỗi không được làm hỏng việc kích hoạt. Chủ máy đăng nhập lại
        // PC đã là của mình thì không chặn, trang PC của tôi sẽ nhắc.
        if (await this.guild.add(discord, access) === 'outside' && !own) {
          return this.page(response, 403, joinServerPage(requestLang(request) ?? 'en', this.guild.invite));
        }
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
        failure(response, error);
      } else {
        failure(response, new PilotError(503, 'database unavailable', 'unavailable'));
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
  connect(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Query('lang') query: unknown) {
    if (!isSecure(request, this.settings.proxySecret)) return send(response, 403, 'HTTPS required');
    const chosen = parseLang(query);
    if (chosen) rememberLang(response, chosen);
    this.page(response, 200, connectPage(chosen ?? requestLang(request) ?? 'en', this.guild.required));
  }

  @Post('pilot/logout')
  logout(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    if (!isSecure(request, this.settings.proxySecret) || !sameOrigin(request)) return send(response, 403, 'forbidden');
    const token = readCookie(request, sessionCookie);
    try {
      if (token) this.accounts.endWebSession(token);
    } catch {
      return failure(response, new PilotError(503, 'database unavailable', 'unavailable'));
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
    if (!redirect) return failure(response, new PilotError(503, 'Discord web login unavailable', 'web_login_off'));
    let flow;
    try {
      this.limit.require(request, response, this.settings.proxySecret);
      flow = this.accounts.startWebLogin(claim);
    } catch (error) {
      if (error instanceof PilotError) return failure(response, new PilotError(error.status, 'Đăng nhập quá nhiều lần. Đợi 1 phút rồi thử lại.', 'web_login_limited'));
      return failure(response, new PilotError(503, 'database unavailable', 'unavailable'));
    }
    setCookie(response, stateCookie, flow.state, 180);
    const challenge = createHash('sha256').update(flow.verifier).digest('base64url');
    this.redirectTo(response, this.discord.authorizeUrl(flow.state, challenge, redirect, !!claim && this.guild.required));
  }

  private page(response: ServerResponse, status: number, html: string) {
    response.statusCode = status;
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', connectCSP);
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.end(html);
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
