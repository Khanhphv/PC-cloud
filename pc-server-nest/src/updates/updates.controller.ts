import {
  Body, Controller, Get, Header, HttpCode, HttpException, Param, Post, Put,
  RawBodyRequest, Req,
} from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import { AgentSocket } from '../agent-socket';
import { requireApiToken } from '../request-security';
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
    @Req() request: RawBodyRequest<IncomingMessage>,
    @Body() body: { minimum?: unknown },
  ) {
    requireApiToken(request, this.settings);
    const minimum = body?.minimum ?? '';
    if ((component !== 'client' && component !== 'agent') || typeof minimum !== 'string' ||
        (request.rawBody?.length ?? 0) > 4096) throw new HttpException('chính sách không hợp lệ', 400);
    if (!await this.updates.applyPolicy(component, minimum, this.online, this.send)) {
      throw new HttpException('chưa có gói cài đáp ứng phiên bản tối thiểu', 400);
    }
  }

  @Post('admin/agents/:id/update')
  @Header('Cache-Control', 'no-store')
  @HttpCode(202)
  async queue(
    @Param('id') agent: string,
    @Req() request: RawBodyRequest<IncomingMessage>,
    @Body() body: { immediate?: unknown },
  ) {
    requireApiToken(request, this.settings);
    const immediate = body?.immediate ?? false;
    if (typeof immediate !== 'boolean' || (request.rawBody?.length ?? 0) > 4096) {
      throw new HttpException('yêu cầu không hợp lệ', 400);
    }
    const status = await this.updates.queueAndDispatch(agent, immediate, this.online, this.send);
    if (status !== 202) throw new HttpException('không xếp lịch được bản cập nhật', status);
  }

  @Get('admin/agents/updates')
  @Header('Cache-Control', 'no-store')
  list(@Req() request: IncomingMessage) {
    requireApiToken(request, this.settings);
    return this.updates.list().map((row) => ({
      ...row, can_update: !!row.can_update, online: this.sockets.isOnline(String(row.id)),
    }));
  }

  private readonly online = (id: string) => this.sockets.isOnline(id);
  private readonly send = (id: string) => (type: string, data: object) => this.sockets.send(id, type, data);
}
