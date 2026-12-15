import { ConsoleLogger } from '@nestjs/common';

export class RecentLogs extends ConsoleLogger {
  private readonly entries: string[] = [];

  override log(message: unknown, ...args: unknown[]) {
    this.record(message);
    super.log(message, ...args);
  }

  override warn(message: unknown, ...args: unknown[]) {
    this.record(message);
    super.warn(message, ...args);
  }

  override error(message: unknown, ...args: unknown[]) {
    this.record(message);
    super.error(message, ...args);
  }

  newestFirst() { return this.entries.toReversed(); }

  private record(message: unknown) {
    if (typeof message !== 'string') return;
    this.entries.push(new Date().toISOString() + ' ' + message.slice(0, 4096));
    if (this.entries.length > 200) this.entries.shift();
  }
}
