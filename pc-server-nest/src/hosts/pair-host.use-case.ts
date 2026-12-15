import { deviceIdPattern } from './client-device.use-case';
import type { LiveHost } from './host-directory.use-case';

export interface PairCommand {
  pin: string;
  name: string;
  attempt_id?: string;
}

export interface PairRelay {
  live(id: string): LiveHost | undefined;
  pair(id: string, command: PairCommand, signal?: AbortSignal): Promise<{ status: number; body: object }>;
}

export interface PairAttempts {
  currentAddress(id: string, address: string): boolean;
  reserve(client: string, host: string, attempt: string): number;
  finish(attempt: string, accepted: boolean): void;
}

export function validPin(pin: unknown): pin is string {
  return typeof pin === 'string' && /^[0-9]{4}$/.test(pin);
}

export class PairHost {
  constructor(private readonly attempts: PairAttempts, private readonly relay: PairRelay) {}

  async execute(input: {
    client: string;
    agent: string;
    body: Record<string, unknown> | undefined;
    size: number;
    signal: AbortSignal;
  }): Promise<number> {
    const { pin, uuid, port, address, attempt_id, name = '' } = input.body ?? {};
    if (input.size > 2048 || !validPin(pin) ||
        typeof attempt_id !== 'string' || !deviceIdPattern.test(attempt_id) ||
        typeof uuid !== 'string' || !uuid || typeof address !== 'string' || !address ||
        typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535 ||
        typeof name !== 'string' || Buffer.byteLength(name) > 255) return 400;

    const live = this.relay.live(input.agent);
    if (!live?.secure) return 503;
    const health = live.health;
    if (!health?.api_ok || health.uuid !== uuid || health.port !== port ||
        Date.now() - health.received >= 25_000 ||
        !this.attempts.currentAddress(input.agent, address)) return 409;
    const status = this.attempts.reserve(input.client, input.agent, attempt_id);
    if (status !== 200) return status;

    const reply = await this.relay.pair(input.agent, { pin, name, attempt_id }, input.signal)
      .catch(() => ({ status: 502 }));
    const accepted = reply.status === 200;
    this.attempts.finish(attempt_id, accepted);
    return accepted ? 204 : reply.status;
  }
}
