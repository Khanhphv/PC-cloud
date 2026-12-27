import { Body, Controller, Get, Param, Post, Put, Query, RawBodyRequest, Req, Res } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AgentSocket } from '../agent-socket';
import { AdminSqlite } from '../operations/admin-sqlite';
import { CrashReports } from '../operations/crash-reports';
import { RecentLogs } from '../operations/recent-logs';
import { replyAsync } from '../pilot/pilot-client.controller';
import { PilotError } from '../pilot/transaction';
import { ManageUpdates } from '../updates/manage-updates.use-case';
import { releaseVersion } from '../updates/version-policy';
import { bounded, type JsonBody, str } from './body';
import { WebAuth } from './web-auth';

const logSources = ['agent', 'client'] as const;
type LogSource = (typeof logSources)[number];

function rowId(value: unknown): number | undefined {
  return typeof value === 'string' && /^[1-9]\d{0,14}$/.test(value) ? Number(value) : undefined;
}

// API JSON cho menu "Công cụ server" của SPA quản trị (log server, log thiết bị, crash, cập nhật).
// Cùng phiên web + vai trò admin như WebApiController; không dùng API_TOKEN trên trình duyệt.
// Script/CLI vẫn dùng /api/admin/* với API_TOKEN (UpdatesController).
@Controller('api/web')
export class ToolsApiController {
  constructor(
    private readonly auth: WebAuth,
    private readonly logs: RecentLogs,
    private readonly admin: AdminSqlite,
    private readonly updates: ManageUpdates,
    private readonly sockets: AgentSocket,
    private readonly crashes: CrashReports,
  ) {}

  @Get('admin/logs/server')
  serverLogs(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      return { entries: this.logs.newestFirst().map((entry) => ({ seq: entry.seq, at_ms: entry.at, level: entry.level, text: entry.text })) };
    });
  }

  @Get('admin/logs/devices')
  deviceLogSources(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      return this.admin.logSources().map((source) => ({
        ...source, online: source.source === 'agent' && this.sockets.isOnline(source.device_id),
      }));
    });
  }

  @Get('admin/logs/devices/:source/:id')
  deviceLogs(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('source') source: string,
    @Param('id') id: string, @Query('before') before: unknown, @Query('q') q: unknown) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      if (!logSources.includes(source as LogSource)) throw new PilotError(404, 'source unavailable');
      return this.admin.deviceLogPage(source, id, rowId(before), str(q));
    });
  }

  @Get('admin/crashes')
  crashGroups(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      return this.crashes.groups();
    });
  }

  @Get('admin/crashes/:id')
  crashReports(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('id') id: string, @Query('before') before: unknown) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      const page = this.crashes.reports(rowId(id) ?? 0, rowId(before));
      if (!page) throw new PilotError(404, 'Không còn báo cáo này');
      return page;
    });
  }

  @Get('admin/updates')
  updateStatus(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      return {
        client: this.updates.release('client'), agent: this.updates.release('agent'),
        hosts: this.updates.list().map((row) => ({ ...row, can_update: !!row.can_update, online: this.sockets.isOnline(String(row.id)) })),
        apps: this.updates.apps(), source: this.updates.source(),
      };
    });
  }

  @Put('admin/updates/:component/policy')
  policy(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse, @Param('component') component: string, @Body() body: JsonBody) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      bounded(request);
      // Chỉ nhận chuỗi: số/null/object không được hiểu nhầm thành '' (= tắt cập nhật bắt buộc).
      const minimum = typeof body?.minimum === 'string' ? body.minimum.trim() : undefined;
      if ((component !== 'client' && component !== 'agent') || minimum === undefined || (minimum && !releaseVersion.test(minimum))) {
        throw new PilotError(400, 'Phiên bản không hợp lệ (dạng 1.2.3)');
      }
      if (!await this.updates.applyPolicy(component, minimum, this.online, this.send)) {
        throw new PilotError(400, 'Chưa có gói cài đáp ứng phiên bản tối thiểu này');
      }
      return { ok: true };
    });
  }

  @Post('admin/updates/agents/:id')
  queue(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse, @Param('id') agent: string, @Body() body: JsonBody) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      bounded(request);
      const immediate = body?.immediate ?? false;
      if (typeof immediate !== 'boolean') throw new PilotError(400, 'Yêu cầu không hợp lệ');
      const status = await this.updates.queueAndDispatch(agent, immediate, this.online, this.send);
      if (status === 404) throw new PilotError(404, 'Không có máy này');
      if (status !== 202) throw new PilotError(409, 'Máy đang cài, đã ở bản mới nhất, hoặc nguồn phát hành lỗi');
      return { ok: true };
    });
  }

  private readonly online = (id: string) => this.sockets.isOnline(id);
  private readonly send = (id: string) => (type: string, data: object) => this.sockets.send(id, type, data);
}
