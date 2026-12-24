import assert from 'node:assert/strict';
import { test } from 'node:test';
import { otherId, ownerId, price, server } from './rental-server';

test('a PC somebody is using at the desk is hidden from new renters but never from its current one', async (t) => {
  const s = await server(t);
  const offers = async () => (await s.renter('/session?catalog=1', 'GET')).body.offers.length;
  // Số đo mới nhất của agent: idle giây kể từ lần chạm chuột/phím cuối, gửi cách đây ago giây.
  const measure = (idle: number | null, ago = 0) => {
    const now = Math.floor(Date.now() / 1000);
    s.db().prepare('DELETE FROM metrics').run();
    s.db().prepare("INSERT INTO metrics(agent_id,ts,recv_at,raw,encoding,idle_sec) VALUES('host-1',?,?,'{}',0,?)").run(now - ago, now - ago, idle);
  };
  assert.equal(await offers(), 1, 'chưa có số đo thì không chặn');
  for (const [idle, ago, seen, why] of [
    [0, 0, 0, 'đang chạm chuột'], [299, 0, 0, 'vừa rời tay'], [300, 0, 1, 'nghỉ đủ 5 phút'],
    [-1, 0, 1, 'không đo được'], [0, 90, 1, 'số đo đã cũ'],
  ] as const) {
    measure(idle, ago);
    assert.equal(await offers(), seen, why);
  }

  // Đồng hồ PC nhảy lùi sau khi khởi động lại: mẫu mới nhận mới là mẫu đúng, dù giờ ghi trên đó cũ hơn.
  measure(600);
  s.db().prepare("INSERT INTO metrics(agent_id,ts,recv_at,raw,encoding,idle_sec) VALUES('host-1',?,?,'{}',0,0)").run(Math.floor(Date.now() / 1000) - 7 * 3600, Math.floor(Date.now() / 1000));
  assert.equal(await offers(), 0, 'giờ PC chậm');

  measure(10);
  const refused = await s.reserve();
  assert.deepEqual([refused.status, refused.body], [409, 'host in use\n']);
  assert.equal((await s.wallet()).held, 0, 'bị từ chối thì không giữ tiền');
  const [pc] = (await s.web(ownerId)('/host/pcs')).body;
  assert.deepEqual([pc.state, pc.status, pc.advice_code], ['ready', 'Sẵn sàng', 'in_use'], 'không phải lỗi cần xử lý');

  measure(600);
  assert.equal((await s.web(ownerId)('/host/pcs')).body[0].advice_code, '');
  const attempt = await s.play();
  // Khách chơi thì chuột phím của khách cũng đưa idle về 0: phiên của họ không được ảnh hưởng.
  measure(0);
  assert.equal((await s.renter('/session/resume?attempt=' + attempt)).status, 200);
  assert.equal((await s.reserve()).status, 200, 'gửi lại yêu cầu giữ máy');
  assert.equal((await s.renter(`/session/alive?attempt=${attempt}&state=streaming`)).status, 200);
  const [renting] = (await s.web(ownerId)('/host/pcs')).body;
  assert.deepEqual([renting.state, renting.advice_code], ['renting', '']);
  assert.equal((await s.login(otherId, 50_000)(`/session/reserve?agent=host-1&minutes=60&price=${price}`)).body, 'host awaiting cleanup\n');
});

test('an owner who closed the PC is not told that it is hidden because of use', async (t) => {
  const s = await server(t);
  const now = Math.floor(Date.now() / 1000);
  s.db().prepare("INSERT INTO metrics(agent_id,ts,recv_at,raw,idle_sec) VALUES('host-1',?,?,'{}',1)").run(now, now);
  s.db().prepare('UPDATE pilot_pcs SET enabled=0').run();
  const [pc] = (await s.web(ownerId)('/host/pcs')).body;
  assert.deepEqual([pc.state, pc.advice_code], ['closed', '']);
});
