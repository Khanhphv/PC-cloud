import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { AgentSocket } from '../src/agent-socket';
import { createApp } from '../src/app';
import { Ledger } from '../src/billing/ledger';
import { RentalWatch } from '../src/billing/rental-watch';
import { rentalCost, Rentals } from '../src/billing/rentals';
import { Database } from '../src/database';
import { PilotAccounts } from '../src/pilot/pilot-accounts';
import { PilotLeases } from '../src/pilot/pilot-leases';
import { Settings } from '../src/settings';
import { issueAgentToken } from './agent-auth';

const secure = { 'X-PC-Cloud-Proxy': 'proxy' };
const minute = 60_000;
const price = 12_000; // 200 đ/phút
const renterId = '300000000000000000';
const otherId = '301000000000000000';
const ownerId = '200000000000000000';

async function server(t: TestContext, options: { payments?: boolean; openSignup?: boolean; pcs?: string[]; money?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pc-rent-'));
  const { payments = true, openSignup = false, pcs = ['host-1'], money = 100_000 } = options;
  const settings = new Settings('test-api', join(dir, 'x.db'), 'proxy', {}, false, {
    openSignup,
    ...(payments ? { payments: {
      feeBps: 2000, bank: 'MBBank', account: '0123456789', accountName: 'X', webhookSecret: 'khoa-webhook-0123456789', apiToken: 'x',
      pollSeconds: 3600, apiUrl: 'http://127.0.0.1:1', qrUrl: 'http://127.0.0.1:1',
    } } : {}),
  });
  const warn = t.mock.method(console, 'warn', () => {});
  const start = async () => {
    const app = await createApp(settings, false);
    await app.listen(0, '127.0.0.1');
    return app;
  };
  let app = await start();
  warn.mock.restore();
  const sockets: WebSocket[] = [];
  t.after(async () => {
    sockets.forEach((socket) => socket.terminate());
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const db = () => app.get(Database).connection;

  const connect = async (agent: string) => {
    const socket = new WebSocket((await app.getUrl()).replace('http:', 'ws:') + '/ws', {
      headers: { ...secure, Authorization: 'Bearer ' + issueAgentToken(db(), agent), 'X-Agent-ID': agent },
    });
    sockets.push(socket);
    await once(socket, 'open');
    socket.send(JSON.stringify({ type: 'hello', data: { agent_version: '1.0', machine: { hostname: agent, ram_total_mb: 16384 } } }));
    socket.send(JSON.stringify({ type: 'host.health', data: { uuid: 'u', api_ok: true, port: 47989, desktop: true, pilot_lease_gate: true } }));
    for (let i = 0; !app.get(AgentSocket).live(agent)?.health; i++) {
      assert.ok(i < 200, 'agent không kết nối được');
      await delay(10);
    }
    db().prepare("UPDATE agents SET connect_mode='tailscale',connect_addr='100.64.0.9' WHERE agent_id=?").run(agent);
    return socket;
  };
  // Số liệu GPU như agent gửi: 15 giây một mẫu, trong khoảng [from, to] phút trước.
  const feed = (agent: string, from: number, to: number, encoding: number | null) => {
    const now = Math.floor(Date.now() / 1000);
    const insert = db().prepare('INSERT INTO metrics(agent_id,ts,recv_at,raw) VALUES(?,?,?,?)');
    // GPU thứ hai mới là GPU đang mã hóa: phải xét mọi GPU, không chỉ GPU đầu.
    const raw = JSON.stringify(encoding === null ? {} : { gpus: [{ index: 0, enc_sessions: 0 }, { index: 1, enc_sessions: encoding }] });
    for (let ts = now - from * 60 + 1; ts <= now - to * 60; ts += 15) insert.run(agent, ts, now, raw);
  };
  const agents = new Map<string, WebSocket>();
  db().prepare('INSERT INTO pilot_owners VALUES(?)').run(ownerId);
  for (const agent of pcs) {
    db().prepare('INSERT INTO pilot_pcs(agent,install_hash,claim,owner,name,price,minutes,enabled) VALUES(?,?,?,?,?,?,10,1)')
      .run(agent, randomBytes(32), randomBytes(32), ownerId, 'Máy ' + agent, price);
    agents.set(agent, await connect(agent));
    feed(agent, 1, 0, 0);
  }
  const login = (discord: string, funds = 0) => {
    db().prepare('INSERT INTO pilot_discord_accounts VALUES(?,?) ON CONFLICT DO NOTHING').run(discord, 'renter-' + discord);
    const token = randomBytes(32);
    db().prepare('INSERT INTO pilot_logins VALUES(?,?,?,unixepoch()+9999)').run(createHash('sha256').update(token).digest(), discord, 'renter-' + discord);
    if (funds) app.get(Ledger).append({ book: 'renter', account: discord, kind: 'topup', amount: funds, ref: 'bank-' + discord });
    return async (path: string, method = 'POST') => {
      const response = await fetch(await app.getUrl() + '/api/v1/pilot' + path, { method, headers: { ...secure, Authorization: 'Bearer ' + token.toString('hex') } });
      const text = await response.text();
      return { status: response.status, body: response.ok && text ? JSON.parse(text) : text };
    };
  };
  const renter = login(renterId, money);

  const lease = (agent = 'host-1') => db().prepare('SELECT attempt,phase,until_ms AS until FROM pilot_leases WHERE agent=?').get(agent) as
    { attempt: string; phase: string; until: number } | undefined;
  // Host xác nhận lệnh đang chờ. accepted: host từng nhận hạn ngắt của phiên này.
  const ack = (agent = 'host-1', accepted = true) => {
    const command = lease(agent)!;
    app.get(PilotLeases).confirm(agent, { ...command, ...(command.phase === 'cleanup' && accepted ? { committed: command.until } : {}) });
  };
  const reserve = (minutes = 60, agent = 'host-1') => renter(`/session/reserve?agent=${agent}&minutes=${minutes}&price=${price}`);
  // Giữ máy tới lúc có hình; confirm=false: host chưa kịp xác nhận hạn ngắt.
  const play = async (minutes = 60, confirm = true) => {
    const held = await reserve(minutes);
    assert.equal(held.status, 200, String(held.body));
    ack();
    assert.equal((await renter('/session/frame?attempt=' + held.body.attempt)).status, 200);
    if (confirm) ack();
    return held.body.attempt as string;
  };
  // Lùi mọi mốc của phiên về quá khứ, như thể đã chơi được `ago` phút; nhịp app cuối cách đây `silent` phút.
  const rewind = (attempt: string, ago: number, silent = 0) => {
    const by = ago * minute;
    const now = Date.now();
    db().prepare(`UPDATE rentals SET started_ms=started_ms-?1,until_ms=until_ms-?1,alive_ms=?2,used_until=?2 WHERE attempt=?3`).run(by, now - silent * minute, attempt);
    db().prepare('UPDATE pilot_leases SET until_ms=until_ms-? WHERE attempt=?').run(by, attempt);
    db().prepare('UPDATE pilot_sessions SET deadline=deadline-? WHERE attempt=? AND deadline>0').run(by, attempt);
  };
  const row = (attempt: string) => db().prepare('SELECT * FROM rentals WHERE attempt=?').get(attempt) as Record<string, number | string>;
  const tick = (since = 0) => app.get(RentalWatch).tick(Date.now(), since);
  const wallet = async () => (await renter('/wallet', 'GET')).body;
  return {
    app: () => app, db, feed, login, renter, lease, ack, reserve, play, rewind, row, tick, wallet, agents, connect,
    grants: () => db().prepare('SELECT count(*) AS n FROM pilot_grants').get()!.n,
    earned: () => app.get(Ledger).balance('owner', ownerId),
    restart: async () => {
      agents.forEach((socket) => socket.terminate());
      await app.close();
      app = await start();
    },
  };
}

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

test('an owner already recording the screen does not count as the renter playing', async (t) => {
  const s = await server(t);
  s.feed('host-1', 1, 0, 1);
  const attempt = await s.play(60);
  s.rewind(attempt, 19.9, 12);
  s.feed('host-1', 12, 0, 1);
  s.tick();
  assert.deepEqual([s.row(attempt).end_reason, s.row(attempt).used_minutes], ['lost', 8]);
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
