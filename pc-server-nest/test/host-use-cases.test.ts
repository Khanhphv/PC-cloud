import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Database } from '../src/database';
import { pairingSchemaV1 } from '../src/schema';
import { Settings } from '../src/settings';
import { HostsSqlite } from '../src/hosts/hosts-sqlite';
import { HostHealth, mergeHealth } from '../src/hosts/host-directory.use-case';
import { deviceTokenHash, EnrollClientDevice } from '../src/hosts/client-device.use-case';
import { IssueHeadscaleKey } from '../src/hosts/issue-headscale-key.use-case';
import { publicAddress } from '../src/hosts/public-address';
import { HostConnection, UpdateHostStatus } from '../src/hosts/update-host-status.use-case';

test('host status prefers direct access and requests Headscale only when usable', async () => {
  let installed = 0;
  let direct = true;
  const saved: HostConnection[] = [];
  const update = new UpdateHostStatus({
    latestStunAddress: () => '',
    saveStatus: (_id, _status, _checked, connection) => { saved.push(connection); },
  }, async () => direct);
  const status = { sunshine: { running: true }, tailscale: { ip: '100.64.0.8' } };
  const input = {
    agentId: 'host', peer: '1.1.1.1', signal: new AbortController().signal,
    requestSetup: () => { installed++; },
  };
  await update.execute({ ...input, status });
  assert.equal(saved.at(-1)?.mode, 'public');
  assert.equal(saved.at(-1)?.address, input.peer);
  direct = false;
  await update.execute({ ...input, status });
  assert.equal(saved.at(-1)?.mode, 'tailscale');
  assert.equal(saved.at(-1)?.address, status.tailscale.ip);
  await update.execute({
    ...input, status: { sunshine: status.sunshine, firewall: { checked: true, open: false } },
  });
  assert.equal(saved.at(-1)?.mode, 'none');
  await update.execute({ ...input, status: { sunshine: { running: false } } });
  assert.equal(installed, 0);
  await update.execute({ ...input, status: { sunshine: status.sunshine } });
  assert.equal(saved.at(-1)?.mode, 'none');
  assert.equal(installed, 1);
  await assert.rejects(update.execute({ ...input, status: { sunshine: { port: 65536 } } }));
});

test('a superseded public probe cannot overwrite later host status or request setup', async () => {
  const saved: HostConnection[] = [];
  let installed = 0;
  const abort = new AbortController();
  let resolve!: (open: boolean) => void;
  const probe = new Promise<boolean>((done) => { resolve = done; });
  const update = new UpdateHostStatus({
    latestStunAddress: () => '',
    saveStatus: (_id, _status, _checked, connection) => { saved.push(connection); },
  }, () => probe);
  const input = {
    agentId: 'host', peer: '1.1.1.1', signal: abort.signal,
    status: { sunshine: { running: true } }, requestSetup: () => { installed++; },
  };
  const pending = update.execute(input);
  abort.abort();
  await update.execute({
    ...input, peer: '', signal: new AbortController().signal,
    status: { ...input.status, tailscale: { ip: '100.64.0.9' } },
  });
  resolve(false);
  await pending;
  assert.deepEqual(saved.map(({ mode, address }) => [mode, address]), [['tailscale', '100.64.0.9']]);
  assert.equal(installed, 0);
});

test('host status uses a public STUN IP only when the observed peer is unavailable', async () => {
  let stun = '8.8.4.4';
  let open = true;
  const reads: string[] = [];
  const probes: [string, number][] = [];
  const saved: HostConnection[] = [];
  const store = {
    latestStunAddress: (id: string) => { reads.push(id); return stun; },
    saveStatus: (_id: string, _status: object, _checked: number, connection: HostConnection) => {
      saved.push(connection);
    },
  };
  const update = new UpdateHostStatus(store, async (ip, port) => {
    probes.push([ip, port]);
    return open;
  });
  const input = {
    agentId: 'host', peer: '172.18.0.2', signal: new AbortController().signal,
    status: { sunshine: { running: true, port: 48089 }, tailscale: { ip: '100.64.0.8' } },
    requestSetup: () => assert.fail('Tailscale is already installed'),
  };

  await update.execute(input);
  assert.deepEqual(probes, [['8.8.4.4', 48089]]);
  assert.deepEqual(saved.at(-1), {
    mode: 'public', address: '8.8.4.4', detail: { public_ip: '8.8.4.4', public_tcp_48089: 'open' },
  });
  open = false;
  await update.execute({ ...input, peer: '1.1.1.1' });
  assert.deepEqual(reads, ['host']);
  assert.deepEqual(probes.at(-1), ['1.1.1.1', 48089]);
  assert.equal(saved.at(-1)?.mode, 'tailscale');
  await update.execute(input);
  assert.deepEqual(probes.at(-1), ['8.8.4.4', 48089]);
  assert.equal(saved.at(-1)?.address, '100.64.0.8');

  const before = probes.length;
  for (stun of ['127.0.0.1', '::ffff:7f00:1', '192.168.1.5', '100.64.0.8', '203.0.113.8', 'sunshine.test']) {
    await update.execute(input);
    assert.equal(saved.at(-1)?.mode, 'tailscale');
  }
  assert.equal(probes.length, before);
});

test('blank health keeps the last good reading only until it expires', () => {
  const good: HostHealth = { uuid: 'u', api_ok: true, port: 47989, received: 1_000, desktop: true, pilot_lease_gate: true };
  const blank = (received: number): HostHealth => ({
    uuid: '', api_ok: false, port: 0, received, desktop: false, pilot_lease_gate: false,
  });
  // Rỗng liên tiếp mỗi 8s: giữ lần đo tốt cùng mốc thời gian cũ, tới 25s thì nhận là hỏng thật.
  let current = good;
  for (const at of [9_000, 17_000, 25_999]) {
    current = mergeHealth(current, blank(at));
    assert.equal(current, good);
  }
  assert.deepEqual(mergeHealth(current, blank(26_000)), blank(26_000));

  assert.deepEqual(mergeHealth(undefined, blank(1)), blank(1), 'chưa có lần đo tốt nào');
  assert.deepEqual(mergeHealth(blank(1), blank(2)), blank(2));
  const unpatched = { ...good, received: 2_000, pilot_lease_gate: false };
  assert.equal(mergeHealth(good, unpatched), unpatched, 'đọc được API thì lấy ngay kết quả mới');
});

test('public TCP checks reject local, private, carrier NAT and invalid peers', () => {
  for (const ip of ['::1', '::ffff:127.0.0.1', 'fe80::1', '192.168.1.1', '100.127.2.1', 'localhost', '2001:db8::1', '3fff::1']) {
    assert.equal(publicAddress(ip), '');
  }
  assert.equal(publicAddress('::ffff:1.1.1.1'), '1.1.1.1');
});

test('SQLite returns the latest nonempty STUN observation for the same agent', (t) => {
  const settings = new Settings('api', ':memory:');
  const database = new Database(settings);
  t.after(() => database.onApplicationShutdown());
  const hosts = new HostsSqlite(database, settings);
  const add = database.connection.prepare('INSERT INTO network_tests(agent_id,ts,public_ip) VALUES(?,?,?)');
  add.run('host', 120, '1.1.1.1');
  add.run('host', 110, '8.8.8.8'); // Backfill can arrive after the latest observation.
  add.run('host', 120, '8.8.4.4');
  add.run('host', 130, '');
  add.run('other-host', 140, '9.9.9.9');

  assert.equal(hosts.latestStunAddress('host'), '8.8.4.4');
  assert.equal(hosts.latestStunAddress('missing'), '');
});

test('enrollment rate limits a peer and validates request size before writing', () => {
  let writes = 0;
  const enroll = new EnrollClientDevice({ enroll: () => { writes++; return true; } });
  const form = {
    peer: 'client', body: { client_id: '00000000-0000-4000-8000-000000000001', name: 'PC' },
    authorization: 'Bearer ' + 'ab'.repeat(32),
  };
  assert.equal(enroll.execute({ ...form, bodySize: 2049 }), 'invalid');
  for (let count = 1; count < 30; count++) {
    assert.equal(enroll.execute({ ...form, bodySize: 80 }), 'enrolled');
  }
  assert.equal(enroll.execute({ ...form, bodySize: 80 }), 'rate-limited');
  assert.equal(writes, 29);
});

test('revoking a grant while Headscale issues a key prevents returning that key', async () => {
  let granted = true;
  const issue = new IssueHeadscaleKey({
    deviceId: () => 'client',
    hostMode: () => granted ? 'tailscale' : undefined,
    minimumClientVersion: () => undefined,
  }, {
    available: true,
    issue: async () => {
      granted = false;
      return { login_server: 'https://headscale.test', auth_key: 'pool-test-key' };
    },
  });
  assert.deepEqual(await issue.execute('host', 'Bearer ' + 'ab'.repeat(32)), { status: 'denied' });
});

test('enrollment records the app version without ever refusing a device for it', (t) => {
  const settings = new Settings('api', ':memory:');
  const database = new Database(settings);
  t.after(() => database.onApplicationShutdown());
  const enroll = new EnrollClientDevice(new HostsSqlite(database, settings));
  const client = '00000000-0000-4000-8000-000000000001';
  const open = (version?: string, token = 'ab') => enroll.execute({
    peer: 'p', body: { client_id: client, name: 'Player' }, bodySize: 80, authorization: 'Bearer ' + token.repeat(32), version,
  });
  const stored = () => database.connection.prepare('SELECT app_version FROM clients WHERE client_id=?').get(client)?.app_version;
  assert.equal(open('0.4.2'), 'enrolled');
  assert.equal(stored(), '0.4.2');
  assert.equal(open('0.4.3'), 'enrolled');
  assert.equal(stored(), '0.4.3', 'mở lại sau khi cập nhật');
  assert.equal(open('9.9.9', 'cd'), 'denied');
  assert.equal(stored(), '0.4.3', 'token khác không ghi đè được');
  for (const version of [undefined, 'dev', '1.2.3<script>', 'x'.repeat(5000)]) {
    assert.equal(open(version), 'enrolled');
    assert.equal(stored(), '');
  }
});

test('SQLite adds the app version column to a production database once', (t) => {
  const settings = new Settings('api', ':memory:');
  const database = new Database(settings);
  t.after(() => database.onApplicationShutdown());
  const db = database.connection;
  db.exec(pairingSchemaV1 + 'ALTER TABLE pair_attempts ADD COLUMN moonlight_result TEXT; PRAGMA user_version=2');
  const digest = deviceTokenHash('Bearer ' + 'ab'.repeat(32))!;
  // Câu enroll của bản server trước: phải còn chạy được sau khi thêm cột, để quay lại bản cũ được.
  const previous = () => db.prepare(`INSERT INTO clients(client_id,name,token_hash,created_at,last_seen) VALUES('client','Player',?,0,0)
    ON CONFLICT(client_id) DO UPDATE SET last_seen=1`).run(digest).changes;
  assert.equal(previous(), 1);
  assert.equal(new HostsSqlite(database, settings).enroll('client', 'Player', digest, '0.4.3'), true);
  new HostsSqlite(database, settings);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 2, 'bản trước chỉ nhận 2');
  assert.equal(previous(), 1);
  assert.equal(db.prepare('SELECT app_version FROM clients').get()?.app_version, '0.4.3');
});

test('SQLite migrates Go pairing schema v1 and keeps enrolled clients and grants', (t) => {
  const settings = new Settings('api', ':memory:');
  const database = new Database(settings);
  t.after(() => database.onApplicationShutdown());
  const db = database.connection;
  db.exec(pairingSchemaV1);
  const digest = deviceTokenHash('Bearer ' + 'ab'.repeat(32))!;
  db.prepare('INSERT INTO clients(client_id,name,token_hash,created_at,last_seen) VALUES(?,?,?,?,?)')
    .run('client', 'Player', digest, 0, 0);
  db.exec(`
    INSERT INTO agents(agent_id,connect_mode) VALUES('agent','tailscale');
    INSERT INTO client_host_access(client_id,agent_id,granted_at) VALUES('client','agent',0);
    INSERT INTO pair_attempts(attempt_id,client_id,agent_id,created_at,updated_at,status)
    VALUES('attempt','client','agent',0,0,'pending');
  `);

  const hosts = new HostsSqlite(database, settings);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 2);
  assert.equal(hosts.deviceId(digest), 'client');
  assert.equal(hosts.hostMode('client', 'agent'), 'tailscale');
  assert.equal(db.prepare('SELECT moonlight_result FROM pair_attempts').get()?.moonlight_result, null);
  assert.equal(db.prepare('SELECT app_version FROM clients').get()?.app_version, null, 'thiết bị cũ: chưa biết phiên bản');
  assert.equal(new HostsSqlite(database, settings).hostMode('client', 'agent'), 'tailscale');
});

test('a host signed in to another Tailscale network is not offered to renters', async () => {
  const saved: HostConnection[] = [];
  let setups = 0;
  let left = 0;
  const update = new UpdateHostStatus({
    latestStunAddress: () => '', saveStatus: (_id, _status, _checked, connection) => { saved.push(connection); },
  }, async () => false, 'https://hs.example.com');
  const mode = async (control_url?: unknown) => {
    await update.execute({
      agentId: 'host', peer: '', signal: new AbortController().signal, requestSetup: () => { setups++; }, network: (state) => { if (state === 'other') left++; },
      status: { sunshine: { running: true }, tailscale: { ip: '100.127.99.121', control_url } },
    });
    return [saved.at(-1)!.mode, saved.at(-1)!.detail.tailnet];
  };
  assert.deepEqual(await mode('https://controlplane.tailscale.com'), ['none', 'other']);
  assert.equal(setups, 0, 'không tự kéo máy của chủ ra khỏi mạng riêng của họ');
  assert.deepEqual(await mode('https://hs.example.com/'), ['tailscale', undefined]);
  assert.deepEqual(await mode('https://hs.example.com:8443'), ['tailscale', undefined], 'PC join bằng cổng cũ vẫn đúng mạng');
  assert.equal(left, 1);
  // Agent cũ hoặc không đọc được: giữ như trước.
  for (const unknown of [undefined, '', 'rác', 5]) assert.deepEqual(await mode(unknown), ['tailscale', undefined]);
  assert.equal(left, 1, 'không đọc được thì không kết luận gì');
});

test('a superseded check or an open public port never reports another Tailscale network', async () => {
  const reports: unknown[] = [];
  const run = (open: boolean, abort = false) => {
    const controller = new AbortController();
    return new UpdateHostStatus({ latestStunAddress: () => '', saveStatus: () => {} }, async () => {
      if (abort) controller.abort();
      return open;
    }, 'https://hs.example.com').execute({
      agentId: 'host', peer: '8.8.8.8', signal: controller.signal, requestSetup: () => {}, network: (state) => { reports.push(state); },
      status: { sunshine: { running: true }, tailscale: { ip: '100.127.99.121', control_url: 'https://controlplane.tailscale.com' } },
    });
  };
  await run(false, true);
  assert.deepEqual(reports, [], 'lượt bị hủy không được kết luận');
  await run(true);
  await run(false);
  assert.deepEqual(reports, [undefined, 'other']);
});
