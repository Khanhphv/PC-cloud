import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { PilotAccounts } from '../src/pilot/pilot-accounts';
import { adminId, minute, otherId, ownerId, price, renterId, server } from './rental-server';

// PC hỏng hẳn khi chưa dọn xong: agent cài lại có id mới nên không bao giờ xác nhận lease cũ.
test('an admin can remove a PC that never came back to clean up, which frees its renter', async (t) => {
  const s = await server(t, { pcs: ['host-1', 'host-2', 'host-3'] });
  for (const agent of ['host-1', 'host-2']) {
    const { attempt } = (await s.reserve(60, agent)).body;
    assert.equal((await s.renter('/session/cancel?attempt=' + attempt)).status, 200);
  }
  const reserve = () => s.renter(`/session/reserve?agent=host-3&minutes=60&price=${price}`);
  assert.equal((await reserve()).body, 'too many PCs awaiting cleanup\n');

  s.db().prepare('INSERT INTO pilot_admins(discord) VALUES(?) ON CONFLICT DO NOTHING').run(adminId);
  const admin = s.web(adminId);
  const remove = (agent: string) => admin('/admin/pcs/' + agent, undefined, 'DELETE');
  // Còn trong hạn thì host có thể đang phục vụ khách dù mất liên lạc với server: chưa được gỡ.
  assert.equal((await remove('host-1')).status, 409);
  s.db().prepare('UPDATE pilot_leases SET until_ms=?').run(Date.now() - minute);
  assert.equal((await s.web('200000000000000000')('/host/pcs/host-1', undefined, 'DELETE')).status, 409, 'chủ máy vẫn phải dọn');
  assert.equal((await remove('host-1')).status, 200);
  assert.equal(s.lease('host-1'), undefined);
  const pc = s.db().prepare("SELECT owner,enabled FROM pilot_pcs WHERE agent='host-1'").get()!;
  assert.deepEqual({ ...pc }, { owner: null, enabled: 0 }, 'chưa dọn thì không quay lại danh sách thuê');
  assert.equal(s.db().prepare("SELECT count(*) AS n FROM attempt_events WHERE agent='host-1' AND source='admin' AND kind='release'").get()!.n, 1);
  assert.equal((await reserve()).status, 200, 'người thuê thuê được máy khác');

  s.db().prepare("UPDATE pilot_leases SET phase='dirty',until_ms=? WHERE agent='host-2'").run(Date.now() + minute);
  assert.equal((await remove('host-2')).status, 200, 'chủ máy bỏ mặc, không xác nhận sạch');
  assert.equal((await remove('host-3')).status, 409, 'PC đang có người giữ');
});

test('a PC that died in the middle of a session can be removed once its time is up', async (t) => {
  const s = await server(t, { pcs: ['host-1', 'host-2'], openSignup: true });
  s.db().prepare('INSERT INTO pilot_admins(discord) VALUES(?) ON CONFLICT DO NOTHING').run(adminId);
  const remove = (agent: string) => s.web(adminId)('/admin/pcs/' + agent, undefined, 'DELETE');
  const attempt = await s.play();
  s.rewind(attempt, 20);
  assert.equal((await remove('host-1')).status, 409, 'còn giờ thì host có thể vẫn đang phục vụ khách');
  s.rewind(attempt, 60, 60);
  s.tick();
  const { status, charged } = s.row(attempt);
  assert.equal(status, 'settled');
  assert.equal(s.lease()!.phase, 'running', 'agent mất rồi thì không ai chuyển lease sang dọn');
  assert.equal((await remove('host-1')).status, 200);
  s.tick();
  assert.equal(s.row(attempt).charged, charged);

  // Lượt thử miễn phí kẹt ở PC chết lúc chờ hình: gỡ PC xong thì dùng được ở máy khác.
  assert.equal((await s.renter('/session/reserve?agent=host-2')).status, 200);
  s.ack('host-2');
  s.db().prepare('UPDATE pilot_leases SET until_ms=1').run();
  s.db().prepare('UPDATE pilot_sessions SET wait_until=1 WHERE deadline=0').run();
  assert.equal((await remove('host-2')).status, 200);
  assert.equal((await s.renter('/session?catalog=1', 'GET')).body.trial, 'available');
});

test('removing a PC does not leave its paid session behind as a free one', async (t) => {
  const s = await server(t);
  const attempt = await s.play(60, false); // có hình nhưng host chưa xác nhận hạn: tiền còn giữ tới 10 phút sau khi hết giờ
  s.rewind(attempt, 65, 65);
  assert.equal(s.row(attempt).status, 'held');
  s.db().prepare('INSERT INTO pilot_admins(discord) VALUES(?) ON CONFLICT DO NOTHING').run(adminId);
  assert.equal((await s.web(adminId)('/admin/pcs/host-1', undefined, 'DELETE')).status, 200);
  assert.equal(s.grants(), 0);

  // PC được kích hoạt và mở cho thuê lại ngay.
  s.db().prepare('UPDATE pilot_pcs SET owner=?,enabled=1').run(ownerId);
  await s.connect('host-1');
  assert.equal((await s.renter('/session/reserve?agent=host-1')).status, 403, 'không có lượt miễn phí');
  const again = await s.reserve();
  assert.equal(again.status, 200, 'thuê trả tiền bình thường: ' + again.body);
});

test('the end request of a revoked renter is accepted after they are invited back', async (t) => {
  const s = await server(t);
  const attempt = await s.play();
  s.rewind(attempt, 10);
  s.app().get(PilotAccounts).revokeRenter(renterId);
  s.ack();
  // Mời lại cùng tài khoản Discord: mã người thuê nội bộ khác trước.
  s.db().prepare("INSERT INTO pilot_discord_accounts VALUES(?,'renter-moi')").run(renterId);
  const token = randomBytes(32);
  s.db().prepare("INSERT INTO pilot_logins VALUES(?,?,'renter-moi',unixepoch()+9999)").run(createHash('sha256').update(token).digest(), renterId);
  const end = (authorization: string) => fetch(`${s.url()}/api/v1/pilot/session/end?attempt=${attempt}`, {
    method: 'POST', headers: { 'X-PC-Cloud-Proxy': 'proxy', Authorization: authorization },
  });
  const reply = await end('Bearer ' + token.toString('hex'));
  assert.equal(reply.status, 200, 'phiên đã chốt: trả biên nhận để app thôi gửi lại');
  assert.equal((await s.login(otherId)('/session/end?attempt=' + attempt)).status, 403, 'người khác thì vẫn không');
});

test('removing a PC mid-cleanup still settles the paid session that ran on it', async (t) => {
  const s = await server(t);
  const attempt = await s.play();
  s.rewind(attempt, 30);
  assert.equal((await s.renter('/session/end?attempt=' + attempt)).status, 200);
  const { charged } = s.row(attempt);
  assert.ok(Number(charged) > 0);
  s.db().prepare('UPDATE pilot_leases SET until_ms=?').run(Date.now() - minute);
  s.db().prepare('INSERT INTO pilot_admins(discord) VALUES(?) ON CONFLICT DO NOTHING').run(adminId);
  assert.equal((await s.web(adminId)('/admin/pcs/host-1', undefined, 'DELETE')).status, 200);
  s.tick();
  assert.deepEqual([s.row(attempt).status, s.row(attempt).charged], ['settled', charged]);
});

test('a first picture that arrives as the waiting limit runs out is refused instead of holding the PC', async (t) => {
  const s = await server(t, { openSignup: true });
  const wait = (ms: number) => {
    s.db().prepare('UPDATE pilot_leases SET until_ms=?').run(Date.now() + ms);
    s.db().prepare('UPDATE pilot_sessions SET wait_until=?').run(Date.now() + ms);
  };
  const { attempt } = (await s.renter('/session/reserve?agent=host-1')).body;
  s.ack();
  wait(3000);
  assert.equal((await s.renter('/session/frame?attempt=' + attempt)).status, 410);
  assert.equal(s.lease()!.phase, 'armed');
  assert.equal(s.db().prepare('SELECT used FROM pilot_signup_trials').get()!.used, 0, 'lượt thử còn nguyên');
  wait(10_000);
  assert.equal((await s.renter('/session/frame?attempt=' + attempt)).status, 200);
  assert.ok(renterId);
});
