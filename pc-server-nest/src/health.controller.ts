import { Controller, Get, Logger, Res } from '@nestjs/common';
import { accessSync, constants, statfsSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { Database } from './database';
import { Settings } from './settings';

// Dưới mức này thì báo động khi còn kịp dọn: đầy ổ là không ghi được phiên thuê và tiền.
export const minFreeBytes = 500 * 1024 * 1024;

// Cho workflow uptime.yml hỏi từ ngoài: server chạy, DB ghi được, ổ còn chỗ. Không cần đăng nhập nên chỉ
// trả ok/disk/database (uptime.py đọc đúng các chữ này).
@Controller('healthz')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  private last?: string;

  constructor(private readonly db: Database, private readonly settings: Settings) {}

  @Get()
  health(@Res() response: ServerResponse) {
    const problem = this.problem();
    // Chỉ ghi khi đổi trạng thái: endpoint công khai, ghi mỗi lần gọi là làm đầy log đúng lúc ổ sắp hết chỗ.
    if (problem !== this.last) {
      if (problem) this.logger.error(problem === 'disk' ? 'Ổ đĩa chứa DB sắp đầy' : 'Không ghi được DB');
      else this.logger.log('Hết lỗi ' + this.last);
      this.last = problem;
    }
    response.statusCode = problem ? 503 : 200;
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'text/plain; charset=utf-8');
    response.end((problem ?? 'ok') + '\n');
  }

  private problem(): string | undefined {
    try {
      // Ổ bị chuyển sang chỉ đọc thì chỉ lộ khi ghi file; xin khóa ghi rồi trả ngay thì thấy DB đang bị khóa.
      accessSync(this.settings.databasePath, constants.W_OK);
      this.db.connection.exec('BEGIN IMMEDIATE; ROLLBACK');
    } catch {
      return 'database';
    }
    return this.freeBytes() < minFreeBytes ? 'disk' : undefined;
  }

  freeBytes(): number {
    const disk = statfsSync(dirname(this.settings.databasePath));
    return disk.bavail * disk.bsize;
  }
}
