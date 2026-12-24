import { BlockList, isIP } from 'node:net';

export interface HostRecord {
  agent_id: string;
  hostname: string;
  address: string;
  connect_mode: string;
  port: number;
}

export interface HostHealth {
  uuid: string;
  port: number;
  api_ok: boolean;
  received: number;
  // Chỉ agent pilot gửi: Sunshine có mục Desktop và bản Sunshine vá kiểm tra hạn tại host.
  desktop?: boolean;
  pilot_lease_gate?: boolean;
}

// Quá hạn này không có health tốt nào thì host không còn được coi là sẵn sàng.
const healthTtlMs = 25_000;

// Agent gửi health rỗng khi không đo được: API Sunshine không trả lời, hoặc agent <= 0.5.3 đang bận
// kiểm tra Sunshine (Manager.Ensure giữ khóa, 5 phút một lần). Một lần rỗng chưa phải là hỏng, nên giữ lần đo tốt
// gần nhất tới khi hết hạn, tránh báo "Cần xử lý" rồi "Sẵn sàng" và ẩn PC khỏi danh sách thuê.
// Giữ nguyên `received` cũ để nhiều lần rỗng liên tiếp không kéo dài hạn.
export function mergeHealth(previous: HostHealth | undefined, next: HostHealth): HostHealth {
  const blank = !next.api_ok && !next.uuid;
  return blank && previous?.api_ok && next.received - previous.received < healthTtlMs ? previous : next;
}

export interface HostDirectoryStore {
  grantedHosts(client: string): HostRecord[];
}

export interface LiveHost {
  secure: boolean;
  health?: HostHealth;
}

export class ListClientHosts {
  constructor(
    private readonly store: HostDirectoryStore,
    private readonly liveHost: (id: string) => LiveHost | undefined,
  ) {}

  execute(client: string, filter?: { ip: string; port?: number }) {
    const match = filter && new BlockList();
    if (filter && match) match.addAddress(filter.ip, isIP(filter.ip) === 6 ? 'ipv6' : 'ipv4');
    return this.store.grantedHosts(client).flatMap((host) => {
      if (filter && match) {
        const family = isIP(host.address);
        if (!family || !match.check(host.address, family === 6 ? 'ipv6' : 'ipv4') ||
            (filter.port && filter.port !== host.port)) return [];
      }
      return [describeHost(host, this.liveHost(host.agent_id))];
    });
  }
}

// Máy sẵn sàng cho Moonlight: agent online qua kênh TLS, health mới (healthTtlMs) khớp
// cổng Sunshine và có đường vào public/tailscale.
export function describeHost(host: HostRecord, live: LiveHost | undefined) {
  const health = live?.health;
  return {
    ...host,
    uuid: health?.uuid ?? '',
    online: !!live,
    ready: !!(live?.secure && health?.api_ok && health.uuid && health.port === host.port &&
      Date.now() - health.received < healthTtlMs && host.address &&
      (host.connect_mode === 'public' || host.connect_mode === 'tailscale')),
  };
}

// Pilot cần thêm mục Desktop và cổng chặn hạn của bản Sunshine vá.
export function describePilotHost(host: HostRecord, live: LiveHost | undefined) {
  const described = describeHost(host, live);
  return { ...described, ready: described.ready && !!live?.health?.desktop && !!live.health.pilot_lease_gate };
}
