import { Body, Controller, Post, RawBodyRequest, Req, Res } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIPv6 } from 'node:net';
import { PilotHosts } from '../pilot/pilot-hosts';
import { reply } from '../pilot/pilot-client.controller';
import { PilotError } from '../pilot/transaction';
import { fromTLSProxy, isSecure } from '../request-security';
import { Settings } from '../settings';
import { agentIdPattern, AgentTokens } from './agent-tokens';

// Khóa giới hạn tần suất: IPv4 theo địa chỉ, IPv6 theo /64 (một máy thường có cả dải /64,
// tính từng địa chỉ thì vượt được giới hạn và làm đầy bảng đếm).
export function peerKey(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return mapped[1];
  if (!isIPv6(address)) return address;
  const [head, tail = ''] = address.split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = address.includes('::') && tail ? tail.split(':') : [];
  const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return groups.slice(0, 4).map((g) => parseInt(g || '0', 16).toString(16)).join(':') + '::/64';
}

// Giới hạn số request theo IP trong cửa sổ 1 phút. Agent chờ kích hoạt hỏi lại 3 giây một lần
// (20 request/phút, pc-agent/enroll.go): 300/phút đủ cho ~15 PC chờ kích hoạt cùng lúc sau một NAT
// (tiệm net); vượt thì agent chờ theo Retry-After.
export class PeerRateLimit {
  private minute = -1;
  private readonly counts = new Map<string, number>();

  constructor(private readonly perMinute: number, private readonly maxPeers = 65536) {}

  allow(peer: string, now = Date.now()): boolean {
    const minute = Math.floor(now / 60_000);
    if (minute !== this.minute) {
      this.minute = minute;
      this.counts.clear();
    }
    const count = this.counts.get(peer) ?? 0;
    if (count >= this.perMinute || (count === 0 && this.counts.size >= this.maxPeers)) return false;
    this.counts.set(peer, count + 1);
    return true;
  }
}

// Kích hoạt agent không cần token dùng chung: agent gửi agent_id + khóa cài đặt (bí mật của máy,
// pc-agent/pilot_tray.go) + sha256 của claim. Chưa có chủ → "pending" (tray mời đăng nhập Discord
// qua /pilot/connect); đã có chủ → cấp token riêng 24h, cũng là cách gia hạn token.
@Controller('api/v1/agents')
export class AgentEnrollController {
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
      const proxyPeer = request.headers['x-pc-cloud-peer'];
      const peer = fromTLSProxy(request, this.settings.proxySecret) && typeof proxyPeer === 'string'
        ? proxyPeer : request.socket.remoteAddress ?? '';
      if (!this.limit.allow(peerKey(peer))) {
        response.setHeader('Retry-After', '60');
        throw new PilotError(429, 'retry later');
      }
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
