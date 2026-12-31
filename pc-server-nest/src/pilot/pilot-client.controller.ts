import { Body, Controller, Get, Param, Post, Query, RawBodyRequest, Req, Res } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AgentSocket } from '../agent-socket';
import { Rentals } from '../billing/rentals';
import { deviceIdPattern, deviceTokenHash } from '../hosts/client-device.use-case';
import { HeadscaleHttp } from '../hosts/headscale-http';
import { validPin } from '../hosts/pair-host.use-case';
import { PeerRateLimit } from '../peer-limit';
import { errorMessage } from '../request-lang';
import { isSecure } from '../request-security';
import { Settings } from '../settings';
import { VersionPolicy } from '../updates/version-policy';
import { webRoot } from '../web/spa.controller';
import { termsVersion } from '../web/terms';
import { AttemptEvents } from './attempt-events';
import { clientRedirect, DiscordOAuth, verifierPattern } from './discord-oauth';
import { PilotAccounts } from './pilot-accounts';
import { PilotHosts } from './pilot-hosts';
import { PilotSessions, SessionAction } from './pilot-sessions';
import { refreshHints } from './refresh-hints';
import { PilotError } from './transaction';

// API pilot của app client PC Cloud, giữ nguyên đường dẫn và mã HTTP của server Go
// (discord_login.go, pilot_sessions.go, pilot_lease.go, client_headscale.go). Lỗi trả
// text/plain như http.Error vì client chỉ đọc mã trạng thái.
@Controller('api/v1/pilot')
export class PilotClientController {
  // Mỗi lần đăng nhập là một lần server gọi ra Discord.
  private readonly loginLimit = new PeerRateLimit(60);

  constructor(
    private readonly settings: Settings,
    private readonly discord: DiscordOAuth,
    private readonly accounts: PilotAccounts,
    private readonly sessions: PilotSessions,
    private readonly sockets: AgentSocket,
    private readonly headscale: HeadscaleHttp,
    private readonly policy: VersionPolicy,
    private readonly events: AttemptEvents,
    private readonly hosts: PilotHosts,
    private readonly rentals: Rentals,
  ) {}

  @Get('discord')
  config(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    reply(response, () => {
      this.requireTLS(request);
      if (!this.discord.configured) throw new PilotError(503, 'Discord login unavailable');
      return { client_id: this.discord.clientId, redirect_uri: clientRedirect };
    });
  }

  @Post('discord')
  async exchange(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse, @Body() body: Record<string, unknown> | undefined) {
    await replyAsync(response, async () => {
      this.requireTLS(request);
      if (!this.discord.configured) throw new PilotError(503, 'Discord login unavailable');
      this.loginLimit.require(request, response, this.settings.proxySecret);
      const { code, verifier } = body ?? {};
      if ((request.rawBody?.length ?? 0) > 4096 || typeof code !== 'string' || !code ||
          typeof verifier !== 'string' || !verifierPattern.test(verifier)) throw new PilotError(400, 'invalid request');
      let id: string;
      try {
        ({ id } = await this.discord.identity(code, verifier, clientRedirect));
      } catch {
        throw new PilotError(401, 'Discord login failed');
      }
      return { token: this.accounts.clientLogin(id) };
    });
  }

  @Get('session')
  session(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Query() query: Record<string, unknown>) {
    reply(response, () => {
      const catalog = query.catalog === '1';
      const session = this.sessions.execute({
        ...this.login(request), method: 'GET', action: '', agent: text(query.agent), attempt: text(query.attempt), catalog,
      });
      return catalog ? { ...session, refresh: refreshHints, terms_version: termsVersion(webRoot()) } : session;
    });
  }

  // Số dư ví của người thuê đang đăng nhập app.
  @Get('wallet')
  wallet(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    reply(response, () => {
      const renter = this.renter(request);
      if (!this.rentals.enabled) throw new PilotError(404, 'payments disabled');
      return this.rentals.wallet(this.discordId(renter));
    });
  }

  // Nhịp 30 giây của app khi đang thuê trả tiền: state=streaming (đang chơi) hoặc holding (Giữ máy).
  @Post('session/alive')
  alive(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Query() query: Record<string, unknown>) {
    reply(response, () => {
      const { renter, device } = this.login(request);
      const attempt = text(query.attempt) ?? '';
      this.sessions.requireDevice(renter, device, attempt);
      return this.rentals.alive(this.discordId(renter), attempt, text(query.state));
    });
  }

  @Post('session/:action')
  act(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('action') action: string, @Query() query: Record<string, unknown>) {
    reply(response, () => {
      const login = this.login(request);
      if (!['reserve', 'cancel', 'frame', 'resume', 'takeover', 'end'].includes(action)) throw new PilotError(404, 'not found');
      return this.sessions.execute({
        ...login, method: 'POST', action: action as SessionAction, agent: text(query.agent), attempt: text(query.attempt),
        minutes: whole(query.minutes), price: whole(query.price),
      });
    });
  }

  // Đăng xuất app: xoá token đăng nhập (app cũng xoá bản lưu DPAPI).
  @Post('logout')
  logout(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    reply(response, () => {
      this.requireTLS(request);
      const hash = deviceTokenHash(request.headers.authorization);
      if (hash) this.accounts.endClientLogin(hash);
      return null;
    });
  }

  @Post('pair')
  async pair(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse, @Body() body: Record<string, unknown> | undefined) {
    await replyAsync(response, async () => {
      this.requireTLS(request);
      const hash = deviceTokenHash(request.headers.authorization);
      if (!hash) throw new PilotError(401, 'unauthorized');
      const { pin, attempt, attempt_id: pairId } = body ?? {};
      if ((request.rawBody?.length ?? 0) > 2048 || !validPin(pin) || typeof pairId !== 'string' || !deviceIdPattern.test(pairId) ||
          typeof attempt !== 'string') throw new PilotError(400, 'invalid PIN');
      const agent = this.sessions.pairTarget(hash, attempt);
      if (!agent) throw new PilotError(403, 'pair denied');
      if (!this.sockets.live(agent)?.secure) throw new PilotError(409, 'offline');
      // Ghi trước khi gửi: từ đây có thể đã có người vào máy, kể cả khi không nhận được kết quả (PilotLeases.untouched).
      this.events.record(attempt, agent, 'client', 'pair_request', 'gửi yêu cầu ghép nối');
      const result = await this.sockets.pair(agent, { pin, name: 'pc-cloud-' + attempt, attempt_id: pairId });
      this.events.record(attempt, agent, 'client', 'pair', result.status === 200 ? 'ghép nối thành công' : 'ghép nối lỗi ' + result.status);
      if (result.status !== 200) throw new PilotError(result.status, 'pair failed');
      // Trong lúc chờ host, phiên có thể đã chuyển sang thiết bị khác hoặc đã dừng.
      if (!this.sessions.pairTarget(hash, attempt)) throw new PilotError(403, 'pair denied');
      return null;
    });
  }

  @Post('hosts/:id/headscale-key')
  async key(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('id') agent: string, @Query('attempt') attempt: unknown) {
    const version = request.headers['x-pc-cloud-version'];
    const gate = isSecure(request, this.settings.proxySecret) ? this.policy.check(typeof version === 'string' ? version : undefined) : undefined;
    if (gate) {
      // Giống Go: chặn phiên bản trả JSON {error, minimum}, không phải text/plain.
      response.statusCode = gate.status;
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify(gate.body));
      return;
    }
    await replyAsync(response, async () => {
      this.requireTLS(request);
      const hash = deviceTokenHash(request.headers.authorization);
      if (!hash) throw new PilotError(401, 'unauthorized');
      if (!this.sessions.headscaleAllowed(hash, agent, text(attempt) ?? '')) throw new PilotError(403, 'access denied');
      if (!this.headscale.available) throw new PilotError(503, 'Headscale enrollment unavailable');
      if (this.hosts.record(agent)?.connect_mode !== 'tailscale') throw new PilotError(409, 'host does not use Tailscale');
      try {
        return await this.headscale.issue();
      } catch {
        throw new PilotError(502, 'Headscale key request failed');
      }
    });
  }

  // Người thuê và thiết bị (lần đăng nhập) đang gọi.
  private login(request: IncomingMessage): { renter: string; device: Buffer } {
    this.requireTLS(request);
    const device = deviceTokenHash(request.headers.authorization);
    const renter = device && this.accounts.renterForDevice(device);
    if (!device || !renter) throw new PilotError(401, 'unauthorized');
    return { renter, device };
  }

  private renter(request: IncomingMessage): string {
    return this.login(request).renter;
  }

  private discordId(renter: string): string {
    const discord = this.accounts.discordForRenter(renter);
    if (!discord) throw new PilotError(401, 'unauthorized');
    return discord;
  }

  private requireTLS(request: IncomingMessage) {
    if (!isSecure(request, this.settings.proxySecret)) throw new PilotError(403, 'HTTPS required');
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

// Không gửi → undefined; gửi sai dạng → NaN, để bị từ chối chứ không thành lượt thử miễn phí.
function whole(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : NaN;
}

export function send(response: ServerResponse, status: number, body: unknown) {
  if (response.headersSent) return;
  response.statusCode = status;
  response.setHeader('Cache-Control', 'no-store');
  if (body === null || body === undefined) {
    response.end();
  } else if (status >= 400) {
    response.setHeader('Content-Type', 'text/plain; charset=utf-8');
    response.end(String(body) + '\n');
  } else {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(body));
  }
}

// Lỗi lạ (thường là SQLite) không lộ chi tiết ra ngoài. X-PC-Error: mã lỗi để app và web phân biệt, không phải so chữ.
export function failure(response: ServerResponse, error: unknown) {
  const known = error instanceof PilotError ? error : new PilotError(503, 'database unavailable', 'unavailable');
  if (known.code && !response.headersSent) response.setHeader('X-PC-Error', known.code);
  send(response, known.status, errorMessage(response.req, known));
}

export function reply(response: ServerResponse, fn: () => unknown) {
  try {
    send(response, 200, fn());
  } catch (error) {
    failure(response, error);
  }
}

export async function replyAsync(response: ServerResponse, fn: () => Promise<unknown>) {
  try {
    send(response, 200, await fn());
  } catch (error) {
    failure(response, error);
  }
}
