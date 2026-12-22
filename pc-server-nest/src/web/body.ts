import type { RawBodyRequest } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import { PilotError } from '../pilot/transaction';

export type JsonBody = Record<string, unknown> | undefined;

export function bounded(request: RawBodyRequest<IncomingMessage>, limit = 4096) {
  if ((request.rawBody?.length ?? 0) > limit) throw new PilotError(413, 'request too large');
}

export function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
