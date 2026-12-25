import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TrialWatch } from '../src/pilot/trial-watch';
import { minute, price, server } from './rental-server';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { AgentSocket } from '../src/agent-socket';
import { PilotHosts } from '../src/pilot/pilot-hosts';

type Server = Awaited<ReturnType<typeof server>>;

// Giữ PC bằng lượt thử, ghép nối rồi hủy trước khi có hình; host dọn xong nhưng chủ máy chưa xác nhận sạch.
async function abandon(s: Server, agent: string) {
  const held = await s.renter('/session/reserve?agent=' + agent);
  assert.equal(held.status, 200, String(held.body));
  s.ack(agent);
  await pair(s, agent, held.body.attempt);
  assert.equal((await s.renter('/session/cancel?attempt=' + held.body.attempt)).status, 200);
  s.ack(agent, false);
  assert.equal(s.lease(agent)!.phase, 'dirty');
  return held.body.attempt as string;
}
// App ghép nối qua server; agent giả trả lời xong ngay.
async function pair(s: Server, agent: string, attempt: string, ok = true) {
  const socket = s.agents.get(agent)!;
  const answer = (raw: Buffer) => {
    const command = JSON.parse(raw.toString());
    if (command.type === 'sunshine.pair') socket.send(JSON.stringify({ type: 'sunshine.pair.result', data: { req_id: command.data.req_id, ok } }));
  };
  socket.on('message', answer);
  const reply = await s.renter('/pair', 'POST', { pin: '1234', attempt, attempt_id: randomUUID() });
  socket.off('message', answer);
  assert.equal(reply.status, ok ? 200 : 502, String(reply.body));
}
// Agent báo không thực hiện được lệnh đang chờ.
// Hai lần báo cách nhau 8 giây như thật; gap=0: lệnh gửi trùng.
async function refuse(s: Server, agent = 'host-1', gap = 8_000) {
  const { attempt, phase, until } = s.lease(agent)!;
  const previous = s.app().get(AgentSocket).live(agent)!.refusal;
  if (previous) previous.at -= gap;
  const before = previous;
  s.agents.get(agent)!.send(JSON.stringify({ type: 'pilot.lease-error', data: { attempt, phase, until, error: 'Windows Firewall is off' } }));
  for (let i = 0; i < 200 && s.app().get(AgentSocket).live(agent)!.refusal === before; i++) await new Promise((r) => setTimeout(r, 5));
}
const kinds = (s: Server, attempt: string) => s.db().prepare('SELECT kind FROM attempt_events WHERE attempt=? ORDER BY id').all(attempt).map((row) => String(row.kind));
const view = (s: Server, agent = 'host-1') => s.app().get(PilotHosts).allPcs((id) => s.app().get(AgentSocket).live(id)).find((pc) => pc.agent === agent)!;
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
  const watch = new TrialWatch(
    { connection: { exec: () => {}, prepare: () => ({ all: () => { runs++; return []; } }) } } as never, {} as never,
    { dropUnconfirmed: () => [] } as never, {} as never,
  );
  watch.onApplicationBootstrap();
  t.mock.timers.tick(59_000);
  assert.equal(runs, 0);
  t.mock.timers.tick(61_000);
  assert.equal(runs, 2);
  watch.onModuleDestroy();
  t.mock.timers.tick(120_000);
  assert.equal(runs, 2);
});

// ---- Chưa ai vào máy ----

test('a PC nobody ever paired with goes back on the list without the owner', async (t) => {
  const s = await server(t, { openSignup: true, pcs: ['host-1', 'host-2', 'host-3'] });
  const { attempt } = (await s.renter('/session/reserve?agent=host-1')).body;
  s.ack();
  assert.equal((await s.renter('/session/cancel?attempt=' + attempt)).status, 200);
  assert.equal((await catalog(s)).trial, 'cleanup', 'host chưa dọn xong');
  s.ack('host-1', false);
  assert.equal(s.lease(), undefined);
  const seen = await catalog(s);
  assert.equal(seen.trial, 'available');
  assert.ok(seen.offers.some((o: { agent: string }) => o.agent === 'host-1'));
  assert.ok(kinds(s, attempt).includes('auto_clean'));
  assert.equal((await s.renter('/session/resume?attempt=' + attempt)).status, 410, 'app hỏi muộn không được coi là còn phiên');
  // Thuê trả tiền rồi bỏ 2 máy vẫn thuê được máy thứ 3, tiền về đủ.
  for (const agent of ['host-1', 'host-2']) {
    s.db().prepare('DELETE FROM pilot_grants').run();
    const held = await s.reserve(60, agent);
    assert.equal(held.status, 200, String(held.body));
    await s.renter('/session/cancel?attempt=' + held.body.attempt);
    s.ack(agent, false);
  }
  assert.equal((await s.reserve(60, 'host-3')).status, 200);
  assert.equal((await s.wallet()).held, price);
});

test('the owner still confirms once a pairing request was sent, even if it failed', async (t) => {
  const s = await server(t, { payments: false, openSignup: true, pcs: ['host-1'] });
  const { attempt } = (await s.renter('/session/reserve?agent=host-1')).body;
  s.ack();
  await pair(s, 'host-1', attempt, false);
  await s.renter('/session/cancel?attempt=' + attempt);
  s.ack('host-1', false);
  assert.equal(s.lease()!.phase, 'dirty');
});

test('without its timeline a held PC is not assumed untouched', async (t) => {
  const s = await server(t, { payments: false, openSignup: true, pcs: ['host-1'] });
  const { attempt } = (await s.renter('/session/reserve?agent=host-1')).body;
  s.ack();
  await s.renter('/session/cancel?attempt=' + attempt);
  s.db().prepare('DELETE FROM attempt_events').run(); // quá 90 ngày
  s.ack('host-1', false);
  assert.equal(s.lease()!.phase, 'dirty');
});

// ---- Host từ chối ----

test('a host that keeps refusing to open the session frees the renter at once', async (t) => {
  const s = await server(t, { payments: false, openSignup: true, pcs: ['host-1', 'host-2'] });
  const { attempt } = (await s.renter('/session/reserve?agent=host-1')).body;
  await refuse(s);
  await refuse(s, 'host-1', 0);
  assert.equal(s.lease()!.phase, 'arming', 'một lần (kể cả lệnh gửi trùng) có thể chỉ là Sunshine đang bận');
  const pushed = once(s.agents.get('host-1')!, 'message');
  await refuse(s);
  assert.equal(s.lease()!.phase, 'cleanup');
  assert.equal(JSON.parse(String((await pushed)[0])).data.phase, 'cleanup', 'host được báo dọn ngay');
  assert.equal((await s.renter('/session/resume?attempt=' + attempt)).status, 410, '403 thì app tưởng mất quyền thuê');
  assert.equal((await catalog(s)).trial, 'available');
  assert.equal((await s.renter('/session/reserve?agent=host-2')).status, 200);
  assert.ok(kinds(s, attempt).includes('refused'));

  // Dọn xong rồi vẫn tạm ẩn, không thì khách sau gặp đúng lỗi đó.
  s.agents.get('host-1')!.send(JSON.stringify({ type: 'pilot.lease-ack', data: s.lease() }));
  for (let i = 0; i < 200 && s.lease(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(s.lease(), undefined);
  assert.equal(view(s).advice_code, 'host_refused');
  assert.equal(view(s).ready, false);
  s.app().get(AgentSocket).live('host-1')!.refusal!.at -= 7 * minute;
  assert.equal(view(s).ready, true, 'hết thời gian tạm ẩn');
});

test('a refused paid rental returns the money and does not count as abandoned', async (t) => {
  const s = await server(t, { pcs: ['host-1', 'host-2', 'host-3'] });
  for (const agent of ['host-1', 'host-2']) {
    assert.equal((await s.reserve(60, agent)).status, 200);
    await refuse(s, agent);
    await refuse(s, agent);
    assert.equal(s.lease(agent)!.phase, 'cleanup');
  }
  assert.equal((await s.wallet()).held, 0);
  assert.equal((await s.reserve(60, 'host-3')).status, 200);
});

test('a refusal the server no longer waits for changes nothing', async (t) => {
  const s = await server(t, { payments: false, openSignup: true, pcs: ['host-1'] });
  await s.renter('/session/reserve?agent=host-1');
  const old = s.lease()!;
  s.ack();
  const socket = s.agents.get('host-1')!;
  for (let i = 0; i < 3; i++) socket.send(JSON.stringify({ type: 'pilot.lease-error', data: { ...old, error: 'x' } }));
  for (const data of [null, {}, { attempt: 1 }]) socket.send(JSON.stringify({ type: 'pilot.lease-error', data }));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(s.lease()!.phase, 'armed');
  assert.equal(view(s).ready, true);
});

test('a host that cannot clean up shows the owner why', async (t) => {
  const s = await server(t, { payments: false, openSignup: true, pcs: ['host-1'] });
  const { attempt } = (await s.renter('/session/reserve?agent=host-1')).body;
  s.ack();
  await s.renter('/session/cancel?attempt=' + attempt);
  for (let i = 0; i < 4; i++) await refuse(s);
  assert.equal(view(s).advice_code, 'host_refused');
  assert.equal(kinds(s, attempt).filter((kind) => kind === 'refused').length, 1, 'không ghi lại mỗi 8 giây');
  assert.equal(s.lease()!.phase, 'cleanup', 'vẫn gửi lại lệnh dọn');
});

// ---- Có hình nhưng host không xác nhận hạn ----

// Lùi lúc lên hình về `ago` phút trước.
const framedAgo = (s: Server, ago: number) => s.db().prepare('UPDATE pilot_leases SET until_ms=until_ms-?').run(ago * minute);

test('a session the host never confirmed ends and gives the free trial back', async (t) => {
  const s = await server(t, { payments: false, openSignup: true, pcs: ['host-1', 'host-2'] });
  s.db().prepare('UPDATE pilot_pcs SET minutes=50').run();
  const { attempt } = (await s.renter('/session/reserve?agent=host-1')).body;
  s.ack();
  await pair(s, 'host-1', attempt);
  assert.equal((await s.renter('/session/frame?attempt=' + attempt)).status, 200);
  s.agents.get('host-1')!.terminate();
  framedAgo(s, 2.5);
  tick(s);
  assert.equal(s.lease()!.phase, 'committing', 'app có thể vẫn đang chờ xác nhận');
  framedAgo(s, 0.6);
  tick(s);
  assert.equal(s.lease()!.phase, 'cleanup');
  age(s, attempt, 2);
  tick(s);
  assert.equal((await catalog(s)).trial, 'available');
  assert.equal((await s.renter('/session/reserve?agent=host-2')).status, 200);
  s.ack('host-1', false);
  assert.equal(s.lease('host-1')!.phase, 'dirty', 'đã có người vào máy thì chủ máy vẫn phải xác nhận');
});

test('ending an unconfirmed session early costs nothing either, a confirmed one does', async (t) => {
  const s = await server(t, { payments: false, openSignup: true, pcs: ['host-1', 'host-2'] });
  const { attempt } = (await s.renter('/session/reserve?agent=host-1')).body;
  s.ack();
  await s.renter('/session/frame?attempt=' + attempt);
  framedAgo(s, 1.1);
  assert.equal((await s.renter('/session/end?attempt=' + attempt)).body.status, 'cleanup');
  assert.equal((await catalog(s)).trial, 'cleanup', 'chờ dọn như lần giữ máy bị bỏ');
  age(s, attempt, 2);
  tick(s);
  assert.equal((await catalog(s)).trial, 'available');

  const next = (await s.renter('/session/reserve?agent=host-2')).body.attempt;
  s.ack('host-2');
  await s.renter('/session/frame?attempt=' + next);
  assert.equal((await s.renter('/session/end?attempt=' + next)).body.status, 'expired', 'vừa lên hình: chưa kết luận host lỗi');
  assert.equal((await catalog(s)).trial, 'used');
});

test('an unconfirmed paid session is not charged', async (t) => {
  const s = await server(t);
  const attempt = await s.play(60, false);
  framedAgo(s, 3.1);
  tick(s);
  assert.equal(s.lease()!.phase, 'cleanup');
  s.ack('host-1', false);
  assert.deepEqual([s.row(attempt).status, s.row(attempt).charged], ['released', 0]);
  assert.equal((await s.wallet()).available, 100_000);
});

test('a session the host did confirm is left alone', async (t) => {
  const s = await server(t);
  await s.play(60);
  framedAgo(s, 10);
  tick(s);
  assert.equal(s.lease()!.phase, 'running');
});

test('reporting a picture the host never confirms cannot lock PC after PC', async (t) => {
  for (const paid of [false, true]) {
    const s = await server(t, { payments: paid, openSignup: !paid, pcs: ['host-1', 'host-2', 'host-3'] });
    const reserve = (agent: string) => paid ? s.reserve(60, agent) : s.renter('/session/reserve?agent=' + agent);
    for (const agent of ['host-1', 'host-2']) {
      const held = await reserve(agent);
      assert.equal(held.status, 200, String(held.body));
      s.ack(agent);
      await pair(s, agent, held.body.attempt);
      await s.renter('/session/frame?attempt=' + held.body.attempt);
      s.db().prepare('UPDATE pilot_leases SET until_ms=until_ms-? WHERE agent=?').run(1.1 * minute, agent);
      assert.equal((await s.renter('/session/end?attempt=' + held.body.attempt)).status, 200);
      s.ack(agent, false);
      age(s, held.body.attempt, 5);
      tick(s);
    }
    assert.equal((await reserve('host-3')).status, 409, paid ? 'thuê trả tiền' : 'lượt thử');
  }
});

test('a host that turns out to have accepted the limit uses up the returned trial', async (t) => {
  const s = await server(t, { payments: false, openSignup: true, pcs: ['host-1', 'host-2'] });
  const { attempt } = (await s.renter('/session/reserve?agent=host-1')).body;
  s.ack();
  await pair(s, 'host-1', attempt);
  await s.renter('/session/frame?attempt=' + attempt);
  framedAgo(s, 3.1);
  tick(s);
  age(s, attempt, 2);
  tick(s);
  assert.equal((await catalog(s)).trial, 'available');
  s.ack('host-1', true); // xác nhận cũ bị mất, giờ host nối lại
  assert.equal((await catalog(s)).trial, 'used');
  assert.equal((await s.renter('/session/reserve?agent=host-2')).status, 403);
});
