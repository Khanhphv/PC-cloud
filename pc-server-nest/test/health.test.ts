import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import { test } from 'node:test';
import { Logger } from '@nestjs/common';
import { Database } from '../src/database';
import { HealthController } from '../src/health.controller';
import { Settings } from '../src/settings';
import { server } from './rental-server';

test('healthz reports the server, a read-only database and a full disk', async (t) => {
  const s = await server(t, { payments: false });
  const check = async () => {
    const response = await fetch(await s.app().getUrl() + '/healthz');
    return [response.status, (await response.text()).trim()];
  };
  assert.deepEqual(await check(), [200, 'ok']);
  const errors = t.mock.method(Logger.prototype, 'error', () => undefined);
  const disk = t.mock.method(s.app().get(HealthController), 'freeBytes', () => 1024);
  assert.deepEqual(await check(), [503, 'disk']);
  assert.deepEqual(await check(), [503, 'disk']);
  assert.equal(errors.mock.callCount(), 1, 'gọi liên tục không làm đầy log');
  disk.mock.restore();
  s.app().get(Database).connection.exec('BEGIN'); // không xin được khóa ghi
  assert.deepEqual(await check(), [503, 'database']);
  s.app().get(Database).connection.exec('ROLLBACK');
  assert.deepEqual(await check(), [200, 'ok']);
  if (process.getuid?.()) { // root ghi được cả file chỉ đọc
    const path = s.app().get(Settings).databasePath;
    chmodSync(path, 0o444);
    assert.deepEqual(await check(), [503, 'database']);
    chmodSync(path, 0o644);
  }
});
