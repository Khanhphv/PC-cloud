import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { suggestedTopups } from '../src/billing/topup-qr';
import { refreshHints } from '../src/pilot/refresh-hints';
import { loadTerms } from '../src/web/terms';
import { webRoot } from '../src/web/spa.controller';
import { ownerId, renterId, server } from './rental-server';

type Offer = { agent: string; mode: string; reason: string; paid?: boolean; packages?: { minutes: number; hold: number }[] };
type Server = Awaited<ReturnType<typeof server>>;
const offers = async (call: Server['renter']) => (await call('/session?catalog=1', 'GET')).body.offers as Offer[];
const modes = async (call: Server['renter']) => (await offers(call)).map((offer) => [offer.agent, offer.mode, offer.reason]);

test('mỗi gói trong danh sách giữ được đúng số tiền đã báo', async (t) => {
  const s = await server(t);
  s.db().prepare('UPDATE pilot_pcs SET price=10001').run(); // lẻ: phải làm tròn giống lúc giữ
  const [offer] = await offers(s.renter);
  assert.deepEqual([offer.mode, offer.reason, offer.paid], ['rent', '', true]);
  assert.deepEqual(offer.packages!.map((item) => item.minutes), [30, 60, 90, 120, 180, 240, 360, 480]);
  for (const { minutes, hold } of offer.packages!) {
    const held = await s.renter(`/session/reserve?agent=host-1&minutes=${minutes}&price=10001`);
    assert.equal(held.status, 200, String(held.body));
    assert.equal(held.body.rental.hold, hold, `${minutes} phút`);
    assert.equal((await s.renter('/session/cancel?attempt=' + held.body.attempt)).status, 200);
    s.ack('host-1', false);
  }
});

test('danh sách nói đúng việc khách làm được, khớp với lúc giữ máy', async (t) => {
  const s = await server(t, { openSignup: true, pcs: ['host-1', 'host-2', 'host-3'] });
  assert.deepEqual(await modes(s.renter), [['host-1', 'trial', ''], ['host-2', 'trial', ''], ['host-3', 'trial', '']]);

  s.db().prepare('INSERT INTO pilot_signup_trials(discord,renter,agent,used) VALUES(?,?,?,1)').run(renterId, 'renter-' + renterId, 'host-9');
  assert.deepEqual(await modes(s.renter), [['host-1', 'rent', ''], ['host-2', 'rent', ''], ['host-3', 'rent', '']]);

  // Không đặt giá: không thuê trả tiền được, lượt thử đã hết. PC của chính mình: nói rõ là của mình.
  s.db().prepare("UPDATE pilot_pcs SET price=0 WHERE agent='host-1'").run();
  s.db().prepare("UPDATE pilot_pcs SET owner=? WHERE agent='host-2'").run(renterId);
  assert.deepEqual(await modes(s.renter), [['host-1', 'none', 'trial_used'], ['host-2', 'none', 'own_pc'], ['host-3', 'rent', '']]);
  assert.deepEqual((await offers(s.renter))[0].packages, [], 'không thuê được thì không có gói');
  assert.equal((await s.reserve(60, 'host-2')).status, 409);
});

test('lượt được mời và lượt thử đang chờ: mode, reason khớp với lúc giữ máy', async (t) => {
  const s = await server(t, { pcs: ['host-1', 'host-2'] });
  // Không mở đăng ký tự do, không được mời, PC không có giá: không có lượt nào.
  s.db().prepare("UPDATE pilot_pcs SET price=0 WHERE agent='host-2'").run();
  assert.deepEqual(await modes(s.renter), [['host-1', 'rent', ''], ['host-2', 'none', 'no_trial']]);

  s.db().prepare("INSERT INTO pilot_grants(renter,agent,minutes) VALUES(?,'host-1',30)").run('renter-' + renterId);
  assert.deepEqual((await modes(s.renter))[0], ['host-1', 'trial', '']);
  assert.equal((await s.reserve(60, 'host-1')).body.trim(), 'free trial still available on this PC');
  const held = await s.renter('/session/reserve?agent=host-1');
  assert.equal(held.status, 200, String(held.body));

  const open = await server(t, { openSignup: true, pcs: ['host-1', 'host-2'] });
  open.db().prepare("UPDATE pilot_pcs SET price=0 WHERE agent='host-2'").run();
  assert.equal((await open.renter('/session/reserve?agent=host-1')).status, 200);
  assert.deepEqual((await modes(open.renter)).filter(([agent]) => agent === 'host-2'), [['host-2', 'none', 'trial_waiting']]);
});

test('giữ rồi bỏ 2 máy thì máy còn lại báo phải chờ dọn', async (t) => {
  const s = await server(t, { pcs: ['host-1', 'host-2', 'host-3'] });
  for (const agent of ['host-1', 'host-2']) {
    const { attempt } = (await s.reserve(60, agent)).body;
    s.ack(agent);
    assert.equal((await s.renter('/session/cancel?attempt=' + attempt)).status, 200);
  }
  const [offer, ...rest] = await offers(s.renter);
  assert.equal(rest.length, 0);
  assert.deepEqual([offer.agent, offer.mode, offer.reason, offer.paid], ['host-3', 'none', 'cleanup_limit', true]);
  assert.equal((await s.reserve(60, 'host-3')).body.trim(), 'too many PCs awaiting cleanup');
});

test('chu kỳ làm mới và phiên bản điều khoản chỉ đi kèm danh sách; mức nạp gợi ý nằm trong khoảng cho phép', async (t) => {
  const s = await server(t);
  const catalog = (await s.renter('/session?catalog=1', 'GET')).body;
  assert.deepEqual(catalog.refresh, refreshHints);
  assert.equal(catalog.terms_version, loadTerms(webRoot())!.version);
  const { attempt } = (await s.reserve()).body;
  const plain = (await s.renter('/session?attempt=' + attempt, 'GET')).body;
  assert.ok(!('refresh' in plain) && !('terms_version' in plain) && !('offers' in plain));
  const free = await server(t, { payments: false });
  assert.ok(!('packages' in (await offers(free.renter)).concat({} as Offer)[0]), 'tắt thanh toán thì không có gói');
  assert.ok(suggestedTopups.every((amount) => amount >= 10_000 && amount <= 20_000_000));
});

test('firewall tắt: web nói đúng firewall, không đổ cho Sunshine', async (t) => {
  const s = await server(t);
  const advice = async () => (await s.web(ownerId)('/host/pcs')).body[0].advice_code;
  const health = async (desktop: boolean) => {
    s.agents.get('host-1')!.send(JSON.stringify({ type: 'host.health', data: { uuid: 'u', api_ok: true, port: 47989, desktop, pilot_lease_gate: true } }));
    await delay(50);
  };
  const report = (host: object) => s.db().prepare('UPDATE agents SET host_json=?').run(JSON.stringify(host));
  report({ stage: 'error', error: 'Windows Firewall đang tắt (Public), không cho thuê được' });
  await health(false);
  assert.equal(await advice(), 'check_firewall');
  report({ stage: 'ready' });
  assert.equal(await advice(), 'check_sunshine');
  // Đã bật lại nhưng báo cáo 5 phút một lần còn cũ: health tốt thì không nhắc nữa.
  report({ stage: 'error', error: 'Windows Firewall đang tắt (Public), không cho thuê được' });
  await health(true);
  assert.equal(await advice(), '');
});
