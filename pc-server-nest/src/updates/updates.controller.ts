import {
  Body, Controller, Get, Header, Headers, HttpCode, HttpException, Param, Post, Put,
  RawBodyRequest, Req, UnauthorizedException,
} from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import { AgentSocket } from '../agent-socket';
import { matchingToken } from '../request-security';
import { Settings } from '../settings';
import { ManageUpdates } from './manage-updates.use-case';

@Controller('api')
export class UpdatesController {
  constructor(
    private readonly settings: Settings,
    private readonly updates: ManageUpdates,
    private readonly sockets: AgentSocket,
  ) {}

  @Get('public/updates/:component')
  @Header('Cache-Control', 'no-store')
  release(@Param('component') component: string) {
    if (component !== 'client' && component !== 'agent') throw new HttpException('component unavailable', 404);
    return this.updates.release(component);
  }

  @Put('admin/updates/:component/policy')
  @Header('Cache-Control', 'no-store')
  @HttpCode(204)
  async policy(
    @Param('component') component: string,
    @Headers('authorization') authorization: string | undefined,
    @Req() request: RawBodyRequest<IncomingMessage>,
    @Body() body: { minimum?: unknown },
  ) {
    this.requireAdmin(authorization);
    const minimum = body?.minimum ?? '';
    if ((component !== 'client' && component !== 'agent') || typeof minimum !== 'string' ||
        (request.rawBody?.length ?? 0) > 4096) throw new HttpException('chính sách không hợp lệ', 400);
    const agents = this.updates.changePolicy(component, minimum);
    if (!agents) throw new HttpException('chưa có gói cài đáp ứng phiên bản tối thiểu', 400);
    await Promise.all(agents.filter((id) => this.sockets.isOnline(id)).map((id) =>
      this.updates.dispatch(id, (type, data) => this.sockets.send(id, type, data))));
  }

  @Post('admin/agents/:id/update')
  @Header('Cache-Control', 'no-store')
  @HttpCode(202)
  async queue(
    @Param('id') agent: string,
    @Headers('authorization') authorization: string | undefined,
    @Req() request: RawBodyRequest<IncomingMessage>,
    @Body() body: { immediate?: unknown },
  ) {
    this.requireAdmin(authorization);
    const immediate = body?.immediate ?? false;
    if (typeof immediate !== 'boolean' || (request.rawBody?.length ?? 0) > 4096) {
      throw new HttpException('yêu cầu không hợp lệ', 400);
    }
    const status = this.updates.queue(agent, immediate);
    if (status !== 202) throw new HttpException('không xếp lịch được bản cập nhật', status);
    if (this.sockets.isOnline(agent)) await this.updates.dispatch(agent, (type, data) => this.sockets.send(agent, type, data));
  }

  @Get('admin/agents/updates')
  @Header('Cache-Control', 'no-store')
  list(@Headers('authorization') authorization?: string) {
    this.requireAdmin(authorization);
    return this.updates.list().map((row) => ({
      ...row, can_update: !!row.can_update, online: this.sockets.isOnline(String(row.id)),
    }));
  }

  private requireAdmin(authorization: string | undefined) {
    if (!matchingToken(authorization, 'Bearer ' + this.settings.apiToken)) throw new UnauthorizedException();
  }
}
