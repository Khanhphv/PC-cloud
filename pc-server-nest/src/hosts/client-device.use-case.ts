import { createHash } from 'node:crypto';
import { releaseVersion } from '../updates/version-policy';

export const deviceIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function deviceTokenHash(authorization: string | undefined): Buffer | undefined {
  const match = authorization?.match(/^Bearer ([0-9a-fA-F]{64})$/);
  return match ? createHash('sha256').update(Buffer.from(match[1], 'hex')).digest() : undefined;
}

export interface ClientDeviceStore {
  // version: bản app đang chạy, rỗng khi app không gửi hoặc gửi sai dạng.
  enroll(id: string, name: string, tokenHash: Buffer, version: string): boolean;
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
    version?: string;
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
    // Phiên bản chỉ để quản trị xem: sai dạng thì bỏ qua, không từ chối thiết bị.
    const version = input.version && releaseVersion.test(input.version) ? input.version : '';
    return this.devices.enroll(id, name, digest, version) ? 'enrolled' : 'denied';
  }
}
