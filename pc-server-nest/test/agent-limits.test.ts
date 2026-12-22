import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentQuota, maxMessageBytes } from '../src/agent-quota';
import { Database } from '../src/database';
import { MetricsRetention } from '../src/metrics-retention';
import { Settings } from '../src/settings';
import { Telemetry } from '../src/telemetry';

const minute = 60_000;

test('normal agent traffic, including a full backlog after an outage, is never dropped', () => {
  const quota = new AgentQuota(() => assert.fail('không được cảnh báo'));
  let now = 1_000_000;
  // Nối lại sau khi mất mạng: hàng đợi đầy 2000 message (pc-agent/main.go newOutbox) và 300 lô log.
  for (let i = 0; i < 2000; i++) assert.ok(quota.receive('a', 700, now) && quota.store('a', 'metrics', 700, now));
  for (let i = 0; i < 300; i++) assert.ok(quota.receive('a', 20_000, now) && quota.store('a', 'agent.log', 20_000, now));
  // Rồi chạy đều 3 ngày: metrics 15s, health 8s, log 2s, test mạng 2h.
  for (let second = 0; second < 3 * 86400; second++, now += 1000) {
    if (second % 15 === 0) assert.ok(quota.receive('a', 900, now) && quota.store('a', 'metrics', 900, now));
    if (second % 8 === 0) assert.ok(quota.receive('a', 200, now) && quota.store('a', 'host.health', 200, now));
    if (second % 2 === 0) assert.ok(quota.receive('a', 1000, now) && quota.store('a', 'agent.log', 1000, now));
    if (second % 7200 === 0) assert.ok(quota.receive('a', 3000, now) && quota.store('a', 'network', 3000, now));
  }
});

test('a flooding agent stores a bounded amount per day and does not affect other agents', () => {
  const warned: string[] = [];
  const quota = new AgentQuota((agent) => warned.push(agent));
  const stored = { metrics: 0, network: 0 };
  // Dội liên tục 1 ngày: message to nhất cho phép, rồi message bé xíu.
  for (const size of [maxMessageBytes, 1]) {
    for (let now = 0; now < 1440 * minute; now += minute / 6) {
      for (const type of ['metrics', 'network'] as const) {
        for (let i = 0; i < 20; i++) if (quota.store('evil' + size, type, size, now)) stored[type] += Math.max(size, 512);
      }
    }
  }
  assert.ok(stored.metrics < 2 * 21e6, `metrics ${stored.metrics}`);
  assert.ok(stored.network < 2 * 1.2e6, `network ${stored.network}`);
  assert.ok(warned.length >= 2 && warned.length <= 2 * 145, `cảnh báo tối đa 1 lần/10 phút, có ${warned.length}`);
  assert.ok(quota.store('good', 'metrics', 700, 0));
});

test('oversized telemetry is refused, control messages are not limited by the storage quota', () => {
  const quota = new AgentQuota();
  for (const type of ['metrics', 'network', 'hello', 'host.status']) assert.equal(quota.store('a', type, maxMessageBytes + 1, 0), false, type);
  while (quota.store('a', 'metrics', 60_000, 0));
  for (const type of ['host.health', 'pilot.lease-ack', 'sunshine.pair.result', 'agent.update-status', 'hello']) {
    assert.ok(quota.store('a', type, 300, 0), type);
  }
});

test('too much raw traffic is refused before parsing and recovers with time', () => {
  const quota = new AgentQuota();
  let accepted = 0;
  while (quota.receive('a', 1 << 20, 0)) accepted++;
  assert.ok(accepted >= 10 && accepted <= 64, String(accepted));
  assert.equal(quota.receive('a', 1 << 20, 0), false);
  assert.ok(quota.receive('a', 1 << 20, minute));
});

function telemetry() {
  const database = new Database(new Settings('test-api', ':memory:'));
  return { database, db: database.connection, telemetry: new Telemetry(database) };
}

test('metrics older than 30 days are deleted in small batches, newer ones and network tests stay', () => {
  const { database, db } = telemetry();
  const now = 1_800_000_000;
  const day = 86400;
  const insert = db.prepare('INSERT INTO metrics(agent_id,ts,recv_at) VALUES(?,?,?)');
  for (let i = 0; i < 25; i++) insert.run('a', now - 40 * day, now - 40 * day + i);
  // Gửi bù: đo từ lâu nhưng server vừa nhận thì tính theo lúc nhận.
  insert.run('a', now - 60 * day, now - day);
  insert.run('b', now - 29 * day, now - 29 * day);
  insert.run('b', now, now);
  db.prepare('INSERT INTO network_tests(agent_id,ts) VALUES(?,?)').run('a', now - 400 * day);
  const retention = new MetricsRetention(database);
  assert.equal(retention.prune(now, 10), 10);
  assert.equal(retention.prune(now, 10), 10);
  assert.equal(retention.prune(now, 10), 5);
  assert.equal(retention.prune(now, 10), 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM metrics').get()!.n, 3);
  assert.equal(db.prepare('SELECT count(*) AS n FROM network_tests').get()!.n, 1);
  database.onApplicationShutdown();
});

test('timestamps from the future are stored as the time received', () => {
  const { database, db, telemetry: store } = telemetry();
  const now = Math.floor(Date.now() / 1000);
  store.receive('a', { type: 'metrics', ts: now + 10 * 365 * 86400, data: {} }, '');
  store.receive('a', { type: 'network', ts: now + 10 * 365 * 86400, data: {} }, '');
  store.receive('a', { type: 'metrics', ts: now - 3600, data: {} }, '');
  const ts = (table: string) => db.prepare(`SELECT ts FROM ${table} ORDER BY id`).all().map((row) => Number(row.ts));
  assert.ok(Math.abs(ts('metrics')[0] - now) <= 1);
  assert.ok(Math.abs(ts('network_tests')[0] - now) <= 1);
  assert.equal(ts('metrics')[1], now - 3600, 'gửi bù giữ nguyên thời điểm đo');
  database.onApplicationShutdown();
});
