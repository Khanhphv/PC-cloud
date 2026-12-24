import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIPv6 } from 'node:net';
import { PilotError } from './pilot/transaction';
import { peerAddress } from './request-security';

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

// Giới hạn số request theo IP trong cửa sổ 1 phút.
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

  // Dùng ở đầu một route: quá hạn mức thì trả 429 kèm Retry-After.
  require(request: IncomingMessage, response: ServerResponse, secret: string) {
    if (this.allow(peerKey(peerAddress(request, secret)))) return;
    response.setHeader('Retry-After', '60');
    throw new PilotError(429, 'retry later', 'too_many_requests');
  }
}
