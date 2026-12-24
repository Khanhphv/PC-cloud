import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { createApp } from '../src/app';
import { Database } from '../src/database';
import { Settings } from '../src/settings';
import { Telemetry } from '../src/telemetry';
import { issueAgentToken } from './agent-auth';

function databasePath(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'pc-server-nest-'));
  const database = join(dir, 'telemetry.db');
  return { database, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

// ws URL → file DB của server đó, để connect() cấp token agent.
const databases = new Map<string, string>();

async function runningServer(
  t: TestContext,
  settings = (database: string) => new Settings('test-api', database),
) {
  const file = databasePath(t);
  const app = await createApp(settings(file.database), false);
  let db: DatabaseSync | undefined;
  // Kết nối test mở thêm, đóng trước khi xóa thư mục: Windows không xóa được file đang mở.
  const opened: DatabaseSync[] = [];
  t.after(async () => {
    db?.close();
    opened.forEach((extra) => extra.close());
    await app.close();
    file.remove();
  });
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
  db = new DatabaseSync(file.database, { readOnly: true });
  const ws = url.replace('http:', 'ws:') + '/ws';
  databases.set(ws, file.database);
  return { url, ws, db, path: file.database, opened };
}

function payload(type: string, data: object) {
  return JSON.stringify({ type, agent_id: 'untrusted-id', ts: 123, data });
}

async function eventually(check: () => void | Promise<void>) {
  const deadline = Date.now() + 8000;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await delay(50);
    }
  }
}

async function connect(ws: string, id: string, headers: Record<string, string> = {}) {
  const token = issueAgentToken(databases.get(ws)!, id);
  const socket = new WebSocket(ws, { headers: { ...headers, Authorization: 'Bearer ' + token, 'X-Agent-ID': id } });
  await once(socket, 'open');
  return socket;
}

async function upgradeStatus(url: string, target: string, headers: Record<string, string>) {
  return new Promise<number | undefined>((resolve, reject) => {
    const req = request(url + target, {
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version': '13',
        ...headers,
      },
    }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('upgrade', (_res, socket) => {
      socket.destroy();
      reject(new Error('Unexpected WebSocket upgrade'));
    });
    req.on('error', reject);
    req.end();
  });
}

test('telemetry uses the authenticated ID and keeps the existing SQLite field layout', (t) => {
  const file = databasePath(t);
  const database = new Database(new Settings('test-api', file.database));
  const store = new Telemetry(database);
  const db = new DatabaseSync(file.database, { readOnly: true });
  t.after(() => {
    db.close();
    database.onApplicationShutdown();
    file.remove();
  });

  const receive = (type: string, data: object) => {
    store.receive('host-01', JSON.parse(payload(type, data)), '127.0.0.1');
  };
  receive('hello', {
    agent_version: '0.1',
    machine: { hostname: 'test-machine', ram_total_mb: 16384 },
    gpus: [{ name: 'iGPU' }, { name: 'discrete', vendor: 'AMD', encoder: 'AMF' }],
  });
  receive('metrics', { cpu_pct: 32, idle_sec: -1, gpus: [{ enc_sessions: 2 }] });
  receive('network', { public_ip: '203.0.113.20', isp: 'test', port_preserved: true });
  const [agent] = store.listAgents();
  assert.equal(agent.agent_id, 'host-01');
  assert.equal(agent.gpu, 'discrete');
  assert.equal(agent.ram_mb, 16384);
  assert.equal(db.prepare('SELECT ts FROM metrics').get()?.ts, 123);
  assert.equal(db.prepare('SELECT enc_sessions FROM metrics').get()?.enc_sessions, 2);
  assert.equal(db.prepare('SELECT port_preserved FROM network_tests').get()?.port_preserved, 1);

  receive('hello', { machine: { hostname: 'renamed' } });
  assert.equal(store.listAgents().length, 1);
  assert.equal(store.listAgents()[0].hostname, 'renamed');
  assert.equal(store.listAgents()[0].first_seen, agent.first_seen);

  assert.throws(() => receive('agent.log', { lines: Array(501).fill('overflow') }));
  assert.throws(() => receive('agent.log', { lines: ['valid', 123] }));
  assert.equal(db.prepare('SELECT count(*) AS total FROM device_logs').get()?.total, 0);
  const prefix = 'a'.repeat(4095);
  receive('agent.log', { lines: [prefix + 'ế'] });
  assert.equal(db.prepare('SELECT line FROM device_logs').get()?.line, prefix);
  for (let i = 0; i < 10; i++) receive('agent.log', { lines: Array(500).fill('latest') });
  assert.equal(db.prepare('SELECT count(*) AS total FROM device_logs').get()?.total, 5000);
  assert.equal(db.prepare('SELECT line FROM device_logs ORDER BY id LIMIT 1').get()?.line, 'latest');
});

test('WebSocket requires the per-agent token of that agent and API uses a separate token', async (t) => {
  const { url, path } = await runningServer(t);
  const auth = { Authorization: 'Bearer ' + issueAgentToken(path, 'a') };
  const expired = { Authorization: 'Bearer ' + issueAgentToken(path, 'a', -10) };
  assert.equal(await upgradeStatus(url, '/ws', { 'X-Agent-ID': 'a' }), 401);
  assert.equal(await upgradeStatus(url, '/ws', { Authorization: 'Bearer test-agent', 'X-Agent-ID': 'a' }), 401, 'không còn token dùng chung');
  assert.equal(await upgradeStatus(url, '/ws', { ...auth, 'X-Agent-ID': 'b' }), 401, 'token của agent khác');
  assert.equal(await upgradeStatus(url, '/ws', { ...expired, 'X-Agent-ID': 'a' }), 401, 'token hết hạn');
  assert.equal(await upgradeStatus(url, '/ws', auth), 400);
  assert.equal(await upgradeStatus(url, '/ws', { ...auth, 'X-Agent-ID': 'a b' }), 400);
  assert.equal(await upgradeStatus(url, '/other', { ...auth, 'X-Agent-ID': 'a' }), 404);
  assert.equal(await upgradeStatus(url, '/ws', { ...auth, 'X-Agent-ID': 'a', Origin: 'http://other.test' }), 403);
  assert.equal((await fetch(url + '/api/agents', { headers: auth })).status, 401);
  const api = await fetch(url + '/api/agents', { headers: { Authorization: 'Bearer test-api' } });
  assert.equal(api.status, 200);
  assert.deepEqual(await api.json(), []);
});

test('invalid messages do not disconnect agents and replacing a socket preserves online status', async (t) => {
  const { url, ws } = await runningServer(t);
  const list = async () => (await fetch(url + '/api/agents', {
    headers: { Authorization: 'Bearer test-api' },
  })).json();

  const old = await connect(ws, 'host-01');
  old.send('bad JSON');
  old.send(payload('hello', { machine: { hostname: 'old' } }));
  await eventually(async () => {
    const [agent] = await list();
    assert.equal(agent.hostname, 'old');
    assert.equal(agent.online, true);
  });

  const disconnected = once(old, 'close');
  const replacement = await connect(ws, 'host-01');
  await disconnected;
  replacement.send(payload('hello', { machine: { hostname: 'new' } }));
  await eventually(async () => {
    const [agent] = await list();
    assert.equal(agent.agent_id, 'host-01');
    assert.equal(agent.hostname, 'new');
    assert.equal(agent.online, true);
  });

  const closed = once(replacement, 'close');
  replacement.close();
  await closed;
  await eventually(async () => assert.equal((await list())[0].online, false));
});

test('WebSocket closes on a message exceeding the agent payload limit', async (t) => {
  const { ws } = await runningServer(t);
  const socket = await connect(ws, 'host-01');
  const closed = once(socket, 'close');
  socket.send(Buffer.alloc((1 << 20) + 1));
  const [code] = await closed;
  assert.equal(code, 1009);
});

test('a flooding agent cannot fill the database and stays connected for control messages', async (t) => {
  const { ws, db } = await runningServer(t);
  const evil = await connect(ws, 'evil');
  const big = payload('metrics', { junk: 'a'.repeat(900_000) });
  const medium = payload('metrics', { junk: 'a'.repeat(60_000) });
  for (let i = 0; i < 20; i++) evil.send(big);
  for (let i = 0; i < 300; i++) evil.send(medium);
  // Message điều khiển gửi sau cùng vẫn được xử lý. Gửi lại như agent thật: 36 MB ở trên vượt hạn mức 32 MB, phần còn
  // dư tùy tốc độ máy nên có lúc không đủ cho một message, phải chờ hạn mức hồi lại.
  await eventually(() => {
    evil.send(payload('hello', { machine: { hostname: 'evil-pc' } }));
    assert.equal(db.prepare("SELECT hostname FROM agents WHERE agent_id='evil'").get()?.hostname, 'evil-pc');
  });
  const stored = Number(db.prepare("SELECT coalesce(sum(length(raw)),0) AS bytes FROM metrics").get()!.bytes);
  assert.ok(stored > 0 && stored <= 8.5e6, `đã lưu ${stored} byte`);
  assert.equal(evil.readyState, WebSocket.OPEN);

  const good = await connect(ws, 'good');
  good.send(payload('metrics', { cpu_pct: 5 }));
  await eventually(() => assert.equal(db.prepare("SELECT count(*) AS n FROM metrics WHERE agent_id='good'").get()!.n, 1));
});

const simulator = process.env.PC_SIMULATOR_BIN;
test('unchanged Go simulator sends backfill and live telemetry to NestJS', { skip: !simulator }, async (t) => {
  const { url, ws, db, path } = await runningServer(t);
  const tokens = join(dirname(path), 'sim-tokens.json');
  writeFileSync(tokens, JSON.stringify({ 'sim-tiem1-pc01': issueAgentToken(path, 'sim-tiem1-pc01') }));
  const child = spawn(simulator!, [
    '-server', ws, '-tokens', tokens, '-venues', '1', '-machines', '1',
    '-backfill', '10s', '-backfill-step', '5s', '-interval', '1s',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
  const exited = once(child, 'exit');
  try {
    await Promise.race([
      eventually(() => {
        assert.equal(db.prepare('SELECT agent_id FROM agents').get()?.agent_id, 'sim-tiem1-pc01');
        assert.ok(Number(db.prepare('SELECT count(*) AS total FROM metrics').get()?.total) >= 3);
        assert.equal(db.prepare('SELECT count(*) AS total FROM network_tests').get()?.total, 1);
        assert.ok(Number(db.prepare('SELECT count(*) AS total FROM device_logs').get()?.total) >= 1);
      }),
      exited.then(() => assert.fail('Simulator exited early: ' + stderr)),
    ]);
    const auth = { Authorization: 'Bearer test-api' };
    const agent = url + '/api/agents/sim-tiem1-pc01';
    const metrics = await fetch(agent + '/metrics?hours=1', { headers: auth });
    assert.equal(metrics.status, 200);
    assert.ok((await metrics.json()).length >= 3);
    const testNetwork = await fetch(agent + '/network-test', { method: 'POST', headers: auth });
    assert.equal(testNetwork.status, 200);
    await eventually(() => {
      assert.equal(db.prepare("SELECT count(*) AS total FROM network_tests WHERE trigger='server'").get()?.total, 1);
    });
    assert.equal((await fetch(url + '/api/report/network', { headers: auth })).status, 200);
  } finally {
    child.kill('SIGINT');
    await exited;
  }
});

test('agent setup is sent once per secure socket and records the Headscale address', async (t) => {
  const { ws, db } = await runningServer(t, (path) => new Settings(
    'test-api', path, 'proxy-secret',
    { loginServer: 'https://headscale.test:8443', hostKey: 'host-key' },
  ));
  const connectHost = (headers: Record<string, string>) => connect(ws, 'host-01', headers);
  const hello = payload('hello', { machine: { hostname: 'test-machine' } });
  const needsSetup = payload('host.status', { stage: 'ready', sunshine: { running: true } });
  const heartbeat = async (socket: WebSocket) => {
    const pong = once(socket, 'pong');
    socket.ping();
    await pong;
  };

  const insecure = await connectHost({ 'X-Forwarded-Proto': 'https' });
  const insecureMessages: unknown[] = [];
  insecure.on('message', (data) => insecureMessages.push(data));
  insecure.send(hello);
  insecure.send(needsSetup);
  await heartbeat(insecure);
  assert.deepEqual(insecureMessages, []);
  assert.equal(db.prepare('SELECT connect_mode FROM agents').get()?.connect_mode, 'none');

  const secure = await connectHost({ 'X-PC-Cloud-Proxy': 'proxy-secret', 'X-PC-Cloud-Peer': '127.0.0.1' });
  const commands: unknown[] = [];
  secure.on('message', (data) => commands.push(JSON.parse(data.toString())));
  secure.send(needsSetup);
  secure.send(needsSetup);
  await heartbeat(secure);
  assert.deepEqual(commands, [{
    type: 'tailscale.setup', data: { auth_key: 'host-key', login_server: 'https://headscale.test:8443' },
  }]);
  secure.send(payload('host.status', {
    sunshine: { running: true }, tailscale: { ip: '100.64.0.5' },
  }));
  await heartbeat(secure);
  const host = db.prepare('SELECT connect_mode, connect_addr FROM agents').get();
  assert.equal(host?.connect_mode, 'tailscale');
  assert.equal(host?.connect_addr, '100.64.0.5');
});

test('HTTP client enrollment and Headscale key use TLS, device grants and update policy', async (t) => {
  const { url, path, opened } = await runningServer(t, (database) => new Settings(
    'test-api', database, 'proxy-secret',
    { loginServer: 'https://headscale.test:8443/', clientApiKey: 'upstream-api-key', clientUserId: '42' },
  ));
  const sqlite = new DatabaseSync(path);
  opened.push(sqlite);
  const fetchHTTP = globalThis.fetch;
  const upstreamCalls: { target: string; options: RequestInit | undefined }[] = [];
  let upstreamResponse = () => Response.json({ preAuthKey: { key: 'one-use-key', reusable: false } });
  t.mock.method(globalThis, 'fetch', async (input: string, options?: RequestInit) => {
    if (input.startsWith('https://headscale.test:8443/')) {
      upstreamCalls.push({ target: input, options });
      return upstreamResponse();
    }
    return fetchHTTP(input, options);
  });

  const auth = 'Bearer ' + 'ab'.repeat(32);
  const proxy = { 'X-PC-Cloud-Proxy': 'proxy-secret', 'X-PC-Cloud-Peer': '127.0.0.1' };
  const id = '00000000-0000-4000-8000-000000000001';
  const enroll = (authorization: string, secure = true) => fetchHTTP(url + '/api/v1/clients/enroll', {
    method: 'POST',
    headers: { ...(secure ? proxy : {}), Authorization: authorization, 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: id, name: 'Player' }),
  });
  const request = async (host: string, {
    authorization = auth, secure = true, version = '1.2.3',
  } = {}) => {
    const response = await fetchHTTP(url + '/api/v1/hosts/' + host + '/headscale-key', {
      method: 'POST',
      headers: {
        ...(secure ? proxy : { 'X-Forwarded-Proto': 'https' }),
        Authorization: authorization,
        'X-PC-Cloud-Version': version,
      },
    });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response;
  };

  assert.equal((await enroll(auth, false)).status, 403);
  assert.equal((await enroll(auth)).status, 204);
  assert.equal((await enroll(auth)).status, 204);
  assert.equal((await enroll('Bearer ' + 'cd'.repeat(32))).status, 403);
  sqlite.exec("INSERT INTO agents(agent_id,connect_mode) VALUES('host','tailscale'),('direct','public')");
  sqlite.prepare('INSERT INTO client_host_access(client_id,agent_id,granted_at) VALUES(?,?,0)').run(id, 'direct');
  assert.equal((await request('host', { secure: false })).status, 403);
  assert.equal((await request('host', { authorization: 'Bearer ' + 'cd'.repeat(32) })).status, 401);
  assert.equal((await request('host')).status, 403);
  assert.equal((await request('direct')).status, 409);
  sqlite.prepare('INSERT INTO client_host_access(client_id,agent_id,granted_at) VALUES(?,?,0)').run(id, 'host');
  sqlite.exec("INSERT INTO update_policy(component,minimum) VALUES('client','1.2.3')");
  const outdated = await request('host', { version: '1.2.2' });
  assert.equal(outdated.status, 426);
  assert.deepEqual(await outdated.json(), { error: 'client_update_required', minimum: '1.2.3' });
  assert.equal(upstreamCalls.length, 0);

  const result = await request('host');
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), {
    auth_key: 'one-use-key', login_server: 'https://headscale.test:8443',
  });
  const { target, options } = upstreamCalls[0];
  assert.equal(target, 'https://headscale.test:8443/api/v1/preauthkey');
  assert.equal(options?.redirect, 'error');
  assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer upstream-api-key');
  const data = JSON.parse(String(options?.body));
  assert.equal(data.user, '42');
  assert.equal(data.reusable, false);
  assert.ok(Date.parse(data.expiration) - Date.now() > 240_000);
  assert.ok(Date.parse(data.expiration) - Date.now() <= 300_000);

  upstreamResponse = () => Response.json({ preAuthKey: { key: 'reusable-secret', reusable: true } });
  const fail = await request('host');
  assert.equal(fail.status, 502);
  assert.doesNotMatch(await fail.text(), /reusable-secret|upstream-api-key/);
  upstreamResponse = () => new Response('x'.repeat(16_385));
  assert.equal((await request('host')).status, 502);
  sqlite.exec('UPDATE clients SET revoked_at=unixepoch()');
  assert.equal((await request('host')).status, 401);
  assert.equal(upstreamCalls.length, 3);
});

test('v1 discovery, relay, retry, Moonlight result, logs and grant revocation', { timeout: 10_000 }, async (t) => {
  const { url, ws, db } = await runningServer(t, (path) => new Settings('test-api', path, 'secret'));
  const proxy = { 'X-PC-Cloud-Proxy': 'secret', 'X-PC-Cloud-Peer': '127.0.0.1' };
  const basic = 'Basic ' + Buffer.from('admin:test-api').toString('base64');
  const device = '00000000-0000-4000-8000-000000000001';
  const client = { ...proxy, Authorization: 'Bearer ' + 'aa'.repeat(32) };
  const json = { ...client, 'Content-Type': 'application/json' };
  const host = await connect(ws, 'host', proxy);
  const unrelated = await connect(ws, 'unrelated', proxy);
  const command = (socket: WebSocket) => once(socket, 'message').then(([data]) => JSON.parse(data.toString()));
  host.send(payload('hello', { machine: { hostname: 'PC' }, agent_version: '1.0.0' }));
  host.send(payload('host.status', { sunshine: { running: true }, tailscale: { ip: '100.64.0.9' } }));
  host.send(payload('host.health', { uuid: 'sunshine-uuid', port: 47989, api_ok: true }));
  const pong = once(host, 'pong');
  host.ping();
  await pong;

  const enrollment = await fetch(url + '/api/v1/clients/enroll', {
    method: 'POST', headers: json, body: JSON.stringify({ client_id: device, name: 'Tester' }),
  });
  assert.equal(enrollment.status, 204);
  const list = () => fetch(url + '/api/v1/hosts', { headers: client }).then((result) => result.json());
  assert.deepEqual(await list(), []);
  assert.equal((await fetch(url + '/api/public/hosts')).status, 404);
  const grant = (action: string, origin: string) => fetch(url + '/admin/clients', {
    method: 'POST', redirect: 'manual',
    headers: { ...proxy, Authorization: basic, Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ action, client: device, host: 'host' }),
  });
  assert.equal((await grant('grant', 'https://foreign.example')).status, 403);
  const origin = url.replace('http:', 'https:');
  assert.equal((await grant('grant', origin)).status, 303);

  const hosts = await list();
  assert.deepEqual(hosts, [{
    agent_id: 'host', hostname: 'PC', connect_mode: 'tailscale', address: '100.64.0.9',
    uuid: 'sunshine-uuid', port: 47989, online: true, ready: true,
  }]);
  const resolve = (query: string) => fetch(url + '/api/v1/hosts/resolve?' + query, { headers: client }).then((result) => result.json());
  assert.deepEqual(await resolve('ip=::ffff:100.64.0.9&port=47989'), hosts);
  assert.deepEqual(await resolve('ip=100.64.0.9&port=48000'), []);
  const eventResponse = await fetch(url + '/api/v1/hosts/events', { headers: client });
  const reader = eventResponse.body!.getReader();
  try {
    const first = await reader.read();
    assert.match(Buffer.from(first.value!).toString(), /data: .*"ready":true/);
  } finally {
    await reader.cancel();
  }

  const attempt = '00000000-0000-4000-8000-000000000002';
  const relay = (override: object = {}) => fetch(url + '/api/v1/hosts/host/pair', {
    method: 'POST', headers: json, body: JSON.stringify({
      attempt_id: attempt, pin: '0123', name: 'Moonlight', uuid: 'sunshine-uuid',
      address: '100.64.0.9', port: 47989, ...override,
    }),
  });
  assert.equal((await relay({ uuid: 'wrong' })).status, 409);
  const receivePair = command(host);
  const pairing = relay();
  const pair = await receivePair;
  assert.equal(pair.type, 'sunshine.pair');
  assert.equal(pair.data.pin, '0123');
  assert.equal(pair.data.attempt_id, attempt);
  unrelated.send(payload('sunshine.pair.result', { req_id: pair.data.req_id, ok: true }));
  assert.equal((await relay()).status, 202);
  host.send(payload('sunshine.pair.result', { req_id: pair.data.req_id, ok: true }));
  assert.equal((await pairing).status, 204);
  assert.equal((await relay()).status, 204);
  const result = (value: string) => fetch(url + '/api/v1/attempts/' + attempt + '/result', {
    method: 'POST', headers: json, body: JSON.stringify({ result: value }),
  });
  assert.equal((await result('paired')).status, 204);
  assert.equal((await result('paired')).status, 204);
  assert.equal((await result('failed')).status, 404);
  assert.equal(db.prepare('SELECT moonlight_result FROM pair_attempts').get()?.moonlight_result, 'paired');

  const sendLogs = (lines: string[]) => fetch(url + '/api/v1/clients/logs', {
    method: 'POST', headers: json, body: JSON.stringify({ lines }),
  });
  assert.equal((await sendLogs(Array(501).fill('x'))).status, 413);
  assert.equal((await sendLogs(['<script>escape this</script>'])).status, 204);
  assert.deepEqual(db.prepare('SELECT line FROM device_logs WHERE source=? AND device_id=?').all('client', device).map((row) => row.line), ['<script>escape this</script>']);
  // Trang log thiết bị giờ nằm trong SPA (API JSON ở test/web-tools.test.ts); URL cũ chuyển hướng.
  const dashboard = await fetch(url + '/admin/logs/devices/client/' + device, { redirect: 'manual' });
  assert.equal(dashboard.status, 302);
  assert.equal(dashboard.headers.get('location'), '/app/admin/device-logs?source=client&id=' + device);
  assert.equal((await grant('revoke', origin)).status, 303);
  assert.deepEqual(await list(), []);
  assert.equal((await relay()).status, 403);
});

test('signed release policy, offline queue and agent approval/confirmation', { timeout: 10_000 }, async (t) => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyBase64 = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
  const release = (component: string) => {
    const artifact = {
      version: '1.2.3', url: 'https://releases.example.test/' + component + '.exe', sha256: 'ae'.repeat(32),
    };
    const bytes = Buffer.from([
      'pc-cloud-release-v1', component, 'windows-x64', artifact.version, artifact.url, artifact.sha256, '',
    ].join('\n'));
    return { ...artifact, signature: sign(null, bytes, privateKey).toString('base64') };
  };
  const agentRelease = release('agent');
  const clientRelease = release('client');
  let catalog = '';
  const { url, ws, db } = await runningServer(t, (path) => {
    catalog = join(dirname(path), 'releases.json');
    writeFileSync(catalog, JSON.stringify({ agent: agentRelease, client: clientRelease }));
    return new Settings('test-api', path, 'secret', {}, false, {
      releaseCatalog: catalog, updateKey: publicKeyBase64,
    });
  });
  const headers = { Authorization: 'Bearer test-api', 'Content-Type': 'application/json' };
  const hello = (socket: WebSocket, version: string) => socket.send(payload('hello', {
    agent_version: version, can_update: true, machine: { hostname: 'Update-PC' },
  }));
  const next = (socket: WebSocket) => once(socket, 'message').then(([data]) => JSON.parse(data.toString()));
  const job = () => db.prepare('SELECT status,required,id FROM agent_updates WHERE agent_id=?').get('update-agent');
  const policy = (component: string, minimum: string) => fetch(url + '/api/admin/updates/' + component + '/policy', {
    method: 'PUT', headers, body: JSON.stringify({ minimum }),
  });
  const queue = () => fetch(url + '/api/admin/agents/update-agent/update', {
    method: 'POST', headers, body: JSON.stringify({ immediate: true }),
  });

  const publicRelease = await fetch(url + '/api/public/updates/client');
  assert.equal(publicRelease.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await publicRelease.json(), { ...clientRelease, minimum: '' });
  assert.equal((await policy('client', '1.2.4')).status, 400);
  assert.equal((await policy('client', '1.2.3')).status, 204);
  const updatePage = await fetch(url + '/admin/updates', { redirect: 'manual' });
  assert.equal(updatePage.status, 302, 'trang cập nhật cũ chuyển sang SPA');
  assert.equal(updatePage.headers.get('location'), '/app/admin/updates');

  const old = await connect(ws, 'update-agent');
  hello(old, '1.0.0');
  const pong = once(old, 'pong');
  old.ping();
  await pong;
  const closed = once(old, 'close');
  old.close();
  await closed;
  assert.equal((await policy('agent', '1.2.3')).status, 204);
  assert.equal(job()?.required, 1);
  assert.equal((await policy('agent', '')).status, 204);
  assert.equal(job()?.status, 'cancelled');
  assert.equal((await queue()).status, 202);
  assert.equal(job()?.status, 'queued');

  const socket = await connect(ws, 'update-agent');
  const dispatched = next(socket);
  hello(socket, '1.0.0');
  const command = await dispatched;
  assert.deepEqual(command, { type: 'agent.update', data: { ...agentRelease, id: job()?.id, immediate: true } });
  const approval = next(socket);
  socket.send(payload('agent.update-status', { id: Number(command.data.id) - 1, status: 'installing' }));
  socket.send(payload('agent.update-status', { id: command.data.id, status: 'installing' }));
  assert.deepEqual(await approval, { type: 'agent.update-approved', data: { id: command.data.id } });
  assert.equal((await queue()).status, 409);
  const restarted = await connect(ws, 'update-agent');
  const confirmation = next(restarted);
  hello(restarted, '1.2.3');
  assert.deepEqual(await confirmation, {
    type: 'agent.update-confirmed', data: { id: command.data.id, version: '1.2.3' },
  });
  await eventually(() => assert.equal(job()?.status, 'installed'));

  writeFileSync(catalog, JSON.stringify({ client: { ...clientRelease, url: 'https://other.test/file.exe' } }));
  const tampered = await fetch(url + '/api/public/updates/client').then((response) => response.json());
  assert.equal(tampered.catalog_error, true);
  assert.equal(tampered.version, '');
  assert.equal(tampered.minimum, '1.2.3');
});

test('opens an older Go SQLite snapshot before host connection columns existed', (t) => {
  const file = databasePath(t);
  const legacy = new DatabaseSync(file.database);
  legacy.exec(`
    CREATE TABLE agents (
      agent_id TEXT PRIMARY KEY, hostname TEXT, version TEXT, cpu_model TEXT, ram_mb INTEGER,
      gpu_name TEXT, gpu_vendor TEXT, gpu_encoder TEXT, hello_json TEXT, remote_addr TEXT,
      first_seen INTEGER, last_seen INTEGER
    );
    INSERT INTO agents(agent_id,hostname,first_seen,last_seen) VALUES('existing','Old PC',10,20);
  `);
  legacy.close();

  const database = new Database(new Settings('test-api', file.database));
  t.after(() => {
    database.onApplicationShutdown();
    file.remove();
  });
  const rows = new Telemetry(database).listAgents();
  assert.equal(rows[0].hostname, 'Old PC');
  assert.equal(rows[0].connect_mode, '');
  assert.equal(rows[0].last_seen, '1970-01-01 00:00:20');
  database.connection.prepare("UPDATE agents SET connect_addr='100.64.0.5' WHERE agent_id='existing'").run();
  assert.equal(new Telemetry(database).listAgents()[0].connect_addr, '100.64.0.5');
});
