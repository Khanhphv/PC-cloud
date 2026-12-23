import { Controller, Get, Logger, Res } from '@nestjs/common';
import { statfsSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { Database } from './database';
import { Settings } from './settings';

// Dưới mức này thì báo động khi còn kịp dọn: đầy ổ là không ghi được phiên thuê và tiền.
export const minFreeBytes = 500 * 1024 * 1024;

// Cho workflow uptime.yml hỏi từ ngoài: server chạy, DB ghi được, ổ còn chỗ. Không cần đăng nhập nên chỉ
// trả ok/lỗi nào, chi tiết nằm ở log server.
@Controller('healthz')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(private readonly db: Database, private readonly settings: Settings) {}

  @Get()
  health(@Res() response: ServerResponse) {
    const problem = this.problem();
    response.statusCode = problem ? 503 : 200;
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'text/plain; charset=utf-8');
    response.end((problem ?? 'ok') + '\n');
  }

  private problem(): string | undefined {
    try {
      // Xin khóa ghi rồi trả ngay: phát hiện DB chỉ đọc hoặc bị khóa mà không ghi gì.
      this.db.connection.exec('BEGIN IMMEDIATE; ROLLBACK');
    } catch (error) {
      this.logger.error('Không ghi được DB: ' + (error as Error).message);
      return 'database';
    }
    if (this.freeBytes() < minFreeBytes) {
      this.logger.error('Ổ đĩa chứa DB sắp đầy');
      return 'disk';
    }
    return undefined;
  }

  freeBytes(): number {
    const disk = statfsSync(dirname(this.settings.databasePath));
    return disk.bavail * disk.bsize;
  }
}
