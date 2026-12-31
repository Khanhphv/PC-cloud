import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { AgentQuota } from './agent-quota';
import { Settings } from './settings';
import { ManageUpdates } from './updates/manage-updates.use-case';
import { Telemetry } from './telemetry';
import { HostHealth, LiveHost, mergeHealth, nextRefusal, refusalLimit } from './hosts/host-directory.use-case';
import type { PairCommand, PairRelay } from './hosts/pair-host.use-case';
import { UpdateHostStatus } from './hosts/update-host-status.use-case';
import { isSecure, peerAddress } from './request-security';
import { agentIdPattern, AgentTokens } from './hosts/agent-tokens';
import { PilotHosts } from './pilot/pilot-hosts';
import { PilotLeases } from './pilot/pilot-leases';
import { TailnetSwitch } from './pilot/tailnet-switch';

function validOrigin(request: IncomingMessage): boolean {
  const { origin, host } = request.headers;
  if (!origin) return true;
  try {
    return new URL(origin).host.toLowerCase() === host?.toLowerCase();
  } catch {
    return false;
  }
}

type PairReply = { status: number; body: object };

interface Connection extends LiveHost {
  socket: WebSocket;
  status?: AbortController;
  setupSent: boolean;
  pairs: Map<string, (reply: PairReply) => void>;
}

// Agent bản cũ dọn tối đa 5 phút; quá mức này là bị treo.
const cleanAnswerMs = 6 * 60_000;
// Agent kiểm tra 5 phút một lần, nên mức này là hai lượt liên tiếp: router khởi động lại hay một lần dò cổng trượt chưa đủ
// để đổi mạng của PC đang cho thuê tốt qua IP public.
const foreignLastingMs = 4 * 60_000;

@Injectable()
export class AgentSocket implements OnModuleDestroy, PairRelay {
  private readonly server = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
  private readonly connections = new Map<string, Connection>();
  private readonly logger = new Logger(AgentSocket.name);
  private readonly quota = new AgentQuota((agent) => this.logger.warn(`Agent ${agent} gửi quá nhiều dữ liệu, đang bỏ bớt`));
  private httpServer?: Server;

  constructor(
    private readonly settings: Settings,
    private readonly telemetry: Telemetry,
    private readonly updateHostStatus: UpdateHostStatus,
    private readonly updates: ManageUpdates,
    private readonly pilotHosts: PilotHosts,
    private readonly leases: PilotLeases,
    private readonly tokens: AgentTokens,
    private readonly tailnet: TailnetSwitch,
  ) {}

  attach(server: Server) {
    this.httpServer = server;
    server.on('upgrade', this.upgrade);
  }

  // Ngắt agent ngay (token vừa bị thu hồi: gỡ máy, bỏ vai trò chủ máy).
  disconnect(agentId: string) {
    this.connections.get(agentId)?.socket.terminate();
  }

  isOnline(agentId: string): boolean {
    return this.connections.get(agentId)?.socket.readyState === WebSocket.OPEN;
  }

  live(agentId: string): LiveHost | undefined {
    return this.isOnline(agentId) ? this.connections.get(agentId) : undefined;
  }

  send(agentId: string, type: string, data?: object): Promise<boolean> {
    return this.sendOn(this.connections.get(agentId), type, data);
  }

  private sendOn(connection: Connection | undefined, type: string, data?: object): Promise<boolean> {
    if (!connection || connection.socket.readyState !== WebSocket.OPEN) return Promise.resolve(false);
    return new Promise((resolve) => connection.socket.send(JSON.stringify({ type, data }), (error) => resolve(!error)));
  }

  // Đẩy lệnh lease ngay sau khi API phiên đổi phase (giữ máy, hình đầu, ngắt), không chờ
  // lần host.health kế tiếp (8s) — hình đầu đến sát hạn chờ hình có thể bị host ngắt trước.
  // Gửi trùng với lần đồng bộ theo health vô hại: agent bỏ qua lệnh cùng attempt/phase/until.
  pushPilotLease(agentId: string) {
    const connection = this.connections.get(agentId);
    if (connection) this.syncLease(agentId, connection);
  }

  private syncLease(agentId: string, connection: Connection) {
    if (!connection.secure) return;
    try {
      const lease = this.leases.pending(agentId);
      if (lease) void this.sendOn(connection, 'pilot.lease', lease);
    } catch {
      this.logger.warn('Could not sync pilot lease');
    }
  }

  // Gửi ngay khi chủ máy xác nhận sạch hoặc đổi cấu hình: agent đang tự dọn thấy server không còn chờ thì dừng lại.
  pushStatus(agentId: string) {
    const status = this.pilotHosts.trayStatus(agentId, this.live(agentId));
    if (status) void this.send(agentId, 'pilot.status', status);
  }

  // Phiên xong mà máy chờ dọn: bảo agent tự dọn. Gửi lại theo host.health tới khi có kết quả; agent chỉ dọn một lần.
  // Agent im lặng quá lâu thì mở lại PC, không để khách kế tiếp chờ mãi.
  private syncClean(agentId: string, connection: Connection) {
    if (!connection.secure) return;
    try {
      const attempt = this.pilotHosts.toClean(agentId, connection);
      if (!attempt) return;
      if (connection.cleanAsked?.attempt !== attempt) connection.cleanAsked = { attempt, at: Date.now() };
      if (Date.now() - connection.cleanAsked.at > cleanAnswerMs) this.pilotHosts.hostCleanFailed(agentId, attempt, 'agent không trả lời kết quả dọn');
      else void this.sendOn(connection, 'pilot.clean', { attempt });
    } catch {
      this.logger.warn('Could not request desktop cleanup');
    }
  }

  private cleaned(agentId: string, connection: Connection, data: unknown) {
    const { attempt, ok, error } = (data ?? {}) as Record<string, unknown>;
    if (typeof attempt !== 'string' || typeof ok !== 'boolean') return;
    if (ok) return this.pilotHosts.hostCleaned(agentId, attempt);
    this.pilotHosts.hostCleanFailed(agentId, attempt, typeof error === 'string' && error ? error.slice(0, 300) : 'không rõ lý do');
  }

  // Agent không thực hiện được lệnh phiên thuê (vd Windows Firewall tắt). Từ chối liên tiếp thì dừng, không để khách chờ mù.
  private refuse(agentId: string, connection: Connection, data: unknown) {
    const { attempt, phase, until, error } = (data ?? {}) as Record<string, unknown>;
    // committing: host hết hạn chờ hình thì từ chối mãi, PilotLeases.dropUnconfirmed lo phần đó.
    if (typeof attempt !== 'string' || (phase !== 'arming' && phase !== 'cleanup') || !Number.isInteger(until)) return;
    if (!this.leases.refused(agentId, { attempt, phase, until: until as number })) return;
    const refusal = nextRefusal(connection.refusal, attempt, phase);
    if (refusal === connection.refusal) return;
    connection.refusal = refusal;
    if (refusal.count !== refusalLimit) return;
    this.leases.reject(agentId, attempt, phase, typeof error === 'string' ? error.slice(0, 300) : 'không rõ lý do');
    if (phase === 'arming') this.syncLease(agentId, connection);
  }

  // Agent trả lời bằng tailscale.switch-result; chuyển hỏng thì nó tự quay về mạng cũ.
  private switchTailnet(agentId: string, connection: Connection) {
    if (!this.tailnet.claim(agentId, connection)) return;
    const { hostKey, loginServer } = this.settings.headscale;
    this.logger.log(`Bảo ${agentId} chuyển Tailscale sang mạng PC Cloud`);
    void this.sendOn(connection, 'tailscale.switch', { auth_key: hostKey, login_server: loginServer })
      .then((sent) => { if (!sent) this.tailnet.unclaim(agentId); })
      .catch(() => this.logger.warn('Could not record the unsent Tailscale switch'));
  }

  // unchanged: chủ máy đã tự chuyển trước. failed: OwnerAlerts nhắn chủ máy nếu PC vẫn ở mạng khác.
  private tailnetSwitched(agentId: string, connection: Connection, data: unknown) {
    const { status } = (data ?? {}) as Record<string, unknown>;
    if (status === 'switched') this.tailnet.joined(agentId);
    else if (status === 'failed' || status === 'unchanged') this.tailnet.notMoved(agentId);
    else if (status === 'busy') {
      this.tailnet.unclaim(agentId);
      connection.foreignSince = undefined;
    }
  }

  pair(agentId: string, command: PairCommand, signal?: AbortSignal): Promise<PairReply> {
    const connection = this.connections.get(agentId);
    if (!connection?.secure || !this.isOnline(agentId)) {
      return Promise.resolve({ status: 503, body: { error: 'secure agent unavailable' } });
    }
    if (connection.pairs.size >= 32 || signal?.aborted) {
      return Promise.resolve({ status: 503, body: { error: 'relay unavailable' } });
    }

    const requestId = randomBytes(8).toString('hex');
    return new Promise((resolve) => {
      const finish = (reply: PairReply) => {
        clearTimeout(timeout);
        connection.pairs.delete(requestId);
        signal?.removeEventListener('abort', abort);
        resolve(reply);
      };
      const abort = () => finish({ status: 502, body: { error: 'relay incomplete' } });
      const timeout = setTimeout(() => finish({
        status: 504, body: { error: 'agent không phản hồi' },
      }), 20_000);
      signal?.addEventListener('abort', abort, { once: true });
      connection.pairs.set(requestId, finish);
      void this.sendOn(connection, 'sunshine.pair', { ...command, req_id: requestId })
        .then((sent) => { if (!sent) abort(); }, abort);
    });
  }

  onModuleDestroy() {
    this.httpServer?.off('upgrade', this.upgrade);
    for (const connection of this.connections.values()) {
      connection.status?.abort();
      connection.socket.terminate();
    }
    this.connections.clear();
    this.server.close();
  }

  private readonly upgrade = (request: IncomingMessage, transport: Duplex, head: Buffer) => {
    const path = request.url?.split('?', 1)[0];
    const agentId = request.headers['x-agent-id'];

    if (path !== '/ws') return this.reject(transport, '404 Not Found');
    if (typeof agentId !== 'string' || !agentIdPattern.test(agentId)) {
      return this.reject(transport, '400 Bad Request');
    }
    // Token riêng của agent (cấp qua POST /api/v1/agents/enroll), không còn token dùng chung.
    let authorized = false;
    try {
      authorized = this.tokens.verify(request.headers.authorization, agentId);
    } catch {
      return this.reject(transport, '503 Service Unavailable');
    }
    if (!authorized) return this.reject(transport, '401 Unauthorized');
    if (!validOrigin(request)) return this.reject(transport, '403 Forbidden');
    const secure = isSecure(request, this.settings.proxySecret);

    this.server.handleUpgrade(request, transport, head, (socket) => {
      const previous = this.connections.get(agentId);
      const connection: Connection = { socket, setupSent: false, secure, pairs: new Map() };
      this.connections.set(agentId, connection);
      previous?.status?.abort();
      previous?.socket.terminate();
      this.accept(agentId, connection, peerAddress(request, this.settings.proxySecret));
    });
  };

  private reject(transport: Duplex, status: string) {
    transport.on('error', () => transport.destroy());
    transport.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  }

  private accept(agentId: string, connection: Connection, remote: string) {
    const { socket } = connection;
    const requestSetup = () => {
      const { hostKey, loginServer } = this.settings.headscale;
      if (!connection.secure || !hostKey || connection.setupSent || socket.readyState !== WebSocket.OPEN) return;
      connection.setupSent = true;
      socket.send(JSON.stringify({
        type: 'tailscale.setup',
        data: { auth_key: hostKey, login_server: loginServer },
      }), (error) => {
        if (error) connection.setupSent = false;
      });
    };
    const sendUpdate = (type: string, data: object) => this.sendOn(connection, type, data);
    const logUpdateFailure = () => this.logger.warn('Could not process agent update');
    const idle = setTimeout(() => socket.terminate(), 120_000);
    socket.on('error', () => this.logger.debug('Agent WebSocket error'));
    socket.on('close', () => {
      connection.status?.abort();
      clearTimeout(idle);
      for (const finish of connection.pairs.values()) {
        finish({ status: 502, body: { error: 'relay incomplete' } });
      }
      if (this.connections.get(agentId) === connection) this.connections.delete(agentId);
    });
    socket.on('message', (data) => {
      if (this.connections.get(agentId) !== connection) return;
      idle.refresh();
      try {
        const bytes = (data as Buffer).length; // binaryType mặc định của ws: luôn là Buffer
        if (!this.quota.receive(agentId, bytes)) return;
        const message = JSON.parse(data.toString());
        if (!this.quota.store(agentId, String(message?.type), bytes)) return;
        if (message?.type === 'host.status') {
          connection.status?.abort();
          connection.status = new AbortController();
          void this.updateHostStatus.execute({
            agentId, status: message.data, peer: remote,
            signal: connection.status.signal, requestSetup,
            // Chủ máy đăng xuất mạng kia xong thì phải gửi lại lệnh vào mạng PC Cloud, dù đã gửi một lần trong kết nối này.
            network: (state) => {
              if (state !== 'other') {
                connection.foreignSince = undefined;
                // Tin switch-result có thể mất vì đường mạng vừa đổi. Đã gửi tailscale.setup thì PC vào mạng nhờ lệnh đó.
                if (state === 'ours' && !connection.setupSent) this.tailnet.joinedWithoutReply(agentId);
                return;
              }
              connection.setupSent = false;
              connection.foreignSince ??= Date.now();
              if (Date.now() - connection.foreignSince >= foreignLastingMs) this.switchTailnet(agentId, connection);
            },
          }).catch(() => this.logger.warn('Discarded invalid or unsaved host status'));
        } else if (message?.type === 'host.health') {
          const health = message.data as Partial<HostHealth> | undefined;
          if (typeof health?.uuid === 'string' && typeof health.api_ok === 'boolean' &&
              Number.isInteger(health.port)) {
            connection.health = mergeHealth(connection.health, {
              uuid: health.uuid, api_ok: health.api_ok, port: health.port!, received: Date.now(),
              desktop: health.desktop === true, pilot_lease_gate: health.pilot_lease_gate === true, can_clean: health.can_clean === true,
              can_switch_tailnet: health.can_switch_tailnet === true,
            });
            this.telemetry.touch(agentId);
          }
          this.pushStatus(agentId);
          this.syncLease(agentId, connection);
          this.syncClean(agentId, connection);
        } else if (message?.type === 'pilot.lease-ack') {
          if (connection.secure) {
            this.leases.confirm(agentId, message.data);
            // Dọn xong lần giữ máy vừa bị từ chối chưa chứng tỏ máy mở được phiên mới.
            if (message.data.phase === connection.refusal?.phase || message.data.phase === 'arming') connection.refusal = undefined;
            this.syncClean(agentId, connection);
          }
        } else if (message?.type === 'pilot.lease-error') {
          if (connection.secure) this.refuse(agentId, connection, message.data);
        } else if (message?.type === 'pilot.clean-result') {
          if (connection.secure) this.cleaned(agentId, connection, message.data);
        } else if (message?.type === 'tailscale.switch-result') {
          if (connection.secure) this.tailnetSwitched(agentId, connection, message.data);
        } else if (message?.type === 'sunshine.pair.result') {
          const result = message.data;
          if (typeof result?.req_id === 'string' && typeof result.ok === 'boolean') {
            connection.pairs.get(result.req_id)?.({
              status: result.ok ? 200 : 502,
              body: { req_id: result.req_id, ok: result.ok, ...(typeof result.error === 'string' ? { error: result.error } : {}) },
            });
          }
        } else if (message?.type === 'agent.update-status') {
          void this.updates.report(agentId, message.data, sendUpdate).catch(logUpdateFailure);
        } else {
          this.telemetry.receive(agentId, message, remote);
          if (message?.type === 'hello' && message.data?.can_update === true &&
              typeof message.data.agent_version === 'string') {
            void this.updates.acknowledge(agentId, message.data.agent_version, sendUpdate).catch(logUpdateFailure);
          }
        }
      } catch {
        // Payloads can contain device details. Keep invalid messages out of server logs.
        this.logger.warn('Discarded invalid or unsaved agent message');
      }
    });
  }
}
