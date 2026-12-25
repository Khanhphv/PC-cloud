import assert from 'node:assert/strict';
import { ForbiddenException, Logger } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentSocket } from '../src/agent-socket';
import { mcpTokenCli } from '../src/mcp-token';
import { McpController, mcpRequestsPerMinute } from '../src/mcp/mcp.controller';
import { McpTokens } from '../src/mcp/mcp-tokens';
import { CrashReports } from '../src/operations/crash-reports';
import { RecentLogs } from '../src/operations/recent-logs';
import { ownerId, renterId, server } from './rental-server';

const secure = { 'X-PC-Cloud-Proxy': 'proxy' };
const publicIp = '118.70.67.109';
const leaked = 'c0ffee'.repeat(10) + 'beef';
const toolNames = ['crashes', 'list_pcs', 'overview', 'pc_detail', 'search_logs', 'sessions'];

async function start(t: TestContext) {
  const s = await server(t);
  const { token, id } = s.app().get(McpTokens).issue('máy của Khánh');
  const send = (body: unknown, headers: Record<string, string> = {}, method = 'POST') => fetch(s.url() + '/mcp', {
    method, body: method === 'POST' ? JSON.stringify(body) : undefined,
    headers: {
      ...secure, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-06-18', ...headers,
    },
  });
  const rpc = async (method: string, params: object = {}) => {
    const response = await send({ jsonrpc: '2.0', id: 1, method, params });
    assert.equal(response.status, 200);
    const text = await response.text();
    const data = response.headers.get('content-type')!.includes('event-stream') ? text.split('\n').find((line) => line.startsWith('data: {'))!.slice(6) : text;
    return JSON.parse(data);
  };
  // Trả { error, text, data }: data là untrusted_data của công cụ.
  const call = async (name: string, args: object = {}) => {
    const { result } = await rpc('tools/call', { name, arguments: args });
    const text = result.content[0].text as string;
    return { error: !!result.isError, text, data: result.isError ? undefined : JSON.parse(text).untrusted_data };
  };
  return { ...s, token, id, send, rpc, call };
}

const ping = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };

test('MCP token: issue, verify, expire, revoke, stored as a hash', async (t) => {
  const s = await start(t);
  const tokens = s.app().get(McpTokens);
  assert.match(s.token, /^pcmcp_[0-9a-f]{64}$/);
  assert.equal(tokens.verify('Bearer ' + s.token)?.name, 'máy của Khánh');
  for (const bad of [undefined, '', s.token, 'Bearer ' + s.token + '0', 'Bearer pcmcp_' + '0'.repeat(64)]) assert.equal(tokens.verify(bad), undefined);
  const row = s.db().prepare('SELECT * FROM mcp_tokens').get()!;
  assert.ok(!Object.values(row).some((value) => String(value).includes(s.token.slice(6))));
  assert.equal((row.hash as Uint8Array).length, 32);
  assert.ok(Number(row.last_used) > 0);
  // Ổ đầy hoặc DB chỉ đọc: vẫn phải xem được tình trạng.
  s.db().exec('UPDATE mcp_tokens SET last_used=0; PRAGMA query_only=1');
  assert.equal((await s.send(ping)).status, 200);
  s.db().exec('PRAGMA query_only=0');
  assert.throws(() => tokens.issue('xuống\ndòng'));
  assert.throws(() => tokens.issue('a', 0));
  assert.throws(() => tokens.issue('a', 1.5));

  assert.equal((await s.send(ping)).status, 200);
  s.db().prepare('UPDATE mcp_tokens SET expires=unixepoch()').run();
  assert.equal((await s.send(ping)).status, 401);
  s.db().prepare('UPDATE mcp_tokens SET expires=unixepoch()+99').run();
  assert.equal(tokens.revoke(s.id), true);
  assert.equal(tokens.revoke(s.id), false);
  assert.equal((await s.send(ping)).status, 401);
});

test('MCP token CLI creates, lists and revokes', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-mcp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'x.db');
  assert.equal(mcpTokenCli(path, ['list']), 'Chưa có token nào');
  const token = mcpTokenCli(path, ['create', 'laptop', '7']).split('\n')[1];
  assert.match(token, /^pcmcp_[0-9a-f]{64}$/);
  const listed = mcpTokenCli(path, ['list']);
  assert.match(listed, /^#1 "laptop" cấp .* chưa bao giờ$/);
  assert.ok(!listed.includes(token));
  const db = new DatabaseSync(path);
  assert.equal(db.prepare('SELECT expires-created AS seconds FROM mcp_tokens').get()!.seconds, 7 * 86400);
  db.close();
  assert.throws(() => mcpTokenCli(path, ['revoke', '9']));
  assert.match(mcpTokenCli(path, ['revoke', '1']), /#1/);
  for (const args of [[], ['create'], ['create', 'a', 'x'], ['list', '1'], ['revoke'], ['create', 'a', '1', '2']]) assert.throws(() => mcpTokenCli(path, args), String(args));
});

test('/mcp accepts only its own token over HTTPS, and that token opens nothing else', async (t) => {
  const s = await start(t);
  const allowed = await s.send(ping);
  assert.equal(allowed.status, 200);
  assert.match(allowed.headers.get('cache-control')!, /no-store|no-cache/); // SDK tự đặt no-cache cho luồng SSE
  // Test gọi từ loopback (được miễn HTTPS) nên phải giả địa chỉ ngoài.
  const plain = { method: 'POST', url: '/mcp', socket: { remoteAddress: '203.0.113.5' }, headers: { authorization: 'Bearer ' + s.token } };
  await assert.rejects(s.app().get(McpController).post(plain as never, {} as never), ForbiddenException);
  assert.equal((await s.send([ping, ping])).status, 400, 'batch vượt giới hạn tần suất');
  const denied = await s.send(ping, { Authorization: '' });
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('www-authenticate'), 'Bearer');
  assert.equal((await s.send(ping, { Authorization: 'Bearer test-api' })).status, 401, 'API_TOKEN không dùng được ở /mcp');
  assert.equal((await s.send(ping, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await s.send(ping, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  for (const method of ['GET', 'DELETE']) {
    const response = await s.send(undefined, {}, method);
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'POST');
  }
  const elsewhere = { headers: { ...secure, Authorization: 'Bearer ' + s.token } };
  for (const path of ['/api/agents', '/api/admin/agents/updates', '/api/web/admin/pcs', '/api/web/admin/finance', '/api/v1/hosts', '/api/v1/pilot/session']) {
    assert.equal((await fetch(s.url() + path, elsewhere)).status, 401, path);
  }
});

test('/mcp limits requests per address before checking the token', async (t) => {
  const s = await start(t);
  // Cửa sổ là phút đồng hồ: đủ hai lượt thì chắc chắn vượt dù rơi đúng lúc sang phút.
  const statuses = await Promise.all(Array.from({ length: mcpRequestsPerMinute * 2 + 1 }, async () => (await s.send(ping, { Authorization: 'Bearer x' })).status));
  assert.ok(statuses.includes(429));
  assert.deepEqual([...new Set(statuses)].sort(), [401, 429]);
});

test('handshake lists exactly six read-only tools', async (t) => {
  const s = await start(t);
  const { result } = await s.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(result.serverInfo.name, 'pc-cloud-ops');
  assert.match(result.instructions, /UTC\+7/);
  const { tools } = (await s.rpc('tools/list')).result as { tools: Array<{ name: string; annotations: object }> };
  assert.deepEqual(tools.map((tool) => tool.name).sort(), toolNames);
  for (const tool of tools) assert.equal((tool.annotations as { readOnlyHint: boolean }).readOnlyHint, true, tool.name);
});

test('overview and list_pcs show the fleet with reasons and no prices', async (t) => {
  const s = await start(t);
  s.db().prepare("INSERT INTO agents(agent_id,hostname,version,first_seen,last_seen) VALUES('moi-1','PC-MOI','0.5.5',1,unixepoch())").run();
  let { data } = await s.call('overview');
  assert.equal(data.pcs_total, 2);
  assert.equal(data.pcs_by_state.ready, 1);
  assert.equal(data.pcs_by_state.not_activated, 1);
  assert.deepEqual(data.problems, []);
  assert.deepEqual(data.active_sessions, []);

  const fresh = (await s.call('list_pcs', { state: 'not_activated' })).data.pcs[0];
  assert.match(fresh.last_seen, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.ok(Math.abs(Date.parse(fresh.last_seen.replace(' ', 'T') + '+07:00') - Date.now()) < 60_000, fresh.last_seen);
  s.db().prepare("UPDATE pilot_pcs SET owner=NULL WHERE agent='host-1'").run();
  assert.equal((await s.call('list_pcs', { state: 'not_activated' })).data.total, 2, 'PC chưa có chủ');
  s.db().prepare("UPDATE pilot_pcs SET owner=? WHERE agent='host-1'").run(ownerId);

  const attempt = await s.play();
  data = (await s.call('overview')).data;
  assert.equal(data.pcs_by_state.renting, 1);
  assert.equal(data.active_sessions[0].attempt, attempt);
  assert.equal(data.connections_today.framed, 1);

  s.agents.get('host-1')!.terminate();
  for (let i = 0; s.app().get(AgentSocket).isOnline('host-1'); i++) {
    assert.ok(i < 200, 'server không thấy agent ngắt');
    await delay(10);
  }
  const listed = await s.call('list_pcs', { state: 'offline' });
  assert.equal(listed.data.total, 1);
  assert.equal(listed.data.pcs[0].agent_id, 'host-1');
  assert.match(listed.data.pcs[0].advice, /chưa kết nối/);
  assert.equal(listed.data.pcs[0].price, undefined);
  assert.equal((await s.call('overview')).data.problems[0].agent_id, 'host-1');
  assert.equal((await s.call('list_pcs', { state: 'xyz' })).error, true);
});

test('pc_detail summarises metrics and network', async (t) => {
  const s = await start(t);
  const insert = s.db().prepare("INSERT INTO metrics(agent_id,ts,recv_at,raw,cpu_pct) VALUES('host-1',unixepoch()-?,unixepoch(),'{}',?)");
  for (const [ago, cpu] of [[300, 10], [200, 20], [100, 60]]) insert.run(ago, cpu);
  insert.run(5 * 3600, 99);
  s.db().prepare("INSERT INTO network_tests(agent_id,ts,public_ip,isp) VALUES('host-1',unixepoch(),?,'FPT')").run(publicIp);
  const { data } = await s.call('pc_detail', { agent_id: 'host-1', hours: 1 });
  assert.equal(data.pc.agent_id, 'host-1');
  assert.equal(data.connection.mode, 'tailscale');
  assert.equal(data.connection.address, '100.64.0.9');
  assert.deepEqual(data.metrics.values.cpu_pct, { min: 10, avg: 30, max: 60, last: 60 });
  assert.equal(data.network_tests[0].isp, 'FPT');
  assert.match(data.network_tests[0].public_ip, /^ip-/);
  const missing = await s.call('pc_detail', { agent_id: 'khong-co' });
  assert.ok(missing.error && /list_pcs/.test(missing.text));
  assert.equal((await s.call('pc_detail', { agent_id: 'host-1', hours: 1000 })).error, true);
});

test('search_logs filters, pages and caps every source', async (t) => {
  const s = await start(t);
  const insert = s.db().prepare("INSERT INTO device_logs(source,device_id,ts,recv_at,line) VALUES('agent','host-1',1,unixepoch(),?)");
  for (let i = 0; i < 250; i++) insert.run(`dòng ${i} ${i % 2 ? 'lỗi' : 'ok'}`);
  insert.run('y'.repeat(3000));
  const devices = await s.call('search_logs', { source: 'agent' });
  assert.deepEqual(devices.data.devices.map((item: { device_id: string }) => item.device_id), ['host-1']);
  const first = (await s.call('search_logs', { source: 'agent', device_id: 'host-1', query: 'lỗi', limit: 100 })).data;
  assert.equal(first.lines.length, 100);
  assert.equal(first.lines[0].line, 'dòng 249 lỗi');
  const second = (await s.call('search_logs', { source: 'agent', device_id: 'host-1', query: 'lỗi', limit: 100, before: first.next })).data;
  assert.equal(second.lines.length, 25);
  assert.equal(second.next, null);
  assert.ok((await s.call('search_logs', { source: 'agent', device_id: 'host-1', limit: 1 })).data.lines[0].line.length < 600);
  assert.equal((await s.call('search_logs', { source: 'agent', device_id: 'host-1', limit: 201 })).error, true);
  assert.equal((await s.call('search_logs', { source: 'bank' })).error, true);

  const logs = s.app().get(RecentLogs);
  t.mock.method(process.stdout, 'write', () => true);
  for (const line of ['một ABC', 'hai abc', 'ba']) logs.log(line);
  t.mock.restoreAll();
  const page = (await s.call('search_logs', { source: 'server', query: 'abc', limit: 1 })).data;
  assert.equal(page.lines[0].line, 'hai abc');
  assert.equal((await s.call('search_logs', { source: 'server', query: 'abc', limit: 1, before: page.next })).data.lines[0].line, 'một ABC');
  t.mock.method(process.stdout, 'write', () => true);
  logs.warn('Phí nền tảng 1%', 'FeeRates');
  logs.log('Token "x" gọi overview', 'Mcp');
  t.mock.restoreAll();
  assert.deepEqual((await s.call('search_logs', { source: 'server', query: 'phí nền' })).data.lines, [], 'log tài chính');
  assert.ok(!logs.newestFirst().some((entry) => entry.text.includes('gọi overview')), 'nhật ký gọi công cụ không đẩy trôi log khác');
});

test('crashes and sessions: lists, details, paging, unknown ids', async (t) => {
  const s = await start(t);
  const now = Math.floor(Date.now() / 1000);
  for (let i = 0; i < 7; i++) s.app().get(CrashReports).save('agent', 'host-1', { version: '0.5.5', title: 'panic', detail: 'stack ' + i, at: now - i });
  const { groups } = (await s.call('crashes')).data;
  assert.equal(groups[0].reports, 7);
  assert.equal((await s.call('overview')).data.crashes_last_24h[0].title, 'panic');
  const first = (await s.call('crashes', { id: groups[0].id })).data;
  assert.equal(first.reports.length, 5);
  const rest = (await s.call('crashes', { id: groups[0].id, before: first.next })).data;
  assert.equal(rest.reports.length, 2);
  assert.equal(rest.next, null);
  assert.equal((await s.call('crashes', { id: 999 })).error, true);

  const attempt = await s.play();
  assert.equal((await s.call('sessions')).data.sessions[0].attempt, attempt);
  const { events } = (await s.call('sessions', { attempt })).data;
  assert.ok(events.some((event: { kind: string }) => event.kind === 'frame'));
  assert.equal((await s.call('sessions', { attempt: 'khong-co' })).error, true);
});

test('a crash report keeps the last log lines before the crash', async (t) => {
  const s = await start(t);
  const detail = 'STACK-ĐẦU\n' + 'giữa\n'.repeat(4000) + 'DÒNG-CUỐI';
  s.app().get(CrashReports).save('client', 'c-1', { version: '0.4.3', title: 'x', detail, at: Math.floor(Date.now() / 1000) });
  const { groups } = (await s.call('crashes')).data;
  const shown = (await s.call('crashes', { id: groups[0].id })).data.reports[0].detail as string;
  assert.ok(shown.startsWith('STACK-ĐẦU') && shown.endsWith('DÒNG-CUỐI') && shown.includes('[đã cắt]'), shown.slice(-40));
  assert.ok(shown.length < 8100);
});

test('a PC stuck in cleanup after its session ended is a problem, not ready', async (t) => {
  const s = await start(t);
  const until = (minutesAgo: number) => s.db().prepare("INSERT OR REPLACE INTO pilot_leases(agent,attempt,phase,until_ms) VALUES('host-1','a1','cleanup',?)")
    .run(Date.now() - minutesAgo * 60_000);
  until(1);
  assert.deepEqual((await s.call('overview')).data.problems, [], 'agent còn đang dọn');
  until(10);
  const { data } = await s.call('overview');
  assert.deepEqual([data.pcs_by_state.ready, data.pcs_by_state.needs_action], [0, 1]);
  assert.match(data.problems[0].advice, /chưa dọn xong/);
  assert.equal((await s.call('list_pcs', { state: 'needs_action' })).data.total, 1);
});

// Truy vấn chạy ngay trên luồng nhận webhook tiền và WebSocket. Trước khi sửa: hơn 2 giây ở cỡ dữ liệu này.
test('session list and hostile log queries stay fast on a large database', async (t) => {
  const s = await start(t);
  const db = s.db();
  const now = Date.now();
  db.exec('BEGIN');
  const event = db.prepare("INSERT INTO attempt_events(attempt,agent,source,kind,detail,at_ms) VALUES(?,'host-1','server',?,'',?)");
  const session = db.prepare('INSERT INTO pilot_sessions(renter,agent,attempt,minutes,wait_until) VALUES(?,?,?,30,?)');
  for (let i = 0; i < 6000; i++) {
    const at = now - (6000 - i) * 1000;
    event.run('big-' + i, 'reserve', at);
    event.run('big-' + i, 'frame', at + 500);
    if (i >= 4000) session.run('r-' + i, 'host-1', 'big-' + i, at);
  }
  const line = db.prepare("INSERT INTO device_logs(source,device_id,ts,recv_at,line) VALUES('client','bad',1,unixepoch(),?)");
  for (let i = 0; i < 1500; i++) line.run('a'.repeat(4096));
  db.exec('COMMIT');
  const timed = async (name: string, args: object) => {
    const started = performance.now();
    const { error, data } = await s.call(name, args);
    assert.equal(error, false);
    assert.ok(performance.now() - started < 700, `${name} mất ${Math.round(performance.now() - started)} ms`);
    return data;
  };
  const { sessions } = await timed('sessions', { limit: 30 });
  assert.equal(sessions.length, 30);
  assert.ok(sessions[0].reserved_at && sessions[0].first_frame_at);
  await timed('overview', {});
  assert.deepEqual((await timed('search_logs', { source: 'client', device_id: 'bad', query: 'a'.repeat(199) + 'b' })).lines, []);
});

test('no tool leaks identities, secrets or money, and none changes business data', async (t) => {
  const s = await start(t);
  const attempt = await s.play();
  const db = s.db();
  const noise = `${renterId} từ ${publicIp} Bearer ${leaked} C:\\Users\\khachhang\\x`;
  db.prepare("INSERT INTO device_logs(source,device_id,ts,recv_at,line) VALUES('agent','host-1',1,unixepoch(),?)").run(noise);
  db.prepare("INSERT INTO device_logs(source,device_id,ts,recv_at,line) VALUES('client','c-1',1,unixepoch(),?)").run(noise);
  db.prepare("INSERT INTO network_tests(agent_id,ts,public_ip,isp) VALUES('host-1',unixepoch(),?,'FPT')").run(publicIp);
  db.prepare("INSERT INTO attempt_events(attempt,agent,source,kind,detail,at_ms) VALUES(?,'host-1','admin','refund','hoàn 7.654 đ: ghi-chú-riêng',?)").run(attempt, Date.now());
  s.app().get(CrashReports).save('client', 'c-1', { version: '0.4.2', title: 'crash ' + renterId, detail: noise, at: Math.floor(Date.now() / 1000) });
  t.mock.method(process.stdout, 'write', () => true);
  s.app().get(RecentLogs).warn(noise);
  t.mock.restoreAll();

  // Mọi bảng trừ mcp_tokens (last_used) và dữ liệu agent đang gửi lên.
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>)
    .map((row) => row.name).filter((name) => name !== 'mcp_tokens');
  const snapshot = () => JSON.stringify(tables.map((name) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]));
  const beforeCalls = snapshot();
  const { groups } = (await s.call('crashes')).data;
  const outputs = await Promise.all([
    s.call('overview'), s.call('list_pcs'), s.call('pc_detail', { agent_id: 'host-1' }),
    s.call('search_logs', { source: 'server' }), s.call('search_logs', { source: 'agent', device_id: 'host-1' }),
    s.call('search_logs', { source: 'client' }), s.call('search_logs', { source: 'client', device_id: 'c-1' }),
    s.call('crashes'), s.call('crashes', { id: groups[0].id }), s.call('sessions'), s.call('sessions', { attempt }),
  ]);
  assert.equal(snapshot(), beforeCalls);
  for (const { error, text } of outputs) {
    assert.equal(error, false, text);
    for (const secret of [renterId, ownerId, publicIp, leaked, 'khachhang', '7.654', 'ghi-chú-riêng', '"price"']) assert.ok(!text.includes(secret), `${secret} trong ${text}`);
    assert.doesNotMatch(text, /\d\s*đ(?!\p{L})/u);
  }
  assert.ok(outputs[4].text.includes('[đã che]'));
});

test('an unexpected failure is logged but its detail never reaches the caller', async (t) => {
  const s = await start(t);
  t.mock.method(s.app().get(CrashReports), 'groups', () => { throw new Error('SQLITE nội bộ'); });
  const logged = t.mock.method(Logger.prototype, 'error', () => {});
  const result = await s.call('crashes');
  assert.equal(result.error, true);
  assert.ok(!result.text.includes('SQLITE'));
  assert.match(String(logged.mock.calls[0].arguments[0]), /crashes.*SQLITE nội bộ/);
});
