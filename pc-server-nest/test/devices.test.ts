import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { minute, price, renterId, server } from './rental-server';

const elsewhere = 'session on another device\n';
const pin = { pin: '1234', attempt_id: '11111111-2222-4333-8444-555555555555' };

test('a second device of the same account cannot touch a running paid session until it takes over', async (t) => {
  const s = await server(t);
  const phone = s.login(renterId);
  const attempt = await s.play();
  const query = '?attempt=' + attempt;

  const seen = (await phone('/session?catalog=1', 'GET')).body;
  assert.deepEqual([seen.status, seen.attempt, seen.other_device], ['active', attempt, true]);
  assert.equal((await phone('/session' + query, 'GET')).body.other_device, true, 'hỏi đúng phiên trả tiền cũng phải biết');
  assert.equal((await s.renter('/session', 'GET')).body.other_device, undefined, 'thiết bị đang giữ phiên');
  assert.equal((await s.renter('/session' + query, 'GET')).body.other_device, undefined);
  for (const action of ['resume', 'frame', 'cancel', 'end']) {
    const reply = await phone(`/session/${action}${query}`);
    assert.deepEqual([reply.status, reply.body], [409, elsewhere], action);
  }
  assert.equal((await phone(`/session/reserve?agent=host-1&minutes=60&price=${price}`)).status, 409);
  assert.equal((await phone(`/session/alive${query}&state=streaming`)).status, 409);
  assert.equal((await phone('/pair', 'POST', { ...pin, attempt })).status, 403);
  assert.equal((await phone('/hosts/host-1/headscale-key' + query)).status, 403);
  assert.equal((await phone('/session/takeover?attempt=' + 'f'.repeat(32))).status, 409, 'phải đúng phiên đang chạy');
  assert.equal(s.row(attempt).status, 'held', 'phiên không bị ảnh hưởng');

  const before = s.row(attempt);
  for (let i = 0; i < 2; i++) { // app mất trả lời thì gửi lại
    const taken = await phone('/session/takeover' + query);
    assert.deepEqual([taken.status, taken.body.status, taken.body.other_device], [200, 'active', undefined]);
  }
  assert.equal(s.db().prepare("SELECT count(*) AS n FROM attempt_events WHERE attempt=? AND kind='takeover'").get(attempt)!.n, 1);
  const { resumed_ms: resumed, ...money } = s.row(attempt);
  assert.ok(Number(resumed) > Number(before.resumed_ms));
  assert.deepEqual({ ...money, resumed_ms: before.resumed_ms }, { ...before }, 'chuyển thiết bị không đổi tiền giữ, hạn hay giờ bắt đầu');

  // Thiết bị cũ: nhịp chơi, yêu cầu Hủy và Kết thúc gửi muộn không đụng được phiên nữa.
  assert.equal((await s.renter(`/session/alive${query}&state=streaming`)).status, 409);
  for (const action of ['resume', 'cancel', 'end']) assert.equal((await s.renter(`/session/${action}${query}`)).body, elsewhere, action);
  assert.equal((await s.renter('/pair', 'POST', { ...pin, attempt })).status, 403);
  assert.equal((await phone('/session/resume' + query)).body.host.agent_id, 'host-1');
  assert.equal((await phone('/hosts/host-1/headscale-key' + query)).status, 503, 'được phép, chỉ là server test không có Headscale');

  const [message] = await Promise.all([
    once(s.agents.get('host-1')!, 'message').then(([data]) => JSON.parse(String(data))),
    phone('/pair', 'POST', { ...pin, attempt }).then((reply) => assert.equal(reply.status, 200)),
    answerPair(s.agents.get('host-1')!),
  ]);
  assert.deepEqual([message.type, message.data.name], ['sunshine.pair', 'pc-cloud-' + attempt]);

  // PIN của thiết bị cũ đang trên đường tới host thì phiên chuyển đi: thiết bị đó không được coi là đã ghép nối.
  const late = once(s.agents.get('host-1')!, 'message');
  const pairing = phone('/pair', 'POST', { ...pin, attempt });
  const reqId = JSON.parse(String((await late)[0])).data.req_id;
  assert.equal((await s.renter('/session/takeover' + query)).status, 200);
  s.agents.get('host-1')!.send(JSON.stringify({ type: 'sunshine.pair.result', data: { req_id: reqId, ok: true } }));
  assert.equal((await pairing).status, 403);
  assert.equal((await phone('/session/takeover' + query)).status, 200);

  s.rewind(attempt, 10);
  assert.equal((await phone('/session/end' + query)).status, 200);
  s.ack();
  const ended = s.row(attempt);
  assert.equal(ended.status, 'settled');
  assert.equal(s.db().prepare('SELECT count(*) AS n FROM rentals').get()!.n, 1);
  assert.equal(s.db().prepare("SELECT count(*) AS n FROM ledger WHERE book='renter' AND kind<>'topup'").get()!.n, 1, 'trừ tiền đúng một lần');
  assert.equal((await s.wallet()).available, 100_000 - Number(ended.charged));
});

// Agent giả nhận PIN thành công.
async function answerPair(socket: import('ws').WebSocket) {
  const [data] = await once(socket, 'message');
  socket.send(JSON.stringify({ type: 'sunshine.pair.result', data: { req_id: JSON.parse(String(data)).data.req_id, ok: true } }));
}

test('the session moves without asking once the old device signed out or its login expired', async (t) => {
  const s = await server(t, { openSignup: true });
  const phone = s.login(renterId);
  const attempt = (await s.renter('/session/reserve?agent=host-1')).body.attempt;
  // Đang chờ host cài hạn: vẫn là phiên của thiết bị kia.
  const seen = (await phone('/session', 'GET')).body;
  assert.deepEqual([seen.status, seen.other_device], ['arming', true]);
  assert.equal((await phone('/session/resume?attempt=' + attempt)).body, elsewhere);
  s.ack();

  assert.equal((await s.renter('/logout')).status, 200);
  assert.equal((await phone('/session', 'GET')).body.other_device, undefined);
  assert.equal((await phone('/session/resume?attempt=' + attempt)).status, 200);

  const laptop = s.login(renterId);
  assert.equal((await laptop('/session/resume?attempt=' + attempt)).body, elsewhere, 'phiên đã thuộc thiết bị mới');
  s.db().prepare('UPDATE pilot_logins SET expires=unixepoch()-1 WHERE token_hash=(SELECT device FROM pilot_sessions)').run();
  assert.equal((await laptop('/session/resume?attempt=' + attempt)).status, 200);
});

test('taking over works while the host is offline so the renter can stop paying from another device', async (t) => {
  const s = await server(t);
  const phone = s.login(renterId);
  const attempt = await s.play();
  s.rewind(attempt, 5);
  s.agents.get('host-1')!.terminate();
  await once(s.agents.get('host-1')!, 'close');
  assert.equal((await phone('/session/takeover?attempt=' + attempt)).status, 200);
  assert.equal((await phone('/session/end?attempt=' + attempt)).status, 200);
  assert.equal(s.row(attempt).end_reason, 'end');
  assert.equal((await phone('/session/takeover?attempt=' + attempt)).status, 410, 'phiên đã dừng');
});

test('a renter who takes over a session left silent gets time to connect', async (t) => {
  const s = await server(t);
  const phone = s.login(renterId);
  const attempt = await s.play();
  s.rewind(attempt, 11, 10.5);
  s.feed('host-1', 11, 0, 0);
  assert.equal((await phone('/session/takeover?attempt=' + attempt)).status, 200);
  s.tick();
  assert.equal((await phone('/session/resume?attempt=' + attempt)).status, 200);
});

test('another device cannot cancel a PC that is still waiting for the picture', async (t) => {
  const s = await server(t);
  const attempt = (await s.reserve()).body.attempt;
  s.ack();
  assert.equal((await s.login(renterId)('/session/cancel?attempt=' + attempt)).body, elsewhere);
  assert.equal(s.lease()!.phase, 'armed');
});

test('a session reserved before the upgrade keeps working for whichever device continues it', async (t) => {
  const s = await server(t);
  const attempt = await s.play();
  s.db().exec('ALTER TABLE pilot_sessions DROP COLUMN device');
  await s.restart();
  await s.connect('host-1');
  assert.equal((await s.renter('/session', 'GET')).body.other_device, undefined);
  assert.equal((await s.renter('/session/resume?attempt=' + attempt)).status, 200);
  assert.equal((await s.login(renterId)('/session/resume?attempt=' + attempt)).body, elsewhere);
  assert.ok(Number(s.row(attempt).until_ms) > Date.now() + 50 * minute);
});
