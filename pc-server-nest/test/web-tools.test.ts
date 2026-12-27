import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, TestContext } from 'node:test';
import { RecentLogs, recentLogLimit } from '../src/operations/recent-logs';
import { Telemetry } from '../src/telemetry';
import { appLimit } from '../src/updates/updates-sqlite';
import { ownerId, renterId, server } from './rental-server';

const adminId = '100000000000000000';
const secure = { 'X-PC-Cloud-Proxy': 'proxy' };

// Server có 1 PC (host-1, agent giả online), tài khoản quản trị Discord và hàm gọi API web mọi method.
async function tools(t: TestContext, extra: Record<string, unknown> = {}) {
  const s = await server(t, { payments: false, extra });
  s.db().prepare("INSERT INTO pilot_admins(discord,added_by) VALUES(?,'test')").run(adminId);
  const call = (discord: string | undefined) => {
    if (discord) s.web(discord); // tạo phiên web cho tài khoản
    return async (path: string, method = 'GET', body?: unknown) => {
      const response = await fetch(await s.app().getUrl() + '/api/web' + path, {
        method, body: body === undefined ? undefined : JSON.stringify(body),
        headers: {
          ...secure, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin',
          ...(discord ? { Cookie: '__Host-pc-web=web-' + discord } : {}),
        },
      });
      const text = await response.text();
      return { status: response.status, body: response.ok && text ? JSON.parse(text) : text };
    };
  };
  return { ...s, admin: call(adminId), owner: call(ownerId), anonymous: call(undefined) };
}

test('RecentLogs keeps the newest entries with their level', () => {
  const logs = new RecentLogs({ logLevels: [] }); // không in ra stdout trong test
  for (let i = 0; i < recentLogLimit + 10; i++) logs.log('dòng ' + i);
  logs.warn('cảnh báo');
  logs.error('x'.repeat(5000));
  logs.log({ not: 'a string' } as unknown as string);
  const entries = logs.newestFirst();
  assert.equal(entries.length, recentLogLimit);
  assert.equal(entries[0].level, 'error');
  assert.equal(entries[0].text.length, 4096);
  assert.equal(entries[1].level, 'warn');
  assert.equal(entries[1].text, 'cảnh báo');
  assert.equal(entries[2].text, 'dòng ' + (recentLogLimit + 9));
  assert.ok(entries[0].at <= Date.now());
});

test('server tools API needs an admin web session', async (t) => {
  const s = await tools(t);
  for (const path of ['/admin/logs/server', '/admin/logs/devices', '/admin/logs/devices/agent/host-1', '/admin/crashes', '/admin/updates']) {
    assert.equal((await s.anonymous(path)).status, 401, path + ' không cookie');
    assert.equal((await s.owner(path)).status, 403, path + ' chủ máy');
    assert.equal((await s.admin(path)).status, 200, path + ' quản trị');
  }
  assert.equal((await s.owner('/admin/updates/agent/policy', 'PUT', { minimum: '' })).status, 403);
  assert.equal((await s.owner('/admin/updates/agents/host-1', 'POST', { immediate: false })).status, 403);
});

test('server log page returns the ring buffer newest first with levels', async (t) => {
  const s = await tools(t);
  const logs = s.app().get(RecentLogs);
  logs.setLogLevels([]); // ghi vào ring buffer nhưng không in ra stdout
  logs.log('khởi động xong');
  logs.warn('đĩa sắp đầy');
  const { body } = await s.admin('/admin/logs/server');
  const [first, second] = body.entries as Array<{ at_ms: number; level: string; text: string }>;
  assert.deepEqual([first.level, first.text], ['warn', 'đĩa sắp đầy']);
  assert.deepEqual([second.level, second.text], ['log', 'khởi động xong']);
  assert.ok(first.at_ms >= second.at_ms);
});

test('device logs list sources by name and page through lines with a filter', async (t) => {
  const s = await tools(t);
  const telemetry = s.app().get(Telemetry);
  // 1200 dòng của host-1 (hơn 2 trang), vài dòng của một client chưa đăng ký tên.
  const lines = Array.from({ length: 1200 }, (_, i) => (i % 100 === 7 ? 'ERROR pair failed #' : 'metrics ok #') + i);
  telemetry.saveLogs('agent', 'host-1', lines.slice(0, 500));
  telemetry.saveLogs('agent', 'host-1', lines.slice(500, 1000));
  telemetry.saveLogs('agent', 'host-1', lines.slice(1000));
  telemetry.saveLogs('client', 'client-9', ['<script>x</script>', 'hello']);

  const sources = (await s.admin('/admin/logs/devices')).body as Array<Record<string, unknown>>;
  assert.equal(sources.length, 2);
  const agent = sources.find((source) => source.source === 'agent')!;
  assert.equal(agent.device_id, 'host-1');
  assert.equal(agent.name, 'host-1', 'hostname từ bảng agents');
  assert.equal(agent.lines, 1200);
  assert.equal(agent.online, true);
  const client = sources.find((source) => source.source === 'client')!;
  assert.deepEqual([client.device_id, client.name, client.lines, client.online], ['client-9', '', 2, false]);
  const raw = (await s.admin('/admin/logs/devices/client/client-9')).body.items.map((item: { line: string }) => item.line);
  assert.deepEqual(raw, ['hello', '<script>x</script>'], 'JSON trả nguyên văn, React tự escape khi hiển thị');

  const first = (await s.admin('/admin/logs/devices/agent/host-1')).body as { items: Array<{ id: number; at: number; line: string }>; next: number | null };
  assert.equal(first.items.length, 500);
  assert.equal(first.items[0].line, 'metrics ok #1199', 'mới nhất trước');
  assert.ok(first.next !== null);
  assert.equal(first.next, first.items[499].id);
  const second = (await s.admin('/admin/logs/devices/agent/host-1?before=' + first.next)).body as typeof first;
  assert.equal(second.items.length, 500);
  assert.equal(second.items[0].line, 'metrics ok #699');
  const third = (await s.admin('/admin/logs/devices/agent/host-1?before=' + second.next)).body as typeof first;
  assert.equal(third.items.length, 200);
  assert.equal(third.items.at(-1)!.line, 'metrics ok #0');
  assert.equal(third.next, null);

  const filtered = (await s.admin('/admin/logs/devices/agent/host-1?q=' + encodeURIComponent('ERROR pair'))).body as typeof first;
  assert.equal(filtered.items.length, 12);
  assert.ok(filtered.items.every((item) => item.line.startsWith('ERROR pair failed')));
  const escaped = (await s.admin('/admin/logs/devices/agent/host-1?q=' + encodeURIComponent('%'))).body as typeof first;
  assert.equal(escaped.items.length, 0, 'ký tự % được tìm như chữ thường, không phải wildcard');
  assert.equal((await s.admin('/admin/logs/devices/agent/host-1?before=abc')).body.items.length, 500, 'before sai thì bỏ qua');
  assert.equal((await s.admin('/admin/logs/devices/sunshine/host-1')).status, 404);
  assert.equal((await s.admin('/admin/logs/devices/agent/khong-co')).body.items.length, 0);
});

test('update policy and queue work from the admin web session', async (t) => {
  const s = await tools(t);
  const status = async () => (await s.admin('/admin/updates')).body as {
    client: { minimum: string; version: string }; agent: { minimum: string; version: string };
    hosts: Array<{ id: string; hostname: string; version: string; online: boolean; can_update: boolean; status: string }>;
  };
  const before = await status();
  assert.equal(before.client.minimum, '');
  assert.deepEqual(before.hosts.map((host) => [host.id, host.online, host.can_update]), [['host-1', true, false]]);

  assert.equal((await s.admin('/admin/updates/agent/policy', 'PUT', { minimum: 'v1' })).status, 400, 'dạng phiên bản sai');
  assert.equal((await s.admin('/admin/updates/agent/policy', 'PUT', { minimum: 123 })).status, 400, 'số không được hiểu là tắt chính sách');
  assert.equal((await s.admin('/admin/updates/agent/policy', 'PUT', {})).status, 400, 'thiếu minimum');
  assert.equal((await s.admin('/admin/updates/sunshine/policy', 'PUT', { minimum: '' })).status, 400, 'thành phần lạ');
  // Không có catalog phát hành trong test: bất kỳ phiên bản tối thiểu nào cũng không có gói đáp ứng.
  assert.equal((await s.admin('/admin/updates/client/policy', 'PUT', { minimum: '1.2.3' })).status, 400);
  assert.equal((await s.admin('/admin/updates/client/policy', 'PUT', { minimum: '' })).status, 200, 'tắt bắt buộc luôn được');
  assert.equal((await status()).client.minimum, '');

  assert.equal((await s.admin('/admin/updates/agents/host-1', 'POST', { immediate: 'yes' })).status, 400);
  assert.equal((await s.admin('/admin/updates/agents/khong-co', 'POST', { immediate: false })).status, 404);
  assert.equal((await s.admin('/admin/updates/agents/host-1', 'POST', { immediate: false })).status, 409, 'không có gói mới hơn');
  assert.equal((await s.admin('/admin/updates/agents/host-1', 'POST', {})).status, 409, 'immediate mặc định false');
});

test('the update page lists the app version of every recently used device', async (t) => {
  const s = await tools(t);
  const url = await s.app().getUrl();
  // Bản tối thiểu cao hơn: app cũ vẫn đăng ký được và phải hiện ra để quản trị biết.
  s.db().prepare("INSERT INTO update_policy VALUES('client','9.0.0')").run();
  const enroll = async (n: number, version?: string) => assert.equal((await fetch(url + '/api/v1/clients/enroll', {
    method: 'POST', body: JSON.stringify({ client_id: '00000000-0000-4000-8000-00000000000' + n, name: 'PC ' + n }),
    headers: {
      ...secure, 'Content-Type': 'application/json', Authorization: 'Bearer ' + String(n).repeat(64),
      ...(version ? { 'X-PC-Cloud-Version': version } : {}),
    },
  })).status, 204);
  await enroll(1, '0.4.2');
  await enroll(2, '0.4.3');
  await enroll(3, '0.4.3');
  await enroll(4);
  await enroll(5, '0.4.0');
  await enroll(6, '0.4.0');
  await enroll(7, '0.4.1');
  const patch = (n: number, set: string) => s.db().prepare(`UPDATE clients SET ${set} WHERE name=?`).run('PC ' + n);
  patch(5, 'last_seen=unixepoch()-31*86400');
  patch(6, 'revoked_at=unixepoch()');
  patch(7, 'app_version=NULL,last_seen=last_seen-60');
  const { apps, source } = (await s.admin('/admin/updates')).body;
  assert.deepEqual(Object.fromEntries(apps.items.map((app: { name: string; version: string | null }) => [app.name, app.version])),
    { 'PC 1': '0.4.2', 'PC 2': '0.4.3', 'PC 3': '0.4.3', 'PC 4': '', 'PC 7': null });
  assert.equal(apps.more, false);
  assert.deepEqual([apps.items[4].name, apps.items[4].version], ['PC 7', null], 'mới dùng nhất ở trên');
  assert.deepEqual(source, {
    repo: '', checked_at: 0, error: '', skipped: [],
    downloads: { client: { url: '', version: '', tag: '', from: '' }, agent: { url: '', version: '', tag: '', from: '' } },
  });
  // Ai cũng đăng ký thiết bị được: danh sách có trần, giữ máy dùng gần nhất.
  s.db().prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?)
    INSERT INTO clients(client_id,name,token_hash,created_at,last_seen,app_version)
    SELECT 'gia-'||i,'Giả',randomblob(32),0,unixepoch()-1000,'1.0.'||i FROM n`).run(appLimit + 50);
  const flooded = (await s.admin('/admin/updates')).body.apps;
  assert.equal(flooded.items.length, appLimit);
  assert.equal(flooded.more, true);
  assert.match(flooded.items[0].name, /^PC /);
  // Không lộ ra API công khai.
  assert.deepEqual(Object.keys(await (await fetch(url + '/api/public/updates/client')).json()).sort(), ['minimum', 'sha256', 'signature', 'url', 'version']);
});

test('old server-rendered tool URLs redirect into the SPA', async (t) => {
  const s = await tools(t);
  const url = await s.app().getUrl();
  const location = async (path: string) => {
    const response = await fetch(url + path, { redirect: 'manual' });
    assert.equal(response.status, 302, path);
    return response.headers.get('location');
  };
  assert.equal(await location('/admin/logs'), '/app/admin/logs');
  assert.equal(await location('/admin/logs/devices'), '/app/admin/device-logs');
  assert.equal(await location('/admin/logs/devices/agent/' + encodeURIComponent('a b&c')), '/app/admin/device-logs?source=agent&id=a+b%26c');
  assert.equal(await location('/admin/updates'), '/app/admin/updates');
  // Route tương thích /admin/updates.js cho smoke.cjs cũ đã bỏ (bộ deploy/ec2 từ 2026-12-22 kiểm /app/ + /api/web/me).
  assert.equal((await fetch(url + '/admin/updates.js')).status, 404);
});

// Danh mục phát hành ký Ed25519 như server.test.ts, để thử đường thành công của policy và xếp lịch.
function signedCatalog(t: TestContext) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const updateKey = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
  const release = (component: string) => {
    const artifact = { version: '1.2.3', url: 'https://releases.example.test/' + component + '.exe', sha256: 'ae'.repeat(32) };
    const bytes = Buffer.from(['pc-cloud-release-v1', component, 'windows-x64', artifact.version, artifact.url, artifact.sha256, ''].join('\n'));
    return { ...artifact, signature: sign(null, bytes, privateKey).toString('base64') };
  };
  const releaseCatalog = join(mkdtempSync(join(tmpdir(), 'pc-catalog-')), 'releases.json');
  writeFileSync(releaseCatalog, JSON.stringify({ agent: release('agent'), client: release('client') }));
  t.after(() => { /* thư mục tạm nhỏ, hệ điều hành dọn */ });
  return { releaseCatalog, updateKey };
}

test('with a signed catalog the admin web session sets a policy and queues an agent update', async (t) => {
  const s = await tools(t, signedCatalog(t));
  const status = async () => (await s.admin('/admin/updates')).body as { client: { minimum: string; version: string }; agent: { minimum: string; version: string }; hosts: Array<{ id: string; status: string; target: string }> };
  assert.equal((await status()).agent.version, '1.2.3');
  assert.equal((await s.admin('/admin/updates/client/policy', 'PUT', { minimum: '1.2.4' })).status, 400, 'cao hơn bản mới nhất');
  assert.deepEqual((await s.admin('/admin/updates/client/policy', 'PUT', { minimum: '1.2.3' })).body, { ok: true });
  assert.equal((await status()).client.minimum, '1.2.3');

  // host-1 chạy 1.0 (agent giả), online: xếp lịch xong server gửi lệnh agent.update ngay.
  const socket = s.agents.get('host-1')!;
  const command = once(socket, 'message').then(([data]) => JSON.parse(data.toString()));
  assert.deepEqual((await s.admin('/admin/updates/agents/host-1', 'POST', { immediate: true })).body, { ok: true });
  const received = await command;
  assert.equal(received.type, 'agent.update');
  assert.equal(received.data.version, '1.2.3');
  assert.equal(received.data.immediate, true);
  assert.deepEqual((await status()).hosts.map((host) => [host.id, host.status, host.target]), [['host-1', 'queued', '1.2.3']]);
  // Chính sách agent 1.2.3: host-1 đã có job tới đúng bản đó nên job giữ nguyên (không xếp lại), chính sách được lưu.
  assert.deepEqual((await s.admin('/admin/updates/agent/policy', 'PUT', { minimum: '1.2.3' })).body, { ok: true });
  assert.equal((await status()).agent.minimum, '1.2.3');
  assert.deepEqual((await status()).hosts.map((host) => [host.id, host.status, host.target]), [['host-1', 'queued', '1.2.3']]);
});
