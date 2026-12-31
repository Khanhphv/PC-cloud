import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { AgentSocket } from '../src/agent-socket';
import { createApp } from '../src/app';
import { Ledger } from '../src/billing/ledger';
import { RentalWatch } from '../src/billing/rental-watch';
import { Database } from '../src/database';
import { PilotLeases } from '../src/pilot/pilot-leases';
import { HeadscaleSettings, Settings } from '../src/settings';
import { issueAgentToken } from './agent-auth';

const secure = { 'X-PC-Cloud-Proxy': 'proxy' };
export const minute = 60_000;
export const price = 12_000; // 200 đ/phút
export const renterId = '300000000000000000';
export const otherId = '301000000000000000';
export const ownerId = '200000000000000000';
export const adminId = '100000000000000000';

// Server thật có bật thanh toán, agent giả kết nối WebSocket, và các hàm tua thời gian của phiên thuê.
// extra: thêm tuỳ chọn Settings (vd releaseCatalog/updateKey cho test cập nhật).
export async function server(t: TestContext, options: { payments?: boolean; openSignup?: boolean; pcs?: string[]; money?: number; extra?: Record<string, unknown>; headscale?: HeadscaleSettings } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pc-rent-'));
  const { payments = true, openSignup = false, pcs = ['host-1'], money = 100_000, extra = {}, headscale = {} } = options;
  const settings = new Settings('test-api', join(dir, 'x.db'), 'proxy', headscale, false, {
    openSignup, ...extra,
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
    const insert = db().prepare("INSERT INTO metrics(agent_id,ts,recv_at,raw,encoding) VALUES(?,?,?,'{}',?)");
    for (let ts = now - from * 60 + 1; ts <= now - to * 60; ts += 15) insert.run(agent, ts, now, encoding);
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
    return async (path: string, method = 'POST', body?: object) => {
      const response = await fetch(await app.getUrl() + '/api/v1/pilot' + path, {
        method, body: body && JSON.stringify(body),
        headers: { ...secure, Authorization: 'Bearer ' + token.toString('hex'), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      });
      const text = await response.text();
      return { status: response.status, body: response.ok && text ? JSON.parse(text) : text };
    };
  };
  const renter = login(renterId, money);

  // Web với cookie phiên của một tài khoản; vai trò lấy từ DB như thật.
  const web = (discord: string) => {
    db().prepare('INSERT INTO pilot_web_sessions VALUES(?,?,unixepoch()+9999) ON CONFLICT DO NOTHING').run(createHash('sha256').update('web-' + discord).digest(), discord);
    return async (path: string, body?: object, method = body ? 'POST' : 'GET') => {
      const response = await fetch(await app.getUrl() + '/api/web' + path, {
        method, body: body && JSON.stringify(body),
        headers: { ...secure, Cookie: '__Host-pc-web=web-' + discord, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
      });
      const text = await response.text();
      return { status: response.status, body: response.ok && text ? JSON.parse(text) : text };
    };
  };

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
    // Phiên trước trên PC này coi như đã xong từ lâu (encoderBase chờ số liệu sau phiên trước).
    db().prepare("UPDATE rentals SET ended_ms=ended_ms-180000 WHERE status<>'held'").run();
    db().prepare('UPDATE pilot_sessions SET deadline=deadline-180000 WHERE deadline BETWEEN 1 AND ?').run(Date.now());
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
    app: () => app, url: () => 'http://127.0.0.1:' + (app.getHttpServer().address() as AddressInfo).port, db, feed, login, web, renter, lease, ack, reserve, play, rewind, row, tick, wallet, agents, connect,
    grants: () => db().prepare('SELECT count(*) AS n FROM pilot_grants').get()!.n,
    earned: () => app.get(Ledger).balance('owner', ownerId),
    restart: async () => {
      agents.forEach((socket) => socket.terminate());
      await app.close();
      app = await start();
    },
  };
}
