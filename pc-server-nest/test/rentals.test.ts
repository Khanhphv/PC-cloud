import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentSocket } from '../src/agent-socket';
import { Telemetry } from '../src/telemetry';
import { freeStart } from '../web/src/lib/money';
import { Database } from '../src/database';
import { encoderSessions } from '../src/billing/encoder-signal';
import { FeeRates } from '../src/billing/fee-rates';
import { FinanceAdmin } from '../src/billing/finance-admin';
import { rentalCost, Rentals } from '../src/billing/rentals';
import { PilotAccounts } from '../src/pilot/pilot-accounts';
import { PilotLeases } from '../src/pilot/pilot-leases';
import { minute, otherId, ownerId, price, renterId, server } from './rental-server';

test('reserving holds the full price and refuses anything the renter cannot or should not pay for', async (t) => {
  const s = await server(t, { pcs: ['host-1', 'host-2'], money: 15_000 });
  const { renter, reserve, wallet, db } = s;
  const catalog = (await renter('/session?catalog=1', 'GET')).body;
  assert.deepEqual(catalog.wallet, { balance: 15_000, held: 0, available: 15_000 });
  assert.deepEqual(catalog.offers.map((offer: { paid: boolean }) => offer.paid), [true, true]);

  for (const query of ['minutes=45', 'minutes=0', 'minutes=510', 'minutes=abc', 'minutes=']) {
    assert.equal((await renter(`/session/reserve?agent=host-1&price=${price}&${query}`)).status, 400, query);
  }
  assert.equal((await renter('/session/reserve?agent=host-1&minutes=60&price=11000')).status, 409, 'giá đã đổi');
  assert.equal((await renter('/session/reserve?agent=host-1&minutes=60')).status, 409, 'thiếu giá');
  assert.equal((await reserve(90)).status, 402);
  assert.equal(s.grants(), 0, 'bị từ chối thì không để lại lượt miễn phí');

  db().prepare('UPDATE pilot_pcs SET price=0').run();
  assert.equal((await renter('/session/reserve?agent=host-1&minutes=60&price=0')).status, 409, 'PC chưa đặt giá');
  db().prepare('UPDATE pilot_pcs SET price=?,owner=?').run(price, renterId);
  assert.equal((await reserve()).status, 409, 'PC của chính mình');
  db().prepare('UPDATE pilot_pcs SET owner=?').run(ownerId);
  db().prepare('DELETE FROM metrics').run();
  assert.equal((await reserve()).status, 409, 'không có tín hiệu GPU NVIDIA');
  s.feed('host-1', 1, 0, 0);
  s.feed('host-2', 1, 0, 0);

  // Đủ tiền cho một máy, giữ hai máy cùng lúc: đúng một yêu cầu thành công.
  const both = await Promise.all([reserve(60, 'host-1'), reserve(60, 'host-2')]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.deepEqual(await wallet(), { balance: 15_000, held: 12_000, available: 3_000 });
  const won = both.find((r) => r.status === 200)!.body;
  assert.equal(won.rental.hold, 12_000);
  // App không nhận được trả lời nên gửi lại: vẫn lần giữ máy đó, không giữ tiền thêm.
  assert.equal((await reserve(60, won.agent)).body.attempt, won.attempt);
  assert.equal((await reserve(30, won.agent)).status, 409);
  assert.equal((await wallet()).held, 12_000);

  // Phiên đã dừng nhưng host chưa xác nhận thì tiền vẫn giữ: không dùng chính số tiền đó thuê máy khác.
  s.ack(won.agent);
  assert.equal((await renter('/session/frame?attempt=' + won.attempt)).status, 200);
  assert.equal((await renter('/session/end?attempt=' + won.attempt)).body.rental.status, 'held');
  assert.equal((await reserve(60, won.agent === 'host-1' ? 'host-2' : 'host-1')).status, 402);
});

test('canceling or never getting a picture returns the money and leaves no free session behind', async (t) => {
  const s = await server(t, { openSignup: true });
  const canceled = (await s.reserve()).body.attempt;
  assert.equal((await s.renter('/session/cancel?attempt=' + canceled)).status, 200);
  assert.deepEqual(await s.wallet(), { balance: 100_000, held: 0, available: 100_000 });
  assert.equal(s.grants(), 0);
  s.ack();
  s.app().get(Database).connection.prepare('DELETE FROM pilot_leases').run();
  assert.equal((await s.renter('/session?catalog=1', 'GET')).body.trial, 'available', 'thuê trả tiền không mất lượt thử');

  // Không có hình, host offline nên không ai chuyển lease: hết 2 phút là trả tiền.
  const silent = (await s.reserve()).body.attempt;
  s.tick();
  assert.equal((await s.wallet()).held, 12_000, 'còn trong hạn chờ');
  s.db().prepare('UPDATE rentals SET until_ms=? WHERE attempt=?').run(Date.now() - 1, silent);
  s.tick();
  assert.equal((await s.wallet()).available, 100_000);
  assert.deepEqual([s.row(silent).status, s.row(silent).end_reason, s.grants()], ['released', 'expired', 0]);
  assert.equal(s.earned(), 0);
});

test('ending early charges the minutes used once and splits them between owner and platform', async (t) => {
  const s = await server(t);
  const attempt = await s.play(60);
  assert.equal((await s.renter('/session?attempt=' + attempt, 'GET')).body.rental.status, 'held');
  s.rewind(attempt, 20.5);
  const ended = (await s.renter('/session/end?attempt=' + attempt)).body;
  assert.equal(ended.status, 'expired');
  assert.deepEqual([ended.rental.used_minutes, ended.rental.charged, ended.rental.end_reason], [21, 4_200, 'end']);
  assert.deepEqual(await s.wallet(), { balance: 95_800, held: 0, available: 95_800 });
  assert.equal(s.earned(), 3_360);
  const { charged, fee, earning } = s.row(attempt);
  assert.equal(charged, Number(fee) + Number(earning));
  assert.equal(s.grants(), 0, 'trả lại tiền thì không còn lượt chơi miễn phí');

  // App gửi lại Kết thúc, host xác nhận dọn, đồng hồ 30 giây chạy: không trừ thêm.
  assert.equal((await s.renter('/session/end?attempt=' + attempt)).body.rental.charged, 4_200);
  s.ack();
  s.tick();
  assert.equal((await s.wallet()).balance, 95_800);
  assert.equal(s.earned(), 3_360);
  assert.equal((await s.renter('/session?attempt=' + attempt, 'GET')).body.rental.status, 'settled');
  assert.equal((await s.renter('/session/resume?attempt=' + attempt)).status, 410);
  assert.equal((await s.renter('/session/alive?state=streaming&attempt=' + attempt)).status, 410);
  assert.equal((await s.login(otherId)('/session?attempt=' + attempt, 'GET')).status, 403, 'người khác không xem được');
});

test('playing or holding to the end charges the whole rental, also after a server restart with the host offline', async (t) => {
  const s = await server(t);
  const attempt = await s.play(30);
  s.rewind(attempt, 30.2);
  s.db().prepare('UPDATE rentals SET alive_ms=until_ms-20000,used_until=until_ms-20000 WHERE attempt=?').run(attempt);
  await s.restart();
  s.tick();
  assert.deepEqual([s.row(attempt).status, s.row(attempt).used_minutes, s.row(attempt).flagged], ['settled', 30, 0]);
  assert.equal((await s.wallet()).balance, 94_000);

  s.db().prepare('DELETE FROM pilot_leases').run();
  await s.connect('host-1');
  const held = await s.play(30);
  assert.equal((await s.renter('/session/alive?state=holding&attempt=' + held)).status, 200);
  s.rewind(held, 25, 15);
  s.feed('host-1', 15, 0, 0);
  s.tick();
  assert.equal(s.row(held).status, 'held', 'Giữ máy thì không tự kết thúc');
  assert.ok(Date.now() - Number(s.row(held).used_until) < 5000, 'Giữ máy vẫn tính tiền');
  s.db().prepare('UPDATE rentals SET used_until=alive_ms WHERE attempt=?').run(held);
  assert.equal(s.app().get(Rentals).lost(held, 0), false);
  s.tick();
  assert.equal((await s.renter('/session/end?attempt=' + held)).body.rental.used_minutes, 26);
});

test('a renter who vanished is ended after 10 quiet minutes and does not pay for them', async (t) => {
  const s = await server(t);
  const attempt = await s.play(60);
  s.rewind(attempt, 19.9, 12);
  s.feed('host-1', 19.8, 12, 1);
  s.feed('host-1', 12, 0, 0);
  s.tick(Date.now() - 5 * minute);
  assert.equal(s.row(attempt).status, 'held', 'server vừa khởi động lại: đếm lại đủ 10 phút');
  s.tick();
  const row = s.row(attempt);
  assert.deepEqual([row.status, row.end_reason, row.used_minutes, row.flagged], ['settled', 'lost', 8, 0]);
  assert.equal(s.lease()!.phase, 'cleanup', 'host được lệnh ngắt');
  assert.equal((await s.wallet()).balance, 100_000 - 1_600);
});

test('a renter who may still be playing is never cut off', async (t) => {
  const s = await server(t);
  const attempt = await s.play(60);
  const quiet = (setup: () => void) => {
    s.db().prepare("DELETE FROM metrics").run();
    s.db().prepare('UPDATE rentals SET alive_ms=?1,used_until=?1,started_ms=?2 WHERE attempt=?3').run(Date.now() - 12 * minute, Date.now() - 20 * minute, attempt);
    setup();
    s.tick();
    return s.row(attempt).status;
  };
  assert.equal(quiet(() => s.feed('host-1', 12, 0, 1)), 'held', 'app mất server nhưng vẫn đang stream');
  assert.ok(Date.now() - Number(s.row(attempt).used_until) < 30_000, 'phần chơi thật vẫn tính tiền');
  assert.equal(quiet(() => {}), 'held', 'host mất mạng: không biết');
  assert.equal(quiet(() => s.feed('host-1', 12, 2, 0)), 'held', 'số liệu đứng từ 2 phút trước');
  assert.equal(quiet(() => s.feed('host-1', 4, 0, 0)), 'held', 'host mới có mạng lại');
  assert.equal(quiet(() => s.feed('host-1', 12, 0, null)), 'held', 'nvidia-smi không đọc được');
  // Mở lại app rồi chơi tiếp: đếm lại từ đầu.
  s.db().prepare('UPDATE rentals SET alive_ms=? WHERE attempt=?').run(Date.now() - 12 * minute, attempt);
  assert.equal((await s.renter('/session/resume?attempt=' + attempt)).status, 200);
  s.feed('host-1', 12, 0, 0);
  s.tick();
  assert.equal(s.row(attempt).status, 'held');
});

test('while the owner is recording the server cannot tell, so it neither cuts nor charges the renter', async (t) => {
  const s = await server(t);
  s.feed('host-1', 1, 0, 1);
  const attempt = await s.play(60);
  s.rewind(attempt, 19.9, 12);
  // Chủ máy tắt quay còn khách vẫn chơi, hoặc khách đã thoát còn chủ máy vẫn quay: số liệu giống hệt nhau.
  s.db().prepare('DELETE FROM metrics').run();
  s.feed('host-1', 12, 0, 1);
  s.tick();
  assert.equal(s.row(attempt).status, 'held');
  s.db().prepare('UPDATE rentals SET until_ms=? WHERE attempt=?').run(Date.now() - 1, attempt);
  s.tick();
  assert.deepEqual([s.row(attempt).end_reason, s.row(attempt).used_minutes, s.row(attempt).flagged], ['expired', 8, 1]);
  s.db().prepare('DELETE FROM pilot_leases').run();

  // Không còn gì mã hóa thì chắc chắn đã thoát, dù lúc giữ máy chủ máy đang quay.
  s.db().prepare('DELETE FROM metrics').run();
  s.feed('host-1', 1, 0, 1);
  const gone = await s.play(60);
  s.rewind(gone, 19.9, 12);
  s.db().prepare('DELETE FROM metrics').run();
  s.feed('host-1', 19.8, 12, 2);
  s.feed('host-1', 12, 0, 0);
  s.tick();
  assert.equal(s.row(gone).end_reason, 'lost');
});

test('a late End charges only until the stream stopped, and a dead host only what was played', async (t) => {
  const s = await server(t);
  const offline = await s.play(60);
  // App mất server ở phút 5, chơi tới phút 12, thoát; yêu cầu Kết thúc tới nơi ở phút 20.
  s.rewind(offline, 20, 15);
  s.db().prepare('DELETE FROM metrics').run();
  s.feed('host-1', 15, 8, 1);
  s.feed('host-1', 8, 0, 0);
  const ended = (await s.renter('/session/end?attempt=' + offline)).body.rental;
  assert.equal(ended.used_minutes, 12);

  // Host mất mạng ở phút 10 và không quay lại: hết hạn thì phần còn lại tự về ví, quản trị thấy cờ.
  s.db().prepare('DELETE FROM pilot_leases').run();
  s.db().prepare('DELETE FROM metrics').run();
  s.feed('host-1', 1, 0, 0);
  const dead = await s.play(60);
  s.rewind(dead, 60.9, 51);
  s.db().prepare('DELETE FROM metrics').run();
  s.tick();
  const row = s.row(dead);
  assert.deepEqual([row.status, row.end_reason, row.used_minutes, row.flagged], ['settled', 'expired', 10, 1]);
  assert.equal((await s.wallet()).balance, 100_000 - 2_400 - 2_000);
});

test('without the host confirming the deadline nothing is charged', async (t) => {
  const s = await server(t);
  const finish = async (after: (attempt: string) => void) => {
    s.db().prepare('DELETE FROM pilot_leases').run();
    const attempt = await s.play(60, false);
    const ended = await s.renter('/session/end?attempt=' + attempt);
    assert.equal(ended.body.rental.status, 'held', 'chờ host mới biết trừ hay trả');
    assert.equal((await s.renter('/session/end?attempt=' + attempt)).status, 200, 'gửi lại Kết thúc không lỗi');
    s.tick();
    assert.equal((await s.wallet()).held, 12_000);
    after(attempt);
    assert.equal(s.grants(), 0);
    return s.row(attempt);
  };
  const refused = await finish(() => s.ack('host-1', false));
  assert.deepEqual([refused.status, refused.charged, refused.flagged], ['released', 0, 1]);
  const silent = await finish((attempt) => {
    s.db().prepare('UPDATE rentals SET ended_ms=ended_ms-? WHERE attempt=?').run(10 * minute, attempt);
    s.tick();
  });
  assert.equal(silent.status, 'released');
  assert.equal((await s.wallet()).available, 100_000);
  // Xác nhận bị mất nhưng host đã nhận hạn: tính phần đã dùng.
  const accepted = await finish(() => s.ack());
  assert.deepEqual([accepted.status, accepted.used_minutes], ['settled', 1]);
});

test('admin stop and revoke charge the time used and a new invite keeps the balance', async (t) => {
  const s = await server(t);
  const stopped = await s.play(60);
  s.rewind(stopped, 9.5);
  assert.equal(s.app().get(PilotLeases).stop(stopped), 'host-1');
  assert.deepEqual([s.row(stopped).end_reason, s.row(stopped).used_minutes], ['stop', 10]);
  s.db().prepare('DELETE FROM pilot_leases').run();

  const revoked = await s.play(60);
  s.rewind(revoked, 4.5);
  assert.deepEqual(s.app().get(PilotAccounts).grants(), [], 'phiên trả tiền không hiện như lượt được cấp');
  s.app().get(PilotAccounts).revokeRenter(renterId);
  assert.deepEqual([s.row(revoked).end_reason, s.row(revoked).used_minutes], ['revoke', 5]);
  assert.equal(s.grants(), 0);
  s.app().get(PilotAccounts).invite(renterId, 'renter');
  assert.equal(s.app().get(Rentals).wallet(renterId).available, 100_000 - 3_000);
});

test('free sessions stay free with payments on, and paying never replaces an unused free one', async (t) => {
  const s = await server(t, { pcs: ['host-1', 'host-2'] });
  s.db().prepare('INSERT INTO pilot_grants VALUES(?,?,10)').run('renter-' + renterId, 'host-1');
  assert.equal((await s.reserve(60, 'host-1')).status, 409);
  const free = await s.renter('/session/reserve?agent=host-1');
  assert.equal(free.status, 200);
  assert.equal(free.body.rental, undefined);
  assert.equal((await s.wallet()).held, 0);
  assert.equal((await s.reserve(60, 'host-2')).status, 409, 'đang có phiên miễn phí');
  assert.equal((await s.renter('/session/alive?state=streaming&attempt=' + free.body.attempt)).status, 409);
});

test('heartbeats only work for the renter of a running paid session', async (t) => {
  const s = await server(t);
  const attempt = (await s.reserve()).body.attempt;
  assert.equal((await s.renter('/session/alive?state=streaming&attempt=' + attempt)).status, 409, 'chưa lên hình');
  s.ack();
  await s.renter('/session/frame?attempt=' + attempt);
  s.ack();
  const alive = await s.renter('/session/alive?state=streaming&attempt=' + attempt);
  assert.deepEqual([alive.status, alive.body.status, alive.body.deadline], [200, 'active', s.row(attempt).until_ms]);
  assert.equal((await s.renter('/session/alive?state=playing&attempt=' + attempt)).status, 400);
  assert.equal((await s.login(otherId)('/session/alive?state=streaming&attempt=' + attempt)).status, 409);
});

test('with payments off paid rentals are refused and the app sees nothing new', async (t) => {
  const s = await server(t, { payments: false });
  assert.equal((await s.reserve()).status, 409);
  assert.equal((await s.renter('/wallet', 'GET')).status, 404);
  const catalog = (await s.renter('/session?catalog=1', 'GET')).body;
  assert.equal('wallet' in catalog, false);
  assert.equal('paid' in catalog.offers[0], false);
});

test('price is rounded up to the next dong and never exceeds the hold', () => {
  assert.deepEqual([rentalCost(12_000, 60), rentalCost(10_000, 1), rentalCost(9_999, 30), rentalCost(1, 1)], [12_000, 167, 5_000, 1]);
});

test('broken GPU numbers from one PC never hide other PCs or lock the renter\'s money', async (t) => {
  const s = await server(t, { pcs: ['host-1', 'host-2'] });
  const nested = '['.repeat(3000) + ']'.repeat(3000);
  const broken = ['{"gpus":[{"enc_sessions":0},"x"]}', `{"gpus":[{"enc_sessions":0},{"enc_sessions":1,"x":${nested}}]}`,
    '{"gpus":[{"enc_sessions":9e18}]}', '{"gpus":[{"enc_sessions":-1}]}', '{"gpus":[{"enc_sessions":0},{"enc_sessions":"1"}]}'];
  const send = async (data: string) => {
    const count = () => Number(s.db().prepare("SELECT count(*) AS n FROM metrics WHERE agent_id='host-2'").get()!.n);
    const before = count();
    s.agents.get('host-2')!.send(`{"type":"metrics","ts":${Math.floor(Date.now() / 1000)},"data":${data}}`);
    for (let i = 0; count() === before; i++) {
      assert.ok(i < 100, 'số liệu phải được lưu: ' + data.slice(0, 60));
      await delay(10);
    }
  };
  s.db().prepare("DELETE FROM metrics WHERE agent_id='host-2'").run();
  for (const data of broken) await send(data);
  const catalog = await s.renter('/session?catalog=1', 'GET');
  assert.equal(catalog.status, 200);
  assert.equal(catalog.body.offers.find((offer: { agent: string }) => offer.agent === 'host-1').paid, true);

  // Đang thuê mà host bắt đầu gửi số hỏng, app đã mất server: vẫn kết thúc và trả phần dư được.
  s.feed('host-2', 1, 0, 0);
  const held = await s.reserve(60, 'host-2');
  assert.equal(held.status, 200, String(held.body));
  s.ack('host-2');
  await s.renter('/session/frame?attempt=' + held.body.attempt);
  s.ack('host-2');
  s.rewind(held.body.attempt, 19.9, 5);
  for (const data of broken) await send(data);
  s.tick();
  assert.equal((await s.renter('/session/end?attempt=' + held.body.attempt)).status, 200);
  assert.equal((await s.wallet()).held, 0);
});

test('the GPU signal counts every encoder of the machine', () => {
  assert.equal(encoderSessions([{ enc_sessions: 1 }, { enc_sessions: 2 }]), 3);
  assert.equal(encoderSessions([{ enc_sessions: 0 }]), 0);
  assert.equal(encoderSessions([{ enc_sessions: 0 }, { name: 'iGPU' }]), 0);
  for (const unknown of [undefined, null, [], [{}], 'x', [null], [{ enc_sessions: 0 }, 'x'], [{ enc_sessions: 1.5 }], [{ enc_sessions: 1001 }]]) {
    assert.equal(encoderSessions(unknown), null, JSON.stringify(unknown));
  }
});

test('holding a PC whose host has died is not charged', async (t) => {
  const s = await server(t);
  const attempt = await s.play(60);
  s.rewind(attempt, 49.9, 30);
  s.db().prepare('DELETE FROM metrics').run();
  s.agents.get('host-1')!.terminate();
  for (let i = 0; s.app().get(AgentSocket).isOnline('host-1') && i < 200; i++) await delay(10);
  assert.equal((await s.renter('/session/alive?state=holding&attempt=' + attempt)).status, 200);
  s.tick();
  const { used_minutes, end_reason } = (await s.renter('/session/end?attempt=' + attempt)).body.rental;
  assert.deepEqual([used_minutes, end_reason, s.row(attempt).flagged], [20, 'end', 1]);
});

test('a free trial still works on a PC that was rented for money first', async (t) => {
  const s = await server(t, { openSignup: true });
  const paid = await s.play(60);
  assert.equal((await s.renter('/session/end?attempt=' + paid)).status, 200);
  s.db().prepare('DELETE FROM pilot_leases').run();
  const free = await s.renter('/session/reserve?agent=host-1');
  assert.equal(free.status, 200, String(free.body));
  assert.deepEqual([free.body.minutes, free.body.rental], [10, undefined]);
  assert.equal(s.row(paid).status, 'settled', 'biên nhận lần trả tiền vẫn còn');
});

test('one wallet cannot take the whole fleet out of service by reserving and canceling', async (t) => {
  const s = await server(t, { pcs: ['host-1', 'host-2', 'host-3'] });
  const giveUp = async (agent: string) => {
    const held = await s.reserve(30, agent);
    if (held.status === 200) await s.renter('/session/cancel?attempt=' + held.body.attempt);
    return held;
  };
  assert.equal((await giveUp('host-1')).status, 200);
  assert.equal((await giveUp('host-2')).status, 200, 'máy đầu lỗi thì vẫn thử được máy khác');
  const third = await giveUp('host-3');
  assert.deepEqual([third.status, third.body.trim()], [409, 'too many PCs awaiting cleanup']);
  s.db().prepare("DELETE FROM pilot_leases WHERE agent='host-1'").run();
  assert.equal((await giveUp('host-3')).status, 200, 'chủ máy dọn xong thì thuê tiếp được');
});

test('reopening the app without a picture does not turn the break into playing time', async (t) => {
  const s = await server(t);
  const attempt = await s.play(60);
  // Chơi hơn 10 phút (lẻ 0.1 để phút làm tròn không phụ thuộc vài ms máy chạy test), thoát stream, nghỉ 9 phút.
  s.db().prepare('DELETE FROM metrics').run();
  s.rewind(attempt, 19.1, 9);
  s.feed('host-1', 19, 9, 1);
  s.feed('host-1', 9, 0, 0);
  s.tick();
  assert.equal((await s.renter('/session/resume?attempt=' + attempt)).status, 200);
  const { rental } = (await s.renter('/session/end?attempt=' + attempt)).body;
  assert.deepEqual([rental.used_minutes, rental.charged], [11, 2_200]);
});

test('reconnecting restarts the 10 quiet minutes', async (t) => {
  for (const resume of [true, false]) {
    const s = await server(t);
    const attempt = await s.play(60);
    s.db().prepare('DELETE FROM metrics').run();
    s.rewind(attempt, 20, 11);
    s.feed('host-1', 19.8, 11, 1);
    s.feed('host-1', 11, 0, 0);
    if (resume) await s.renter('/session/resume?attempt=' + attempt);
    s.tick();
    assert.equal(s.row(attempt).status, resume ? 'held' : 'settled');
  }
});

test('a host that vanishes before confirming the first picture does not lock the money for the whole rental', async (t) => {
  const s = await server(t);
  const attempt = await s.play(240, false);
  s.db().prepare('DELETE FROM metrics').run();
  s.rewind(attempt, 9, 9);
  s.tick();
  assert.equal(s.row(attempt).ended_ms, 0, 'host còn có thể nối lại');
  s.rewind(attempt, 2, 11);
  s.tick();
  assert.equal(s.row(attempt).end_reason, 'lost');
  s.db().prepare('UPDATE rentals SET ended_ms=ended_ms-? WHERE attempt=?').run(11 * minute, attempt);
  s.tick();
  assert.deepEqual([s.row(attempt).status, s.row(attempt).charged, (await s.wallet()).available], ['released', 0, 100_000]);
});

test('the receipt is about the asked rental even when a free session exists elsewhere', async (t) => {
  const s = await server(t, { pcs: ['host-1', 'host-2'] });
  const attempt = await s.play(30);
  s.db().prepare("INSERT INTO pilot_grants VALUES(?,'host-2',10)").run('renter-' + renterId);
  const ask = async () => (await s.renter('/session?attempt=' + attempt, 'GET')).body;
  assert.deepEqual([(await ask()).attempt, (await ask()).status], [attempt, 'active']);
  s.rewind(attempt, 30.01);
  assert.deepEqual([(await ask()).attempt, (await ask()).status, (await ask()).rental.status], [attempt, 'cleanup', 'held']);
  s.tick();
  assert.equal((await ask()).rental.status, 'settled');
});

test('a Cancel that never arrived can be sent again as End, before or after the host is ready', async (t) => {
  for (const ready of [false, true]) {
    const s = await server(t);
    const { attempt } = (await s.reserve()).body;
    if (ready) s.ack();
    const ended = await s.renter('/session/end?attempt=' + attempt);
    assert.equal(ended.status, 200);
    assert.deepEqual([ended.body.rental.status, ended.body.rental.charged], ['released', 0]);
    assert.deepEqual(await s.wallet(), { balance: 100_000, held: 0, available: 100_000 });
    assert.equal(s.lease()?.phase, 'cleanup');
  }
});

test('ending a rental of another account is told apart from an already ended one', async (t) => {
  const s = await server(t, { pcs: ['host-1', 'host-2'] });
  const attempt = await s.play(60);
  const other = s.login(otherId, 50_000);
  for (const own of [false, true]) {
    if (own) assert.equal((await other(`/session/reserve?agent=host-2&minutes=30&price=${price}`)).status, 200);
    assert.deepEqual(await other('/session/end?attempt=' + attempt), { status: 403, body: 'session of another account\n' });
  }
  assert.equal(s.row(attempt).status, 'held');
  assert.equal((await s.renter('/session/end?attempt=' + attempt)).status, 200);
  assert.equal((await other('/session/end?attempt=' + attempt)).status, 403);
  assert.equal((await other('/session/end?attempt=khong-co')).status, 409);
});

test('polling while the host is silent neither fills the history nor keeps the money held', async (t) => {
  const s = await server(t);
  const attempt = await s.play(240, false);
  const events = () => s.db().prepare('SELECT count(*) AS n FROM attempt_events WHERE attempt=?').get(attempt)!.n;
  s.db().prepare('DELETE FROM metrics').run();
  s.rewind(attempt, 11, 11);
  const before = events();
  assert.equal((await s.renter('/session/resume?attempt=' + attempt)).body.status, 'committing');
  assert.equal(events(), before);
  s.tick();
  assert.equal(s.row(attempt).end_reason, 'lost');
});

test('sessions carry the server clock and names without markup', async (t) => {
  const s = await server(t);
  s.db().prepare("UPDATE pilot_pcs SET name=?").run("<b>Máy</b> <img src='http://x/y.png'>");
  const { offers, now } = (await s.renter('/session?catalog=1', 'GET')).body;
  assert.ok(Math.abs(now - Date.now()) < 5_000);
  assert.doesNotMatch(offers[0].name, /[<>]/);
  const attempt = await s.play(30);
  const state = (await s.renter('/session?attempt=' + attempt, 'GET')).body;
  assert.doesNotMatch(state.name, /[<>]/);
  assert.ok(state.now > 0);
  assert.equal(state.rental.holding, false);
  assert.equal((await s.renter('/session/alive?state=holding&attempt=' + attempt)).status, 200);
  const ended = (await s.renter('/session/end?attempt=' + attempt)).body;
  assert.ok(ended.now > 0 && ended.rental.holding);
});

test('numbers from a PC whose clock runs fast never count as playing', async (t) => {
  for (const fast of [0, 5, 60]) {
    const s = await server(t);
    const attempt = await s.play(60);
    s.rewind(attempt, 50, 40); // chơi 10 phút, rồi PC mất mạng 40 phút
    const now = Math.floor(Date.now() / 1000);
    // Nối lại, agent gửi hello rồi gửi bù: mẫu ngay sau lúc rớt mạng Sunshine chưa kịp dừng. Lệch 5 phút thì
    // giờ của mẫu cũ vẫn nằm trong quá khứ, chỉ hello mới cho thấy đồng hồ nhanh.
    s.app().get(Telemetry).receive('host-1', { type: 'hello', ts: now + fast * 60, data: { agent_version: '1.0', machine: { hostname: 'host-1' } } }, '');
    for (let k = 0; k < 160; k++) {
      s.app().get(Telemetry).receive('host-1', { type: 'metrics', ts: now - 40 * 60 + k * 15 + fast * 60, data: { gpus: [{ enc_sessions: k ? 0 : 1 }] } }, '');
    }
    s.tick();
    await s.renter('/session/end?attempt=' + attempt);
    assert.ok(Number(s.row(attempt).used_minutes) <= 11, `lệch ${fast} phút: tính ${s.row(attempt).used_minutes} phút`);
  }
});

test('an app that dies seconds after the first picture still frees the PC and the money', async (t) => {
  const s = await server(t);
  const attempt = await s.play(60);
  s.db().prepare('DELETE FROM metrics').run();
  s.rewind(attempt, 11, 10.9); // chơi 6 giây: GPU lấy mẫu 15 giây một lần nên chưa kịp thấy khách
  s.feed('host-1', 11, 0, 0);
  s.tick();
  assert.deepEqual([s.row(attempt).status, s.row(attempt).end_reason, s.row(attempt).used_minutes], ['settled', 'lost', 1]);
});

test('a GPU counter that never saw this rental cannot end it', async (t) => {
  const s = await server(t);
  const attempt = await s.play(60);
  s.db().prepare('DELETE FROM metrics').run();
  s.rewind(attempt, 30.1, 11); // hơn 19 phút đầu app báo streaming đều (lẻ 0.1: không nằm đúng ranh giới làm tròn)
  s.feed('host-1', 30, 0, 0); // mà GPU vẫn báo 0: máy không dùng NVENC, hoặc nvidia-smi không đọc được
  s.tick();
  assert.equal(s.row(attempt).status, 'held');
  const { rental } = (await s.renter('/session/end?attempt=' + attempt)).body;
  assert.equal(rental.used_minutes, 20, 'không biết còn chơi hay không thì chỉ tính tới nhịp cuối');
});

test('the next renter of a PC is not measured against the previous stream', async (t) => {
  const s = await server(t);
  const first = await s.play(30);
  s.db().prepare('DELETE FROM metrics').run();
  s.feed('host-1', 1.5, 1, 1); // khách trước còn đang stream
  await s.renter('/session/end?attempt=' + first);
  s.ack();
  s.db().prepare('DELETE FROM pilot_leases').run();
  assert.equal((await s.reserve()).status, 409, 'chưa có số liệu nào sau phiên trước');
  s.db().prepare('UPDATE rentals SET ended_ms=ended_ms-60000').run();
  s.db().prepare('UPDATE pilot_sessions SET deadline=deadline-60000 WHERE deadline>0').run();
  s.feed('host-1', 0.5, 0, 0);
  assert.equal(s.row((await s.reserve()).body.attempt).enc_base, 0);
});

test('after canceling a free session another PC can be rented right away', async (t) => {
  const s = await server(t, { pcs: ['host-1', 'host-2'], openSignup: true });
  const free = await s.renter('/session/reserve?agent=host-1');
  assert.equal((await s.renter('/session/cancel?attempt=' + free.body.attempt)).body.status, 'cleanup');
  assert.equal((await s.reserve(30, 'host-2')).status, 200);
});

test('a free session that ended early keeps its real start time', () => {
  const at = 1_800_000_000_000;
  const row = (deadline: number) => freeStart({ minutes: 10, wait_until: at + 90_000, deadline, phase: '' });
  assert.equal(row(at + 10 * minute), at);
  assert.ok(Math.abs(row(at + 5_000) - at) <= 2 * minute);
  assert.equal(row(0), at + 90_000);
});

test('changing the platform fee only touches rentals held from then on, never one already held', async (t) => {
  const s = await server(t);
  const fees = s.app().get(FeeRates);
  const seeded = fees.current('platform')!;
  assert.deepEqual([seeded.bps, seeded.by], [2_000, 'env'], 'bảng trống thì chép tỷ lệ từ cấu hình');
  const first = await s.play(60);
  assert.equal(s.row(first).fee_id, seeded.id, 'phiên chụp đúng dòng phí lúc giữ máy');
  // Quản trị đổi phí lên 50% khi khách đang chơi.
  assert.equal(fees.set('platform', { request: 'doi-phi-0000000001', bps: 5_000, reason: 'test đổi phí', by: 'admin' }), true);
  const raised = fees.current('platform')!;
  assert.deepEqual([raised.bps, raised.by, raised.note], [5_000, 'admin', 'test đổi phí']);
  s.rewind(first, 20.5);
  await s.renter('/session/end?attempt=' + first);
  // 4.200 đ cho 21 phút vẫn chia theo 20% đã chụp: 840 cho nền tảng, 3.360 cho chủ máy.
  assert.deepEqual([s.row(first).charged, s.row(first).fee, s.row(first).earning, s.row(first).fee_bps], [4_200, 840, 3_360, 2_000]);
  assert.equal(s.earned(), 3_360);
  s.ack();
  s.db().prepare('DELETE FROM pilot_leases').run(); // chủ máy đã xác nhận dọn xong
  s.feed('host-1', 0.5, 0, 0);

  // Phiên giữ sau khi đổi mới chịu 50%.
  const second = await s.play(60);
  assert.deepEqual([s.row(second).fee_bps, s.row(second).fee_id], [5_000, raised.id]);
  s.rewind(second, 20.5);
  await s.renter('/session/end?attempt=' + second);
  assert.deepEqual([s.row(second).fee, s.row(second).earning], [2_100, 2_100]);
  assert.equal(s.earned(), 3_360 + 2_100);

  // Đổi phí lần nữa rồi hoàn tiền phiên đầu: phần chủ máy trả lại vẫn theo 20% đã chụp (hoàn 2.100 trên 4.200
  // thì chủ máy trả 1.680 = nửa của 3.360), không theo tỷ lệ mới.
  fees.set('platform', { request: 'doi-phi-0000000002', bps: 0, reason: 'miễn phí nền tảng', by: 'admin' });
  s.app().get(FinanceAdmin).refund(first, { request: 'hoan-0000000000000001', amount: 2_100, reason: 'máy lỗi', by: 'admin' });
  assert.deepEqual([s.row(first).refunded, s.row(first).owner_refunded], [2_100, 1_680]);
  assert.equal(s.earned(), 3_360 + 2_100 - 1_680);
});
