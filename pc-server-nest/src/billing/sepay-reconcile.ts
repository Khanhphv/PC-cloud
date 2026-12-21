import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { setTimeout as delay } from 'node:timers/promises';
import { Settings } from '../settings';
import { BankTransactions } from './bank-transactions';
import type { PaymentSettings } from './payment-settings';
import { fromApi, vietnamTime } from './sepay';

const windowMs = 3 * 86400_000;
const pageSize = 100;
const maxPages = 100;
const pageDelayMs = 400; // SePay giới hạn 3 request/giây

// Quét lại giao dịch 3 ngày gần nhất qua API của SePay, để không sót tiền khi webhook không tới:
// server tắt lâu hơn thời gian SePay gửi lại (~33 phút), hoặc deploy lỗi phải khôi phục DB cũ.
@Injectable()
export class SepayReconcile implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SepayReconcile.name);
  private readonly payments?: PaymentSettings;
  private readonly stop = new AbortController();
  private timer?: NodeJS.Timeout;

  constructor(settings: Settings, private readonly transactions: BankTransactions) {
    this.payments = settings.payments;
  }

  onApplicationBootstrap() {
    if (this.payments) this.schedule(0);
  }

  onModuleDestroy() {
    this.stop.abort();
    clearTimeout(this.timer);
  }

  // Trả số giao dịch mới ghi. Lỗi ở một giao dịch không chặn các giao dịch sau.
  async run(now = Date.now()): Promise<number> {
    let added = 0;
    let failed = 0;
    for (let page = 1; page <= maxPages; page++) {
      if (page > 1) await delay(pageDelayMs, undefined, { signal: this.stop.signal });
      const { items, more } = await this.page(page, now);
      for (const item of items) {
        try {
          const transfer = fromApi(item as Record<string, unknown>, this.payments!.account);
          if (transfer && this.transactions.record(transfer) !== 'duplicate') added++;
        } catch {
          failed++;
        }
      }
      if (!more) break;
      if (page === maxPages) this.logger.warn(`Đối soát SePay dừng ở ${maxPages} trang, phần còn lại chưa đọc`);
    }
    if (failed) this.logger.warn(`Đối soát SePay: ${failed} giao dịch không đọc hoặc không ghi được`);
    if (added) this.logger.log(`Đối soát SePay: ghi thêm ${added} giao dịch webhook chưa báo`);
    return added;
  }

  private async page(page: number, now: number): Promise<{ items: unknown[]; more: boolean }> {
    const { apiToken, apiUrl = 'https://userapi.sepay.vn' } = this.payments!;
    // Cũ trước: giao dịch mới tới giữa chừng nằm ở trang cuối, không đẩy lệch các trang đang đọc.
    const query = new URLSearchParams({
      transfer_type: 'in', transaction_date_from: vietnamTime(now - windowMs), transaction_date_sort: 'asc',
      per_page: String(pageSize), page: String(page),
    });
    const response = await fetch(`${apiUrl}/v2/transactions?${query}`, {
      headers: { Authorization: 'Bearer ' + apiToken, Accept: 'application/json' },
      redirect: 'error', signal: AbortSignal.any([this.stop.signal, AbortSignal.timeout(20_000)]),
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const body = await response.json();
    if (!Array.isArray(body?.data)) throw new Error('phản hồi không hợp lệ');
    return { items: body.data, more: body.meta?.pagination?.has_more === true };
  }

  private schedule(ms: number) {
    this.timer = setTimeout(async () => {
      try {
        await this.run();
      } catch (error) {
        // Không in URL hay token; lỗi mạng của fetch chỉ có "fetch failed".
        if (!this.stop.signal.aborted) this.logger.warn('Đối soát SePay lỗi: ' + (error as Error).message);
      }
      if (!this.stop.signal.aborted) this.schedule(this.payments!.pollSeconds * 1000);
    }, ms);
    this.timer.unref();
  }
}
