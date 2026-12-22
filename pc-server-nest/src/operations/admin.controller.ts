import {
  Body, Controller, ForbiddenException, Get, Header, HttpException, Param, Post,
  Query, RawBodyRequest, Req, Res, UnauthorizedException,
} from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { AgentSocket } from '../agent-socket';
import { isSecure, matchingToken, requireTokenTransport } from '../request-security';
import { Settings } from '../settings';
import { formatTimestamp, Telemetry } from '../telemetry';
import { AdminSqlite } from './admin-sqlite';
import { AgentQueries } from './agent-queries';
import { WebAuth } from '../web/web-auth';

const htmlCSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

function h(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]!));
}

function page(title: string, content: string) {
  return `<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${h(title)} · PC Cloud</title><style>
body{font:16px system-ui;margin:2rem auto;padding:0 1rem;max-width:75rem;background:#f6f8fa;color:#19212d}
nav{display:flex;gap:1rem;flex-wrap:wrap}section{margin:1rem 0;padding:1rem;border:1px solid #d7dde5;background:white}
table{border-collapse:collapse;width:100%;background:white}td,th{border:1px solid #d7dde5;padding:.5rem;text-align:left}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:white;padding:.65rem}form{display:inline}
</style><nav><a href="/admin/devices">Thiết bị host</a><a href="/admin/clients">Quyền client</a>
<a href="/app/admin">Quản trị</a></nav>
<main><h1>${h(title)}</h1>${content}</main></html>`;
}

function table(headers: string[], rows: string[]) {
  return `<table><thead><tr>${headers.map((label) => '<th>' + h(label) + '</th>').join('')}</tr></thead>
<tbody>${rows.join('') || '<tr><td colspan="' + headers.length + '">Chưa có dữ liệu.</td></tr>'}</tbody></table>`;
}

function row(...values: unknown[]) {
  return '<tr>' + values.map((value) => '<td>' + h(value) + '</td>').join('') + '</tr>';
}

@Controller('admin')
export class AdminController {
  constructor(
    private readonly admin: AdminSqlite,
    private readonly queries: AgentQueries,
    private readonly settings: Settings,
    private readonly sockets: AgentSocket,
    private readonly telemetry: Telemetry,
    private readonly web: WebAuth,
  ) {}

  @Get('devices')
  devices(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    this.login(request, response, false);
    const rows = this.telemetry.listAgents().map((agent) => row(
      agent.hostname || agent.agent_id, agent.agent_id, this.sockets.isOnline(agent.agent_id) ? 'Online' : 'Offline',
      agent.host_stage, agent.connect_mode, agent.connect_addr, agent.last_seen,
    ));
    this.html(response, page('Thiết bị host', table(['Máy', 'ID', 'Kết nối', 'Trạng thái', 'Đường vào', 'Địa chỉ', 'Lần cuối'], rows)));
  }

  @Get('clients')
  clients(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Query('client') open?: string) {
    this.login(request, response);
    const hosts = this.settings.autoGrantHosts ? [] : this.queries.hosts();
    const grants = new Map<string, Set<string>>();
    if (!this.settings.autoGrantHosts) for (const link of this.admin.grants()) {
      const client = String(link.client_id);
      if (!grants.has(client)) grants.set(client, new Set());
      grants.get(client)!.add(String(link.agent_id));
    }
    const devices = this.admin.clients().map((client) => {
      const id = String(client.client_id);
      let controls = client.revoked_at != null ? '<p>Đã thu hồi client.</p>' : '';
      if (!controls && !this.settings.autoGrantHosts) {
        const allowed = grants.get(id);
        const forms = hosts.map((host) => {
          const granted = allowed?.has(String(host.agent_id));
          return `<li>${h(host.hostname || host.agent_id)}
            <form method="post" action="/admin/clients">
              <input type="hidden" name="client" value="${h(id)}">
              <input type="hidden" name="host" value="${h(host.agent_id)}">
              <button name="action" value="${granted ? 'revoke' : 'grant'}">${granted ? 'Thu hồi quyền' : 'Cấp quyền'}</button>
            </form></li>`;
        });
        controls = forms.length
          ? `<details${id === open ? ' open' : ''}><summary>${allowed?.size ?? 0} / ${hosts.length} host được cấp quyền</summary><ul>${forms.join('')}</ul></details>`
          : '<p>Chưa có host đăng ký.</p>';
      }
      return `<section id="client-${h(id)}"><h2>${h(client.name || id)}</h2><p>${h(id)}</p>${controls}</section>`;
    });
    const attempts = this.admin.attempts().map((item) => row(
      formatTimestamp(Number(item.created_at)), item.name || item.client_id, item.hostname || item.agent_id,
      item.status, item.result,
    ));
    this.html(response, page('Quyền client', (this.settings.autoGrantHosts ? '<p>Đang tự cấp quyền cho mọi host.</p>' : '') +
      (devices.join('') || '<p>Chưa có client đăng ký.</p>') + '<h2>Lịch sử ghép nối</h2>' +
      table(['Thời điểm', 'Client', 'Host', 'Relay', 'Moonlight'], attempts)));
  }

  @Post('clients')
  changeGrant(
    @Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse,
    @Body() body: { action?: unknown; client?: unknown; host?: unknown } | undefined,
  ) {
    this.login(request, response);
    const { origin, host } = request.headers;
    const site = request.headers['sec-fetch-site'];
    if ((origin && origin !== 'https://' + host) || (site && site !== 'same-origin' && site !== 'none')) {
      throw new ForbiddenException('cross-origin request denied');
    }
    if (this.settings.autoGrantHosts) throw new HttpException('automatic host access enabled', 409);
    const { action, client, host: agent } = body ?? {};
    if ((request.rawBody?.length ?? 0) > 4096 || typeof client !== 'string' || typeof agent !== 'string' ||
        (action !== 'grant' && action !== 'revoke')) throw new HttpException('invalid form', 400);
    if (action === 'grant') this.admin.grant(client, agent);
    else this.admin.revoke(client, agent);
    response.statusCode = 303;
    response.setHeader('Location', '/admin/clients?client=' + encodeURIComponent(client) + '#client-' + encodeURIComponent(client));
    response.end();
  }

  // Log và cập nhật đã chuyển vào SPA quản trị (/app/admin/*): giữ URL cũ để bookmark còn dùng được.
  @Get('logs')
  logs(@Res() response: ServerResponse) { this.redirect(response, '/app/admin/logs'); }

  @Get('logs/devices')
  logSources(@Res() response: ServerResponse) { this.redirect(response, '/app/admin/device-logs'); }

  @Get('logs/devices/:source/:id')
  deviceLogs(@Res() response: ServerResponse, @Param('source') source: string, @Param('id') id: string) {
    this.redirect(response, '/app/admin/device-logs?' + new URLSearchParams({ source, id }));
  }

  @Get('updates')
  updates(@Res() response: ServerResponse) { this.redirect(response, '/app/admin/updates'); }

  // Tương thích tạm: smoke.cjs bản cũ đang cài trên EC2 (tự deploy không cập nhật script) đòi URL này
  // trả 200; thiếu là deploy bị quay về bản cũ. Bỏ route này sau khi đã cài lại bộ deploy/ec2 mới.
  @Get('updates.js')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  updateScript() { return '// Trang cập nhật đã chuyển vào /app/admin/updates\n'; }

  private redirect(response: ServerResponse, location: string) {
    response.statusCode = 302;
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Location', location);
    response.end();
  }

  private login(request: IncomingMessage, response: ServerResponse, tls = true) {
    response.setHeader('Cache-Control', 'no-store');
    if (tls && !isSecure(request, this.settings.proxySecret)) throw new ForbiddenException('HTTPS required');
    // Quản trị đã đăng nhập web (Discord hoặc tài khoản admin đã đổi mật khẩu đầu) vào được luôn, không cần Basic auth.
    const user = this.web.user(request);
    if (user?.roles.includes('admin') && !user.mustChange) return;
    // Mật khẩu Basic chính là API_TOKEN: không hỏi (và không nhận) qua HTTP thường.
    requireTokenTransport(request, this.settings);
    const match = request.headers.authorization?.match(/^Basic ([A-Za-z0-9+/]+=*)$/i);
    const supplied = match && Buffer.from(match[1], 'base64').toString('utf8');
    if (!matchingToken(supplied || undefined, 'admin:' + this.settings.apiToken)) {
      response.setHeader('WWW-Authenticate', 'Basic realm="PC Cloud", charset="UTF-8"');
      throw new UnauthorizedException('Cần đăng nhập quản trị');
    }
  }

  private html(response: ServerResponse, content: string) {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.setHeader('Content-Security-Policy', htmlCSP);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.end(content);
  }
}
