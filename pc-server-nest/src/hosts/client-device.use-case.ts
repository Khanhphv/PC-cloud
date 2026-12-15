import { createHash } from 'node:crypto';

export const deviceIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function deviceTokenHash(authorization: string | undefined): Buffer | undefined {
  const match = authorization?.match(/^Bearer ([0-9a-fA-F]{64})$/);
  return match ? createHash('sha256').update(Buffer.from(match[1], 'hex')).digest() : undefined;
}

export interface ClientDeviceStore {
  enroll(id: string, name: string, tokenHash: Buffer): boolean;
}

export class EnrollClientDevice {
  private minute = -1;
  private readonly requests = new Map<string, number>();

  constructor(private readonly devices: ClientDeviceStore) {}

  execute(input: {
    peer: string;
    body: { client_id?: unknown; name?: unknown } | undefined;
    bodySize: number;
    authorization: string | undefined;
  }) {
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== this.minute) {
      this.minute = minute;
      this.requests.clear();
    }
    const count = this.requests.get(input.peer) ?? 0;
    if (count >= 30 || (count === 0 && this.requests.size >= 4096)) return 'rate-limited';
    this.requests.set(input.peer, count + 1);

    const id = input.body?.client_id;
    const name = input.body?.name ?? '';
    const digest = deviceTokenHash(input.authorization);
    if (!digest || input.bodySize > 2048 ||
        typeof id !== 'string' || !deviceIdPattern.test(id) ||
        typeof name !== 'string' || Buffer.byteLength(name) > 255) return 'invalid';
    return this.devices.enroll(id, name, digest) ? 'enrolled' : 'denied';
  }
}
