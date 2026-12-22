import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, TestContext } from 'node:test';
import { createApp } from '../src/app';
import { Database } from '../src/database';
import { AgentQueries, idleSQL } from '../src/operations/agent-queries';
import { PilotAccounts } from '../src/pilot/pilot-accounts';
import { requireApiToken } from '../src/request-security';
import { Settings } from '../src/settings';

const secret = 'proxy-secret';
const discord = { clientId: 'client', secret: 'secret', webRedirect: 'https://pc.test/pilot/callback' };

function status(run: () => void): number {
  try {
    run();
    return 200;
  } catch (error) {
    return (error as { getStatus(): number }).getStatus();
  }
}

async function server(t: TestContext) {
  const warn = t.mock.method(console, 'warn', () => {});
  const app = await createApp(new Settings('test-api', ':memory:', secret, {}, false, { discord, maxPcsPerOwner: 2 }), false);
  await app.listen(0, '127.0.0.1');
  warn.mock.restore();
  t.after(() => app.close());
  return { app, url: await app.getUrl(), db: app.get(Database).connection as DatabaseSync };
}

const from = (peer: string) => ({ 'X-PC-Cloud-Proxy': secret, 'X-PC-Cloud-Peer': peer });

test('API_TOKEN is accepted over HTTPS or from the server itself, never over plain HTTP', () => {
  const settings = new Settings('test-api', ':memory:', secret);
  const call = (remoteAddress: string, headers: Record<string, string>, own = settings) =>
    status(() => requireApiToken({ headers, socket: { remoteAddress } } as unknown as IncomingMessage, own));
  const bearer = { authorization: 'Bearer test-api' };
  assert.equal(call('203.0.113.7', bearer), 403);
  assert.equal(call('172.17.0.1', bearer), 403, 'Caddy và mọi kết nối qua Docker đều hiện là gateway');
  assert.equal(call('203.0.113.7', { ...bearer, 'x-pc-cloud-proxy': 'sai' }), 403);
  assert.equal(call('172.17.0.1', { ...bearer, 'x-pc-cloud-proxy': secret }), 200);
  assert.equal(call('172.17.0.1', { authorization: 'Bearer sai', 'x-pc-cloud-proxy': secret }), 401);
  // smoke.cjs của deploy.sh gọi trong container: chặn là mọi lần deploy bị quay lại bản cũ.
  for (const local of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    assert.equal(call(local, bearer), 200, local);
    assert.equal(call(local, {}), 401, local);
  }
  // Chạy thử không có Caddy thì chưa đặt bí mật proxy: không có HTTPS nên vẫn nhận.
  assert.equal(call('192.168.1.9', bearer, new Settings('test-api', ':memory:')), 200);
});

test('API_TOKEN in the query string is refused', async (t) => {
  const { url } = await server(t);
  for (const path of ['/api/agents', '/api/report/network', '/api/agents/x/metrics']) {
    assert.equal((await fetch(url + path + '?token=test-api')).status, 401, path);
    assert.equal((await fetch(url + path, { headers: { Authorization: 'Bearer test-api' } })).status, 200, path);
  }
});

test('login endpoints are rate limited per caller', async (t) => {
  const { url, db } = await server(t);
  const count = async (path: string, init: RequestInit, peer: string) => {
    const statuses = await Promise.all(Array.from({ length: 70 }, () =>
      fetch(url + path, { ...init, redirect: 'manual', headers: { ...init.headers, ...from(peer) } }).then((r) => r.status)));
    return statuses.filter((s) => s === 429).length;
  };
  // Sang phút mới giữa chừng thì bộ đếm về 0: thử lại một lần cho chắc.
  const limited = async (...args: Parameters<typeof count>) => (await count(...args)) || count(...args);
  assert.ok(await limited('/pilot/login', {}, '203.0.113.7'));
  assert.ok(Number(db.prepare('SELECT count(*) AS n FROM pilot_web_flow').get()?.n) <= 120, 'bị chặn thì không ghi DB');
  const other = await fetch(url + '/pilot/login', { redirect: 'manual', headers: from('203.0.113.8') });
  assert.equal(other.status, 303, 'người khác không bị ảnh hưởng');
  assert.ok(await limited('/api/v1/pilot/discord', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, '203.0.113.7'));
});

test('admin password lock covers the whole IPv6 /64 of the caller', async (t) => {
  const { url } = await server(t);
  const login = async (peer: string) => (await fetch(url + '/api/web/login', {
    method: 'POST', body: JSON.stringify({ username: 'admin', password: 'sai mat khau' }),
    headers: { ...from(peer), 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
  })).status;
  for (let i = 1; i <= 5; i++) assert.equal(await login('2001:db8:1:2::' + i), 401);
  assert.equal(await login('2001:db8:1:2:ffff::9'), 429);
  assert.equal(await login('2001:db8:1:3::1'), 401, 'mạng khác không bị khóa');
});

test('one Discord account can link a limited number of PCs', async (t) => {
  const { app, db } = await server(t);
  const accounts = app.get(PilotAccounts);
  const claims = [1, 2, 3].map((n) => Buffer.alloc(32, n));
  claims.forEach((claim, i) => {
    db.prepare("INSERT INTO agents(agent_id,hostname) VALUES(?,'pc')").run('pc-' + i);
    db.prepare('INSERT INTO pilot_pcs(agent,install_hash,claim) VALUES(?,?,?)').run('pc-' + i, Buffer.alloc(32, 9 + i), claim);
  });
  const owner = (agent: string) => db.prepare('SELECT owner FROM pilot_pcs WHERE agent=?').get(agent)?.owner;
  accounts.completeWebLogin('200', claims[0]);
  accounts.completeWebLogin('200', claims[1]);
  assert.throws(() => accounts.completeWebLogin('200', claims[2]), /tối đa 2 PC/);
  assert.equal(owner('pc-2'), null);
  accounts.completeWebLogin('200', claims[1]); // đăng nhập lại PC đã có vẫn được
  // Trần vừa hạ xuống dưới số PC đang có: đăng nhập lại PC của mình không phải là thêm PC.
  db.prepare("UPDATE pilot_pcs SET owner='200' WHERE claim=?").run(claims[2]);
  accounts.completeWebLogin('200', claims[0]);
  db.prepare('UPDATE pilot_pcs SET owner=NULL WHERE claim=?').run(claims[2]);
  accounts.completeWebLogin('201', claims[2]);
  assert.equal(owner('pc-2'), '201');
});

test('idle report covers every PC but reads only the requested days', async (t) => {
  const { app, db } = await server(t);
  const now = Math.floor(Date.now() / 1000);
  for (const agent of ['pc-a', 'pc-b']) {
    db.prepare("INSERT INTO agents(agent_id,hostname) VALUES(?,'pc')").run(agent);
    for (const ago of [60, 20 * 86400]) {
      db.prepare('INSERT INTO metrics(agent_id,ts,recv_at,idle_sec) VALUES(?,?,?,600)').run(agent, now - ago, now - ago);
    }
  }
  const queries = app.get(AgentQueries);
  const samples = (rows: Record<string, unknown>[]) => rows.map((r) => [r.agent_id, r.samples]);
  assert.deepEqual(samples(queries.idle('', 5, 14)), [['pc-a', 1], ['pc-b', 1]]);
  assert.deepEqual(samples(queries.idle('pc-b', 5, 14)), [['pc-b', 1]]);
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + idleSQL(false)).all('+7 hours', 300, 86400).map((row) => String(row.detail)).join('\n');
  assert.doesNotMatch(plan, /SCAN m\b/, 'không quét cả bảng metrics');
});

test('config check names the wrong variable and never prints secrets', () => {
  const run = (env: Record<string, string>) =>
    spawnSync(process.execPath, [join(__dirname, '../src/check-config.js')], { env, encoding: 'utf8' });
  const payments = {
    API_TOKEN: 'bi-mat-api', PC_CLOUD_PAYMENTS: '1', PC_CLOUD_PLATFORM_FEE_PERCENT: '12.5', PC_CLOUD_BANK: 'MBBank',
    PC_CLOUD_BANK_ACCOUNT: '0123456789', PC_CLOUD_BANK_ACCOUNT_NAME: 'CONG TY', SEPAY_WEBHOOK_SECRET: 'bi-mat-webhook-16', SEPAY_API_TOKEN: 'bi-mat-sepay',
  };
  const good = run(payments);
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /BẬT, nhận tiền vào MBBank 0123456789/);
  // Phí thật nằm trong bảng fee_rates; % trong .env chỉ là giá trị seed, nói rõ để người vận hành không sửa .env hòng đổi phí.
  assert.match(good.stdout, /theo bảng fee_rates.*12.5% trong cấu hình chỉ dùng khi bảng còn trống/);
  assert.match(run({ API_TOKEN: 'bi-mat-api' }).stdout, /Thanh toán: tắt/);
  const { SEPAY_API_TOKEN: _, ...missing } = payments;
  const bad = run(missing);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /SEPAY_API_TOKEN/);
  assert.equal(run({ API_TOKEN: 'x', PC_CLOUD_MAX_PCS_PER_OWNER: 'abc' }).status, 1);
  for (const { stdout, stderr } of [good, bad]) assert.doesNotMatch(stdout + stderr, /bi-mat/);
});
