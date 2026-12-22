import { Body, Controller, Post, RawBodyRequest, Req, Res } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { PilotHosts } from '../pilot/pilot-hosts';
import { reply } from '../pilot/pilot-client.controller';
import { PilotError } from '../pilot/transaction';
import { PeerRateLimit } from '../peer-limit';
import { isSecure } from '../request-security';
import { Settings } from '../settings';
import { agentIdPattern, AgentTokens } from './agent-tokens';

// Kích hoạt agent không cần token dùng chung: agent gửi agent_id + khóa cài đặt (bí mật của máy,
// pc-agent/pilot_tray.go) + sha256 của claim. Chưa có chủ → "pending" (tray mời đăng nhập Discord
// qua /pilot/connect); đã có chủ → cấp token riêng 24h, cũng là cách gia hạn token.
@Controller('api/v1/agents')
export class AgentEnrollController {
  // Agent chờ kích hoạt hỏi lại 3 giây một lần (20 request/phút, pc-agent/enroll.go): 300/phút đủ cho
  // ~15 PC chờ kích hoạt cùng lúc sau một NAT (tiệm net); vượt thì agent chờ theo Retry-After.
  private readonly limit = new PeerRateLimit(300);

  constructor(
    private readonly settings: Settings,
    private readonly hosts: PilotHosts,
    private readonly tokens: AgentTokens,
  ) {}

  @Post('enroll')
  enroll(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse, @Body() body: Record<string, unknown> | undefined) {
    response.setHeader('Cache-Control', 'no-store');
    reply(response, () => {
      if (!isSecure(request, this.settings.proxySecret)) throw new PilotError(403, 'HTTPS required');
      this.limit.require(request, response, this.settings.proxySecret);
      const { agent_id: agent, install, claim } = body ?? {};
      if ((request.rawBody?.length ?? 0) > 1024 || typeof agent !== 'string' || !agentIdPattern.test(agent) ||
          typeof install !== 'string' || typeof claim !== 'string') throw new PilotError(400, 'invalid enrollment');
      const status = this.hosts.enroll(agent, install, claim);
      if (status === 'denied') throw new PilotError(403, 'enrollment denied');
      if (status === 'pending') return { status, ...this.hosts.trayLogin(agent) };
      return { status, ...this.tokens.issue(agent) };
    });
  }
}
