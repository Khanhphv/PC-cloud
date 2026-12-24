import { Controller, Get, Res } from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import { send } from '../pilot/pilot-client.controller';
import { webRoot } from './spa.controller';
import { termsCSP, termsFor } from './terms';

// Điều khoản sử dụng, công khai, không cần đăng nhập: trang HTML cho web và JSON cho app
// (app Qt render Markdown, so `version` với bản đã chấp nhận). Nguồn: web/public/terms.md (src/web/terms.ts).
@Controller()
export class TermsController {
  @Get('terms')
  async page(@Res() response: ServerResponse) {
    const { page } = await termsFor(webRoot());
    if (!page) return send(response, 503, 'Điều khoản chưa có trong bản build web (web/public/terms.md)');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'same-origin');
    response.setHeader('Content-Security-Policy', termsCSP);
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.end(page);
  }

  @Get('api/public/terms')
  async json(@Res() response: ServerResponse) {
    const { terms } = await termsFor(webRoot());
    if (!terms) return send(response, 503, 'terms unavailable');
    send(response, 200, { version: terms.version, effective: terms.effective, url: '/terms', markdown: terms.markdown });
  }
}
