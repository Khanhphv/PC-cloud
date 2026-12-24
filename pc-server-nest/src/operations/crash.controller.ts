import { Body, Controller, Post, RawBodyRequest, Req, Res } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { agentIdPattern, AgentTokens } from '../hosts/agent-tokens';
import { deviceTokenHash } from '../hosts/client-device.use-case';
import { HostsSqlite } from '../hosts/hosts-sqlite';
import { PeerRateLimit } from '../peer-limit';
import { reply } from '../pilot/pilot-client.controller';
import { PilotError } from '../pilot/transaction';
import { isSecure } from '../request-security';
import { Settings } from '../settings';
import { crashDetailLimit, CrashReports, CrashSource, parseCrash } from './crash-reports';

// Nhận báo cáo crash của app người thuê (người dùng bấm Gửi) và agent (tự gửi lúc chạy lại).
// Cố ý không kiểm phiên bản tối thiểu: bản cũ hay crash chính là bản cần báo cáo nhất.
@Controller('api/v1')
export class CrashController {
  // Agent crash liên tục được Windows mở lại mỗi phút, nên 1 máy gửi tối đa ~1 báo cáo/phút.
  private readonly limit = new PeerRateLimit(30);

  constructor(
    private readonly settings: Settings,
    private readonly hosts: HostsSqlite,
    private readonly tokens: AgentTokens,
    private readonly crashes: CrashReports,
  ) {}

  @Post('clients/crashes')
  client(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse, @Body() body: Record<string, unknown> | undefined) {
    this.receive('client', request, response, body, () => {
      const digest = deviceTokenHash(request.headers.authorization);
      return digest ? this.hosts.deviceId(digest) : undefined;
    });
  }

  @Post('agents/crashes')
  agent(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse, @Body() body: Record<string, unknown> | undefined) {
    this.receive('agent', request, response, body, () => {
      const agent = body?.agent_id;
      return typeof agent === 'string' && agentIdPattern.test(agent) && this.tokens.verify(request.headers.authorization, agent) ? agent : undefined;
    });
  }

  private receive(source: CrashSource, request: RawBodyRequest<IncomingMessage>, response: ServerResponse,
    body: Record<string, unknown> | undefined, device: () => string | undefined) {
    response.setHeader('Cache-Control', 'no-store');
    reply(response, () => {
      if (!isSecure(request, this.settings.proxySecret)) throw new PilotError(403, 'HTTPS required');
      this.limit.require(request, response, this.settings.proxySecret);
      const id = device();
      if (!id) throw new PilotError(401, 'unauthorized');
      // Tiếng Việt UTF-8 và ký tự thoát JSON có thể nặng gấp vài lần số ký tự.
      if ((request.rawBody?.length ?? 0) > crashDetailLimit * 4) throw new PilotError(413, 'report too large');
      const crash = parseCrash(body);
      if (!crash) throw new PilotError(400, 'invalid report');
      this.crashes.save(source, id, crash);
    });
  }
}
