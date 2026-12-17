import { Controller, Get, Req, Res } from '@nestjs/common';
import { existsSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';

// Bản build SPA (vite build → dist/web-app). PC_CLOUD_WEB_DIR để test/triển khai trỏ chỗ khác.
export function webRoot(): string {
  return resolve(process.env.PC_CLOUD_WEB_DIR ?? join(__dirname, '../../web-app'));
}

const contentTypes: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json',
};

// font-src data: cho font Open Sans mà @cloudscape-design/global-styles nhúng sẵn dạng base64 trong CSS.
const spaCSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; " +
  "connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'";

// Phục vụ web app 3 vai trò tại /app/ (khu /app/me, /app/host, /app/admin do router phía
// trình duyệt xử lý). /admin/* giữ cho các trang render từ server (log, cập nhật...).
@Controller()
export class SpaController {
  @Get()
  root(@Res() response: ServerResponse) {
    response.statusCode = 303;
    response.setHeader('Location', '/app/');
    response.end();
  }

  @Get(['app', 'app/*path'])
  serve(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    const root = webRoot();
    let path: string;
    try {
      path = decodeURIComponent((request.url ?? '').split('?', 1)[0]).replace(/^\/app\/?/, '');
    } catch {
      response.statusCode = 400;
      return response.end();
    }
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'same-origin');
    if (path.startsWith('assets/')) {
      const file = resolve(root, path);
      if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
        response.statusCode = 404;
        return response.end();
      }
      response.setHeader('Content-Type', contentTypes[extname(file)] ?? 'application/octet-stream');
      // Tên file asset của vite có hash nội dung: cache lâu được.
      response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return response.end(readFileSync(file));
    }
    const index = join(root, 'index.html');
    if (!existsSync(index)) {
      response.statusCode = 503;
      response.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return response.end('Web chưa được build (npm run build:web)\n');
    }
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.setHeader('Content-Security-Policy', spaCSP);
    response.setHeader('Cache-Control', 'no-store');
    response.end(readFileSync(index));
  }
}
