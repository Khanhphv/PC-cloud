import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentSocket } from '../src/agent-socket';
import { PilotHosts } from '../src/pilot/pilot-hosts';
import { settingsFromEnv } from '../src/settings-env';
import { ownerId, price, server } from './rental-server';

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

test('a failed cleanup keeps the PC hidden, says why and lets the owner confirm', async (t) => {
  const s = await server(t);
  const seen = commands(s);
  const attempt = await finish(s);
  await sync(s);
  report(s, { attempt, ok: false, error: 'còn ứng dụng đang mở' });
  await eventually(() => view(s).advice_code === 'clean_failed', 'chưa báo lỗi');
  assert.equal(view(s).clean_error, 'còn ứng dụng đang mở');
  assert.equal(s.lease()!.phase, 'dirty');
  await sync(s);
  assert.deepEqual(seen, [attempt], 'báo lỗi rồi thì không bảo dọn lại');

  // Mất mạng rồi nối lại: hỏi lại, agent trả đúng lỗi cũ, timeline không lặp.
  s.agents.set('host-1', await s.connect('host-1'));
  const again = commands(s);
  await sync(s);
  assert.deepEqual(again, [attempt]);
  report(s, { attempt, ok: false, error: 'còn ứng dụng đang mở' });
  await eventually(() => view(s).advice_code === 'clean_failed', 'chưa báo lỗi');
  assert.equal(events(s, attempt, 'clean_failed').length, 1);

  assert.equal((await s.web(ownerId)('/host/pcs/host-1/clean', { attempt })).status, 200);
  assert.equal(s.lease(), undefined);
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
