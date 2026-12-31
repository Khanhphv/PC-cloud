import { Body, Controller, Delete, Get, Param, Post, Put, Query, RawBodyRequest, Req, Res } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AgentSocket } from '../agent-socket';
import { AgentTokens } from '../hosts/agent-tokens';
import { AgentQueries } from '../operations/agent-queries';
import { AttemptEvents } from '../pilot/attempt-events';
import { OwnerContact } from '../pilot/owner-contact';
import { DiscordGuild } from '../pilot/discord-guild';
import { PilotAccounts } from '../pilot/pilot-accounts';
import { replyAsync } from '../pilot/pilot-client.controller';
import { PilotHosts } from '../pilot/pilot-hosts';
import { PilotLeases } from '../pilot/pilot-leases';
import { PilotSessions } from '../pilot/pilot-sessions';
import { PeerRateLimit } from '../peer-limit';
import { Settings } from '../settings';
import { PilotError } from '../pilot/transaction';
import { Telemetry } from '../telemetry';
import { bounded, type JsonBody, str } from './body';
import { WebAuth } from './web-auth';

// API JSON cho SPA (pc-server-nest/web). Mỗi route kiểm tra phiên + vai trò ở server.
@Controller('api/web')
export class WebApiController {
  private readonly messageLimit = new PeerRateLimit(5);

  constructor(
    private readonly auth: WebAuth,
    private readonly accounts: PilotAccounts,
    private readonly hosts: PilotHosts,
    private readonly sessions: PilotSessions,
    private readonly leases: PilotLeases,
    private readonly events: AttemptEvents,
    private readonly sockets: AgentSocket,
    private readonly queries: AgentQueries,
    private readonly telemetry: Telemetry,
    private readonly tokens: AgentTokens,
    private readonly settings: Settings,
    private readonly contact: OwnerContact,
    private readonly guild: DiscordGuild,
  ) {}

  // Công khai: trang giới thiệu cần biết đăng ký tự do và thanh toán có bật không để ghi đúng về lượt thử và tiền.
  @Get('info')
  info(@Res() response: ServerResponse) {
    return replyAsync(response, async () => ({ open_signup: this.settings.openSignup, payments: !!this.settings.payments }));
  }

  @Get('me')
  me(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    return replyAsync(response, async () => {
      const user = this.auth.require(request, undefined, true);
      return {
        discord_id: user.kind === 'discord' ? user.discord : null, roles: user.roles,
        kind: user.kind, username: user.username ?? null, must_change: user.mustChange,
      };
    });
  }

  // ---- Người thuê: web không còn trang này, giữ API để kiểm lượt thử (test/pilot.test.ts) ----

  @Get('renter/overview')
  renter(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    return replyAsync(response, async () => {
      const user = this.auth.require(request, 'renter');
      const renter = this.accounts.renterForDiscord(user.discord);
      if (!renter) throw new PilotError(403, 'renter access required', 'role_required');
      return {
        offers: this.sessions.offers(renter), grants: this.accounts.grants(user.discord), history: this.sessions.history(renter),
        trial: this.sessions.trial(renter).status,
      };
    });
  }

  // ---- Chủ máy (/app/host) ----

  @Get('host/pcs')
  ownerPcs(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    return replyAsync(response, async () => {
      const user = this.auth.require(request, 'owner');
      return this.hosts.ownerPcs(user.discord, this.live);
    });
  }

  // Bot có nhắn riêng được cho chủ máy không, để trang này nhắc họ vào server Discord hoặc mở tin nhắn.
  @Get('host/discord')
  discord(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    return replyAsync(response, async () => {
      const user = this.auth.require(request, 'owner');
      return { state: await this.contact.state(user.discord), invite: this.guild.invite };
    });
  }

  // Chủ máy sửa cài đặt Discord xong thì gửi thử một tin.
  @Post('host/discord/test')
  testDiscord(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    return replyAsync(response, async () => {
      const user = this.auth.require(request, 'owner');
      this.messageLimit.require(request, response, this.settings.proxySecret);
      const result = this.settings.discord.botToken
        ? await this.contact.message(user.discord, 'PC Cloud nhắn được cho bạn rồi. Bạn sẽ nhận tin ở đây khi PC cần xử lý.') : 'failed';
      if (result === 'failed') throw new PilotError(503, 'Discord đang bận, thử lại sau.', 'discord_unavailable');
      return { sent: result === 'sent' };
    });
  }

  // "Cho thuê máy của tôi": tài khoản Discord tự nhận vai trò chủ máy (không cần quản trị duyệt).
  @Post('host/join')
  join(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    return replyAsync(response, async () => {
      const user = this.auth.require(request);
      if (user.kind !== 'discord') throw new PilotError(403, 'Cần đăng nhập Discord', 'discord_required');
      this.accounts.becomeOwner(user.discord);
      return { ok: true };
    });
  }

  // Gỡ máy: PC về trạng thái chưa kích hoạt, agent bị ngắt tới khi có người đăng nhập lại trên tray.
  @Delete('host/pcs/:agent')
  release(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('agent') agent: string) {
    return replyAsync(response, async () => {
      const user = this.auth.require(request, 'owner');
      this.hosts.release(agent, user.discord);
      this.revokeAgent(agent);
      return { ok: true };
    });
  }

  @Put('host/pcs/:agent')
  configure(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse, @Param('agent') agent: string, @Body() body: JsonBody) {
    return replyAsync(response, async () => {
      const user = this.auth.require(request, 'owner');
      bounded(request);
      this.hosts.configure(user.discord, agent, body ?? {});
      this.sockets.pushStatus(agent);
      return { ok: true };
    });
  }

  @Post('host/pcs/:agent/clean')
  clean(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse, @Param('agent') agent: string, @Body() body: JsonBody) {
    return replyAsync(response, async () => {
      const user = this.auth.require(request, 'owner');
      bounded(request);
      this.hosts.confirmClean(user.discord, agent, str(body?.attempt));
      this.sockets.pushStatus(agent);
      return { ok: true };
    });
  }

  @Get('host/pcs/:agent/metrics')
  ownerMetrics(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('agent') agent: string, @Query('hours') hours: unknown) {
    return replyAsync(response, async () => {
      this.ownedPc(request, agent);
      return this.queries.metrics(agent, clampHours(hours));
    });
  }

  @Get('host/pcs/:agent/network')
  ownerNetwork(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('agent') agent: string) {
    return replyAsync(response, async () => {
      this.ownedPc(request, agent);
      return this.queries.network(agent, 20);
    });
  }

  @Post('host/pcs/:agent/:command')
  ownerCommand(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('agent') agent: string, @Param('command') command: string) {
    return replyAsync(response, async () => {
      this.ownedPc(request, agent);
      // Speedtest chiếm uplink, refresh có thể khởi động lại Sunshine: không cho làm giữa phiên thuê.
      if (this.leases.renting(agent)) throw new PilotError(409, 'PC đang có người thuê', 'pc_in_use');
      return this.command(agent, command);
    });
  }

  // ---- Quản trị (/app/admin) ----

  @Get('admin/users')
  users(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      return this.accounts.users();
    });
  }

  @Post('admin/invites')
  invite(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse, @Body() body: JsonBody) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      bounded(request);
      const role = body?.role === 'owner' ? 'owner' : body?.role === 'renter' ? 'renter' : undefined;
      if (!role) throw new PilotError(400, 'Vai trò không hợp lệ');
      this.accounts.invite(str(body?.discord), role, str(body?.legacy) || undefined);
      return { ok: true };
    });
  }

  @Post('admin/revoke')
  revoke(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse, @Body() body: JsonBody) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      bounded(request);
      const agents = this.accounts.revokeRenter(str(body?.discord));
      for (const agent of agents) this.sockets.pushPilotLease(agent);
      return { ok: true, stopped: agents.length };
    });
  }

  @Delete('admin/owners/:discord')
  removeOwner(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('discord') discord: string) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      const released = this.accounts.removeOwner(discord);
      if (!released) throw new PilotError(404, 'owner not found');
      for (const agent of released) this.revokeAgent(agent);
      return { ok: true, released: released.length };
    });
  }

  @Post('admin/admins')
  addAdmin(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse, @Body() body: JsonBody) {
    return replyAsync(response, async () => {
      const user = this.auth.require(request, 'admin');
      bounded(request);
      this.accounts.addAdmin(str(body?.discord), user.discord);
      return { ok: true };
    });
  }

  @Delete('admin/admins/:discord')
  removeAdmin(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('discord') discord: string) {
    return replyAsync(response, async () => {
      const user = this.auth.require(request, 'admin');
      if (!this.accounts.removeAdmin(discord, user.discord)) throw new PilotError(404, 'admin not found');
      return { ok: true };
    });
  }

  @Get('admin/grants')
  grants(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      return this.accounts.grants();
    });
  }

  @Post('admin/grants')
  grant(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse, @Body() body: JsonBody) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      bounded(request);
      const minutes = body?.minutes;
      if (minutes !== undefined && minutes !== null && typeof minutes !== 'number') throw new PilotError(400, 'PC hoặc thời lượng không hợp lệ');
      this.accounts.grant(str(body?.request), str(body?.discord), str(body?.agent), typeof minutes === 'number' ? minutes : undefined);
      return { ok: true };
    });
  }

  @Delete('admin/grants/:discord/:agent')
  revokeGrant(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('discord') discord: string, @Param('agent') agent: string) {
    return replyAsync(response, async () => {
      const user = this.auth.require(request, 'admin');
      this.accounts.revokeGrant(discord, agent, user.discord);
      return { ok: true };
    });
  }

  @Get('admin/pcs')
  fleet(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      const pilot = new Set<string>();
      const pcs = this.hosts.allPcs(this.live);
      for (const pc of pcs) pilot.add(pc.agent);
      const agents = this.telemetry.listAgents().map((agent) => ({
        agent_id: agent.agent_id, hostname: agent.hostname, version: agent.version, host_stage: agent.host_stage,
        connect_mode: agent.connect_mode, last_seen: agent.last_seen, online: this.sockets.isOnline(agent.agent_id),
        pilot: pilot.has(agent.agent_id),
      }));
      return { pcs, agents };
    });
  }

  @Delete('admin/pcs/:agent')
  adminRelease(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('agent') agent: string) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      this.hosts.release(agent);
      this.revokeAgent(agent);
      return { ok: true };
    });
  }

  @Get('admin/pcs/:agent/metrics')
  adminMetrics(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('agent') agent: string, @Query('hours') hours: unknown) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      return this.queries.metrics(agent, clampHours(hours));
    });
  }

  @Get('admin/pcs/:agent/events')
  adminEvents(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('agent') agent: string) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      return this.events.recentForAgent(agent);
    });
  }

  @Post('admin/pcs/:agent/:command')
  adminCommand(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('agent') agent: string, @Param('command') command: string) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      // Như ownerCommand: Đội máy gửi lệnh hàng loạt, không được làm gián đoạn phiên đang chơi.
      if (this.leases.renting(agent)) throw new PilotError(409, 'PC đang có người thuê', 'pc_in_use');
      return this.command(agent, command);
    });
  }

  // Số liệu theo ngày của trang Tổng quan; trạng thái PC/phiên trang đó lấy từ admin/pcs và admin/sessions.
  @Get('admin/overview')
  overview(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      return this.events.today();
    });
  }

  @Get('admin/sessions')
  allSessions(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      return this.sessions.all();
    });
  }

  @Post('admin/sessions/:attempt/stop')
  stop(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('attempt') attempt: string) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      const agent = this.leases.stop(attempt);
      if (!agent) throw new PilotError(409, 'Phiên không còn chạy');
      this.sockets.pushPilotLease(agent);
      return { ok: true };
    });
  }

  @Get('admin/attempts/:attempt/events')
  timeline(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('attempt') attempt: string) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      return this.events.list(attempt);
    });
  }

  private readonly live = (agent: string) => this.sockets.live(agent);

  private revokeAgent(agent: string) {
    this.tokens.revoke(agent);
    this.sockets.disconnect(agent);
  }

  private ownedPc(request: IncomingMessage, agent: string) {
    const user = this.auth.require(request, 'owner');
    if (!this.hosts.ownsPc(user.discord, agent)) throw new PilotError(403, 'PC unavailable', 'pc_unavailable');
  }

  private async command(agent: string, command: string) {
    const type = command === 'network-test' ? 'network.test' : command === 'refresh' ? 'host.refresh' : undefined;
    if (!type) throw new PilotError(404, 'not found');
    if (!this.sockets.isOnline(agent)) throw new PilotError(409, 'PC đang offline', 'pc_offline');
    if (!await this.sockets.send(agent, type)) throw new PilotError(502, 'Không gửi được lệnh', 'command_failed');
    return { ok: true };
  }
}

function clampHours(value: unknown): number {
  const hours = typeof value === 'string' ? Number(value) : 6;
  return Number.isInteger(hours) && hours >= 1 && hours <= 168 ? hours : 6;
}
