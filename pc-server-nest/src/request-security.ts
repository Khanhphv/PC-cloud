import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { TLSSocket } from 'node:tls';
import type { Settings } from './settings';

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

// IP người gọi: Caddy gắn X-PC-Cloud-Peer (chỉ tin khi có bí mật proxy), không thì IP socket.
export function peerAddress(request: IncomingMessage, secret: string): string {
  const proxyPeer = request.headers['x-pc-cloud-peer'];
  return fromTLSProxy(request, secret) && typeof proxyPeer === 'string' ? proxyPeer : request.socket.remoteAddress ?? '';
}

export function readCookie(request: IncomingMessage, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return undefined;
}

// API_TOKEN là chìa khóa của cả hệ thống nên không nhận qua HTTP thường, để không ai nghe lén được.
// Ngoại lệ: gọi từ chính máy chạy server (smoke.cjs của deploy.sh), và khi chưa đặt
// PC_CLOUD_PROXY_SECRET (chạy thử, không có HTTPS).
export function requireTokenTransport(request: IncomingMessage, settings: Settings) {
  const local = /^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/i.test(request.socket.remoteAddress ?? '');
  if (settings.proxySecret && !local && !isSecure(request, settings.proxySecret)) throw new ForbiddenException('HTTPS required');
}

export function requireApiToken(request: IncomingMessage, settings: Settings) {
  requireTokenTransport(request, settings);
  if (!matchingToken(request.headers.authorization, 'Bearer ' + settings.apiToken)) throw new UnauthorizedException();
}
