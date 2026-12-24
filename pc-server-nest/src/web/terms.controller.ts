import { Controller, Get, Query, Req, Res } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { send } from '../pilot/pilot-client.controller';
import { parseLang, rememberLang, requestLang } from '../request-lang';
import { webRoot } from './spa.controller';
import { termsCSP, termsFor } from './terms';

// Điều khoản sử dụng, công khai, không cần đăng nhập: trang HTML cho web và JSON cho app
// (app Qt render Markdown, so `version` với bản đã chấp nhận). Nguồn: web/public/terms*.md (src/web/terms.ts).
// Không chọn ngôn ngữ thì trang hiện tiếng Anh; API giữ tiếng Việt vì app đã phát hành không gửi `lang`.
@Controller()
export class TermsController {
  @Get('terms')
  async page(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Query('lang') query: unknown) {
    const chosen = parseLang(query);
    const choice = chosen ?? requestLang(request);
    const { page } = await termsFor(webRoot(), choice ?? 'en', choice);
    if (!page) return send(response, 503, 'Điều khoản chưa có trong bản build web (web/public/terms.md)');
    if (chosen) rememberLang(response, chosen);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'same-origin');
    response.setHeader('Content-Security-Policy', termsCSP);
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.end(page);
  }

  @Get('api/public/terms')
  async json(@Res() response: ServerResponse, @Query('lang') query: unknown) {
    const { terms } = await termsFor(webRoot(), parseLang(query) ?? 'vi');
    if (!terms) return send(response, 503, 'terms unavailable');
    send(response, 200, { lang: terms.lang, version: terms.version, effective: terms.effective, url: '/terms', markdown: terms.markdown });
  }
}
