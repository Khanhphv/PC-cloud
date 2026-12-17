import { Injectable } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { PilotAccounts, Role } from '../pilot/pilot-accounts';
import { PilotError } from '../pilot/transaction';
import { isSecure } from '../request-security';
import { Settings } from '../settings';

export interface WebUser {
  discord: string;
  roles: Role[];
}

// Cookie phiên web (__Host-: chỉ HTTPS, đúng host, Path=/), cùng tên với server Go để
// phiên cũ vẫn dùng được sau khi chuyển.
export const sessionCookie = '__Host-pc-web';
export const stateCookie = '__Host-pc-state';

export function readCookie(request: IncomingMessage, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return undefined;
}

export function setCookie(response: ServerResponse, name: string, value: string, maxAge: number) {
  const cookie = `${name}=${value}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Lax`;
  const current = response.getHeader('Set-Cookie');
  response.setHeader('Set-Cookie', [...(Array.isArray(current) ? current : current ? [String(current)] : []), cookie]);
}

// Chặn request ghi từ origin khác (CSRF), giống http.CrossOriginProtection của Go:
// tin Sec-Fetch-Site nếu trình duyệt gửi, nếu không thì so Origin với Host.
export function sameOrigin(request: IncomingMessage): boolean {
  const method = request.method ?? 'GET';
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  const site = request.headers['sec-fetch-site'];
  if (typeof site === 'string') return site === 'same-origin' || site === 'none';
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host.toLowerCase() === request.headers.host?.toLowerCase();
  } catch {
    return false;
  }
}

@Injectable()
export class WebAuth {
  constructor(private readonly settings: Settings, private readonly accounts: PilotAccounts) {}

  user(request: IncomingMessage): WebUser | undefined {
    if (!isSecure(request, this.settings.proxySecret)) return undefined;
    const discord = this.accounts.webIdentity(readCookie(request, sessionCookie));
    return discord ? { discord, roles: this.accounts.roles(discord) } : undefined;
  }

  // Mọi API web: HTTPS, cùng origin với request ghi, phiên hợp lệ và đúng vai trò.
  // Quyền luôn kiểm tra lại ở server mỗi request (vai trò bị thu hồi có hiệu lực ngay).
  require(request: IncomingMessage, role?: Role): WebUser {
    if (!isSecure(request, this.settings.proxySecret)) throw new PilotError(403, 'HTTPS required');
    if (!sameOrigin(request)) throw new PilotError(403, 'cross-origin request');
    const user = this.user(request);
    if (!user) throw new PilotError(401, 'login required');
    if (role && !user.roles.includes(role)) throw new PilotError(403, role + ' access required');
    return user;
  }
}
