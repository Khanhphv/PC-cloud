import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { TLSSocket } from 'node:tls';

export function matchingToken(actual: string | undefined, expected: string): boolean {
  const supplied = Buffer.from(actual ?? '');
  const required = Buffer.from(expected);
  return supplied.length === required.length && timingSafeEqual(supplied, required);
}

export function fromTLSProxy(request: IncomingMessage, secret: string): boolean {
  const header = request.headers['x-pc-cloud-proxy'];
  return !!secret && typeof header === 'string' && matchingToken(header, secret);
}

export function isSecure(request: IncomingMessage, secret: string): boolean {
  return (request.socket instanceof TLSSocket && request.socket.encrypted) || fromTLSProxy(request, secret);
}
