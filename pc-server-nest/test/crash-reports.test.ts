import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test, TestContext } from 'node:test';
import { Database } from '../src/database';
import { crashDetailLimit, CrashReports, crashesPerDevice, crashesPerSource, parseCrash } from '../src/operations/crash-reports';
import { HostsSqlite } from '../src/hosts/hosts-sqlite';
import { Settings } from '../src/settings';
import { issueAgentToken } from './agent-auth';
import { server } from './rental-server';

const secure = { 'X-PC-Cloud-Proxy': 'proxy' };
const now = Math.floor(Date.now() / 1000);
const crash = { version: '0.4.1', title: '0xC0000005 PCCloud.exe+0x1234', detail: 'stack', at: now - 60 };

function store(t: TestContext) {
  const settings = new Settings('x', ':memory:');
  const db = new Database(settings);
  t.after(() => db.onApplicationShutdown());
  new HostsSqlite(db, settings); // tạo bảng clients
  return { reports: new CrashReports(db), db: db.connection };
}

test('crash endpoints authenticate the device and store one row per report', async (t) => {
  const s = await server(t, { payments: false });
  const token = 'c'.repeat(64);
  s.db().prepare('INSERT INTO clients(client_id,token_hash,name,created_at,last_seen) VALUES(?,?,?,0,0)')
    .run('client-1', createHash('sha256').update(Buffer.from(token, 'hex')).digest(), 'Máy khách');
  const agentToken = issueAgentToken(s.db(), 'host-1');
  const url = await s.app().getUrl();
  const send = async (path: string, auth: string, body: unknown, headers: Record<string, string> = secure) => (await fetch(url + '/api/v1/' + path, {
    method: 'POST', body: JSON.stringify(body), headers: { ...headers, 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth },
  })).status;

  assert.equal(await send('clients/crashes', token, crash, {}), 403, 'phải qua HTTPS');
  assert.equal(await send('clients/crashes', 'd'.repeat(64), crash), 401);
  assert.equal(await send('agents/crashes', agentToken, { ...crash, agent_id: 'host-2' }), 401, 'token của máy khác');
  assert.equal(await send('agents/crashes', agentToken, crash), 401, 'thiếu agent_id');
  assert.equal(await send('clients/crashes', token, { ...crash, title: 5 }), 400);
  assert.equal(await send('clients/crashes', token, { ...crash, detail: 'x'.repeat(crashDetailLimit * 4) }), 413);
  // Không gửi X-PC-Cloud-Version: bản cũ hơn mức tối thiểu vẫn phải báo được crash.
  assert.equal(await send('clients/crashes', token, crash), 200);
  assert.equal(await send('clients/crashes', token, crash), 200, 'gửi lại sau khi mất phản hồi');
  assert.equal(await send('agents/crashes', agentToken, { ...crash, agent_id: 'host-1', title: 'panic: x' }), 200);
  assert.deepEqual(s.db().prepare('SELECT source,device_id FROM crash_reports ORDER BY id').all().map((row) => [row.source, row.device_id]),
    [['client', 'client-1'], ['agent', 'host-1']]);

  const statuses = [];
  for (let i = 0; i < 30; i++) statuses.push(await send('clients/crashes', token, crash));
  assert.equal(statuses.at(-1), 429, 'quá hạn mức theo IP');
});

test('crash groups merge the same location and page through reports', (t) => {
  const { reports } = store(t);
  reports.save('client', 'a', { ...crash, version: '0.4.9', at: now - 30 });
  reports.save('client', 'b', { ...crash, version: '0.4.10', at: now - 20 });
  reports.save('agent', 'a', { ...crash, title: 'panic: y', at: now - 10 });
  const groups = reports.groups();
  assert.deepEqual(groups.map((group) => [group.title, group.reports, group.devices]), [['panic: y', 1, 1], [crash.title, 2, 2]]);
  assert.deepEqual(groups[1].versions, ['0.4.10', '0.4.9']);
  const page = reports.reports(groups[1].id)!;
  assert.deepEqual(page.items.map((item) => item.device_id), ['b', 'a']);
  assert.equal(page.next, null);
  assert.deepEqual(reports.reports(groups[1].id, page.items[0].id)!.items.map((item) => item.device_id), ['a']);
  assert.equal(reports.reports(999), undefined);
});

test('crash reports are bounded per device, in total and by age', (t) => {
  const { reports, db } = store(t);
  const count = () => Number(db.prepare('SELECT count(*) AS n FROM crash_reports').get()?.n);
  for (let i = 0; i < crashesPerDevice + 5; i++) reports.save('client', 'a', { ...crash, at: now - 1000 + i }, now + 1); // nhận sau các dòng chèn bên dưới dù id nhỏ hơn
  assert.equal(count(), crashesPerDevice);
  assert.equal(db.prepare('SELECT min(at) AS at FROM crash_reports').get()?.at, now - 1000 + 5, 'bỏ báo cáo cũ nhất');
  db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${crashesPerSource})
    INSERT INTO crash_reports(source,device_id,version,title,detail,at,recv_at) SELECT 'client','m'||i,'1','t','',i,${now} FROM n`).run();
  reports.save('agent', 'pc', { ...crash, title: 'panic: z' });
  reports.save('client', 'b', crash);
  assert.equal(count(), crashesPerSource + 1, 'client đầy không đẩy mất báo cáo của agent');
  reports.save('client', 'c', crash, now + 91 * 86400);
  assert.equal(count(), 1, 'quá 90 ngày thì xóa');
  for (let i = 0; i < 120; i++) reports.save('client', 'd' + i, { ...crash, title: 't' + i, at: now + i });
  reports.save('agent', 'pc', { ...crash, title: 'panic: z', at: now - 5000 });
  const groups = reports.groups();
  assert.equal(groups.length, 101);
  assert.equal(groups.at(-1)!.title, 'panic: z', 'nhiều nhóm của app không che nhóm của agent');
});

test('parseCrash cleans untrusted text and clamps the time', () => {
  const parsed = parseCrash({ version: ' 1.2\u0000 ', title: 'a\nb\u001b[31m', detail: 'x\u0000\n\ty' + 'z'.repeat(crashDetailLimit), at: now + 5000 }, now)!;
  assert.equal(parsed.version, '1.2');
  assert.equal(parsed.title, 'a b [31m');
  assert.ok(parsed.detail.startsWith('x\n\tyz'));
  assert.equal(parsed.detail.length, crashDetailLimit);
  assert.equal(parsed.at, now);
  assert.equal(parseCrash({ ...crash, at: 5 }, now)!.at, now);
  for (const bad of [undefined, { ...crash, title: ' ' }, { ...crash, at: 'x' }, { ...crash, detail: null }]) assert.equal(parseCrash(bad, now), undefined);
});
