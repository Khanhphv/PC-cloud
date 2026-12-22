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

// img-src data: cho dấu tích, mũi tên SVG mà CSS của Mantine nhúng sẵn. Font là file riêng trong assets.
const spaCSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; " +
  "connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'";

// Phục vụ trang giới thiệu tại / và web app tại /app/ (khu /app/host, /app/admin do router phía
// trình duyệt xử lý). /admin/devices, /admin/clients còn là trang render từ server (AdminController).
@Controller()
export class SpaController {
  @Get()
  root(@Res() response: ServerResponse) {
    this.index(response);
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
    if (path.startsWith('assets/')) {
      response.setHeader('X-Content-Type-Options', 'nosniff');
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
    this.index(response);
  }

  private index(response: ServerResponse) {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'same-origin');
    const index = join(webRoot(), 'index.html');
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
