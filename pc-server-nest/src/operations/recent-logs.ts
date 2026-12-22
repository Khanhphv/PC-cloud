import { ConsoleLogger } from '@nestjs/common';

export type LogLevel = 'log' | 'warn' | 'error';
// seq: số thứ tự tăng dần từ lúc khởi động, để SPA làm key ổn định cho từng dòng.
export interface LogEntry { seq: number; at: number; level: LogLevel; text: string }

// Ring buffer trong RAM cho trang "Log server" của quản trị: chỉ là cửa sổ nhìn nhanh, mất khi
// server khởi động lại; log đầy đủ vẫn ở stdout của container (docker logs).
export const recentLogLimit = 500;

export class RecentLogs extends ConsoleLogger {
  private readonly entries: LogEntry[] = [];
  private seq = 0;

  override log(message: unknown, ...args: unknown[]) {
    this.record('log', message);
    super.log(message, ...args);
  }

  override warn(message: unknown, ...args: unknown[]) {
    this.record('warn', message);
    super.warn(message, ...args);
  }

  override error(message: unknown, ...args: unknown[]) {
    this.record('error', message);
    super.error(message, ...args);
  }

  newestFirst(): LogEntry[] { return this.entries.toReversed(); }

  private record(level: LogLevel, message: unknown) {
    if (typeof message !== 'string') return;
    this.entries.push({ seq: ++this.seq, at: Date.now(), level, text: message.slice(0, 4096) });
    if (this.entries.length > recentLogLimit) this.entries.shift();
  }
}
