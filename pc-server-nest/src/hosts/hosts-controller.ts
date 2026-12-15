import {
  Body, Controller, ForbiddenException, Header, Headers, HttpCode, HttpException,
  Param, Post, RawBodyRequest, Req, Res, ServiceUnavailableException,
} from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fromTLSProxy, isSecure } from '../request-security';
import { Settings } from '../settings';
import { EnrollClientDevice } from './client-device.use-case';
import { IssueHeadscaleKey } from './issue-headscale-key.use-case';

@Controller('api/v1')
export class HostsController {
  constructor(
    private readonly settings: Settings,
    private readonly enrollDevice: EnrollClientDevice,
    private readonly issueKey: IssueHeadscaleKey,
  ) {}

  @Post('clients/enroll')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  enroll(
    @Req() request: RawBodyRequest<IncomingMessage>,
    @Res({ passthrough: true }) response: ServerResponse,
    @Body() body: { client_id?: unknown; name?: unknown } | undefined,
    @Headers('authorization') authorization?: string,
  ) {
    this.requireTLS(request);
    const proxyPeer = request.headers['x-pc-cloud-peer'];
    const peer = fromTLSProxy(request, this.settings.proxySecret) && typeof proxyPeer === 'string'
      ? proxyPeer : request.socket.remoteAddress ?? '';
    let result;
    try {
      result = this.enrollDevice.execute({ peer, body, bodySize: request.rawBody?.length ?? 0, authorization });
    } catch {
      throw new ServiceUnavailableException('database unavailable');
    }
    if (result === 'rate-limited') {
      response.setHeader('Retry-After', '60');
      throw new HttpException('retry later', 429);
    }
    if (result === 'invalid') throw new HttpException('invalid enrollment', 400);
    if (result === 'denied') throw new ForbiddenException('enrollment denied');
  }

  @Post('hosts/:id/headscale-key')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async key(
    @Req() request: IncomingMessage,
    @Param('id') agentId: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-pc-cloud-version') version?: string,
  ) {
    this.requireTLS(request);
    let result;
    try {
      result = await this.issueKey.execute(agentId, authorization, version);
    } catch {
      throw new ServiceUnavailableException('database unavailable');
    }
    switch (result.status) {
      case 'issued': return result.key;
      case 'unauthorized': throw new HttpException('unauthorized', 401);
      case 'denied': throw new ForbiddenException('access denied');
      case 'upgrade': throw new HttpException({ error: 'client_update_required', minimum: result.minimum }, 426);
      case 'unavailable': throw new ServiceUnavailableException('Headscale enrollment unavailable');
      case 'no-tailscale': throw new HttpException('host does not use Tailscale', 409);
      case 'upstream-failed': throw new HttpException('Headscale key request failed', 502);
    }
  }

  private requireTLS(request: IncomingMessage) {
    if (!isSecure(request, this.settings.proxySecret)) throw new ForbiddenException('HTTPS required');
  }
}
