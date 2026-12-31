import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { DiscordGuild } from '../src/pilot/discord-guild';
import { PilotAccounts } from '../src/pilot/pilot-accounts';
import { Settings } from '../src/settings';
import { settingsFromEnv } from '../src/settings-env';
import { otherId, ownerId, server } from './rental-server';

const secure = { 'X-PC-Cloud-Proxy': 'proxy' };
const guild = '555';
const invite = 'https://discord.gg/pccloud';
const proof = 'c'.repeat(64);

// Discord giả: mã OAuth chính là Discord ID. put: mã HTTP khi thêm thành viên, get: khi hỏi thành viên (0: theo members).
async function discord(t: TestContext) {
  const state = { put: 201, get: 0, dm: 200, members: new Set<string>(), added: [] as string[], asked: 0, sent: 0 };
  const http = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const reply = (status: number, body: object = {}) => response.writeHead(status).end(status === 204 ? undefined : JSON.stringify(body));
    const { url = '', headers: { authorization } } = request;
    if (url === '/oauth2/token') return reply(200, { access_token: 'user-' + new URLSearchParams(raw).get('code') });
    if (url === '/users/@me') return reply(200, { id: authorization!.replace('Bearer user-', '') });
    assert.equal(authorization, 'Bot bot-token');
    const member = url.match(new RegExp(`^/guilds/${guild}/members/(\\d+)$`))?.[1];
    if (member && request.method === 'PUT') {
      assert.deepEqual(JSON.parse(raw), { access_token: 'user-' + member });
      state.added.push(member);
      if (state.put < 300) state.members.add(member);
      return reply(state.put, { code: 40007 });
    }
    if (member) {
      state.asked++;
      const status = state.get || (state.members.has(member) ? 200 : 404);
      return reply(status, status === 404 ? { code: 10007 } : {});
    }
    if (url === '/users/@me/channels') return reply(200, { id: '9' });
    if (state.dm === 200) state.sent++;
    return reply(state.dm, { code: 50007 });
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => http.close());
  return { state, settings: {
    clientId: 'client', secret: 'secret', webRedirect: 'https://pc.test/pilot/callback', botToken: 'bot-token', guild, invite,
    apiBase: 'http://127.0.0.1:' + (http.address() as AddressInfo).port,
  } };
}

type Server = Awaited<ReturnType<typeof server>>;
// PC mới cài, đang chờ chủ máy đăng nhập trên tray.
const newPc = (s: Server) => s.db().prepare("INSERT INTO pilot_pcs(agent,install_hash,claim,name) VALUES('moi',?,?,'PC mới')")
  .run(randomBytes(32), createHash('sha256').update(Buffer.from(proof, 'hex')).digest());
const owner = (s: Server) => s.db().prepare("SELECT owner FROM pilot_pcs WHERE agent='moi'").get()!.owner;
const trayResult = (s: Server) => s.db().prepare('SELECT status FROM pilot_tray_login').get()?.status;

async function login(s: Server, id: string, tray = true) {
  const start = await fetch(s.url() + '/pilot/login', {
    method: tray ? 'POST' : 'GET', redirect: 'manual', body: tray ? 'proof=' + proof : undefined,
    headers: { ...secure, 'Sec-Fetch-Site': 'same-origin', ...(tray ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
  });
  const authorize = new URL(start.headers.get('location')!);
  const state = authorize.searchParams.get('state')!;
  const callback = await fetch(s.url() + `/pilot/callback?state=${state}&code=${id}`, {
    redirect: 'manual', headers: { ...secure, Cookie: `__Host-pc-state=${state}; pc_lang=vi` },
  });
  return { scope: authorize.searchParams.get('scope'), status: callback.status, type: callback.headers.get('content-type'), page: await callback.text() };
}

test('activating a PC adds its owner to the Discord server first', async (t) => {
  const { state, settings } = await discord(t);
  const s = await server(t, { extra: { discord: settings } });
  newPc(s);
  assert.match(await (await fetch(s.url() + '/pilot/connect?lang=vi', { headers: secure })).text(), /Discord sẽ hỏi thêm quyền/);
  const done = await login(s, otherId);
  assert.deepEqual([done.scope, done.status, owner(s)], ['identify guilds.join', 303, otherId]);
  assert.deepEqual(state.added, [otherId]);

  // Đăng nhập web thường và app của người thuê: không hỏi thêm quyền, không đụng tới server Discord.
  const web = await login(s, otherId, false);
  assert.deepEqual([web.scope, web.status], ['identify', 303]);
  assert.equal(state.added.length, 1);
});

test('an owner Discord keeps out of the server cannot activate a PC until they join', async (t) => {
  const { state, settings } = await discord(t);
  const s = await server(t, { extra: { discord: settings } });
  newPc(s);
  state.put = 403;
  const refused = await login(s, otherId);
  assert.equal(refused.status, 403);
  assert.match(refused.type!, /text\/html/);
  assert.match(refused.page, /href="https:\/\/discord\.gg\/pccloud"[^]*Kích hoạt PC lần nữa/);
  assert.equal(owner(s), null);
  assert.equal(trayResult(s), 'error');
  assert.deepEqual(s.app().get(PilotAccounts).roles(otherId), [], 'chưa thành chủ máy');

  // Tự vào bằng link mời rồi thử lại, dù bot vẫn không thêm được.
  state.members.add(otherId);
  assert.equal((await login(s, otherId)).status, 303);
  assert.equal(owner(s), otherId);

  // Rời server rồi đăng nhập lại PC đã là của mình: không chặn.
  state.members.clear();
  assert.equal((await login(s, otherId)).status, 303);
});

test('a Discord outage or a wrong server ID does not block activation', async (t) => {
  // get 0: Discord vẫn trả lời là người này chưa ở trong server.
  for (const [put, get] of [[500, 500], [500, 0], [429, 0], [401, 401], [403, 403]]) {
    const { state, settings } = await discord(t);
    const s = await server(t, { extra: { discord: settings } });
    newPc(s);
    Object.assign(state, { put, get });
    assert.equal((await login(s, otherId)).status, 303);
    assert.equal(owner(s), otherId);
  }
});

test('a PC that cannot be linked never sends its visitor to the Discord server', async (t) => {
  const { state, settings } = await discord(t);
  const s = await server(t, { extra: { discord: settings } });
  assert.equal((await login(s, otherId)).status, 409, 'claim không khớp PC nào');
  newPc(s);
  s.db().prepare("UPDATE pilot_pcs SET owner=? WHERE agent='moi'").run(ownerId);
  assert.equal((await login(s, otherId)).status, 409, 'PC của người khác');
  assert.equal(state.added.length, 0);
});

test('a revoked owner is not added, and nothing is asked without a Discord server', async (t) => {
  const { state, settings } = await discord(t);
  const s = await server(t, { extra: { discord: settings } });
  newPc(s);
  s.db().prepare('INSERT INTO pilot_owner_blocked VALUES(?)').run(otherId);
  assert.equal((await login(s, otherId)).status, 403);
  assert.equal(trayResult(s), 'denied');
  assert.equal(state.added.length, 0);

  const off = await server(t, { extra: { discord: { ...settings, guild: undefined } } });
  newPc(off);
  assert.doesNotMatch(await (await fetch(off.url() + '/pilot/connect?lang=vi', { headers: secure })).text(), /hỏi thêm quyền/);
  const plain = await login(off, otherId);
  assert.deepEqual([plain.scope, plain.status], ['identify', 303]);
  assert.equal(state.added.length, 0);
});

test('the owner page says when PC Cloud cannot message them', async (t) => {
  const { state, settings } = await discord(t);
  const s = await server(t, { extra: { discord: settings } });
  const web = s.web(ownerId);
  const contact = async () => (await web('/host/discord')).body;
  // Quên kết quả đã nhớ, như khi đã qua vài phút.
  const later = () => (s.app().get(DiscordGuild) as unknown as { known: Map<string, unknown> }).known.clear();
  assert.deepEqual(await contact(), { state: 'outside', invite });
  await contact();
  assert.equal(state.asked, 1, 'không hỏi Discord mỗi lần tải trang');

  state.dm = 403;
  assert.deepEqual((await web('/host/discord/test', {})).body, { sent: false });
  state.members.add(ownerId);
  later();
  assert.equal((await contact()).state, 'ok', 'bị từ chối lúc chưa vào server thì vào rồi là hết');
  await web('/host/discord/test', {});
  assert.equal((await contact()).state, 'blocked');
  state.dm = 200;
  assert.deepEqual((await web('/host/discord/test', {})).body, { sent: true });
  assert.equal(state.sent, 1);
  assert.equal((await contact()).state, 'ok');

  Object.assign(state, { get: 500 });
  state.dm = 500;
  assert.equal((await web('/host/discord/test', {})).status, 503, 'Discord lỗi, không phải do cài đặt của chủ máy');
  later();
  assert.equal((await contact()).state, 'ok', 'Discord lỗi thì không nhắc nhầm');
  assert.equal((await s.web(otherId)('/host/discord')).status, 403);
  await web('/host/discord/test', {});
  assert.equal((await web('/host/discord/test', {})).status, 429);

  // Không đặt server Discord: không có link để đưa, nên không nhắc.
  Object.assign(state, { get: 0, dm: 403 });
  const off = await server(t, { extra: { discord: { ...settings, guild: undefined, invite: undefined } } });
  assert.deepEqual((await off.web(ownerId)('/host/discord/test', {})).body, { sent: false });
  assert.deepEqual((await off.web(ownerId)('/host/discord')).body, { state: 'ok', invite: '' });
});

test('the Discord server setting is checked at start', () => {
  const make = (discord: object) => new Settings('x', ':memory:', '', {}, false, { discord });
  make({ botToken: 'x', guild, invite });
  make({ botToken: 'x', guild, invite: 'https://discord.com/invite/abc' });
  for (const wrong of [{ guild, invite }, { botToken: 'x', guild }, { botToken: 'x', guild: 'abc', invite },
    { botToken: 'x', guild, invite: 'https://discord.gg/a"onclick=' }, { botToken: 'x', guild, invite: 'https://evil.test/abc' }]) {
    assert.throws(() => make(wrong), /DISCORD_GUILD_ID/);
  }
  const env = settingsFromEnv({ API_TOKEN: 'x', DISCORD_BOT_TOKEN: 'x', DISCORD_GUILD_ID: ' 555 ', DISCORD_INVITE_URL: invite });
  assert.deepEqual([env.discord.guild, env.discord.invite], [guild, invite]);
});
