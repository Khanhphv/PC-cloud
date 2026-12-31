import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { createApp } from '../src/app';
import { AttemptEvents } from '../src/pilot/attempt-events';
import { PeerRateLimit, peerKey } from '../src/peer-limit';
import { migrateGoDatabase } from '../src/migrate-go-db';
import { resetFromCli } from '../src/reset-admin-password';
import { pairingSchemaV1, pilotSchema } from '../src/schema';
import { Settings } from '../src/settings';
import { issueAgentToken } from './agent-auth';

const proxy = 'proxy-secret';
const secure = { 'X-PC-Cloud-Proxy': proxy };
const identities: Record<string, string> = {
  'admin-code': '100', 'owner-code': '200', 'other-owner-code': '201', 'renter-code': '300', 'renter2-code': '301', 'stranger-code': '999', 'newcomer-code': '998',
};

// Discord giả: mã OAuth → access token → user ID.
async function fakeDiscord(t: TestContext) {
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      if (request.url === '/oauth2/token') {
        const code = new URLSearchParams(body).get('code') ?? '';
        if (!identities[code]) return response.writeHead(400).end();
        return response.writeHead(200).end(JSON.stringify({ access_token: 'token-' + code }));
      }
      const code = request.headers.authorization?.replace('Bearer token-', '') ?? '';
      if (request.url === '/users/@me' && identities[code]) return response.writeHead(200).end(JSON.stringify({ id: identities[code] }));
      response.writeHead(401).end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address() as { port: number };
  return `http://127.0.0.1:${address.port}`;
}

async function pilotServer(t: TestContext, options: { openSignup?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pc-pilot-'));
  const database = join(dir, 'pilot.db');
  const apiBase = await fakeDiscord(t);
  const settings = new Settings('test-api', database, proxy, {}, false, {
    discord: { clientId: 'client', secret: 'secret', webRedirect: 'https://pc.test/pilot/callback', apiBase },
    openSignup: options.openSignup,
  });
  // Ẩn log mật khẩu admin mặc định (test riêng ở dưới).
  const warn = t.mock.method(console, 'warn', () => {});
  const app = await createApp(settings, false);
  await app.listen(0, '127.0.0.1');
  warn.mock.restore();
  const url = await app.getUrl();
  const db = new DatabaseSync(database);
  // Discord 100 là quản trị (trước đây seed từ PC_CLOUD_ADMIN_DISCORD_ID).
  db.prepare("INSERT INTO pilot_admins(discord,added_by) VALUES('100','test')").run();
  t.after(async () => {
    db.close();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ws = url.replace('http:', 'ws:') + '/ws';
  databases.set(ws, db);
  return { url, ws, db };
}

// ws URL → DB của server đó, để connectAgent cấp token agent.
const databases = new Map<string, DatabaseSync>();

// Agent gọi POST /api/v1/agents/enroll bằng khóa cài đặt + sha256(claim).
async function enroll(url: string, agent: string, install: string, claim: string, headers: Record<string, string> = secure) {
  const response = await fetch(url + '/api/v1/agents/enroll', {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ agent_id: agent, install, claim }),
  });
  const text = await response.text();
  return { status: response.status, body: response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
}

function cookieFrom(response: Response, name: string): string | undefined {
  for (const cookie of response.headers.getSetCookie()) {
    const [pair] = cookie.split(';');
    if (pair.startsWith(name + '=')) return pair.slice(name.length + 1);
  }
  return undefined;
}

// Đăng nhập web đầy đủ qua /pilot/login → Discord → /pilot/callback, trả cookie phiên.
async function webLogin(url: string, code: string, proof?: string) {
  const start = await fetch(url + '/pilot/login', {
    method: proof ? 'POST' : 'GET', redirect: 'manual',
    headers: { ...secure, ...(proof ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Sec-Fetch-Site': 'same-origin' } : {}) },
    body: proof ? 'proof=' + proof : undefined,
  });
  assert.equal(start.status, 303);
  const location = new URL(start.headers.get('location')!);
  assert.equal(location.host, 'discord.com');
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
  const state = cookieFrom(start, '__Host-pc-state')!;
  const callback = await fetch(url + `/pilot/callback?state=${state}&code=${code}`, {
    redirect: 'manual', headers: { ...secure, Cookie: '__Host-pc-state=' + state },
  });
  return { status: callback.status, location: callback.headers.get('location'), session: cookieFrom(callback, '__Host-pc-web') };
}

function web(url: string, session: string) {
  return async (path: string, method = 'GET', body?: unknown) => {
    const response = await fetch(url + '/api/web' + path, {
      method, headers: { ...secure, Cookie: '__Host-pc-web=' + session, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text && response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  };
}

async function clientToken(url: string, code: string) {
  const response = await fetch(url + '/api/v1/pilot/discord', {
    method: 'POST', headers: { ...secure, 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, verifier: 'v'.repeat(43) }),
  });
  return { status: response.status, token: response.status === 200 ? (await response.json()).token as string : '' };
}

function client(url: string, token: string) {
  return async (path: string, method = 'GET', body?: unknown) => {
    const response = await fetch(url + '/api/v1/pilot' + path, {
      method, headers: { ...secure, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text && response.status < 300 ? JSON.parse(text) : text };
  };
}

interface Agent { socket: WebSocket; messages: Array<{ type: string; data: Record<string, unknown> }> }

// Đăng ký PC như agent thật rồi kết nối WebSocket. PC chưa có chủ chưa được cấp token qua API nên
// test cấp thẳng trong DB để kiểm tra trạng thái tray lúc chưa kích hoạt; luồng thật: test kích hoạt bên dưới.
async function connectAgent(ws: string, id: string, install: string, claim: string, token?: string): Promise<Agent> {
  const url = ws.replace('ws:', 'http:').replace(/\/ws$/, '');
  assert.equal((await enroll(url, id, install, claim)).status, 200);
  const socket = new WebSocket(ws, { headers: {
    ...secure, Authorization: 'Bearer ' + (token ?? issueAgentToken(databases.get(ws)!, id)), 'X-Agent-ID': id,
  } });
  const messages: Agent['messages'] = [];
  socket.on('message', (data) => messages.push(JSON.parse(data.toString())));
  await once(socket, 'open');
  t_sockets.push(socket);
  // Agent thật luôn gửi hello đầu tiên (tạo bản ghi trong bảng agents).
  socket.send(JSON.stringify({ type: 'hello', data: { agent_version: '1.0', machine: { hostname: id, ram_total_mb: 16384 } } }));
  return { socket, messages };
}
const t_sockets: WebSocket[] = [];

async function eventually<T>(check: () => T | Promise<T>): Promise<T> {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await delay(30);
    }
  }
}

function health(agent: Agent, extra: object = {}) {
  agent.socket.send(JSON.stringify({ type: 'host.health', data: {
    uuid: 'uuid-1', api_ok: true, port: 47989, desktop: true, pilot_lease_gate: true, ...extra,
  } }));
}

async function lastLease(agent: Agent, phase: string) {
  return eventually(() => {
    const lease = agent.messages.filter((m) => m.type === 'pilot.lease').at(-1);
    assert.equal(lease?.data.phase, phase);
    return lease!.data as { attempt: string; phase: string; until: number };
  });
}

const hex = (byte: string) => byte.repeat(64);
// X-PC-Claim là sha256(claim) do agent gửi; tray gửi claim gốc qua /pilot/connect.
const claimProof = hex('c');
const claimDigest = createHash('sha256').update(Buffer.from(claimProof, 'hex')).digest('hex');

test('web login gives each Discord account its roles and rejects uninvited or cross-origin access', async (t) => {
  t.after(() => t_sockets.splice(0).forEach((s) => s.terminate()));
  const { url } = await pilotServer(t);
  const admin = await webLogin(url, 'admin-code');
  assert.equal(admin.status, 303);
  assert.equal(admin.location, '/app/');
  const api = web(url, admin.session!);
  assert.deepEqual((await api('/me')).body, { discord_id: '100', roles: ['admin'], kind: 'discord', username: null, must_change: false });

  // Chưa có vai trò: vào được web để tự nhận vai trò chủ máy, các khu khác vẫn chặn.
  const newcomer = await webLogin(url, 'newcomer-code');
  assert.equal(newcomer.status, 303);
  const newcomerApi = web(url, newcomer.session!);
  assert.deepEqual((await newcomerApi('/me')).body.roles, []);
  assert.equal((await newcomerApi('/host/pcs')).status, 403);
  assert.equal((await newcomerApi('/renter/overview')).status, 403);
  assert.equal((await newcomerApi('/host/join', 'POST')).status, 200);
  assert.deepEqual((await newcomerApi('/me')).body.roles, ['owner']);
  assert.deepEqual((await newcomerApi('/host/pcs')).body, []);
  assert.equal((await api('/admin/invites', 'POST', { discord: '300', role: 'renter' })).status, 200);
  assert.equal((await api('/admin/invites', 'POST', { discord: '300', role: 'renter' })).status, 200, 'mời lại không lỗi');
  assert.equal((await api('/admin/invites', 'POST', { discord: 'abc', role: 'renter' })).status, 400);
  assert.equal((await api('/admin/invites', 'POST', { discord: '200', role: 'owner' })).status, 200);
  assert.equal((await api('/admin/users')).body.renters.length, 1);

  const renter = await webLogin(url, 'renter-code');
  assert.equal(renter.status, 303);
  const renterApi = web(url, renter.session!);
  assert.deepEqual((await renterApi('/me')).body.roles, ['renter']);
  assert.equal((await renterApi('/admin/users')).status, 403);
  assert.equal((await renterApi('/host/pcs')).status, 403);
  const overview = await renterApi('/renter/overview');
  assert.equal(overview.status, 200);
  assert.equal(overview.body.trial, 'closed', 'không bật đăng ký tự do');

  const crossSite = await fetch(url + '/api/web/admin/invites', {
    method: 'POST', headers: { ...secure, Cookie: '__Host-pc-web=' + admin.session, 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' },
    body: JSON.stringify({ discord: '301', role: 'renter' }),
  });
  assert.equal(crossSite.status, 403);
  const plain = await fetch(url + '/api/web/me', { headers: { Cookie: '__Host-pc-web=' + admin.session } });
  assert.equal(plain.status, 403, 'không qua TLS');
  const logout = await fetch(url + '/pilot/logout', { method: 'POST', headers: { ...secure, Cookie: '__Host-pc-web=' + admin.session, 'Sec-Fetch-Site': 'same-origin' } });
  assert.equal(logout.status, 204);
  assert.equal((await api('/me')).status, 401);
});

test('agent activates through a Discord login on the tray, renews its own token and loses it when released', async (t) => {
  t.after(() => t_sockets.splice(0).forEach((s) => s.terminate()));
  const { url, ws, db } = await pilotServer(t);
  const pending = await enroll(url, 'host-9', hex('a'), claimDigest);
  assert.equal(pending.status, 200);
  assert.deepEqual(pending.body, { status: 'pending', login_result: '', login_updated: 0 }, 'chưa có chủ thì chưa có token');

  // Tài khoản Discord chưa được mời vẫn kích hoạt được PC của mình (tự nhận vai trò chủ máy).
  const linked = await webLogin(url, 'stranger-code', claimProof);
  assert.equal(linked.status, 303);
  assert.equal(linked.location, '/app/host?new=host-9');
  const owner = web(url, linked.session!);
  assert.deepEqual((await owner('/me')).body.roles, ['owner']);

  const active = await enroll(url, 'host-9', hex('a'), claimDigest);
  assert.equal(active.body.status, 'active');
  assert.match(active.body.token, /^[0-9a-f]{64}$/);
  assert.ok(active.body.expires > Date.now() / 1000 + 23 * 3600);
  const renewed = await enroll(url, 'host-9', hex('a'), claimDigest);
  assert.notEqual(renewed.body.token, active.body.token);
  assert.equal((await enroll(url, 'host-9', hex('b'), claimDigest)).status, 403, 'khóa cài đặt khác không lấy được token');

  const agent = await connectAgent(ws, 'host-9', hex('a'), claimDigest, active.body.token);
  health(agent);
  await eventually(() => assert.equal(agent.messages.filter((m) => m.type === 'pilot.status').at(-1)?.data.account, '999'));
  const second = await connectAgent(ws, 'host-9', hex('a'), claimDigest, renewed.body.token);

  // Gỡ máy: ngắt agent, token cũ hết dùng được, PC về chờ kích hoạt.
  const closed = once(second.socket, 'close');
  assert.equal((await owner('/host/pcs/host-9', 'DELETE')).status, 200);
  await closed;
  assert.equal((await webLogin(url, 'stranger-code', claimProof)).status, 409, 'gỡ máy làm claim cũ hết hiệu lực');
  const refused = await new Promise<number | undefined>((resolve) => {
    const socket = new WebSocket(ws, { headers: { ...secure, Authorization: 'Bearer ' + renewed.body.token, 'X-Agent-ID': 'host-9' } });
    socket.on('unexpected-response', (_req, res) => resolve(res.statusCode));
    socket.on('open', () => { socket.terminate(); resolve(101); });
  });
  assert.equal(refused, 401);
  assert.deepEqual((await enroll(url, 'host-9', hex('a'), claimDigest)).body, { status: 'pending', login_result: '', login_updated: 0 });
  assert.deepEqual((await owner('/host/pcs')).body, []);
  assert.equal((await owner('/host/pcs/host-9', 'DELETE')).status, 403, 'gỡ lại PC không còn của mình');

  // Quản trị bỏ vai trò chủ máy: PC bị gỡ và tài khoản không tự kích hoạt lại được tới khi được mời lại.
  assert.equal((await webLogin(url, 'stranger-code', claimProof)).status, 303);
  assert.equal((await enroll(url, 'host-9', hex('a'), claimDigest)).body.status, 'active');
  const admin = web(url, (await webLogin(url, 'admin-code')).session!);
  assert.deepEqual((await admin('/admin/owners/999', 'DELETE')).body, { ok: true, released: 1 });
  assert.equal((await enroll(url, 'host-9', hex('a'), claimDigest)).body.status, 'pending');
  assert.equal((await webLogin(url, 'stranger-code', claimProof)).status, 403);
  const blocked = web(url, (await webLogin(url, 'stranger-code')).session!);
  assert.equal((await blocked('/host/join', 'POST')).status, 403, 'bị thu hồi thì không tự nhận lại vai trò chủ máy');
  assert.equal((await enroll(url, 'host-9', hex('a'), claimDigest)).body.login_result, 'denied', 'tray thấy lý do bị từ chối');
  assert.equal((await admin('/admin/invites', 'POST', { discord: '999', role: 'owner' })).status, 200);
  assert.equal((await webLogin(url, 'stranger-code', claimProof)).status, 303);
  assert.equal((await admin('/admin/pcs/host-9', 'DELETE')).status, 200, 'quản trị gỡ máy');
  assert.equal((await admin('/admin/pcs/host-9', 'DELETE')).status, 404);

  // PC đã gỡ (từng kết nối) không bị dọn dù quá 7 ngày: máy khác không chiếm được agent_id.
  db.prepare("UPDATE pilot_pcs SET created=unixepoch()-30*86400 WHERE agent='host-9'").run();
  assert.equal((await enroll(url, 'junk-2', hex('e'), hex('2'))).status, 200);
  assert.equal((await enroll(url, 'host-9', hex('e'), hex('3'))).status, 403, 'khóa cài đặt khác không chiếm được PC đã gỡ');
  assert.equal((await enroll(url, 'host-9', hex('a'), claimDigest)).body.status, 'pending');

  // PC đăng ký quá 7 ngày mà chưa ai kích hoạt thì bị dọn.
  assert.equal((await enroll(url, 'junk', hex('f'), hex('1'))).status, 200);
  db.prepare("UPDATE pilot_pcs SET created=unixepoch()-8*86400 WHERE agent='junk'").run();
  await enroll(url, 'host-9', hex('a'), claimDigest);
  assert.equal(db.prepare("SELECT count(*) AS n FROM pilot_pcs WHERE agent='junk'").get()?.n, 0);

  // Request sai định dạng và giới hạn tần suất theo IP.
  assert.equal((await enroll(url, 'bad id', hex('a'), claimDigest)).status, 400);
  assert.equal((await enroll(url, 'host-x', 'zz', claimDigest)).status, 403);
  let limited = 0;
  // Tối đa 2 cửa sổ 1 phút: vòng lặp có thể bắt qua ranh giới phút (bộ đếm reset một lần).
  for (let i = 0; i < 650 && !limited; i++) {
    if ((await enroll(url, 'host-9', hex('a'), claimDigest)).status === 429) limited = i;
  }
  assert.ok(limited > 0, 'quá 300 request/phút từ một IP bị chặn');
});

test('pilot PC registers by installation key, links to its owner from the tray and is configured on the web', async (t) => {
  t.after(() => t_sockets.splice(0).forEach((s) => s.terminate()));
  const { url, ws } = await pilotServer(t);
  const admin = web(url, (await webLogin(url, 'admin-code')).session!);
  await admin('/admin/invites', 'POST', { discord: '200', role: 'owner' });
  await admin('/admin/invites', 'POST', { discord: '201', role: 'owner' });

  const agent = await connectAgent(ws, 'host-1', hex('a'), claimDigest);
  health(agent);
  await eventually(() => assert.equal(agent.messages.find((m) => m.type === 'pilot.status')?.data.account, ''));

  assert.equal((await enroll(url, 'host-1', hex('b'), claimDigest)).status, 403, 'khóa cài đặt khác');
  assert.equal((await enroll(url, 'host-2', hex('b'), claimDigest)).status, 403, 'claim đã thuộc PC khác');
  assert.equal((await enroll(url, 'host-1', hex('a'), claimDigest, {})).status, 403, 'không TLS');

  const linked = await webLogin(url, 'owner-code', claimProof);
  assert.equal(linked.status, 303);
  assert.equal(linked.location, '/app/host?new=host-1');
  assert.equal((await webLogin(url, 'other-owner-code', claimProof)).status, 409, 'PC đã thuộc chủ khác');
  health(agent);
  await eventually(() => {
    const status = agent.messages.filter((m) => m.type === 'pilot.status').at(-1)!.data;
    assert.equal(status.account, '200');
    assert.equal(status.login_result, 'error', 'lần liên kết cuối bị từ chối vì PC đã có chủ');
  });

  const owner = web(url, linked.session!);
  const [pc] = (await owner('/host/pcs')).body;
  assert.equal(pc.agent, 'host-1');
  assert.equal(pc.minutes, 10, 'mặc định lượt thử 10 phút');
  assert.equal(pc.enabled, false);
  assert.equal((await owner('/host/pcs/host-1', 'PUT', { name: 'Máy A', price: 15000, minutes: 30, enabled: true })).status, 200);
  assert.equal((await owner('/host/pcs/host-1', 'PUT', { name: 'Máy A', price: -1, minutes: 30, enabled: true })).status, 400);
  assert.equal((await owner('/host/pcs/host-1', 'PUT', { name: 'x', price: Number.NaN, minutes: 30, enabled: true })).status, 400);
  assert.equal((await owner('/host/pcs/host-1', 'PUT', { name: 'x', price: 15000.5, minutes: 30, enabled: true })).status, 400, 'giá là số nguyên VND');
  assert.equal((await owner('/host/pcs/host-1', 'PUT', { name: 'x', price: 10_000_001, minutes: 30, enabled: true })).status, 400, 'giá có mức trần');
  const other = web(url, (await webLogin(url, 'other-owner-code')).session!);
  assert.equal((await other('/host/pcs/host-1', 'PUT', { name: 'Chiếm', price: 1, minutes: 5, enabled: true })).status, 403);
  assert.deepEqual((await other('/host/pcs')).body, []);
  assert.equal((await other('/host/pcs/host-1/metrics')).status, 403);
  const [saved] = (await owner('/host/pcs')).body;
  assert.equal(saved.name, 'Máy A');
  assert.equal(saved.price, 15000);

  // Ghép nối kiểu cũ (không có hạn ngắt) bị chặn với PC pilot đã có chủ.
  const legacy = await fetch(url + '/api/agents/host-1/pair', {
    method: 'POST', headers: { Authorization: 'Bearer test-api', 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '1234' }),
  });
  assert.equal(legacy.status, 403);
});

async function rentablePc(t: TestContext) {
  const server = await pilotServer(t);
  const { url, ws, db } = server;
  const admin = web(url, (await webLogin(url, 'admin-code')).session!);
  for (const [discord, role] of [['200', 'owner'], ['300', 'renter'], ['301', 'renter']]) {
    await admin('/admin/invites', 'POST', { discord, role });
  }
  const agent = await connectAgent(ws, 'host-1', hex('a'), claimDigest);
  const owner = web(url, (await webLogin(url, 'owner-code', claimProof)).session!);
  await owner('/host/pcs/host-1', 'PUT', { name: 'Máy A', price: 15000, minutes: 30, enabled: true });
  db.prepare("UPDATE agents SET connect_mode='tailscale', connect_addr='100.64.0.9' WHERE agent_id='host-1'").run();
  health(agent);
  await eventually(() => assert.ok(agent.messages.some((m) => m.type === 'pilot.status')));
  for (const discord of ['300', '301']) {
    assert.equal((await admin('/admin/grants', 'POST', { discord, agent: 'host-1', request: 'request-' + discord + '-0000000' })).status, 200);
  }
  const renter = client(url, (await clientToken(url, 'renter-code')).token);
  const renter2 = client(url, (await clientToken(url, 'renter2-code')).token);
  return { ...server, admin, owner, agent, renter, renter2 };
}

test('a blank health report from a busy agent keeps the PC ready for tray, owner and renters', async (t) => {
  t.after(() => t_sockets.splice(0).forEach((s) => s.terminate()));
  const { owner, agent, renter } = await rentablePc(t);
  const statuses = () => agent.messages.filter((m) => m.type === 'pilot.status').map((m) => m.data);
  assert.equal(statuses().at(-1)?.status, 'Sẵn sàng');

  // Agent đang kiểm tra Sunshine (Manager.Ensure giữ khóa) nên Health() trả struct rỗng.
  const seen = statuses().length;
  health(agent, { uuid: '', api_ok: false, port: 0, desktop: false, pilot_lease_gate: false });
  await eventually(() => assert.ok(statuses().length > seen));
  assert.equal(statuses().at(-1)?.status, 'Sẵn sàng');
  assert.equal((await owner('/host/pcs')).body[0].state, 'ready');
  assert.equal((await renter('/session/reserve?agent=host-1', 'POST')).status, 200, 'người thuê vẫn giữ được máy');

  // Báo cáo đọc được API mà thiếu bản vá là lỗi thật: phải hiện ngay.
  health(agent, { pilot_lease_gate: false });
  await eventually(() => assert.equal(statuses().at(-1)?.advice, 'Cài bản Sunshine dành cho pilot có kiểm tra hạn tại host.'));
  assert.equal(statuses().at(-1)?.advice_code, 'install_patched_sunshine');
  assert.equal((await owner('/host/pcs')).body[0].advice_code, 'install_patched_sunshine');

  // API Sunshine không trả lời thì chưa biết có bản vá hay không: không khuyên cài lại Sunshine.
  health(agent, { uuid: 'uuid-1', api_ok: false, pilot_lease_gate: false });
  await eventually(() => assert.match(String(statuses().at(-1)?.advice), /^Kiểm tra Sunshine/));
});

test('renter session runs reserve, pair, first frame, deadline, stop and owner cleanup with a timeline', { timeout: 20_000 }, async (t) => {
  t.after(() => t_sockets.splice(0).forEach((s) => s.terminate()));
  const { url, admin, owner, agent, renter, renter2 } = await rentablePc(t);
  assert.equal((await clientToken(url, 'stranger-code')).status, 403, 'chưa được mời');
  assert.equal((await renter('/session/reserve?agent=host-2', 'POST')).status, 403, 'tắt đăng ký tự do: PC chưa cấp vẫn không giữ được');

  const catalog = await renter('/session?catalog=1');
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.body.offers, [{ agent: 'host-1', minutes: 30, name: 'Máy A', price: 15000, gpu: '', ram_mb: 16384, connect_mode: 'tailscale', rtt_ms: null, mode: 'trial', reason: '' }]);
  assert.equal(catalog.body.trial, 'closed', 'tắt đăng ký tự do: app không hiện lượt thử tự động');
  assert.equal(catalog.body.status, 'available');
  assert.equal((await admin('/admin/grants', 'POST', { discord: '300', agent: 'host-1', request: 'request-again-00000' })).status, 409);

  // Hai người cùng giữ máy: đúng một người thắng.
  const [first, second] = await Promise.all([renter('/session/reserve', 'POST'), renter2('/session/reserve', 'POST')]);
  assert.deepEqual([first.status, second.status].sort(), [200, 409]);
  const winner = first.status === 200 ? renter : renter2;
  const loser = first.status === 200 ? renter2 : renter;
  const attempt = (first.status === 200 ? first : second).body.attempt as string;
  assert.equal((first.status === 200 ? first : second).body.status, 'arming');
  assert.equal((await loser('/session/reserve', 'POST')).status, 409);

  const arming = await lastLease(agent, 'arming');
  assert.equal(arming.attempt, attempt);
  agent.socket.send(JSON.stringify({ type: 'pilot.lease-ack', data: arming }));
  await eventually(async () => assert.equal((await winner('/session')).body.status, 'pending'));
  const held = (await winner('/session')).body;
  assert.deepEqual([held.name, held.minutes], ['Máy A', 30], 'app hiện tên PC và thời lượng của lượt');

  // Ghép nối Moonlight qua agent trong lần kết nối đang giữ.
  const pairing = winner('/pair', 'POST', { pin: '1234', attempt, attempt_id: '11111111-2222-4333-8444-555555555555' });
  const request = await eventually(() => {
    const message = agent.messages.find((m) => m.type === 'sunshine.pair');
    assert.ok(message);
    return message!.data;
  });
  assert.equal(request.name, 'pc-cloud-' + attempt);
  agent.socket.send(JSON.stringify({ type: 'sunshine.pair.result', data: { req_id: request.req_id, ok: true } }));
  assert.equal((await pairing).status, 200);
  assert.equal((await loser('/pair', 'POST', { pin: '1234', attempt, attempt_id: '11111111-2222-4333-8444-555555555556' })).status, 403);

  assert.equal((await winner('/session/frame?attempt=stale', 'POST')).status, 409);
  const frame = await winner('/session/frame?attempt=' + attempt, 'POST');
  assert.equal(frame.body.status, 'committing');
  const committing = await lastLease(agent, 'committing');
  assert.ok(committing.until > Date.now() + 29 * 60_000);
  agent.socket.send(JSON.stringify({ type: 'pilot.lease-ack', data: { ...arming } }), () => undefined); // xác nhận cũ: bỏ qua
  agent.socket.send(JSON.stringify({ type: 'pilot.lease-ack', data: committing }));
  const active = await eventually(async () => {
    const state = (await winner('/session')).body;
    assert.equal(state.status, 'active');
    return state;
  });
  assert.equal(active.deadline, committing.until);

  const sessions = (await admin('/admin/sessions')).body;
  assert.equal(sessions[0].attempt, attempt);
  assert.equal(sessions[0].phase, 'running');
  assert.ok(sessions[0].reserved_at > 0 && sessions[0].frame_at >= sessions[0].reserved_at, 'có mốc giữ máy và hình đầu');
  assert.equal(sessions[0].ended_by, '');
  const winnerId = sessions[0].discord_id;
  assert.equal((await admin('/admin/pcs/host-1/refresh', 'POST')).status, 409, 'quản trị không chen lệnh vào phiên đang chơi');
  const recent = (await admin('/admin/pcs/host-1/events')).body;
  assert.equal(recent[0].kind, 'running');
  assert.equal(recent[0].attempt, attempt);
  assert.equal((await admin('/admin/pcs/host-1/metrics?hours=6')).status, 200);
  for (const path of ['events', 'metrics']) assert.equal((await owner(`/admin/pcs/host-1/${path}`)).status, 403);
  assert.equal((await admin(`/admin/grants/${winnerId}/host-1`, 'DELETE')).status, 409, 'lượt đang dùng');
  assert.equal((await admin(`/admin/sessions/${attempt}/stop`, 'POST')).status, 200);
  const cleanup = await lastLease(agent, 'cleanup');
  agent.socket.send(JSON.stringify({ type: 'pilot.lease-ack', data: { ...cleanup, committed: cleanup.until } }));
  const [dirty] = await eventually(async () => {
    const pcs = (await owner('/host/pcs')).body;
    assert.equal(pcs[0].lease?.phase, 'dirty');
    assert.equal(pcs[0].state, 'needs_action');
    return pcs;
  });
  // Tray nhận phase để hiện "Chờ dọn máy"; status/advice cho agent cũ giữ nguyên.
  health(agent);
  await eventually(() => {
    const tray = agent.messages.filter((m) => m.type === 'pilot.status').at(-1)!.data;
    assert.equal(tray.phase, 'dirty');
    assert.equal(tray.attempt, attempt);
    assert.equal(tray.enabled, true);
    assert.equal(tray.status, 'Cần xử lý');
  });
  assert.equal((await owner('/host/pcs/host-1/clean', 'POST', { attempt: 'other' })).status, 403);
  assert.equal((await owner('/host/pcs/host-1/clean', 'POST', { attempt: dirty.lease.attempt })).status, 200);
  assert.equal((await owner('/host/pcs')).body[0].lease, null);
  assert.equal((await winner('/session')).body.status, 'expired', 'quản trị ngắt: lượt kết thúc ngay');
  const after = (await loser('/session?catalog=1')).body;
  assert.equal(after.status, 'available');
  assert.deepEqual(after.offers.map((offer: { agent: string }) => offer.agent), ['host-1'], 'PC quay lại danh sách sau khi dọn');

  assert.equal((await admin('/admin/sessions')).body.find((s: { attempt: string }) => s.attempt === attempt).ended_by, 'stop');
  assert.equal((await admin(`/admin/grants/${winnerId}/host-1`, 'DELETE')).status, 409, 'lượt đã dùng');

  const timeline = (await admin(`/admin/attempts/${attempt}/events`)).body.map((e: { kind: string }) => e.kind);
  for (const kind of ['reserve', 'armed', 'pair', 'frame', 'running', 'stop', 'dirty', 'clean']) assert.ok(timeline.includes(kind), kind);
});

// Khách đã ghép nối vào máy trong lần giữ này, nên dọn xong vẫn phải chờ chủ máy xác nhận.
const entered = (db: DatabaseSync, attempt: string) =>
  db.prepare("INSERT INTO attempt_events(attempt,agent,source,kind,detail,at_ms) SELECT attempt,agent,'client','pair','',? FROM pilot_leases WHERE attempt=?").run(Date.now(), attempt);

test('admin takes back an unused grant but not one whose PC is still held or uncleaned', { timeout: 20_000 }, async (t) => {
  t.after(() => t_sockets.splice(0).forEach((s) => s.terminate()));
  const { url, db, admin, owner, agent, renter, renter2 } = await rentablePc(t);
  assert.equal((await owner('/admin/grants/300/host-1', 'DELETE')).status, 403);
  assert.equal((await web(url, 'x')('/admin/grants/300/host-1', 'DELETE')).status, 401);
  assert.equal((await admin('/admin/grants/300/host-9', 'DELETE')).status, 404);

  assert.equal((await admin('/admin/grants/300/host-1', 'DELETE')).status, 200);
  assert.equal((await admin('/admin/grants/300/host-1', 'DELETE')).status, 404);
  assert.deepEqual((await admin('/admin/grants')).body.map((g: { discord_id: string }) => g.discord_id), ['301']);
  assert.equal((await renter('/session/reserve?agent=host-1', 'POST')).status, 403);

  // Đang giữ máy, rồi hủy nhưng chủ máy chưa xác nhận sạch: chưa thu được.
  const held = await renter2('/session/reserve?agent=host-1', 'POST');
  assert.equal(held.status, 200);
  assert.equal((await admin('/admin/grants')).body[0].phase, 'arming');
  assert.equal((await admin('/admin/grants/301/host-1', 'DELETE')).status, 409);
  assert.equal((await renter2('/session/cancel?attempt=' + held.body.attempt, 'POST')).status, 200);
  const cleanup = await lastLease(agent, 'cleanup');
  entered(db, cleanup.attempt);
  agent.socket.send(JSON.stringify({ type: 'pilot.lease-ack', data: cleanup }));
  await eventually(async () => assert.equal((await owner('/host/pcs')).body[0].lease?.phase, 'dirty'));
  assert.equal((await admin('/admin/grants/301/host-1', 'DELETE')).status, 409);
  assert.equal((await owner('/host/pcs/host-1/clean', 'POST', { attempt: held.body.attempt })).status, 200);
  assert.equal((await admin('/admin/grants/301/host-1', 'DELETE')).status, 200, 'hủy trước khi có hình: lượt còn nguyên');

  const [session] = (await admin('/admin/sessions')).body;
  assert.equal(session.attempt, held.body.attempt, 'phiên vẫn còn trong lịch sử');
  assert.equal(session.frame_at, 0);
  assert.equal(session.ended_by, 'cancel');

  // Tổng quan: khách hủy không tính là lỗi. Thêm 1 lần lên hình, 1 lần không có hình, 1 lần hôm qua.
  const noon = Date.UTC(2099, 11, 18, 5, 30); // 12:30 giờ Việt Nam, xa hiện tại để không lẫn sự kiện thật
  const event = (attempt: string, kind: string, at: number) =>
    db.prepare("INSERT INTO attempt_events(attempt,agent,source,kind,detail,at_ms) VALUES(?,'host-1','server',?,'',?)").run(attempt, kind, at);
  event('framed', 'reserve', noon); event('framed', 'frame', noon + 4000);
  event('black', 'reserve', noon); event('black', 'expired', noon + 120_000);
  event('quit', 'reserve', noon); event('quit', 'cancel', noon + 1000);
  event('before', 'reserve', noon - 13 * 3600_000); event('before', 'frame', noon - 13 * 3600_000 + 1000);
  const day = new AttemptEvents({ connection: db } as never).today(noon + 3600_000);
  assert.deepEqual([day.framed, day.failed, day.canceled, day.first_frame_ms], [1, 1, 1, 4000]);
  assert.deepEqual(day.hours[12], { framed: 1, failed: 1 });
  assert.equal((await admin('/admin/overview')).status, 200);
  assert.equal((await owner('/admin/overview')).status, 403);
  assert.equal((await admin('/admin/grants', 'POST', { discord: '301', agent: 'host-1', request: 'request-301-again-00' })).status, 200);
});

test('taking back an automatic trial uses it up', { timeout: 20_000 }, async (t) => {
  const { url, db } = await pilotServer(t, { openSignup: true });
  const admin = web(url, (await webLogin(url, 'admin-code')).session!);
  const strangerWeb = web(url, (await webLogin(url, 'stranger-code')).session!);
  db.prepare('INSERT INTO pilot_grants SELECT renter,?,30 FROM pilot_discord_accounts WHERE discord_id=?').run('host-1', '999');
  db.prepare('INSERT INTO pilot_signup_trials(discord,renter,agent) SELECT discord_id,renter,? FROM pilot_discord_accounts WHERE discord_id=?').run('host-1', '999');
  assert.equal((await strangerWeb('/renter/overview')).body.trial, 'available');
  assert.equal((await admin('/admin/grants/999/host-1', 'DELETE')).status, 200);
  assert.equal((await strangerWeb('/renter/overview')).body.trial, 'used');
});

test('renter ends the session early, client login slides for 30 days and logout revokes it', async (t) => {
  t.after(() => t_sockets.splice(0).forEach((s) => s.terminate()));
  const { url, db, agent, renter } = await rentablePc(t);
  const expiry = () => Number(db.prepare("SELECT max(expires) AS e FROM pilot_logins WHERE discord_id='300'").get()?.e);
  assert.ok(expiry() > Date.now() / 1000 + 29 * 86400, 'đăng nhập app nhớ 30 ngày');
  db.prepare("UPDATE pilot_logins SET expires=unixepoch()+3600 WHERE discord_id='300'").run();
  assert.equal((await renter('/session')).status, 200);
  assert.ok(expiry() > Date.now() / 1000 + 29 * 86400, 'dùng app thì gia hạn lại');

  db.prepare("INSERT INTO metrics(agent_id,ts,rtt_avg_ms) VALUES('host-1',1,12.6),('host-1',2,8.4)").run();
  db.prepare("UPDATE agents SET gpu_name='NVIDIA GeForce RTX 3060' WHERE agent_id='host-1'").run();
  const offer = (await renter('/session?catalog=1')).body.offers[0];
  assert.equal(offer.gpu, 'NVIDIA GeForce RTX 3060');
  assert.equal(offer.rtt_ms, 8);

  const reserved = await renter('/session/reserve', 'POST');
  assert.equal(reserved.status, 200);
  await lastLease(agent, 'arming');
  assert.equal((await renter('/session/end?attempt=stale', 'POST')).status, 409);
  const ended = await renter('/session/end?attempt=' + reserved.body.attempt, 'POST');
  assert.equal(ended.status, 200);
  assert.equal(ended.body.status, 'cleanup');
  assert.equal((await lastLease(agent, 'cleanup')).attempt, reserved.body.attempt);
  assert.equal((await renter('/session/end?attempt=' + reserved.body.attempt, 'POST')).status, 409, 'kết thúc rồi thì thôi');

  assert.equal((await renter('/logout', 'POST')).status, 200);
  assert.equal((await renter('/session')).status, 401, 'đăng xuất thì token hết hiệu lực');
  const anonymous = await fetch(url + '/api/v1/pilot/logout', { method: 'POST', headers: secure });
  assert.equal(anonymous.status, 200);
});

test('revoking a renter stops the running lease and invalidates the client login', async (t) => {
  t.after(() => t_sockets.splice(0).forEach((s) => s.terminate()));
  const { db, admin, owner, agent, renter, renter2 } = await rentablePc(t);
  const reserved = await renter('/session/reserve', 'POST');
  assert.equal(reserved.status, 200);
  await lastLease(agent, 'arming');
  const revoked = await admin('/admin/revoke', 'POST', { discord: '300' });
  assert.deepEqual(revoked.body, { ok: true, stopped: 1 });
  const cleanup = await lastLease(agent, 'cleanup');
  assert.equal(cleanup.attempt, reserved.body.attempt);
  assert.equal((await renter('/session')).status, 401);
  entered(db, cleanup.attempt);
  agent.socket.send(JSON.stringify({ type: 'pilot.lease-ack', data: cleanup }));
  await eventually(async () => assert.equal((await owner('/host/pcs')).body[0].lease?.phase, 'dirty'));
  assert.equal((await owner('/host/pcs/host-1/clean', 'POST', { attempt: cleanup.attempt })).status, 200);
  const offers = (await renter2('/session?catalog=1')).body;
  assert.deepEqual(offers.offers.map((offer: { agent: string }) => offer.agent), ['host-1'], 'người thuê khác giữ được máy ngay sau khi dọn');
  assert.equal((await renter2('/session/reserve', 'POST')).status, 200);

  // Giữa phiên thuê: chủ máy không chạy được speedtest/refresh, quản trị không bỏ được vai trò chủ máy.
  assert.equal((await owner('/host/pcs/host-1/network-test', 'POST')).status, 409);
  assert.equal((await admin('/admin/owners/200', 'DELETE')).status, 409);
  const second = (await admin('/admin/sessions')).body[0].attempt;
  assert.equal((await admin(`/admin/sessions/${second}/stop`, 'POST')).status, 200);
  const stopped = await eventually(async () => {
    const lease = await lastLease(agent, 'cleanup');
    assert.equal(lease.attempt, second);
    return lease;
  });
  entered(db, second);
  agent.socket.send(JSON.stringify({ type: 'pilot.lease-ack', data: stopped }));
  await eventually(async () => assert.equal((await owner('/host/pcs')).body[0].lease?.phase, 'dirty'));
  assert.equal((await admin('/admin/owners/200', 'DELETE')).status, 409, 'còn chờ xác nhận sạch');
  assert.equal((await owner('/host/pcs/host-1/clean', 'POST', { attempt: second })).status, 200);
  assert.equal((await admin('/admin/owners/200', 'DELETE')).status, 200);
  assert.ok(!(await admin('/admin/pcs')).body.pcs[0].enabled, 'PC của chủ máy bị bỏ vai trò thôi cho thuê');
  assert.deepEqual((await renter2('/session?catalog=1')).body.offers, []);
});

test('open signup gives any Discord account one free trial on any PC and keeps revoked accounts out', { timeout: 20_000 }, async (t) => {
  t.after(() => t_sockets.splice(0).forEach((s) => s.terminate()));
  const { url, ws, db } = await pilotServer(t, { openSignup: true });
  const admin = web(url, (await webLogin(url, 'admin-code')).session!);
  await admin('/admin/invites', 'POST', { discord: '200', role: 'owner' });
  assert.equal((await admin('/admin/users')).body.open_signup, true);
  assert.deepEqual((await admin('/me')).body.roles, ['admin'], 'quản trị/chủ máy không tự thành người thuê');
  const agents: Agent[] = [];
  let owner = admin;
  for (const [id, install, proof, minutes] of [['host-1', hex('a'), claimProof, 30], ['host-2', hex('d'), hex('e'), 20]] as const) {
    const agent = await connectAgent(ws, id, install, createHash('sha256').update(Buffer.from(proof, 'hex')).digest('hex'));
    owner = web(url, (await webLogin(url, 'owner-code', proof)).session!);
    assert.equal((await owner(`/host/pcs/${id}`, 'PUT', { name: id, price: 1000, minutes, enabled: true })).status, 200);
    db.prepare("UPDATE agents SET connect_mode='tailscale', connect_addr='100.64.0.9' WHERE agent_id=?").run(id);
    health(agent);
    await eventually(() => assert.ok(agent.messages.some((m) => m.type === 'pilot.status')));
    agents.push(agent);
  }
  const pcs = (renter: (path: string) => Promise<{ body: { offers: Array<{ agent: string; minutes: number }> } }>) =>
    renter('/session?catalog=1').then((r) => r.body.offers.map((o) => [o.agent, o.minutes]));

  // Discord chưa được mời: đăng nhập web lẫn app đều thành người thuê, mọi PC hiện lượt thử.
  const signedUp = await webLogin(url, 'stranger-code');
  assert.equal(signedUp.status, 303);
  const strangerWeb = web(url, signedUp.session!);
  const trial = async () => (await strangerWeb('/renter/overview')).body.trial;
  assert.deepEqual((await strangerWeb('/me')).body.roles, ['renter']);
  assert.equal(await trial(), 'available');
  const login = await clientToken(url, 'stranger-code');
  assert.equal(login.status, 200);
  const renter = client(url, login.token);
  assert.deepEqual(await pcs(renter), [['host-1', 30], ['host-2', 20]]);
  assert.equal((await renter('/session?catalog=1')).body.trial, 'available');

  // Giữ host-1 bằng lượt tự động; đang giữ thì không giữ thêm máy khác.
  const first = await renter('/session/reserve?agent=host-1', 'POST');
  assert.equal(first.status, 200);
  assert.equal(first.body.status, 'arming');
  assert.equal(await trial(), 'reserved');
  assert.equal((await renter('/session/reserve?agent=host-2', 'POST')).status, 409);

  // Hủy trước khi có hình: chờ chủ máy dọn, rồi hết hạn chờ thì chuyển lượt sang host-2 được.
  await lastLease(agents[0], 'arming');
  assert.equal((await renter('/session/cancel?attempt=' + first.body.attempt, 'POST')).status, 200);
  assert.equal(await trial(), 'cleanup');
  const cleanup = await lastLease(agents[0], 'cleanup');
  entered(db, cleanup.attempt);
  agents[0].socket.send(JSON.stringify({ type: 'pilot.lease-ack', data: cleanup }));
  await eventually(async () => assert.equal((await owner('/host/pcs')).body.find((pc: { agent: string }) => pc.agent === 'host-1').lease?.phase, 'dirty'));
  db.prepare('UPDATE pilot_sessions SET wait_until=1').run(); // giả lập đã qua 120s chờ hình
  assert.equal(await trial(), 'cleanup', 'chưa dọn xong');
  assert.equal((await renter('/session/reserve?agent=host-2', 'POST')).status, 409);
  assert.equal((await owner('/host/pcs/host-1/clean', 'POST', { attempt: cleanup.attempt })).status, 200);
  assert.equal(await trial(), 'available', 'chưa lên hình thì chưa tính lượt');
  for (const agent of agents) health(agent);
  assert.deepEqual(await pcs(renter), [['host-1', 30], ['host-2', 20]]);
  const second = await renter('/session/reserve?agent=host-2', 'POST');
  assert.equal(second.status, 200);
  assert.deepEqual((await strangerWeb('/renter/overview')).body.grants.map((g: { agent: string }) => g.agent), ['host-2'], 'không thành 2 lượt');

  // Lên hình là hết lượt: sau khi phiên kết thúc không giữ được máy nào nữa.
  const arming = await lastLease(agents[1], 'arming');
  agents[1].socket.send(JSON.stringify({ type: 'pilot.lease-ack', data: arming }));
  await eventually(async () => assert.equal((await renter('/session')).body.status, 'pending'));
  assert.equal((await renter('/session/frame?attempt=' + second.body.attempt, 'POST')).body.status, 'committing');
  assert.equal(await trial(), 'used');
  assert.equal((await admin(`/admin/sessions/${second.body.attempt}/stop`, 'POST')).status, 200);
  assert.equal((await renter('/session/reserve?agent=host-1', 'POST')).status, 403);
  assert.deepEqual(await pcs(renter), [['host-1', 0]]);

  // Quản trị cấp thêm lượt ở đúng PC đã dùng lượt thử: lượt thử không sống lại, grant của quản trị
  // không bị chuyển sang PC khác.
  const cleanup2 = await lastLease(agents[1], 'cleanup');
  agents[1].socket.send(JSON.stringify({ type: 'pilot.lease-ack', data: cleanup2 }));
  await eventually(async () => assert.equal((await owner('/host/pcs')).body.find((pc: { agent: string }) => pc.agent === 'host-2').lease?.phase, 'dirty'));
  assert.equal((await owner('/host/pcs/host-2/clean', 'POST', { attempt: cleanup2.attempt })).status, 200);
  assert.equal((await admin('/admin/grants', 'POST', { discord: '999', agent: 'host-2', minutes: 45, request: 'request-999-host2-000' })).status, 200);
  assert.equal(await trial(), 'used');
  assert.equal((await renter('/session/reserve?agent=host-1', 'POST')).status, 403);
  assert.deepEqual((await strangerWeb('/renter/overview')).body.grants.map((g: { agent: string; minutes: number }) => [g.agent, g.minutes]), [['host-2', 45]]);

  // Thu hồi: không tự đăng ký lại được. Quản trị mời lại thì vào được nhưng không có lượt mới.
  assert.equal((await admin('/admin/revoke', 'POST', { discord: '999' })).status, 200);
  assert.equal((await clientToken(url, 'stranger-code')).status, 403);
  const revoked = await webLogin(url, 'stranger-code');
  assert.deepEqual((await web(url, revoked.session!)('/me')).body.roles, [], 'web vẫn vào được nhưng không còn vai trò người thuê');
  assert.equal((await admin('/admin/invites', 'POST', { discord: '999', role: 'renter' })).status, 200);
  const again = await clientToken(url, 'stranger-code');
  assert.equal(again.status, 200);
  assert.equal((await client(url, again.token)('/session/reserve?agent=host-1', 'POST')).status, 403, 'mời lại không sinh lượt mới');
});

test('SPA is served under /app with a strict CSP and asset paths cannot escape the build', async (t) => {
  t.after(() => t_sockets.splice(0).forEach((s) => s.terminate()));
  const dir = mkdtempSync(join(tmpdir(), 'pc-web-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><div id="root"></div>');
  writeFileSync(join(dir, 'assets', 'app-1.js'), 'console.log(1)');
  const previous = process.env.PC_CLOUD_WEB_DIR;
  process.env.PC_CLOUD_WEB_DIR = dir;
  t.after(() => {
    process.env.PC_CLOUD_WEB_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const { url } = await pilotServer(t);
  const page = await fetch(url + '/app/host');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy')!, /script-src 'self'/);
  assert.match(page.headers.get('content-security-policy')!, /font-src 'self';/);
  const asset = await fetch(url + '/app/assets/app-1.js');
  assert.equal(asset.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal((await fetch(url + '/app/assets/..%2F..%2Fpilot.db')).status, 404);
  // Safari chỉ phát video khi server trả được từng đoạn (Range → 206).
  writeFileSync(join(dir, 'assets', 'intro-1.mp4'), '0123456789');
  const video = (range?: string) => fetch(url + '/app/assets/intro-1.mp4', { headers: range ? { range } : {} });
  const whole = await video();
  assert.deepEqual([whole.status, whole.headers.get('content-type'), whole.headers.get('accept-ranges'), whole.headers.get('content-length')], [200, 'video/mp4', 'bytes', '10']);
  assert.equal(await whole.text(), '0123456789');
  for (const [range, body, contentRange] of [['bytes=0-1', '01', 'bytes 0-1/10'], ['bytes=4-', '456789', 'bytes 4-9/10'], ['bytes=-3', '789', 'bytes 7-9/10'], ['bytes=8-99', '89', 'bytes 8-9/10']]) {
    const part = await video(range);
    assert.deepEqual([part.status, part.headers.get('content-range'), await part.text()], [206, contentRange, body], range);
  }
  for (const range of ['bytes=10-', 'bytes=-0']) {
    const outside = await video(range);
    assert.deepEqual([outside.status, outside.headers.get('content-range'), await outside.text()], [416, 'bytes */10', ''], range);
  }
  for (const range of ['bytes=5-2', 'bytes=-', 'bytes=0-1,4-5', 'items=0-1']) assert.equal((await video(range)).status, 200, 'Range sai cú pháp hoặc nhiều đoạn thì trả cả file: ' + range);
  const landing = await fetch(url + '/', { redirect: 'manual' });
  assert.equal(landing.status, 200, 'trang giới thiệu, không chuyển sang đăng nhập');
  assert.match(await landing.text(), /id="root"/);
  assert.equal(landing.headers.get('content-security-policy'), page.headers.get('content-security-policy'));
  assert.deepEqual(await (await fetch(url + '/api/web/info')).json(), { open_signup: false, payments: false });
  const ownerLink = async (query: string) => (await fetch(url + '/owner' + query, { redirect: 'manual' })).headers.get('location');
  assert.equal(await ownerLink(''), '/app/host');
  assert.equal(await ownerLink('?pc=host-1&action=clean&next=https://evil.example'), '/app/host?pc=host-1&action=clean');
  assert.equal(await ownerLink('?pc=' + encodeURIComponent('a b&action=x#/') + '&action=xoa'), '/app/host?pc=a%20b%26action%3Dx%23%2F');
  assert.equal(await ownerLink('?pc=a&pc=b'), '/app/host', 'lặp tham số thì bỏ');
  assert.equal(await ownerLink('?action=clean'), '/app/host');
  process.env.PC_CLOUD_WEB_DIR = join(dir, 'missing');
  assert.equal((await fetch(url + '/app/')).status, 503);
});

// Khởi động server trên một DB, bắt mật khẩu admin mặc định in ra log (nếu có).
async function startWithLog(t: TestContext, database: string, apiBase: string) {
  const warnings: string[] = [];
  const warn = t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); });
  const app = await createApp(new Settings('test-api', database, proxy, {}, false, {
    discord: { clientId: 'client', secret: 'secret', webRedirect: 'https://pc.test/pilot/callback', apiBase },
  }), false);
  await app.listen(0, '127.0.0.1');
  warn.mock.restore();
  const password = warnings.join('\n').match(/quản trị mặc định: admin \/ (\S+)/)?.[1];
  return { app, url: await app.getUrl(), password };
}

async function localLogin(url: string, username: string, password: string, headers: Record<string, string> = {}) {
  const response = await fetch(url + '/api/web/login', {
    method: 'POST', headers: { ...secure, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin', ...headers },
    body: JSON.stringify({ username, password }),
  });
  const text = await response.text();
  return { status: response.status, session: cookieFrom(response, '__Host-pc-web'), body: response.status === 200 ? JSON.parse(text) : text };
}

test('default admin account is created once with a logged password that must be changed before use', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-admins-'));
  const database = join(dir, 'pilot.db');
  const apiBase = await fakeDiscord(t);
  let server = await startWithLog(t, database, apiBase);
  // Đóng server trước khi xóa: Windows không xóa được file SQLite đang mở.
  t.after(async () => {
    await server.app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const initial = server.password!;
  assert.ok(initial && initial.length >= 16, 'mật khẩu ban đầu in ra log');
  const stored = new DatabaseSync(database, { readOnly: true });
  const row = stored.prepare('SELECT username, password_hash, must_change FROM web_admin_accounts').get()!;
  stored.close();
  assert.equal(row.username, 'admin');
  assert.equal(row.must_change, 1);
  assert.ok(String(row.password_hash).startsWith('scrypt$') && !String(row.password_hash).includes(initial), 'chỉ lưu hash');

  assert.equal((await localLogin(server.url, 'admin', 'wrong-password')).status, 401);
  assert.equal((await localLogin(server.url, 'nobody', initial)).status, 401);
  const plain = await fetch(server.url + '/api/web/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: initial }) });
  assert.equal(plain.status, 403, 'không qua TLS');
  assert.equal((await localLogin(server.url, 'admin', initial, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);

  const first = await localLogin(server.url, 'admin', initial);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, { must_change: true });
  const other = await localLogin(server.url, 'admin', initial);
  const api = web(server.url, first.session!);
  assert.deepEqual((await api('/me')).body, { discord_id: null, roles: ['admin'], kind: 'local', username: 'admin', must_change: true });
  assert.equal((await api('/admin/users')).status, 403, 'phải đổi mật khẩu trước');
  const legacyAdmin = await fetch(server.url + '/admin/devices', { headers: { ...secure, Cookie: '__Host-pc-web=' + first.session } });
  assert.equal(legacyAdmin.status, 401, 'trang /admin cũng chờ đổi mật khẩu');

  assert.equal((await api('/password', 'POST', { current: initial, next: 'short' })).status, 400);
  assert.equal((await api('/password', 'POST', { current: initial, next: initial })).status, 400);
  assert.equal((await api('/password', 'POST', { current: 'wrong', next: 'new-password-123' })).status, 403);
  assert.equal((await api('/password', 'POST', { current: initial, next: 'new-password-123' })).status, 200);
  assert.equal((await api('/me')).body.must_change, false);
  assert.equal((await api('/admin/users')).status, 200);
  const devices = await fetch(server.url + '/admin/devices', { headers: { ...secure, Cookie: '__Host-pc-web=' + first.session } });
  assert.equal(devices.status, 200, 'đổi mật khẩu xong vào được trang /admin');
  await devices.text();
  assert.equal((await web(server.url, other.session!)('/me')).status, 401, 'phiên khác bị đăng xuất khi đổi mật khẩu');
  assert.equal((await localLogin(server.url, 'admin', initial)).status, 401, 'mật khẩu cũ hết hiệu lực');
  assert.deepEqual((await localLogin(server.url, 'admin', 'new-password-123')).body, { must_change: false });

  // Quản trị local thêm/bỏ quản trị Discord; không còn chặn "quản trị cuối cùng".
  const notYet = await webLogin(server.url, 'admin-code');
  assert.deepEqual((await web(server.url, notYet.session!)('/me')).body.roles, [], 'chưa là admin');
  assert.equal((await web(server.url, notYet.session!)('/admin/users')).status, 403);
  assert.equal((await api('/admin/admins', 'POST', { discord: 'abc' })).status, 400);
  assert.equal((await api('/admin/admins', 'POST', { discord: '100' })).status, 200);
  const discordAdmin = web(server.url, (await webLogin(server.url, 'admin-code')).session!);
  assert.deepEqual((await discordAdmin('/me')).body, { discord_id: '100', roles: ['admin'], kind: 'discord', username: null, must_change: false });
  assert.equal((await discordAdmin('/password', 'POST', { current: 'x', next: 'new-password-456' })).status, 403);
  const { admins } = (await api('/admin/users')).body;
  assert.deepEqual(admins.map((a: { discord_id: string; added_by: string }) => [a.discord_id, a.added_by]), [['100', 'local:admin']]);
  assert.equal((await api('/admin/admins/999', 'DELETE')).status, 404);
  assert.equal((await api('/admin/admins/100', 'DELETE')).status, 200);
  assert.equal((await discordAdmin('/admin/users')).status, 403, 'bỏ quyền có hiệu lực ngay');

  // Tài khoản local bị xóa ngoài app: phiên còn trong DB nhưng không còn quyền gì.
  const temp = web(server.url, (await localLogin(server.url, 'temp', await resetFromCli(database, 'temp'))).session!);
  assert.deepEqual((await temp('/me')).body.roles, ['admin']);
  const raw = new DatabaseSync(database);
  raw.prepare("DELETE FROM web_admin_accounts WHERE username='temp'").run();
  raw.close();
  assert.deepEqual((await temp('/me')).body.roles, []);
  assert.equal((await temp('/admin/users')).status, 403);
  await server.app.close();

  // Khởi động lại: không tạo lại, không in mật khẩu nữa; mật khẩu đã đổi vẫn dùng được.
  server = await startWithLog(t, database, apiBase);
  assert.equal(server.password, undefined);
  assert.equal((await localLogin(server.url, 'admin', 'new-password-123')).status, 200);
});

test('failed admin logins lock out the caller address for a while', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-admins-'));
  const server = await startWithLog(t, join(dir, 'pilot.db'), await fakeDiscord(t));
  // Đóng server trước khi xóa: Windows không xóa được file SQLite đang mở.
  t.after(async () => {
    await server.app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const attacker = { 'X-PC-Cloud-Peer': '203.0.113.9' };
  for (let i = 0; i < 5; i++) assert.equal((await localLogin(server.url, 'admin', 'guess-' + i, attacker)).status, 401);
  assert.equal((await localLogin(server.url, 'admin', server.password!, attacker)).status, 429, 'khóa cả khi đúng mật khẩu');
  assert.equal((await localLogin(server.url, 'admin', server.password!, { 'X-PC-Cloud-Peer': '198.51.100.7' })).status, 200, 'IP khác không bị khóa');

  // Gửi song song không né được khóa: mỗi lượt được tính trước khi kiểm tra mật khẩu.
  const burst = { 'X-PC-Cloud-Peer': '192.0.2.44' };
  const statuses = await Promise.all(Array.from({ length: 10 }, (_, i) => localLogin(server.url, 'admin', 'burst-' + i, burst).then((r) => r.status)));
  assert.equal(statuses.filter((s) => s === 401).length, 5);
  assert.equal(statuses.filter((s) => s === 429).length, 5);
  assert.equal((await localLogin(server.url, 'admin', server.password!, burst)).status, 429);

  // Hết 15 phút thì thử lại được.
  const realNow = Date.now;
  t.mock.method(Date, 'now', () => realNow() + 16 * 60_000);
  assert.equal((await localLogin(server.url, 'admin', server.password!, burst)).status, 200);
});

test('reset script gives the admin a new password that must be changed and ends its sessions', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-admins-'));
  const database = join(dir, 'pilot.db');
  const server = await startWithLog(t, database, await fakeDiscord(t));
  // Đóng server trước khi xóa: Windows không xóa được file SQLite đang mở.
  t.after(async () => {
    await server.app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const session = (await localLogin(server.url, 'admin', server.password!)).session!;
  const api = web(server.url, session);
  assert.equal((await api('/password', 'POST', { current: server.password, next: 'changed-password-1' })).status, 200);

  const reset = await resetFromCli(database);
  assert.notEqual(reset, server.password);
  assert.equal((await api('/me')).status, 401, 'phiên cũ bị đăng xuất');
  assert.equal((await localLogin(server.url, 'admin', 'changed-password-1')).status, 401);
  assert.deepEqual((await localLogin(server.url, 'admin', reset)).body, { must_change: true });
  await assert.rejects(resetFromCli(database, 'bad name'));
  const created = await resetFromCli(database, 'ops');
  assert.deepEqual((await localLogin(server.url, 'ops', created)).body, { must_change: true }, 'tạo được tài khoản mới');
});

test('settings reject invalid web redirect URLs', () => {
  assert.throws(() => new Settings('b', ':memory:', '', {}, false, { discord: { webRedirect: 'http://pc.test/pilot/callback' } }));
  assert.throws(() => new Settings('b', ':memory:', '', {}, false, { discord: { webRedirect: 'https://pc.test/other' } }));
});

test('Go database migrates to Nest with pilot owners, PCs, grants and leases intact', async (t) => {
  t.after(() => t_sockets.splice(0).forEach((s) => s.terminate()));
  const dir = mkdtempSync(join(tmpdir(), 'pc-migrate-'));
  const source = join(dir, 'go.db');
  const go = new DatabaseSync(source);
  // Dạng DB của server Go: agents chưa có cột kết nối, pairing v1, bảng pilot cùng tên.
  go.exec(`CREATE TABLE agents (agent_id TEXT PRIMARY KEY, hostname TEXT, version TEXT, cpu_model TEXT, ram_mb INTEGER,
      gpu_name TEXT, gpu_vendor TEXT, gpu_encoder TEXT, hello_json TEXT, remote_addr TEXT, first_seen INTEGER, last_seen INTEGER);
    PRAGMA journal_mode=WAL;` + pilotSchema.replace(/CREATE TABLE IF NOT EXISTS pilot_admins[^\n]*\n/, '')
    .replace(/CREATE TABLE IF NOT EXISTS attempt_events[\s\S]*$/, '') + pairingSchemaV1 + `
    INSERT INTO agents(agent_id,hostname) VALUES('host-1','PC A');
    INSERT INTO pilot_owners VALUES('200');
    INSERT INTO pilot_discord_accounts VALUES('300','renter-key');
    INSERT INTO pilot_pcs(agent,install_hash,claim,owner,name,price,minutes,enabled) VALUES('host-1',x'01',x'02','200','Máy A',15000,30,1);
    INSERT INTO pilot_grants VALUES('renter-key','host-1',30);
    INSERT INTO pilot_sessions VALUES('renter-key','host-1','attempt-1',30,1,2);
    INSERT INTO pilot_leases VALUES('host-1','attempt-1','dirty',2);`);
  go.close();

  const target = join(dir, 'nest.db');
  const counts = migrateGoDatabase(source, target);
  assert.deepEqual(counts, {
    agents: 1, clients: 0, pilot_owners: 1, pilot_discord_accounts: 1, pilot_pcs: 1, pilot_grants: 1, pilot_sessions: 1, pilot_leases: 1,
  });
  assert.throws(() => migrateGoDatabase(source, target), /không ghi đè/);
  const nest = new DatabaseSync(target, { readOnly: true });
  t.after(() => {
    nest.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(nest.prepare('PRAGMA user_version').get()?.user_version, 2);
  assert.equal(nest.prepare("SELECT name FROM pilot_pcs WHERE owner='200'").get()?.name, 'Máy A');
  assert.ok(nest.prepare("SELECT 1 FROM sqlite_master WHERE name='attempt_events'").get());
  assert.ok(nest.prepare("SELECT 1 FROM sqlite_master WHERE name='pilot_admins'").get(), 'DB Go chưa có bảng admin, Nest tự tạo');

  const old = join(dir, 'old.db');
  const legacyGrants = new DatabaseSync(old);
  legacyGrants.exec('CREATE TABLE pilot_grants(renter TEXT PRIMARY KEY, agent TEXT, minutes INTEGER)');
  legacyGrants.close();
  assert.throws(() => migrateGoDatabase(old, join(dir, 'old-nest.db')), /khóa cũ/);
});

test('enroll rate limit groups IPv6 by /64', () => {
  assert.equal(peerKey('203.0.113.7'), '203.0.113.7');
  assert.equal(peerKey('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(peerKey('2001:db8:aa:bb:1:2:3:4'), '2001:db8:aa:bb::/64');
  assert.equal(peerKey('2001:db8:aa:bb::99'), '2001:db8:aa:bb::/64');
  assert.equal(peerKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(peerKey('::1'), '0:0:0:0::/64');
});

test('enroll rate limit counts per peer per minute', () => {
  const limit = new PeerRateLimit(3, 2);
  const minute = 60_000 * 1000;
  for (let i = 0; i < 3; i++) assert.ok(limit.allow('a', minute + i));
  assert.ok(!limit.allow('a', minute + 10), 'quá hạn mức trong phút');
  assert.ok(limit.allow('b', minute + 11));
  assert.ok(!limit.allow('c', minute + 12), 'bảng đếm đầy thì chặn peer mới');
  assert.ok(limit.allow('a', minute + 60_000), 'sang phút mới thì đếm lại');
});
