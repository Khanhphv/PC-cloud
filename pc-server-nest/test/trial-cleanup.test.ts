import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TrialWatch } from '../src/pilot/trial-watch';
import { minute, price, server } from './rental-server';

type Server = Awaited<ReturnType<typeof server>>;

// Giữ PC bằng lượt thử rồi hủy trước khi có hình; host dọn xong nhưng chủ máy chưa xác nhận sạch.
async function abandon(s: Server, agent: string) {
  const held = await s.renter('/session/reserve?agent=' + agent);
  assert.equal(held.status, 200, String(held.body));
  s.ack(agent);
  assert.equal((await s.renter('/session/cancel?attempt=' + held.body.attempt)).status, 200);
  s.ack(agent, false);
  assert.equal(s.lease(agent)!.phase, 'dirty');
  return held.body.attempt as string;
}
const age = (s: Server, attempt: string, minutes: number) =>
  s.db().prepare('UPDATE pilot_sessions SET wait_until=? WHERE attempt=?').run(Date.now() - minutes * minute, attempt);
// Job chạy mỗi phút.
const tick = (s: Server) => s.app().get(TrialWatch).tick();
const catalog = async (s: Server) => (await s.renter('/session?catalog=1', 'GET')).body;
const minutesOn = (body: { offers: Array<{ agent: string; minutes: number }> }) => Object.fromEntries(body.offers.map((o) => [o.agent, o.minutes]));

test('a free trial held by a PC nobody cleaned comes back after the waiting limit', async (t) => {
  const s = await server(t, { payments: false, openSignup: true, pcs: ['host-1', 'host-2'] });
  const attempt = await abandon(s, 'host-1');

  age(s, attempt, 1.9);
  tick(s);
  let seen = await catalog(s);
  assert.deepEqual([seen.status, seen.trial, minutesOn(seen)], ['cleanup', 'cleanup', { 'host-2': 0 }], 'còn trong hạn chờ dọn');
  assert.equal((await s.renter('/session/reserve?agent=host-2')).status, 409);

  age(s, attempt, 2);
  tick(s);
  seen = await catalog(s);
  // App chỉ mở nút Chơi ngay khi phiên cũ không còn ở trạng thái cleanup.
  assert.deepEqual([seen.status, seen.trial, minutesOn(seen)], ['empty', 'available', { 'host-2': 10 }]);
  // App gửi lại yêu cầu kết thúc cũ: 403 sẽ bị app hiểu là tài khoản mất quyền thuê.
  assert.equal((await s.renter('/session/end?attempt=' + attempt)).status, 409);
  assert.equal(s.lease('host-1')!.phase, 'dirty', 'PC cũ vẫn ẩn tới khi chủ máy xác nhận sạch');
  assert.equal((await s.renter('/session/reserve?agent=host-1')).status, 409);
  assert.equal((await s.renter('/session/reserve?agent=host-2')).status, 200);
  assert.equal(s.grants(), 1, 'không thành 2 lượt');
  tick(s);
  const released = s.db().prepare("SELECT count(*) AS n FROM attempt_events WHERE attempt=? AND kind='trial_release'").get(attempt)!;
  assert.equal(released.n, 1, 'có trong timeline, chỉ trả một lần');
});

test('a host that went offline before cleaning up does not keep the free trial either', async (t) => {
  const s = await server(t, { payments: false, openSignup: true, pcs: ['host-1', 'host-2'] });
  const { attempt } = (await s.renter('/session/reserve?agent=host-1')).body;
  s.ack();
  s.agents.get('host-1')!.terminate();
  s.db().prepare('UPDATE pilot_leases SET until_ms=?').run(Date.now() - 3 * minute);
  age(s, attempt, 3);
  tick(s);
  assert.equal((await catalog(s)).trial, 'available');
  assert.equal((await s.renter('/session/reserve?agent=host-2')).status, 200);
});

test('a trial that reached the picture stays used however long the PC waits for cleanup', async (t) => {
  const s = await server(t, { payments: false, openSignup: true, pcs: ['host-1', 'host-2'] });
  const { attempt } = (await s.renter('/session/reserve?agent=host-1')).body;
  s.ack();
  assert.equal((await s.renter('/session/frame?attempt=' + attempt)).status, 200);
  assert.equal((await s.renter('/session/end?attempt=' + attempt)).status, 200);
  s.ack('host-1', false);
  age(s, attempt, 60);
  tick(s);
  assert.equal((await catalog(s)).trial, 'used');
  assert.equal((await s.renter('/session/reserve?agent=host-2')).status, 403);
});

test('one account cannot leave PC after PC waiting for cleanup', async (t) => {
  const s = await server(t, { payments: false, openSignup: true, pcs: ['host-1', 'host-2', 'host-3'] });
  age(s, await abandon(s, 'host-1'), 3);
  tick(s);
  const second = await abandon(s, 'host-2');
  age(s, second, 60);
  tick(s);
  assert.equal((await catalog(s)).trial, 'cleanup', 'đã có 2 máy chờ dọn');
  assert.equal((await s.renter('/session/reserve?agent=host-3')).status, 409);
  // Một chủ máy dọn xong là lượt job kế tiếp trả lại.
  s.db().prepare("DELETE FROM pilot_leases WHERE agent='host-1'").run();
  tick(s);
  assert.equal((await s.renter('/session/reserve?agent=host-3')).status, 200);
});

test('renting the old PC with money later does not use up the released trial', async (t) => {
  const s = await server(t, { openSignup: true, pcs: ['host-1', 'host-2'] });
  age(s, await abandon(s, 'host-1'), 3);
  tick(s);
  assert.equal((await catalog(s)).trial, 'available');
  s.db().prepare("DELETE FROM pilot_leases WHERE agent='host-1'").run();
  const paid = await s.renter(`/session/reserve?agent=host-1&minutes=60&price=${price}`);
  assert.equal(paid.status, 200, String(paid.body));
  s.ack();
  assert.equal((await s.renter('/session/frame?attempt=' + paid.body.attempt)).status, 200);
  s.ack();
  assert.equal((await catalog(s)).trial, 'available');
});

test('the job runs every minute and stops with the server', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let runs = 0;
  const watch = new TrialWatch({ connection: { exec: () => {}, prepare: () => ({ all: () => { runs++; return []; } }) } } as never, {} as never);
  watch.onApplicationBootstrap();
  t.mock.timers.tick(59_000);
  assert.equal(runs, 0);
  t.mock.timers.tick(61_000);
  assert.equal(runs, 2);
  watch.onModuleDestroy();
  t.mock.timers.tick(120_000);
  assert.equal(runs, 2);
});
