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

export class UpdateHostStatus {
  constructor(private readonly store: HostStatusStore, private readonly probe: ProbeSunshine) {}

  async execute(input: {
    agentId: string;
    status: unknown;
    peer: string;
    signal: AbortSignal;
    requestSetup: () => void;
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
      if (connection.mode === 'none' && address) {
        connection.mode = 'tailscale';
        connection.address = address;
      }
    } else {
      detail.reason = 'Sunshine chưa chạy';
    }

    if (input.signal.aborted) return;
    this.store.saveStatus(input.agentId, status, Math.floor(Date.now() / 1000), connection);
    if (connection.mode === 'none' && sunshine.running === true && !address && !blocked) {
      input.requestSetup();
    }
  }
}
