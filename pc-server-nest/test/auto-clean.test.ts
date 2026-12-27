import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentSocket } from '../src/agent-socket';
import { PilotHosts } from '../src/pilot/pilot-hosts';
import { settingsFromEnv } from '../src/settings-env';
import { otherId, ownerId, price, server } from './rental-server';

type Server = Awaited<ReturnType<typeof server>>;

const health = (s: Server, extra: object = { can_clean: true }, agent = 'host-1') => s.agents.get(agent)!.send(JSON.stringify({
  type: 'host.health', data: { uuid: 'u', api_ok: true, port: 47989, desktop: true, pilot_lease_gate: true, ...extra },
}));
const report = (s: Server, data: unknown, agent = 'host-1') => s.agents.get(agent)!.send(JSON.stringify({ type: 'pilot.clean-result', data }));
const view = (s: Server, agent = 'host-1') => s.app().get(PilotHosts).allPcs((id) => s.app().get(AgentSocket).live(id)).find((pc) => pc.agent === agent)!;
const events = (s: Server, attempt: string, kind: string) =>
  s.db().prepare('SELECT source,detail FROM attempt_events WHERE attempt=? AND kind=?').all(attempt, kind).map((row) => ({ ...row }));

async function eventually(check: () => boolean, what: string) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await delay(5);
  }
  assert.fail(what);
}
// Lệnh pilot.clean server đã gửi cho từng agent.
function commands(s: Server, agent = 'host-1') {
  const seen: string[] = [];
  s.agents.get(agent)!.on('message', (raw) => {
    const message = JSON.parse(String(raw));
    if (message.type === 'pilot.clean') seen.push(message.data.attempt);
  });
  return seen;
}
// Agent gửi health rồi server xử lý xong: pilot.status luôn được gửi trước lệnh dọn trong cùng lượt.
async function sync(s: Server, extra?: object) {
  const socket = s.agents.get('host-1')!;
  const answered = once(socket, 'message');
  health(s, extra);
  await answered;
  await delay(20);
}
// Khách chơi rồi bấm Kết thúc; host đã ngắt và báo dọn phiên xong.
async function finish(s: Server) {
  const attempt = await s.play();
  assert.equal((await s.renter('/session/end?attempt=' + attempt)).status, 200);
  s.ack();
  assert.equal(s.lease()!.phase, 'dirty');
  return attempt;
}

test('the PC goes back on the list once the agent has cleaned it', async (t) => {
  const s = await server(t);
  const seen = commands(s);
  const attempt = await finish(s);
  const money = { wallet: await s.wallet(), earned: s.earned(), rental: s.row(attempt) };
  await sync(s);
  assert.deepEqual(seen, [attempt]);
  const waiting = view(s);
  assert.deepEqual([waiting.advice_code, waiting.status, waiting.state, waiting.can_clean, waiting.auto_clean],
    ['auto_cleaning', 'Cần xử lý', 'needs_action', true, true], 'status giữ nguyên chữ cho tray đã phát hành');
  assert.equal((await s.reserve()).status, 409, 'đang dọn thì chưa cho thuê');

  report(s, { attempt, ok: true });
  await eventually(() => !s.lease(), 'lease chưa được bỏ');
  assert.equal(view(s).advice_code, '');
  assert.deepEqual(events(s, attempt, 'clean').map((e) => e.source), ['host']);
  assert.deepEqual({ wallet: await s.wallet(), earned: s.earned(), rental: s.row(attempt) }, money, 'dọn máy không đụng tới tiền');
  await sync(s);
  assert.deepEqual(seen, [attempt], 'xong rồi thì thôi gửi');
});

// Không chờ tới host.health kế tiếp: PC bị ẩn suốt thời gian đó.
test('cleaning starts as soon as the host confirms the session is closed', async (t) => {
  const s = await server(t);
  await sync(s);
  const seen = commands(s);
  const attempt = await s.play();
  assert.equal((await s.renter('/session/end?attempt=' + attempt)).status, 200);
  const lease = s.lease()!;
  s.agents.get('host-1')!.send(JSON.stringify({ type: 'pilot.lease-ack', data: { ...lease, committed: lease.until } }));
  await eventually(() => seen.length === 1, 'chưa gửi lệnh dọn');
  assert.deepEqual(seen, [attempt]);
});

// Dọn chưa sạch thì vẫn mở lại: khách kế tiếp vào được luôn, chủ máy thấy còn sót gì để xử lý khi tiện.
test('a failed cleanup still opens the PC for the next renter and tells the owner what is left', async (t) => {
  const s = await server(t);
  const seen = commands(s);
  const attempt = await finish(s);
  await sync(s);
  report(s, { attempt, ok: false, error: 'còn ứng dụng đang mở' });
  await eventually(() => !s.lease(), 'PC bị kẹt sau khi dọn lỗi');
  const left = view(s);
  assert.deepEqual([left.state, left.status, left.advice_code, left.clean_error], ['ready', 'Sẵn sàng', 'clean_incomplete', 'còn ứng dụng đang mở']);
  assert.deepEqual([events(s, attempt, 'clean_failed').length, events(s, attempt, 'clean').length], [1, 1]);
  assert.equal((await s.login(otherId)('/session?catalog=1', 'GET')).body.offers.length, 1, 'người khác thấy PC ngay');
  report(s, { attempt, ok: false, error: 'gửi lặp' });
  await sync(s);
  assert.deepEqual(seen, [attempt]);
  assert.equal(events(s, attempt, 'clean_failed').length, 1);

  // Lời nhắc không mất khi agent nối lại hay lần dọn sau sạch: đồ còn sót vẫn ở đó tới khi chủ máy kiểm.
  s.agents.set('host-1', await s.connect('host-1'));
  assert.equal(view(s).clean_error, 'còn ứng dụng đang mở');
  const next = await finish(s);
  await sync(s);
  report(s, { attempt: next, ok: true });
  await eventually(() => !s.lease(), 'lease chưa được bỏ');
  assert.deepEqual([view(s).advice_code, view(s).clean_attempt], ['clean_incomplete', attempt]);
  assert.equal((await s.web(otherId)('/host/pcs/host-1/clean', { attempt })).status, 403);
  const owner = s.web(ownerId);
  assert.equal((await owner('/host/pcs/host-1/clean', { attempt: next })).status, 403);
  assert.equal((await owner('/host/pcs/host-1/clean', { attempt })).status, 200);
  assert.deepEqual([view(s).advice_code, view(s).clean_error, view(s).clean_attempt], ['', '', '']);
});

// Trước bản này PC dọn lỗi phải chờ chủ máy xác nhận tay: đã xác nhận thì không nhắc lại sau khi nâng cấp.
test('a failure the owner already confirmed is not brought up again', async (t) => {
  const s = await server(t);
  const attempt = await finish(s);
  s.db().prepare("INSERT INTO attempt_events(attempt,agent,source,kind,detail,at_ms) VALUES(?,'host-1','host','clean_failed','x',?)").run(attempt, Date.now());
  assert.equal((await s.web(ownerId)('/host/pcs/host-1/clean', { attempt })).status, 200);
  assert.deepEqual([s.lease(), view(s).clean_error], [undefined, '']);
});

test('a PC whose agent never answers opens anyway', async (t) => {
  const s = await server(t);
  const attempt = await finish(s);
  await sync(s);
  await sync(s);
  assert.equal(s.lease()?.phase, 'dirty', 'còn trong thời gian agent dọn');
  s.app().get(AgentSocket).live('host-1')!.cleanAsked!.at -= 7 * 60_000;
  await sync(s);
  assert.equal(s.lease(), undefined);
  assert.equal(events(s, attempt, 'clean_failed').length, 1);
});

// Chuột phím cuối của khách vừa ra không phải là chủ máy đang ngồi đó.
test('the last input of the renter who just left does not hide the PC', async (t) => {
  const s = await server(t);
  const attempt = await finish(s);
  await sync(s);
  report(s, { attempt, ok: true });
  await eventually(() => !s.lease(), 'lease chưa được bỏ');
  const now = Math.floor(Date.now() / 1000);
  s.db().prepare("INSERT INTO metrics(agent_id,ts,recv_at,raw,encoding,idle_sec) VALUES('host-1',?,?,'{}',0,0)").run(now, now);
  assert.equal(view(s).advice_code, '');
  s.db().prepare("UPDATE attempt_events SET at_ms=at_ms-60000 WHERE kind='dirty'").run();
  assert.equal(view(s).advice_code, 'in_use', 'chạm chuột sau khi khách ra thì là người tại máy');
  // Host mất mạng nên báo muộn: khách đã bị ngắt đúng hạn từ trước đó.
  s.db().prepare("UPDATE attempt_events SET at_ms=? WHERE kind='dirty'").run(Date.now());
  s.db().prepare('UPDATE pilot_sessions SET deadline=? WHERE attempt=?').run(Date.now() - 8 * 60_000, attempt);
  assert.equal(view(s).advice_code, 'in_use', 'chủ máy ngồi vào trước khi host có mạng lại');
});

test('an agent that cannot clean, or a PC with cleaning turned off, waits for the owner', async (t) => {
  const s = await server(t);
  const seen = commands(s);
  const attempt = await finish(s);
  await sync(s, {});
  assert.deepEqual(seen, [], 'agent cũ không hiểu lệnh này');
  assert.equal(view(s).advice_code, 'clean_desktop');

  const settings = { name: 'Máy A', price, minutes: 10, enabled: true };
  const owner = s.web(ownerId);
  assert.equal((await owner('/host/pcs/host-1', { ...settings, auto_clean: 'no' }, 'PUT')).status, 400);
  assert.equal((await owner('/host/pcs/host-1', { ...settings, auto_clean: false }, 'PUT')).status, 200);
  assert.equal((await owner('/host/pcs/host-1', settings, 'PUT')).status, 200);
  assert.equal((await owner('/host/pcs')).body[0].auto_clean, false, 'trang web bản cũ không gửi trường này');
  await sync(s);
  assert.deepEqual(seen, []);
  assert.equal(view(s).advice_code, 'clean_desktop');
  report(s, { attempt, ok: true });
  await sync(s);
  assert.equal(s.lease()?.phase, 'dirty', 'vừa tắt tự dọn thì kết quả gửi muộn không mở máy');
});

test('PC_CLOUD_AUTO_CLEAN=0 stops it everywhere', async (t) => {
  const env = { API_TOKEN: 'x', PC_CLOUD_PROXY_SECRET: 'p' };
  assert.equal(settingsFromEnv({ ...env, PC_CLOUD_AUTO_CLEAN: '0' }).autoClean, false);
  assert.equal(settingsFromEnv(env).autoClean, true);

  const s = await server(t, { extra: { autoClean: false } });
  const seen = commands(s);
  const attempt = await finish(s);
  await sync(s);
  report(s, { attempt, ok: true });
  await sync(s);
  assert.deepEqual(seen, []);
  assert.equal(s.lease()?.phase, 'dirty');
  assert.equal(view(s).advice_code, 'clean_desktop');
});

test('only the result for the session waiting on that PC opens it', async (t) => {
  const s = await server(t, { pcs: ['host-1', 'host-2'] });
  const running = await s.play();
  health(s);
  report(s, { attempt: running, ok: true });
  await sync(s);
  assert.equal(s.lease()!.phase, 'running', 'phiên đang chơi không bị bỏ');
  assert.equal((await s.renter('/session/end?attempt=' + running)).status, 200);
  s.ack();
  report(s, { attempt: running, ok: true }, 'host-2');
  for (const data of [null, {}, { attempt: 'f'.repeat(32), ok: true }, { attempt: running }, { attempt: running, ok: 'yes' }]) report(s, data);
  await sync(s);
  assert.equal(s.lease()?.phase, 'dirty');
});

// Agent đang dọn mà chủ máy tự xác nhận hoặc tắt tự dọn: phải biết ngay để dừng, không chờ host.health kế tiếp.
test('the agent is told at once when the owner takes over', async (t) => {
  const s = await server(t);
  const attempt = await finish(s);
  await sync(s);
  const owner = s.web(ownerId);
  const next = async () => {
    for (;;) {
      const message = JSON.parse(String((await once(s.agents.get('host-1')!, 'message'))[0]));
      if (message.type === 'pilot.status') return message.data;
    }
  };
  let pushed = next();
  assert.equal((await owner('/host/pcs/host-1', { name: 'A', price, minutes: 10, enabled: true, auto_clean: false }, 'PUT')).status, 200);
  assert.deepEqual([(await pushed).phase, (await pushed).advice_code], ['dirty', 'clean_desktop']);
  pushed = next();
  assert.equal((await owner('/host/pcs/host-1/clean', { attempt })).status, 200);
  assert.deepEqual([(await pushed).phase, (await pushed).attempt], ['', '']);
});
