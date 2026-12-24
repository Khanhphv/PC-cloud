import type { IncomingMessage, ServerResponse } from 'node:http';
import { errorTexts } from './error-texts';
import { PilotError } from './pilot/transaction';
import { readCookie } from './request-security';

export type Lang = 'vi' | 'en' | 'zh';
export const langCookie = 'pc_lang'; // web/src/lib/i18n.ts ghi cùng tên

const columns: Record<Lang, 0 | 1 | 2> = { vi: 0, en: 1, zh: 2 };

export function parseLang(value: unknown): Lang | undefined {
  return typeof value === 'string' && Object.hasOwn(columns, value) ? value as Lang : undefined;
}

// Trang mở bằng ?lang= nhớ lựa chọn cho các trang sau. Web đọc cookie này nên không đặt HttpOnly.
export function rememberLang(response: ServerResponse, lang: Lang) {
  response.setHeader('Set-Cookie', `${langCookie}=${lang}; Path=/; Max-Age=31536000; Secure; SameSite=Lax`);
}

// Trang web gửi X-PC-Lang theo khu đang mở (khu quản trị luôn tiếng Việt); trang mở thẳng thì chỉ có cookie.
// App, agent và script không gửi gì: undefined.
export function requestLang(request: IncomingMessage): Lang | undefined {
  return parseLang(request.headers['x-pc-lang']) ?? parseLang(readCookie(request, langCookie));
}

// App và agent cũ so khớp nguyên văn thông điệp, nên không kèm ngôn ngữ thì giữ nguyên. API quản trị cũng vậy.
// /pilot/* và /download/* là trang trình duyệt mở thẳng, không ai so khớp: chưa chọn thì tiếng Anh như trang khác.
export function errorMessage(request: IncomingMessage, error: PilotError): string {
  const url = request.url ?? '';
  const lang = url.startsWith('/api/web/admin/') ? undefined : requestLang(request) ?? (/^\/(pilot|download)\//.test(url) ? 'en' : undefined);
  if (!lang || !error.code) return error.message;
  return errorTexts[error.code][columns[lang]].replace(/\{(\w+)\}/g, (_, name: string) => String(error.params[name]));
}
