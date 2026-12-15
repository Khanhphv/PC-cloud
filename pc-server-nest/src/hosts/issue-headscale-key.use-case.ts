import { compareRelease } from '../updates/version-policy';
import { deviceTokenHash } from './client-device.use-case';

export interface HostAccessStore {
  deviceId(tokenHash: Buffer): string | undefined;
  hostMode(clientId: string, agentId: string): string | undefined;
  minimumClientVersion(): string | undefined;
}

export interface HeadscaleKeys {
  readonly available: boolean;
  issue(): Promise<{ login_server: string; auth_key: string }>;
}

export class IssueHeadscaleKey {
  constructor(private readonly access: HostAccessStore, private readonly keys: HeadscaleKeys) {}

  async execute(agentId: string, authorization: string | undefined, version = '') {
    const token = deviceTokenHash(authorization);
    if (!token) return { status: 'unauthorized' } as const;
    const client = this.access.deviceId(token);
    if (!client) return { status: 'unauthorized' } as const;
    const mode = this.access.hostMode(client, agentId);
    if (mode === undefined) return { status: 'denied' } as const;
    const minimum = this.access.minimumClientVersion();
    if (minimum && compareRelease(version, minimum) < 0) return { status: 'upgrade', minimum } as const;
    if (!this.keys.available) return { status: 'unavailable' } as const;
    if (mode !== 'tailscale') return { status: 'no-tailscale' } as const;

    let key;
    try {
      key = await this.keys.issue();
    } catch {
      return { status: 'upstream-failed' } as const;
    }
    if (this.access.deviceId(token) !== client) return { status: 'unauthorized' } as const;
    const current = this.access.hostMode(client, agentId);
    if (current === undefined) return { status: 'denied' } as const;
    if (current !== 'tailscale') return { status: 'no-tailscale' } as const;
    return { status: 'issued', key } as const;
  }
}
