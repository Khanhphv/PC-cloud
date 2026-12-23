import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Database } from '../src/database';
import { HealthController } from '../src/health.controller';
import { server } from './rental-server';

test('healthz reports the server, a read-only database and a full disk', async (t) => {
  const s = await server(t, { payments: false });
  const check = async () => {
    const response = await fetch(await s.app().getUrl() + '/healthz');
    return [response.status, (await response.text()).trim()];
  };
  assert.deepEqual(await check(), [200, 'ok']);
  const disk = t.mock.method(s.app().get(HealthController), 'freeBytes', () => 1024);
  assert.deepEqual(await check(), [503, 'disk']);
  disk.mock.restore();
  s.app().get(Database).connection.exec('BEGIN'); // không xin được khóa ghi
  assert.deepEqual(await check(), [503, 'database']);
  s.app().get(Database).connection.exec('ROLLBACK');
  assert.deepEqual(await check(), [200, 'ok']);
});
