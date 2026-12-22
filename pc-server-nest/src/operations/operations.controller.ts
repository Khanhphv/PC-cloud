import {
  Body, Controller, Get, Headers, HttpCode, HttpException, Param, Post, Query, Req,
} from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import { AgentSocket } from '../agent-socket';
import { validPin } from '../hosts/pair-host.use-case';
import { PilotHosts } from '../pilot/pilot-hosts';
import { requireApiToken } from '../request-security';
import { Settings } from '../settings';
import { VersionPolicy } from '../updates/version-policy';
import { AgentQueries } from './agent-queries';

function positive(value: unknown, fallback: number): number {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return fallback;
  const amount = +value;
  return Number.isSafeInteger(amount) && amount > 0 ? amount : fallback;
}

@Controller('api')
export class OperationsController {
  constructor(
    private readonly settings: Settings,
    private readonly agents: AgentQueries,
    private readonly sockets: AgentSocket,
    private readonly policy: VersionPolicy,
    private readonly pilotHosts: PilotHosts,
  ) {}

  @Get('agents/:id')
  agent(@Req() request: IncomingMessage, @Param('id') id: string) {
    requireApiToken(request, this.settings);
    const result = this.agents.agent(id);
    if (result === undefined) throw new HttpException({ error: 'không có host này' }, 404);
    return result;
  }

  @Get('agents/:id/metrics')
  metrics(@Req() request: IncomingMessage,
    @Param('id') id: string, @Query('hours') hours: unknown) {
    requireApiToken(request, this.settings);
    return this.agents.metrics(id, positive(hours, 24));
  }

  @Get('agents/:id/network')
  network(@Req() request: IncomingMessage,
    @Param('id') id: string, @Query('limit') limit: unknown) {
    requireApiToken(request, this.settings);
    return this.agents.network(id, positive(limit, 50));
  }

  @Get('agents/:id/connect')
  connect(@Req() request: IncomingMessage, @Param('id') id: string) {
    requireApiToken(request, this.settings);
    const result = this.agents.connect(id);
    if (!result) throw new HttpException({ error: 'không có host này' }, 404);
    return result.private;
  }

  @Post('agents/:id/network-test')
  @HttpCode(200)
  async networkTest(@Req() request: IncomingMessage, @Param('id') id: string) {
    requireApiToken(request, this.settings);
    await this.send(id, 'network.test');
    return { status: 'đã gửi lệnh test mạng' };
  }

  @Post('agents/:id/refresh')
  @HttpCode(200)
  async refresh(@Req() request: IncomingMessage, @Param('id') id: string) {
    requireApiToken(request, this.settings);
    await this.send(id, 'host.refresh');
    return { status: 'đã yêu cầu agent kiểm tra lại Sunshine' };
  }

  @Post('agents/:id/pair')
  @HttpCode(200)
  async pair(@Req() request: IncomingMessage,
    @Param('id') id: string, @Body() body: { pin?: unknown; name?: unknown }) {
    requireApiToken(request, this.settings);
    return this.relay(id, body);
  }

  @Get('report/idle-by-hour')
  idle(@Req() request: IncomingMessage, @Query('agent') id: unknown,
    @Query('idle_min') idle: unknown, @Query('days') days: unknown) {
    requireApiToken(request, this.settings);
    return this.agents.idle(typeof id === 'string' ? id : '', positive(idle, 5), positive(days, 14));
  }

  @Get('report/network')
  networkReport(@Req() request: IncomingMessage) {
    requireApiToken(request, this.settings);
    return this.agents.networks();
  }

  @Get('public/hosts')
  publicHosts(@Headers('x-pc-cloud-version') version?: string) {
    this.requireLegacy(version);
    return this.agents.hosts().filter((host) => this.sockets.isOnline(String(host.agent_id)))
      .map((host) => ({ ...host, online: true }));
  }

  @Get('public/hosts/:id/connect')
  publicConnect(@Headers('x-pc-cloud-version') version: string | undefined, @Param('id') id: string) {
    this.requireLegacy(version, id);
    const result = this.agents.connect(id);
    if (!result || result.mode === 'none' || !result.mode) {
      throw new HttpException({ error: 'host chưa có đường kết nối' }, 404);
    }
    const { mode, address, port } = result;
    return { mode, address, port };
  }

  @Post('public/hosts/:id/pair')
  @HttpCode(200)
  publicPair(@Headers('x-pc-cloud-version') version: string | undefined, @Param('id') id: string,
    @Body() body: { pin?: unknown; name?: unknown }) {
    this.requireLegacy(version, id);
    return this.relay(id, body);
  }

  private requireLegacy(version?: string, agent?: string) {
    if (!this.settings.options.legacyPublic) throw new HttpException('route unavailable', 404);
    const error = this.policy.check(version, agent);
    if (error) throw new HttpException(error.body, error.status);
  }

  private async send(id: string, command: string) {
    if (!this.sockets.isOnline(id)) throw new HttpException({ error: 'agent không online' }, 404);
    if (!await this.sockets.send(id, command)) throw new HttpException({ error: 'relay incomplete' }, 502);
  }

  private async relay(id: string, body: { pin?: unknown; name?: unknown }) {
    const { pin, name = '' } = body ?? {};
    if (!validPin(pin) || typeof name !== 'string' || Buffer.byteLength(name) > 255) {
      throw new HttpException({ error: 'PIN phải có 4 chữ số' }, 400);
    }
    if (!this.sockets.isOnline(id)) throw new HttpException({ error: 'agent không online' }, 404);
    // PC pilot đã có chủ chỉ ghép nối qua luồng pilot (có hạn ngắt tại host).
    if (this.pilotHosts.owned(id)) throw new HttpException({ error: 'PC thuộc pilot' }, 403);
    const result = await this.sockets.pair(id, { pin, name });
    if (result.status !== 200) throw new HttpException(result.body, result.status);
    return result.body;
  }
}
