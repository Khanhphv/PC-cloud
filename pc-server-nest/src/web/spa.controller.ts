import { Controller, Get, Req, Res } from '@nestjs/common';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream';

// Bản build SPA (vite build → dist/web-app). PC_CLOUD_WEB_DIR để test/triển khai trỏ chỗ khác.
export function webRoot(): string {
  return resolve(process.env.PC_CLOUD_WEB_DIR ?? join(__dirname, '../../web-app'));
}

const contentTypes: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json',
  '.jpg': 'image/jpeg', '.mp4': 'video/mp4',
};

// img-src data: cho dấu tích, mũi tên SVG mà CSS của Mantine nhúng sẵn. Font là file riêng trong assets.
const spaCSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; " +
  "connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'";

// Đọc header Range một đoạn. undefined: không có, sai cú pháp hoặc nhiều đoạn (trả cả file);
// null: đoạn nằm ngoài file (416).
function byteRange(header: string | undefined, size: number): { start: number; end: number } | null | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!match || (!match[1] && !match[2])) return undefined;
  const last = size - 1;
  if (!match[1]) return Number(match[2]) > 0 && size > 0 ? { start: Math.max(0, size - Number(match[2])), end: last } : null;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : last;
  if (match[2] && end < start) return undefined;
  return start < size ? { start, end: Math.min(end, last) } : null;
}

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
      if (extname(file) === '.mp4') return this.video(file, request, response);
      return response.end(readFileSync(file));
    }
    this.index(response);
  }

  // Safari chỉ phát video khi server hỗ trợ Range. Đọc theo luồng để không giữ cả file trong RAM.
  private video(file: string, request: IncomingMessage, response: ServerResponse) {
    const { size } = statSync(file);
    const range = byteRange(request.headers.range, size);
    response.setHeader('Accept-Ranges', 'bytes');
    if (range === null) {
      response.statusCode = 416;
      response.setHeader('Content-Range', `bytes */${size}`);
      response.setHeader('Cache-Control', 'no-store');
      return response.end();
    }
    if (range) {
      response.statusCode = 206;
      response.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
    }
    response.setHeader('Content-Length', range ? range.end - range.start + 1 : size);
    if (request.method === 'HEAD') return response.end();
    // Người xem đóng trang giữa chừng là chuyện thường: pipeline tự đóng file, không cần báo lỗi.
    pipeline(createReadStream(file, range ?? {}), response, () => undefined);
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
