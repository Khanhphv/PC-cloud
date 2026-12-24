import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { send } from '../pilot/pilot-client.controller';
import { PilotError } from '../pilot/transaction';
import { WebAuth } from '../web/web-auth';
import { buildOpenApi } from './openapi';

const page = `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>API · PC Cloud</title><link rel="stylesheet" href="/api/docs/assets/swagger-ui.css"></head>
<body><div id="swagger-ui"></div>
<script src="/api/docs/assets/swagger-ui-bundle.js"></script><script src="/api/docs/assets/init.js"></script></body></html>
`;

const init = `SwaggerUIBundle({
  url: '/api/docs/openapi.json', dom_id: '#swagger-ui', deepLinking: true, docExpansion: 'none', filter: true,
  displayRequestDuration: true, persistAuthorization: false, validatorUrl: null,
});
`;

// Swagger UI cần style inline, ảnh data: trong CSS và blob: để hiện response ảnh; script chỉ từ file của server.
const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; " +
  "form-action 'none'; frame-ancestors 'none'; base-uri 'none'";

const uiRoot = dirname(require.resolve('swagger-ui-dist/package.json'));
const uiFile = (name: string) => () => readFileSync(join(uiRoot, name));
const assets = new Map<string, { type: string; read: () => string | Buffer }>([
  ['swagger-ui.css', { type: 'text/css; charset=utf-8', read: uiFile('swagger-ui.css') }],
  ['swagger-ui-bundle.js', { type: 'text/javascript; charset=utf-8', read: uiFile('swagger-ui-bundle.js') }],
  ['init.js', { type: 'text/javascript; charset=utf-8', read: () => init }],
]);

// Tài liệu API (Swagger UI), chỉ quản trị đã đăng nhập web. Nội dung viết tay ở src/docs/paths-*.ts vì
// controller tự kiểm body và tự ghi response, không có gì để sinh tự động; test/docs.test.ts bắt route bị quên.
@Controller('api/docs')
export class DocsController {
  constructor(private readonly auth: WebAuth) {}

  @Get()
  ui(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    this.admin(request, response, () => {
      response.setHeader('Content-Security-Policy', csp);
      response.setHeader('Referrer-Policy', 'same-origin');
      this.write(response, 'text/html; charset=utf-8', page);
    }, true);
  }

  @Get('openapi.json')
  spec(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    this.admin(request, response, () => send(response, 200, buildOpenApi()));
  }

  @Get('assets/:file')
  asset(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Param('file') file: string) {
    this.admin(request, response, () => {
      const asset = assets.get(file);
      if (!asset) throw new PilotError(404, 'not found');
      this.write(response, asset.type, asset.read());
    });
  }

  private write(response: ServerResponse, type: string, body: string | Buffer) {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', type);
    response.end(body);
  }

  // login: trang mở bằng trình duyệt thì đưa người chưa đăng nhập tới màn đăng nhập.
  private admin(request: IncomingMessage, response: ServerResponse, fn: () => void, login = false) {
    try {
      this.auth.require(request, 'admin');
      fn();
    } catch (error) {
      if (!(error instanceof PilotError)) throw error;
      if (login && error.status === 401) {
        response.setHeader('Location', '/app/login');
        return send(response, 303, null);
      }
      send(response, error.status, error.message);
    }
  }
}
