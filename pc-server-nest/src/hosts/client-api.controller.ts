import {
  Body, Controller, ForbiddenException, Get, Header, Headers, HttpCode, HttpException,
  OnModuleDestroy, Param, Post, Query, RawBodyRequest, Req, Res, UnauthorizedException,
} from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { isSecure } from '../request-security';
import { Settings } from '../settings';
import { Telemetry } from '../telemetry';
import { VersionPolicy } from '../updates/version-policy';
import { deviceTokenHash } from './client-device.use-case';
import { ListClientHosts } from './host-directory.use-case';
import { HostsSqlite } from './hosts-sqlite';
import { PairHost } from './pair-host.use-case';

@Controller('api/v1')
export class ClientApiController implements OnModuleDestroy {
  private readonly streams = new Set<ServerResponse>();

  constructor(
    private readonly settings: Settings,
    private readonly hosts: HostsSqlite,
    private readonly directory: ListClientHosts,
    private readonly pairHost: PairHost,
    private readonly policy: VersionPolicy,
    private readonly telemetry: Telemetry,
  ) {}

  @Get('hosts')
  @Header('Cache-Control', 'no-store')
  list(@Req() request: IncomingMessage) {
    const client = this.client(request);
    this.checkVersion(request);
    return this.directory.execute(client);
  }

  @Get('hosts/resolve')
  @Header('Cache-Control', 'no-store')
  resolve(@Req() request: IncomingMessage, @Query('ip') ip: unknown, @Query('port') port: unknown) {
    const client = this.client(request);
    this.checkVersion(request);
    if (typeof ip !== 'string' || !isIP(ip)) throw new HttpException('invalid IP', 400);
    if (port !== undefined && (typeof port !== 'string' || !/^\d+$/.test(port) || +port < 1 || +port > 65535)) {
      throw new HttpException('invalid port', 400);
    }
    return this.directory.execute(client, { ip, port: typeof port === 'string' ? +port : undefined });
  }

  @Get('hosts/events')
  @Header('Cache-Control', 'no-store')
  events(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    const client = this.client(request);
    this.checkVersion(request);
    response.setHeader('Content-Type', 'text/event-stream');
    response.setHeader('X-Accel-Buffering', 'no');
    this.streams.add(response);
    let previous: string | undefined;
    const emit = () => {
      try {
        if (this.client(request) !== client) return response.end();
        const data = JSON.stringify(this.directory.execute(client));
        if (!response.write(data === previous ? ': heartbeat\n\n' : 'data: ' + data + '\n\n')) return response.end();
        previous = data;
      } catch {
        response.end();
      }
    };
    const timer = setInterval(emit, 3000);
    response.once('close', () => {
      clearInterval(timer);
      this.streams.delete(response);
    });
    emit();
  }

  @Post('hosts/:id/pair')
  @Header('Cache-Control', 'no-store')
  async pair(
    @Req() request: RawBodyRequest<IncomingMessage>,
    @Res() response: ServerResponse,
    @Param('id') agent: string,
    @Body() body: Record<string, unknown> | undefined,
  ) {
    const client = this.client(request);
    if (this.hosts.hostMode(client, agent) === undefined) throw new ForbiddenException('access denied');
    this.checkVersion(request, agent);

    const abort = new AbortController();
    const disconnect = () => abort.abort();
    response.once('close', disconnect);
    try {
      const status = await this.pairHost.execute({
        client, agent, body, size: request.rawBody?.length ?? 0, signal: abort.signal,
      });
      if (!response.destroyed) {
        response.statusCode = status;
        response.end(status >= 400 ? 'relay incomplete\n' : undefined);
      }
    } finally {
      response.off('close', disconnect);
    }
  }

  @Post('attempts/:attempt/result')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  result(
    @Req() request: RawBodyRequest<IncomingMessage>,
    @Param('attempt') attempt: string,
    @Body() body: { result?: unknown } | undefined,
  ) {
    const client = this.client(request);
    const result = body?.result;
    if ((request.rawBody?.length ?? 0) > 256 || (result !== 'paired' && result !== 'failed')) {
      throw new HttpException('invalid result', 400);
    }
    if (!this.hosts.recordMoonlightResult(client, attempt, result)) throw new HttpException('attempt unavailable', 404);
  }

  @Post('clients/logs')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  logs(@Req() request: RawBodyRequest<IncomingMessage>, @Body() body: { lines?: unknown } | undefined) {
    const client = this.client(request);
    this.checkVersion(request);
    if ((request.rawBody?.length ?? 0) > 64 * 1024) throw new HttpException('invalid body', 400);
    const lines = body?.lines ?? [];
    if (!Array.isArray(lines) || lines.some((line) => typeof line !== 'string')) {
      throw new HttpException('invalid body', 400);
    }
    if (lines.length > 500) throw new HttpException('too many lines per request', 413);
    this.telemetry.saveLogs('client', client, lines);
  }

  onModuleDestroy() {
    for (const stream of this.streams) stream.end();
  }

  private client(request: IncomingMessage): string {
    if (!isSecure(request, this.settings.proxySecret)) throw new ForbiddenException('HTTPS required');
    const digest = deviceTokenHash(request.headers.authorization);
    const client = digest && this.hosts.deviceId(digest);
    if (!client) throw new UnauthorizedException();
    return client;
  }

  private checkVersion(request: IncomingMessage, agent?: string) {
    const version = request.headers['x-pc-cloud-version'];
    const error = this.policy.check(typeof version === 'string' ? version : undefined, agent);
    if (error) throw new HttpException(error.body, error.status);
  }
}
