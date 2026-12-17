import { Controller, Get, Param, Res } from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import { Component, ReleaseCatalog } from './release-catalog';

// Link tải cố định cho web/README: luôn chuyển tới bản phát hành mới nhất mà server đã kiểm chữ ký.
// agent-setup = bộ cài 1 chạm PCCloudAgentSetup.cmd, client = MSI app PC Cloud.
@Controller('download')
export class DownloadsController {
  constructor(private readonly catalog: ReleaseCatalog) {}

  @Get(':name')
  download(@Param('name') name: string, @Res() response: ServerResponse) {
    const component: Component | undefined = name === 'agent-setup' ? 'agent' : name === 'client' ? 'client' : undefined;
    const target = component && this.catalog.download(component);
    response.setHeader('Cache-Control', 'no-store');
    if (!target) {
      response.statusCode = component ? 503 : 404;
      response.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return response.end(component ? 'Chưa có bản phát hành, thử lại sau ít phút.\n' : 'Không có file này.\n');
    }
    response.statusCode = 302;
    response.setHeader('Location', target);
    response.end();
  }
}
