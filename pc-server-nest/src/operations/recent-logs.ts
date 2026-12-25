import { ConsoleLogger } from '@nestjs/common';

export type LogLevel = 'log' | 'warn' | 'error';
// seq: số thứ tự tăng dần từ lúc khởi động, để SPA làm key ổn định cho từng dòng.
// context: tên logger đã ghi dòng này (tham số cuối Nest truyền vào).
export interface LogEntry { seq: number; at: number; level: LogLevel; text: string; context: string }

// Ring buffer trong RAM cho trang "Log server" của quản trị: chỉ là cửa sổ nhìn nhanh, mất khi
// server khởi động lại; log đầy đủ vẫn ở stdout của container (docker logs).
export const recentLogLimit = 500;
// Nhật ký "token nào gọi công cụ nào" của /mcp chỉ ra stdout: AI gọi nhiều sẽ đẩy trôi 500 dòng đang cần xem.
export const mcpLogContext = 'Mcp';

export class RecentLogs extends ConsoleLogger {
  private readonly entries: LogEntry[] = [];
  private seq = 0;

  override log(message: unknown, ...args: unknown[]) {
    this.record('log', message, args);
    super.log(message, ...args);
  }

  override warn(message: unknown, ...args: unknown[]) {
    this.record('warn', message, args);
    super.warn(message, ...args);
  }

  override error(message: unknown, ...args: unknown[]) {
    this.record('error', message, args);
    super.error(message, ...args);
  }

  newestFirst(): LogEntry[] { return this.entries.toReversed(); }

  private record(level: LogLevel, message: unknown, args: unknown[]) {
    // ExceptionsHandler của Nest (lỗi 500) đưa nguyên object Error.
    const text = message instanceof Error ? message.stack ?? message.message : message;
    if (typeof text !== 'string') return;
    const last = args[args.length - 1];
    const context = typeof last === 'string' ? last : '';
    if (context === mcpLogContext && level === 'log') return;
    this.entries.push({ seq: ++this.seq, at: Date.now(), level, text: text.slice(0, 4096), context });
    if (this.entries.length > recentLogLimit) this.entries.shift();
  }
}
