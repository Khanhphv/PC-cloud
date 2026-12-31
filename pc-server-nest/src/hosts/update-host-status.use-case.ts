import { publicAddress } from './public-address';

export interface HostConnection {
  mode: 'none' | 'public' | 'tailscale';
  address: string;
  detail: Record<string, unknown>;
}

export interface HostStatusStore {
  latestStunAddress(agentId: string): string;
  saveStatus(agentId: string, status: object, checked: number, connection: HostConnection): void;
}

export type ProbeSunshine = (ip: string, port: number, signal: AbortSignal) => Promise<boolean>;
type Fields = Record<string, unknown>;

function fields(value: unknown): Fields {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid host status');
  return value as Fields;
}

// PC đang ở mạng Tailscale nào. Agent cũ không gửi control_url, hoặc không đọc được: không kết luận gì. Chỉ so tên miền: PC join từ trước có thể còn
// dùng cổng :8443 của cùng máy chủ Headscale (pc-server/headscale/Caddyfile).
function tailnet(current: unknown, expected: string | undefined): 'ours' | 'other' | undefined {
  if (typeof current !== 'string' || !current || !expected) return undefined;
  try {
    return new URL(current).hostname === new URL(expected).hostname ? 'ours' : 'other';
  } catch {
    return undefined;
  }
}

export class UpdateHostStatus {
  // loginServer: mạng Headscale của PC Cloud, để nhận ra PC đang ở mạng Tailscale khác.
  constructor(private readonly store: HostStatusStore, private readonly probe: ProbeSunshine, private readonly loginServer?: string) {}

  async execute(input: {
    agentId: string;
    status: unknown;
    peer: string;
    signal: AbortSignal;
    requestSetup: () => void;
    // Gọi sau mỗi lần kiểm tra xong. other: khách không vào được vì PC ở mạng Tailscale khác; ours: PC ở mạng PC Cloud.
    network?: (state: 'ours' | 'other' | undefined) => void;
  }) {
    if (input.status == null) throw new Error('Missing host status');
    const status = fields(input.status);
    const sunshine = fields(status.sunshine);
    const tailscale = fields(status.tailscale);
    const firewall = fields(status.firewall);
    const port = sunshine.port || 47989;
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Invalid Sunshine port');
    }
    const blocked = firewall.checked === true && firewall.open !== true;
    const detail: Record<string, unknown> = {};
    if (blocked) {
      detail.firewall = {
        open: false, blocking: firewall.blocking, port_block: firewall.port_block, error: firewall.error,
      };
    }

    const connection: HostConnection = { mode: 'none', address: '', detail };
    const address = typeof tailscale.ip === 'string' ? tailscale.ip : '';
    const network = address ? tailnet(tailscale.control_url, this.loginServer) : undefined;
    if (sunshine.running === true) {
      const candidate = publicAddress(input.peer) || publicAddress(this.store.latestStunAddress(input.agentId));
      if (candidate) {
        detail.public_ip = candidate;
        const open = await this.probe(candidate, port, input.signal);
        detail['public_tcp_' + port] = open ? 'open' : 'closed';
        if (open) {
          connection.mode = 'public';
          connection.address = candidate;
        }
      }
      if (connection.mode === 'none' && network === 'other') {
        // Có địa chỉ 100.x nhưng của mạng khác: app của khách không nối tới được.
        detail.tailnet = 'other';
      } else if (connection.mode === 'none' && address) {
        connection.mode = 'tailscale';
        connection.address = address;
      }
    } else {
      detail.reason = 'Sunshine chưa chạy';
    }

    if (input.signal.aborted) return;
    this.store.saveStatus(input.agentId, status, Math.floor(Date.now() / 1000), connection);
    input.network?.(network === 'other' && detail.tailnet !== 'other' ? undefined : network);
    if (connection.mode === 'none' && sunshine.running === true && !address && !blocked) {
      input.requestSetup();
    }
  }
}
