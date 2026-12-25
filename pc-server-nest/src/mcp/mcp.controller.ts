import { Controller, Delete, Get, Logger, OnModuleDestroy, Post, Req, Res } from '@nestjs/common';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { type AuthInfo, createMcpHandler } from '@modelcontextprotocol/server';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { PeerRateLimit } from '../peer-limit';
import { failure } from '../pilot/pilot-client.controller';
import { PilotError } from '../pilot/transaction';
import { requireTokenTransport } from '../request-security';
import { Settings } from '../settings';
import { sameOrigin } from '../web/web-auth';
import { buildMcpServer } from './mcp-server';
import { McpTokens } from './mcp-tokens';
import { mcpLogContext } from '../operations/recent-logs';
import { OpsReader } from './ops-reader';
import { Redactor } from './redact';

export const mcpRequestsPerMinute = 60;

// MCP (Streamable HTTP, stateless) cho AI của quản trị: chỉ đọc, token riêng (mcp-tokens.ts). SDK không tự kiểm token,
// Origin hay HTTPS nên phải kiểm hết ở đây trước khi giao request cho nó.
@Controller('mcp')
export class McpController implements OnModuleDestroy {
  private readonly logger = new Logger(mcpLogContext);
  private readonly limit = new PeerRateLimit(mcpRequestsPerMinute);
  private readonly handler;
  private readonly serve;

  constructor(private readonly settings: Settings, private readonly tokens: McpTokens, ops: OpsReader) {
    const redactor = new Redactor(settings.apiToken);
    const onerror = (error: Error) => this.logger.warn('Request MCP lỗi: ' + error.message);
    this.handler = createMcpHandler(({ authInfo }) => buildMcpServer(
      ops, redactor,
      (tool) => this.logger.log(`Token "${authInfo?.clientId}" gọi ${tool}`),
      (tool, error) => this.logger.error(`Công cụ ${tool} lỗi: ${(error as Error).message}`),
    ), { onerror, maxSubscriptions: 16 });
    this.serve = toNodeHandler(this.handler, { onerror });
  }

  async onModuleDestroy() {
    await this.handler.close();
  }

  @Post()
  async post(@Req() request: IncomingMessage & { body?: unknown; auth?: AuthInfo }, @Res() response: ServerResponse) {
    try {
      requireTokenTransport(request, this.settings);
      if (!sameOrigin(request)) throw new PilotError(403, 'cross-origin request');
      this.limit.require(request, response, this.settings.proxySecret);
      const token = this.tokens.verify(request.headers.authorization);
      if (!token) {
        response.setHeader('WWW-Authenticate', 'Bearer');
        throw new PilotError(401, 'unauthorized');
      }
      // Một mảng 100 lệnh chỉ tính một lượt ở giới hạn tần suất; chuẩn MCP cũng đã bỏ batch từ 2025-06-18.
      if (Array.isArray(request.body)) throw new PilotError(400, 'batch requests are not supported');
      request.auth = { token: '', clientId: token.name, scopes: ['read'], expiresAt: token.expires };
    } catch (error) {
      if (!(error instanceof PilotError)) throw error; // HttpException của Nest (403 HTTPS)
      failure(response, error);
      return;
    }
    response.setHeader('Cache-Control', 'no-store');
    await this.serve(request, response, request.body);
  }

  // Không có phiên phía server nên không có luồng GET hay thao tác xóa phiên.
  @Get()
  get(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    this.notAllowed(response);
  }

  @Delete()
  delete(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    this.notAllowed(response);
  }

  private notAllowed(response: ServerResponse) {
    response.setHeader('Allow', 'POST');
    failure(response, new PilotError(405, 'Method not allowed'));
  }
}
