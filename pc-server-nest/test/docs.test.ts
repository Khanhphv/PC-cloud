import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildOpenApi } from '../src/docs/openapi';
import type { Schema } from '../src/docs/spec';
import { issueAgentToken } from './agent-auth';
import { ownerId, renterId, server } from './rental-server';

const adminId = '100000000000000000';
const secure = { 'X-PC-Cloud-Proxy': 'proxy' };

interface Operation {
  operationId: string; tags: string[]; summary: string; security: Array<Record<string, unknown>>;
  parameters?: Array<{ name: string; in: string; required: boolean; schema?: Schema; description?: string }>;
  responses: Record<string, { description: string; content?: Record<string, { schema: Schema }> }>;
}
const spec = buildOpenApi();
const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, operation]) => ({ key: method.toUpperCase() + ' ' + path, path, operation: operation as Operation })));
const operation = (key: string) => operations.find((item) => item.key === key)?.operation;

// Không phải API JSON: trang HTML, SPA, file tải về, đăng nhập Discord bằng chuyển hướng, và chính trang tài liệu.
const undocumented = new Set([
  'GET /', 'GET /app', 'GET /app/*path', 'GET /terms', 'GET /owner', 'GET /download/{name}',
  'GET /pilot/login', 'POST /pilot/login', 'GET /pilot/callback', 'GET /pilot/connect', 'POST /pilot/logout',
  'GET /admin/pilot', 'GET /admin/devices', 'GET /admin/clients', 'POST /admin/clients',
  'GET /admin/logs', 'GET /admin/logs/devices', 'GET /admin/logs/devices/{source}/{id}', 'GET /admin/updates',
  'GET /api/docs', 'GET /api/docs/openapi.json', 'GET /api/docs/assets/{file}',
  // Giao thức MCP (JSON-RPC), công cụ tự mô tả qua tools/list: src/mcp.
  'POST /mcp', 'GET /mcp', 'DELETE /mcp',
]);

async function start(t: Parameters<typeof server>[0], extra: Record<string, unknown> = {}) {
  const s = await server(t, { extra });
  s.db().prepare("INSERT INTO pilot_admins(discord,added_by) VALUES(?,'test')").run(adminId);
  // Tạo sẵn phiên web của từng người; get() gửi cookie đó tới đường dẫn bất kỳ.
  for (const discord of [adminId, ownerId, renterId]) s.web(discord);
  const get = async (path: string, headers: Record<string, string> = {}) =>
    fetch(await s.app().getUrl() + path, { redirect: 'manual', headers: { ...secure, ...headers } });
  const as = (discord: string) => ({ Cookie: '__Host-pc-web=web-' + discord });
  return { ...s, get, as };
}

// Token đăng nhập app của người thuê, và token của một thiết bị client đã đăng ký.
async function tokens(s: Awaited<ReturnType<typeof start>>, url: string) {
  const token = randomBytes(32);
  s.db().prepare('INSERT INTO pilot_logins VALUES(?,?,?,unixepoch()+9999)').run(createHash('sha256').update(token).digest(), renterId, 'renter-' + renterId);
  s.db().prepare('INSERT INTO pilot_discord_accounts VALUES(?,?) ON CONFLICT DO NOTHING').run(renterId, 'renter-' + renterId);
  const client = randomUUID();
  const device = { Authorization: 'Bearer ' + randomBytes(32).toString('hex') };
  const enrolled = await fetch(url + '/api/v1/clients/enroll', {
    method: 'POST', headers: { ...secure, ...device, 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: client }),
  });
  assert.equal(enrolled.status, 204);
  return { login: { Authorization: 'Bearer ' + token.toString('hex') }, client, device };
}

test('every API route is documented and every documented route exists', async (t) => {
  const s = await start(t);
  const { router } = s.app().getHttpAdapter().getInstance() as {
    router: { stack: Array<{ route?: { path: string | string[]; methods: Record<string, boolean> } }> };
  };
  const real = router.stack.flatMap(({ route }) => !route ? [] : [route.path].flat().flatMap((path) =>
    Object.keys(route.methods).map((method) => method.toUpperCase() + ' ' + path.replace(/:(\w+)/g, '{$1}'))));
  assert.ok(real.length > 80, 'đọc được route của Express');
  const documented = operations.map((item) => item.key);
  assert.deepEqual(real.filter((key) => !undocumented.has(key) && !documented.includes(key)), [], 'route chưa có trong src/docs');
  assert.deepEqual(documented.filter((key) => !real.includes(key)), [], 'src/docs mô tả route không tồn tại');
  assert.deepEqual([...undocumented].filter((key) => !real.includes(key)), [], 'danh sách loại trừ đã cũ');
});

test('the OpenAPI document is consistent', () => {
  const text = JSON.stringify(spec);
  const schemas = spec.components.schemas;
  for (const [, name] of text.matchAll(/"#\/components\/schemas\/(\w+)"/g)) assert.ok(schemas[name], 'thiếu schema ' + name);
  for (const name of Object.keys(schemas)) assert.ok(text.includes(`"#/components/schemas/${name}"`), 'schema không dùng: ' + name);
  assert.equal(new Set(operations.map((item) => item.operation.operationId)).size, operations.length, 'operationId trùng');
  const tags = spec.tags.map((tag) => tag.name);
  for (const { key, path, operation } of operations) {
    assert.ok(operation.summary && operation.tags.every((tag) => tags.includes(tag)), key + ' thiếu mô tả hoặc sai nhóm');
    assert.ok(Object.keys(operation.responses).some((status) => status.startsWith('2')), key + ' thiếu response thành công');
    const declared = (operation.parameters ?? []).filter((item) => item.in === 'path');
    assert.deepEqual(declared.map((item) => item.name), [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]), key);
    for (const item of operation.parameters ?? []) assert.ok(item.schema?.type, `${key}: tham số ${item.name} thiếu kiểu`);
    assert.ok(declared.every((item) => item.required), key);
    for (const name of operation.security.flatMap(Object.keys)) assert.ok(name in spec.components.securitySchemes, key + ' ' + name);
  }
});

test('documented security matches what the server enforces', async (t) => {
  const s = await start(t);
  const url = await s.app().getUrl();
  const { login, device } = await tokens(s, url);
  const credentials: Record<string, Record<string, string>> = {
    apiToken: { Authorization: 'Bearer test-api' }, clientToken: device, renterToken: login, webSession: s.as(adminId),
    agentToken: { Authorization: 'Bearer ' + issueAgentToken(s.db(), 'host-1') },
  };
  const call = async (key: string, headers: Record<string, string> = {}) => {
    const [method, path] = key.split(' ');
    const response = await fetch(url + path.replace(/\{\w+\}/g, 'x'), {
      method, headers: { ...secure, 'Content-Type': 'application/json', ...headers }, body: method === 'GET' ? undefined : '{"agent_id":"host-1"}',
    });
    await response.body?.cancel(); // hosts/events không tự kết thúc
    return response.status;
  };
  // Trả 400 trước khi xem token; đăng xuất luôn trả 200; đăng nhập trả 401 vì sai mật khẩu.
  const skip = new Set(['POST /api/v1/clients/enroll', 'POST /api/v1/pilot/logout', 'POST /api/web/login']);
  // Chỉ xem dạng token rồi tra phiên, nên token loại khác bị từ chối bằng 400/403 thay vì 401.
  const byShape = new Set(['POST /api/v1/pilot/pair', 'POST /api/v1/pilot/hosts/{id}/headscale-key']);
  await Promise.all(operations.filter(({ key }) => !skip.has(key)).map(async ({ key, operation }) => {
    const declared = operation.security.flatMap(Object.keys);
    assert.equal(await call(key) === 401, declared.length > 0, key + ' khi không đăng nhập');
    if (!declared.length) return;
    for (const [name, headers] of Object.entries(credentials)) {
      const status = await call(key, headers);
      if (declared.includes(name)) assert.notEqual(status, 401, `${key} phải nhận ${name}`);
      else if (byShape.has(key)) assert.ok([400, 401, 403].includes(status), `${key} không được nhận ${name}: ${status}`);
      else assert.equal(status, 401, `${key} không được nhận ${name}`);
    }
  }));
});

test('only an admin web session can open the docs', async (t) => {
  const s = await start(t);
  const paths = ['/api/docs', '/api/docs/openapi.json', '/api/docs/assets/init.js', '/api/docs/assets/swagger-ui.css', '/api/docs/assets/swagger-ui-bundle.js'];
  for (const path of paths) {
    const anonymous = await s.get(path);
    assert.equal(anonymous.status, path === '/api/docs' ? 303 : 401, path);
    if (path === '/api/docs') assert.equal(anonymous.headers.get('location'), '/app/login');
    for (const discord of [ownerId, renterId]) assert.equal((await s.get(path, s.as(discord))).status, 403, path);
    const token = await s.get(path, { Authorization: 'Bearer test-api' });
    assert.notEqual(token.status, 200, 'API_TOKEN không mở được trang của trình duyệt');
    const admin = await s.get(path, s.as(adminId));
    assert.equal(admin.status, 200, path);
    assert.equal(admin.headers.get('cache-control'), 'no-store');
    assert.ok((await admin.text()).length > 100, path);
  }
  const insecure = await fetch(await s.app().getUrl() + '/api/docs', { redirect: 'manual', headers: s.as(adminId) });
  assert.equal(insecure.status, 403, 'cần HTTPS');
  const page = await s.get('/api/docs', s.as(adminId));
  assert.match(page.headers.get('content-security-policy') ?? '', /script-src 'self';/);
  assert.doesNotMatch(await page.text(), /<script>|https?:\/\//, 'không script inline, không tải từ ngoài');
  for (const file of ['package.json', 'index.html', '..%2Fpackage.json', '..%2F..%2F.env']) {
    assert.equal((await s.get('/api/docs/assets/' + file, s.as(adminId))).status, 404, file);
  }
});

// So response thật với schema: đúng kiểu, đủ field bắt buộc, không có field lạ.
function mismatch(schema: Schema, value: unknown, at = '$'): string[] {
  if (schema.$ref) return mismatch(spec.components.schemas[String(schema.$ref).split('/').at(-1)!], value, at);
  if (schema.oneOf) {
    const tried = (schema.oneOf as Schema[]).map((option) => mismatch(option, value, at));
    return tried.find((errors) => !errors.length) ?? tried.flat();
  }
  const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  const allowed = [schema.type].flat();
  if (!allowed.includes(actual) && !(actual === 'number' && allowed.includes('integer') && Number.isInteger(value))) return [`${at}: ${actual}, cần ${allowed}`];
  if (value !== null && schema.enum && !(schema.enum as unknown[]).includes(value)) return [`${at}: giá trị lạ ${value}`];
  if (Array.isArray(value)) return value.flatMap((item, index) => mismatch(schema.items as Schema, item, `${at}[${index}]`));
  if (actual !== 'object' || !schema.properties) return [];
  const properties = schema.properties as Record<string, Schema>;
  const object = value as Record<string, unknown>;
  return [
    ...((schema.required as string[] | undefined) ?? []).filter((name) => !(name in object)).map((name) => `${at}.${name}: thiếu`),
    ...Object.entries(object).flatMap(([name, item]) => (properties[name] ? mismatch(properties[name], item, `${at}.${name}`) : [`${at}.${name}: chưa khai`])),
  ];
}

test('real responses match the documented schemas', async (t) => {
  const s = await start(t, { legacyPublic: true, discord: { clientId: '1', secret: 'x' } });
  const base = await s.app().getUrl();
  const now = Math.floor(Date.now() / 1000);
  const checked = new Set<string>();
  // Danh sách rỗng thì không so được gì nên phải có dữ liệu; emptyOk: các field được phép rỗng.
  const check = async (key: string, init: { path?: string; headers?: Record<string, string>; body?: object } = {}, emptyOk: string[] = []) => {
    const [method, template] = key.split(' ');
    const response = await fetch(base + (init.path ?? template), {
      method, headers: { ...secure, 'Content-Type': 'application/json', ...init.headers }, body: init.body && JSON.stringify(init.body),
    });
    const text = await response.text();
    assert.equal(response.status, 200, `${key}: ${text}`);
    const body = JSON.parse(text);
    assert.deepEqual(mismatch(operation(key)!.responses[200].content!['application/json'].schema, body), [], key);
    const lists = Object.entries(Array.isArray(body) ? { response: body } : body ?? {});
    assert.deepEqual(lists.filter(([name, value]) => Array.isArray(value) && !value.length && !emptyOk.includes(name)).map(([name]) => name), [], key + ' có danh sách rỗng');
    checked.add(key);
    return body;
  };
  const admin = s.as(adminId);
  const owner = s.as(ownerId);
  const renter = s.as(renterId);
  const api = { Authorization: 'Bearer test-api' };

  const { login: app, client, device } = await tokens(s, base);
  s.db().prepare('INSERT INTO client_host_access(client_id,agent_id,granted_at) VALUES(?,?,?)').run(client, 'host-1', now);
  s.db().prepare(`INSERT INTO network_tests(agent_id,ts,trigger,public_ip,isp,nat_mapping,port_preserved,down_mbps,up_mbps,ping_ms,jitter_ms,stun_error,speedtest_error,raw)
    VALUES('host-1',?,'startup','203.0.113.1','ISP','endpoint-independent',1,100,50.5,3,1,'','','{}')`).run(now);
  s.db().prepare("INSERT INTO device_logs(source,device_id,ts,recv_at,line) VALUES('agent','host-1',?,?,'dòng log')").run(now, now);
  s.db().prepare(`INSERT INTO bank_transactions(account,reference,amount,content,bank,paid_at,status,created_ms)
    VALUES('0123456789','FT1',50000,'nap tien','MBBank','2026-12-24 10:00:00','unmatched',?)`).run(Date.now());
  const crash = { version: '1.0.0', title: 'a.go:1', detail: 'x', at: now };
  assert.equal((await fetch(base + '/api/v1/clients/crashes', {
    method: 'POST', headers: { ...secure, ...device, 'Content-Type': 'application/json' }, body: JSON.stringify(crash),
  })).status, 200);

  // Phiên trả tiền đi qua đủ các bước để có biên nhận, bút toán và sự kiện.
  await check('GET /api/v1/pilot/session', { path: '/api/v1/pilot/session?catalog=1', headers: app });
  const { body: held } = await s.reserve(60);
  // Token `app` là lần đăng nhập khác với s.reserve(): thấy other_device rồi nhận phiên về.
  assert.equal((await check('GET /api/v1/pilot/session', { headers: app })).other_device, true);
  await check('POST /api/v1/pilot/session/{action}', { path: '/api/v1/pilot/session/takeover?attempt=' + held.attempt, headers: app });
  s.ack();
  await check('POST /api/v1/pilot/session/{action}', { path: '/api/v1/pilot/session/frame?attempt=' + held.attempt, headers: app });
  s.ack();
  await check('POST /api/v1/pilot/session/{action}', { path: '/api/v1/pilot/session/resume?attempt=' + held.attempt, headers: app });
  await check('POST /api/v1/pilot/session/alive', { path: `/api/v1/pilot/session/alive?state=streaming&attempt=${held.attempt}`, headers: app });
  await check('GET /api/web/admin/sessions', { headers: admin });
  s.rewind(held.attempt, 20);
  await check('POST /api/v1/pilot/session/{action}', { path: '/api/v1/pilot/session/end?attempt=' + held.attempt, headers: app });
  await check('GET /api/v1/pilot/session', { path: '/api/v1/pilot/session?attempt=' + held.attempt, headers: app });
  await check('POST /api/web/admin/finance/rentals/{attempt}/refund', {
    path: `/api/web/admin/finance/rentals/${held.attempt}/refund`, headers: admin, body: { request: randomUUID(), amount: 100, reason: 'thử hoàn tiền' },
  });
  // feed() của rental-server.ts chỉ ghi cột encoding; agent thật luôn gửi đủ các số đo.
  s.db().prepare(`UPDATE metrics SET cpu_pct=1.5,ram_pct=2,gpu_util=3,gpu_temp=4,vram_used_mb=5,enc_sessions=0,idle_sec=600,
    net_rx_kbps=1,net_tx_kbps=1,rtt_avg_ms=1,rtt_max_ms=1,jitter_ms=1,ping_loss_pct=0`).run();
  // renter-cu: người thuê cũ chưa gắn Discord (legacy); lan-mien-phi: một lượt miễn phí đã qua.
  for (const id of ['renter-' + renterId, 'renter-cu']) s.db().prepare("INSERT INTO pilot_grants VALUES(?,'host-1',10)").run(id);
  s.db().prepare("INSERT INTO pilot_sessions(renter,agent,attempt,minutes,wait_until) VALUES(?,'pc-cu','lan-mien-phi',10,?)").run('renter-' + renterId, Date.now());

  await Promise.all([
    check('GET /api/v1/hosts', { headers: device }), check('GET /api/v1/hosts/resolve', { path: '/api/v1/hosts/resolve?ip=100.64.0.9', headers: device }),
    check('GET /api/v1/pilot/wallet', { headers: app }), check('GET /api/v1/payments/topup', { headers: app }), check('GET /api/v1/payments/topup', { headers: renter }),
    check('POST /api/v1/agents/enroll', { body: { agent_id: 'pc-moi', install: 'a'.repeat(64), claim: 'b'.repeat(64) } }),
    // offers rỗng vì PC đang chờ dọn; Offer đã so ở lần hỏi phiên có catalog.
    check('GET /api/web/renter/overview', { headers: renter }, ['offers']),
    ...['info', 'me', 'renter/wallet', 'renter/entries', 'renter/rentals'].map((path) => check('GET /api/web/' + path, { headers: renter })),
    ...['host/pcs', 'host/revenue'].map((path) => check('GET /api/web/' + path, { headers: owner })),
    ...['metrics', 'network'].map((name) => check(`GET /api/web/host/pcs/{agent}/${name}`, { path: '/api/web/host/pcs/host-1/' + name, headers: owner })),
    ...['me', 'admin/users', 'admin/grants', 'admin/overview', 'admin/pcs', 'admin/finance', 'admin/finance/pending', 'admin/finance/bank', 'admin/finance/rentals', 'admin/finance/fees',
      'admin/logs/server', 'admin/logs/devices', 'admin/crashes', 'admin/updates'].map((path) => check('GET /api/web/' + path, { headers: admin }, ['entries'])),
    ...['metrics', 'events'].map((name) => check(`GET /api/web/admin/pcs/{agent}/${name}`, { path: '/api/web/admin/pcs/host-1/' + name, headers: admin })),
    check('GET /api/web/admin/attempts/{attempt}/events', { path: `/api/web/admin/attempts/${held.attempt}/events`, headers: admin }),
    check('GET /api/web/admin/finance/rentals/{attempt}', { path: '/api/web/admin/finance/rentals/' + held.attempt, headers: admin }),
    ...[['renter', renterId], ['owner', ownerId]].map(([book, discord]) =>
      check('GET /api/web/admin/finance/accounts/{book}/{discord}', { path: `/api/web/admin/finance/accounts/${book}/${discord}`, headers: admin })),
    check('GET /api/web/admin/logs/devices/{source}/{id}', { path: '/api/web/admin/logs/devices/agent/host-1', headers: admin }),
    check('GET /api/web/admin/crashes/{id}', { path: '/api/web/admin/crashes/1', headers: admin }),
    ...['agents', 'report/idle-by-hour', 'report/network', 'admin/agents/updates'].map((path) => check('GET /api/' + path, { headers: api })),
    ...['', '/metrics', '/network', '/connect'].map((path) => check('GET /api/agents/{id}' + path, { path: '/api/agents/host-1' + path, headers: api })),
    check('GET /api/v1/pilot/discord'), check('GET /api/public/hosts'), check('GET /api/public/hosts/{id}/connect', { path: '/api/public/hosts/host-1/connect' }),
    check('GET /api/public/terms'), check('GET /api/public/updates/{component}', { path: '/api/public/updates/client' }),
  ]);

  // Mọi GET trả JSON phải được so ở trên.
  const missing = operations.filter(({ key, operation: { responses } }) => key.startsWith('GET ') && responses[200]?.content?.['application/json'] && !checked.has(key));
  assert.deepEqual(missing.map((item) => item.key), []);
});
