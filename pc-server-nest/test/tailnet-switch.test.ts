import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentSocket } from '../src/agent-socket';
import { OwnerAlerts } from '../src/pilot/owner-alerts';
import { PilotAccounts } from '../src/pilot/pilot-accounts';
import { PilotHosts } from '../src/pilot/pilot-hosts';
import { Settings } from '../src/settings';
import { settingsFromEnv } from '../src/settings-env';
import { ownerId, server } from './rental-server';

type Server = Awaited<ReturnType<typeof server>>;
const headscale = { loginServer: 'https://hs.pc.test', hostKey: 'host-key' };
const foreign = 'https://controlplane.tailscale.com';
const adminChannel = '777';
const quarter = 15 * 60;
const day = 24 * 60 * 60;

// Discord giả: ghi tin đã gửi theo kênh. dm: mã HTTP trả cho tin nhắn riêng.
async function discord(t: TestContext) {
  const state = { dm: 200, channel: 200, sent: [] as { to: string; content: string }[], calls: 0 };
  const http = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    state.calls++;
    assert.equal(request.headers.authorization, 'Bot bot-token');
    if (request.url === '/users/@me/channels') return response.end(JSON.stringify({ id: '9' + body.recipient_id }));
    const to = request.url!.split('/')[2];
    const status = to === adminChannel ? state.channel : state.dm;
    if (status !== 200) return response.writeHead(status).end('{"code":50007}');
    assert.deepEqual(body.allowed_mentions, { parse: [] });
    state.sent.push({ to, content: body.content });
    response.end('{}');
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => http.close());
  return { state, settings: { botToken: 'bot-token', adminChannel, webRedirect: 'https://pc.test/pilot/callback', apiBase: 'http://127.0.0.1:' + (http.address() as AddressInfo).port } };
}

function commands(s: Server) {
  const seen: unknown[] = [];
  s.agents.get('host-1')!.on('message', (raw) => {
    const message = JSON.parse(String(raw));
    if (message.type.startsWith('tailscale.')) seen.push(message);
  });
  return seen;
}
// Gửi rồi chờ server xử lý xong: pong về sau mọi lệnh server gửi trong lúc xử lý.
async function settle(s: Server, type: string, data: object) {
  const socket = s.agents.get('host-1')!;
  socket.send(JSON.stringify({ type, data }));
  const pong = once(socket, 'pong');
  socket.ping();
  await pong;
}
const health = (s: Server, extra: object = { can_switch_tailnet: true }) => settle(s, 'host.health', {
  uuid: 'u', api_ok: true, port: 47989, desktop: true, pilot_lease_gate: true, ...extra,
});
const status = (s: Server, control_url = foreign) => settle(s, 'host.status', {
  sunshine: { running: true }, tailscale: { ip: '100.100.1.1', control_url },
});
const command = [{ type: 'tailscale.switch', data: { auth_key: 'host-key', login_server: 'https://hs.pc.test' } }];
const idle = (s: Server, seconds: number, ago = 0) => {
  const now = Math.floor(Date.now() / 1000) - ago;
  s.db().prepare("INSERT INTO metrics(agent_id,ts,recv_at,raw,idle_sec) VALUES('host-1',?,?,'{}',?)").run(now, now, seconds);
};

// Agent kiểm tra lại sau 5 phút, PC vẫn ở mạng khác: đây là lúc server được phép chuyển.
const statusLater = async (s: Server) => {
  const live = s.app().get(AgentSocket).live('host-1')!;
  live.foreignSince = (live.foreignSince ?? Date.now()) - 5 * 60_000;
  await status(s);
};
const result = (s: Server, value: string) => settle(s, 'tailscale.switch-result', { status: value });
const bot = { discord: { botToken: 'x', apiBase: 'http://127.0.0.1:1' } };

test('a rented-out PC on another Tailscale network is moved to PC Cloud once', async (t) => {
  const s = await server(t, { headscale, extra: bot });
  const seen = commands(s);
  const untouched = async (why: string) => {
    await statusLater(s);
    assert.deepEqual(seen, [], why);
  };
  idle(s, 600);
  await health(s, {});
  await untouched('agent cũ không hiểu lệnh này');
  await health(s);
  await status(s, 'https://hs.pc.test');
  await status(s);
  assert.deepEqual(seen, [], 'mới sai mạng một lượt kiểm tra');

  s.db().exec('DELETE FROM metrics');
  await untouched('chưa có số đo thì chưa biết có ai ngồi máy');
  idle(s, 600, 120);
  await untouched('số đo đã cũ');
  idle(s, -1);
  await untouched('không đo được chuột phím');
  idle(s, 5);
  await untouched('có người đang ngồi tại máy');
  idle(s, 600);
  s.db().prepare("INSERT INTO pilot_leases VALUES('host-1','a','running',1)").run();
  await untouched('đang có phiên');
  s.db().exec('DELETE FROM pilot_leases; UPDATE pilot_pcs SET enabled=0');
  await untouched('PC không cho thuê');
  s.db().exec('UPDATE pilot_pcs SET enabled=1');

  await statusLater(s);
  assert.deepEqual(seen, command);
  // Agent thấy có người vừa ngồi vào: chưa mất lượt, nhưng phải chờ lại từ đầu.
  await result(s, 'busy');
  await status(s);
  assert.equal(seen.length, 1);
  await statusLater(s);
  assert.deepEqual(seen, [...command, ...command]);

  await result(s, 'switched');
  await status(s, 'https://hs.pc.test');
  await status(s);
  await statusLater(s);
  await result(s, 'busy');
  await statusLater(s);
  assert.equal(seen.length, 2, 'chủ máy chuyển lại mạng của họ thì không giành lại');

  // Đổi chủ, cả khi quản trị bỏ vai trò chủ máy, thì tính lại từ đầu.
  for (const [count, leave] of [[3, () => s.app().get(PilotHosts).release('host-1')], [4, () => s.app().get(PilotAccounts).removeOwner(ownerId)]] as const) {
    leave();
    s.db().prepare('UPDATE pilot_pcs SET owner=?,enabled=1').run(ownerId);
    await statusLater(s);
    assert.equal(seen.length, count);
  }
});

test('the switch needs a Headscale key and a bot, and can be turned off for every PC', async (t) => {
  for (const options of [
    { headscale: { loginServer: headscale.loginServer }, extra: bot }, { headscale }, { headscale, extra: { ...bot, tailnetSwitch: false } },
  ]) {
    const s = await server(t, options);
    const seen = commands(s);
    idle(s, 600);
    await health(s);
    await status(s);
    await statusLater(s);
    assert.deepEqual(seen, []);
  }
  assert.equal(settingsFromEnv({ API_TOKEN: 'x', PC_CLOUD_TAILNET_SWITCH: '0' }).tailnetSwitch, false);
  assert.equal(settingsFromEnv({ API_TOKEN: 'x' }).tailnetSwitch, true);
});

test('the owner is told on Discord when the PC cannot be moved', async (t) => {
  const { state, settings } = await discord(t);
  const s = await server(t, { headscale, extra: { discord: settings } });
  const seen = commands(s);
  const now = Math.floor(Date.now() / 1000);
  const tick = (after: number) => s.app().get(OwnerAlerts).tick(now + after);
  // Lỗi có từ `ago` giây trước, đã bảo agent chuyển cách đây `asked` giây.
  const since = (ago: number) => s.db().prepare('UPDATE owner_alerts SET since=?').run(now - ago);
  await health(s);
  idle(s, 5);
  await status(s);
  await tick(0);
  since(day - 60);
  await tick(0);
  assert.equal(state.sent.length, 0, 'còn tự chuyển được khi chủ máy rời máy thì chưa làm phiền');

  idle(s, 600);
  await statusLater(s);
  assert.deepEqual(seen, command);
  await tick(quarter - 60);
  assert.equal(state.sent.length, 0, 'agent đang chuyển');
  await result(s, 'failed');
  await tick(quarter + 60);
  assert.equal(state.sent.length, 1);
  assert.equal(state.sent[0].to, '9' + ownerId);
  assert.match(state.sent[0].content, /`Máy host-1`[^]*Đăng xuất Tailscale[^]*https:\/\/pc\.test\/app\/host/);
  await tick(3 * day);
  assert.equal(state.sent.length, 1, 'một đợt lỗi chỉ một tin');

  // Chủ máy tự đăng xuất, PC vào mạng PC Cloud: không phải do agent chuyển nên không báo là đã chuyển.
  await status(s, 'https://hs.pc.test');
  await tick(3 * day + 60);
  assert.equal(state.sent.length, 1);
});

test('an owner who never leaves the PC is still told after a day', async (t) => {
  const { state, settings } = await discord(t);
  const s = await server(t, { headscale, extra: { discord: settings } });
  const now = Math.floor(Date.now() / 1000);
  await health(s);
  idle(s, 5);
  await status(s);
  for (const [after, sent] of [[0, 0], [quarter, 0], [day, 1]]) {
    await s.app().get(OwnerAlerts).tick(now + after);
    assert.equal(state.sent.length, sent);
  }
});

test('turning the PC off every night does not postpone the message forever', async (t) => {
  const { state, settings } = await discord(t);
  const s = await server(t, { headscale, extra: { discord: settings } });
  const now = Math.floor(Date.now() / 1000);
  const tick = (after: number) => s.app().get(OwnerAlerts).tick(now + after);
  await health(s);
  idle(s, 5);
  await status(s);
  await tick(0);
  s.agents.get('host-1')!.terminate();
  while (s.app().get(AgentSocket).live('host-1')) await delay(5);
  await tick(day / 2);
  s.agents.set('host-1', await s.connect('host-1'));
  await health(s);
  await tick(day);
  assert.equal(state.sent.length, 0, 'PC vừa bật, chưa kiểm lại đang ở mạng nào');
  await status(s);
  await tick(day + 60);
  assert.equal(state.sent.length, 1);
});

test('the owner is still told of a move when the result message is lost', async (t) => {
  const { state, settings } = await discord(t);
  const s = await server(t, { headscale, extra: { discord: settings } });
  const now = Math.floor(Date.now() / 1000);
  const untold = async () => {
    await s.app().get(OwnerAlerts).tick(now);
    return state.sent.length;
  };
  idle(s, 600);
  await health(s);
  await status(s);
  await statusLater(s);
  await status(s, 'rác');
  assert.equal(await untold(), 0, 'không đọc được đang ở mạng nào');
  await status(s, 'https://hs.pc.test');
  assert.equal(await untold(), 1);

  // Không phải do agent chuyển: agent báo không chuyển được, đã lâu, hoặc chủ máy đăng xuất nên PC vào bằng tailscale.setup.
  for (const other of [
    () => result(s, 'failed'), () => result(s, 'unchanged'),
    async () => void s.db().exec('UPDATE tailnet_switches SET asked=asked-3600'),
    () => settle(s, 'host.status', { sunshine: { running: true }, tailscale: { ip: '' } }),
  ]) {
    s.db().exec('DELETE FROM tailnet_switches');
    await status(s);
    await statusLater(s);
    await other();
    await status(s, 'https://hs.pc.test');
    assert.equal(await untold(), 1);
  }
});

test('the owner is told once that the PC was moved', async (t) => {
  const { state, settings } = await discord(t);
  const s = await server(t, { headscale, extra: { discord: settings } });
  const now = Math.floor(Date.now() / 1000);
  await health(s);
  await result(s, 'switched');
  await s.app().get(OwnerAlerts).tick(now);
  assert.equal(state.sent.length, 0, 'server chưa từng bảo chuyển');
  idle(s, 600);
  await status(s);
  await statusLater(s);
  await result(s, 'switched');
  await status(s, 'https://hs.pc.test');
  for (const after of [60, 120]) await s.app().get(OwnerAlerts).tick(now + after);
  assert.equal(state.sent.length, 1);
  assert.match(state.sent[0].content, /vừa được chuyển sang mạng PC Cloud/);
});

test('one problem is reported at most once a day and a restarted PC starts counting again', async (t) => {
  const { state, settings } = await discord(t);
  const s = await server(t, { extra: { discord: settings } });
  const now = Math.floor(Date.now() / 1000);
  const tick = (after: number) => s.app().get(OwnerAlerts).tick(now + after);
  const desktop = (ok: boolean) => health(s, { desktop: ok });
  await desktop(false);
  await tick(0);
  await desktop(true);
  await tick(600);
  await desktop(false);
  await tick(660);
  await tick(660 + quarter - 60);
  assert.equal(state.sent.length, 0, 'lỗi tự hết ở giữa thì đếm lại');
  await tick(660 + quarter);
  assert.equal(state.sent.length, 1);

  await desktop(true);
  await tick(2000);
  await desktop(false);
  await tick(3000);
  await tick(3000 + quarter);
  assert.equal(state.sent.length, 1, 'lỗi lặp lại trong ngày');
  await tick(660 + quarter + day);
  assert.equal(state.sent.length, 2);

  // PC tắt rồi bật: đã nhắn thì không nhắn lại; lỗi chưa kịp nhắn thì đếm lại từ lúc bật.
  s.db().exec('UPDATE owner_alerts SET notified=0');
  const since = () => Number(s.db().prepare('SELECT since FROM owner_alerts').get()!.since);
  const before = since();
  s.agents.get('host-1')!.terminate();
  while (s.app().get(AgentSocket).live('host-1')) await delay(5); // server biết muộn hơn phía agent
  s.db().prepare('UPDATE agents SET last_seen=?').run(now + 3 * day - 120);
  await tick(3 * day);
  assert.equal(since(), before, 'mất kết nối ngắn không làm đếm lại');
  await tick(3 * day + 600);
  assert.equal(since(), 0);
  assert.equal(state.sent.length, 2, 'PC tắt không phải lỗi');
  s.agents.set('host-1', await s.connect('host-1'));
  await desktop(false);
  await tick(4 * day);
  assert.equal(state.sent.length, 2);
  await tick(4 * day + quarter);
  assert.equal(state.sent.length, 3);

  s.db().exec('DELETE FROM owner_alerts; UPDATE pilot_pcs SET enabled=0');
  await tick(5 * day);
  await tick(5 * day + quarter);
  assert.equal(state.sent.length, 3, 'PC không cho thuê thì không nhắn');
});

test('an owner who cannot be messaged is reported to the admin channel', async (t) => {
  const { state, settings } = await discord(t);
  const s = await server(t, { extra: { discord: settings } });
  const now = Math.floor(Date.now() / 1000);
  const tick = (after: number) => s.app().get(OwnerAlerts).tick(now + after);
  s.db().prepare('UPDATE pilot_pcs SET name=?').run('x` [bấm](https://xau.test) @everyone');
  await health(s, { desktop: false });
  await tick(0);
  state.dm = 429;
  await tick(quarter);
  assert.equal(state.sent.length, 0, 'lỗi tạm thời: chưa báo quản trị');
  state.dm = 403;
  state.channel = 500;
  await tick(quarter + 60);
  state.channel = 403; // sai ID kênh, hoặc bot chưa được vào
  await tick(quarter + 90);
  const calls = state.calls;
  await tick(quarter + 100);
  assert.equal(state.calls, calls, 'cấu hình sai thì không gọi Discord mỗi phút');
  state.channel = 200;
  await tick(quarter + 90 + 3600);
  assert.equal(state.sent.length, 1, 'kênh quản trị lỗi thì gửi lại');
  assert.equal(state.sent[0].to, adminChannel);
  assert.ok(state.sent[0].content.includes(`<@${ownerId}>`));
  assert.ok(state.sent[0].content.includes('`x [bấm](https://xau.test) @everyone`'), 'tên PC nằm trọn trong ô mã');
  await tick(quarter + 180 + 3600);
  assert.equal(state.sent.length, 1);
});

test('without a bot token nothing is sent, and a wrong bot setup stops the server', async (t) => {
  const { state, settings } = await discord(t);
  const s = await server(t, { extra: { discord: { apiBase: settings.apiBase } } });
  await health(s, { desktop: false });
  const now = Math.floor(Date.now() / 1000);
  for (const after of [0, quarter, day]) await s.app().get(OwnerAlerts).tick(now + after);
  assert.equal(state.calls, 0);

  const withDiscord = (value: object) => new Settings('x', ':memory:', '', {}, false, { discord: value });
  assert.throws(() => withDiscord({ botToken: 'a b' }), /DISCORD_BOT_TOKEN/);
  assert.throws(() => withDiscord({ botToken: 'x', adminChannel: '#kenh' }), /DISCORD_ADMIN_CHANNEL_ID/);
  assert.throws(() => withDiscord({ adminChannel }), /DISCORD_ADMIN_CHANNEL_ID/);
  assert.equal(settingsFromEnv({ API_TOKEN: 'x', DISCORD_BOT_TOKEN: '', DISCORD_ADMIN_CHANNEL_ID: '' }).discord.botToken, '');
});
