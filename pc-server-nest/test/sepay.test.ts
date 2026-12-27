import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, TestContext } from 'node:test';
import { createApp } from '../src/app';
import { BankTransactions, BankTransfer } from '../src/billing/bank-transactions';
import { Ledger } from '../src/billing/ledger';
import { PaymentSettings, paymentsFromEnv } from '../src/billing/payment-settings';
import { fromApi, fromWebhook, vietnamTime } from '../src/billing/sepay';
import { SepayReconcile } from '../src/billing/sepay-reconcile';
import { Wallet, walletCodesIn } from '../src/billing/wallet';
import { Database } from '../src/database';
import { Settings } from '../src/settings';

const secret = 'khoa-webhook-0123456789';
const account = '0123456789';
const secure = { 'X-PC-Cloud-Proxy': 'proxy' };
const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('ảnh giả')]);

function payments(change: Partial<PaymentSettings> = {}): PaymentSettings {
  return { feeBps: 2000, bank: 'MBBank', account, accountName: 'CONG TY TEST', webhookSecret: secret, apiToken: 'api-token', pollSeconds: 3600, ...change };
}

// Giao dịch chuẩn, dựng được ở cả 2 dạng SePay gửi.
interface Tx { n: number; amount: number; content: string; reference?: string; code?: string | null; date?: string; account?: string; out?: boolean }
const day = vietnamTime(Date.now()).slice(0, 10);

function hook(tx: Tx) {
  return {
    id: tx.n, gateway: 'MBBank', transactionDate: tx.date ?? `${day} 10:00:00`, accountNumber: tx.account ?? account, subAccount: '',
    code: tx.code ?? null, content: tx.content, transferType: tx.out ? 'out' : 'in', description: 'NGUOI GUI', transferAmount: tx.amount,
    accumulated: 0, referenceCode: tx.reference ?? 'FT' + tx.n,
  };
}

function item(tx: Tx) {
  return {
    id: `00000000-0000-4000-8000-${String(tx.n).padStart(12, '0')}`, transaction_date: tx.date ?? `${day} 10:00:00`, account_number: tx.account ?? account,
    va: '', transfer_type: tx.out ? 'out' : 'in', amount_in: tx.out ? 0 : tx.amount, amount_out: tx.out ? tx.amount : 0, accumulated: 0,
    transaction_content: tx.content, reference_number: tx.reference ?? 'FT' + tx.n, code: tx.code ?? null, bank_brand_name: 'MBBank',
  };
}

function store(t: TestContext) {
  const database = new Database(new Settings('test-api', ':memory:'));
  t.after(() => database.onApplicationShutdown());
  const ledger = new Ledger(database);
  const wallet = new Wallet(database, ledger);
  const bank = new BankTransactions(database, ledger, wallet);
  t.mock.method((bank as unknown as { logger: { warn(): void } }).logger, 'warn', () => {});
  const viaHook = (tx: Tx) => bank.record(fromWebhook(hook(tx), account) as BankTransfer);
  const viaApi = (tx: Tx) => bank.record(fromApi(item(tx), account) as BankTransfer);
  const rows = () => database.connection.prepare('SELECT status,reason,discord FROM bank_transactions ORDER BY id').all().map((row) => ({ ...row }));
  return { wallet, viaHook, viaApi, rows, code: wallet.code('300'), other: wallet.code('301') };
}

test('a transfer is credited once whichever source reports it first and however often', (t) => {
  const { wallet, viaHook, viaApi, rows, code } = store(t);
  const first = { n: 1, amount: 50_000, content: `MBVCB.123.${code}.CT tu 0987`, code };
  assert.equal(viaHook(first), 'credited');
  assert.equal(viaHook(first), 'duplicate');
  assert.equal(viaApi(first), 'duplicate');
  assert.equal(viaApi(first), 'duplicate');
  const second = { n: 2, amount: 70_000, content: code };
  assert.equal(viaApi(second), 'credited');
  assert.equal(viaHook(second), 'duplicate');
  assert.equal(wallet.balance('300'), 120_000);
  assert.equal(rows().length, 2);
});

test('two identical top-ups a minute apart are both credited, also when one webhook is lost', (t) => {
  const { wallet, viaHook, viaApi, code } = store(t);
  const a = { n: 1, amount: 50_000, content: code, date: `${day} 10:00:00` };
  const b = { n: 2, amount: 50_000, content: code, date: `${day} 10:01:00` };
  assert.equal(viaHook(a), 'credited');
  // Webhook của b bị mất; đối soát đọc từ cũ tới mới.
  assert.equal(viaApi(a), 'duplicate');
  assert.equal(viaApi(b), 'credited');
  assert.equal(viaHook(b), 'duplicate');
  assert.equal(wallet.balance('300'), 100_000);
});

test('anything that might be a double credit waits for the admin', (t) => {
  const { wallet, viaHook, viaApi, rows, code } = store(t);
  viaHook({ n: 1, amount: 50_000, content: code, reference: 'FT1' });
  // Cùng giao dịch nhưng API trả mã tham chiếu khác.
  assert.equal(viaApi({ n: 1, amount: 50_000, content: code, reference: 'KHAC-FT1' }), 'review');
  // Cả mã tham chiếu lẫn nội dung đều khác, chỉ còn cùng mã nạp, số tiền và thời điểm.
  viaHook({ n: 20, amount: 90_000, content: `MBVCB.1.${code}.CT`, reference: 'FT20' });
  assert.equal(viaApi({ n: 20, amount: 90_000, content: `${code} chuyen tien`, reference: 'KHAC-FT20' }), 'review');
  // Cùng nguồn, cùng mã tham chiếu, khác id hoặc khác số tiền.
  assert.equal(viaHook({ n: 8, amount: 50_000, content: code, reference: 'FT1' }), 'review');
  assert.equal(viaHook({ n: 9, amount: 60_000, content: code, reference: 'FT1' }), 'review');
  assert.equal(wallet.balance('300'), 140_000);
  assert.deepEqual(rows().filter((row) => row.status === 'review').map((row) => row.discord), ['300', '300', '300', '300'], 'quản trị thấy tiền có thể của ai');
});

test('a missing bank reference waits until the API supplies it, then credits once', (t) => {
  const { wallet, viaHook, viaApi, rows, code } = store(t);
  const tx = { n: 1, amount: 50_000, content: code };
  assert.equal(viaHook({ ...tx, reference: '' }), 'review');
  assert.equal(wallet.balance('300'), 0);
  assert.equal(viaApi(tx), 'credited');
  assert.equal(viaApi(tx), 'duplicate');
  assert.equal(viaHook({ ...tx, reference: '' }), 'duplicate');
  assert.equal(wallet.balance('300'), 50_000);
  assert.deepEqual(rows(), [{ status: 'credited', reason: '', discord: '300' }]);
  // Cả hai nguồn đều thiếu mã: một dòng chờ duyệt, không tự cộng.
  const none = { n: 2, amount: 80_000, content: code, reference: '' };
  assert.equal(viaApi(none), 'review');
  assert.equal(viaHook(none), 'duplicate');
  assert.equal(wallet.balance('300'), 50_000);
  assert.equal(rows().length, 2);
});

test('transfers without a known code or with codes of two people are kept but not credited', (t) => {
  const { wallet, viaHook, rows, code, other } = store(t);
  assert.equal(viaHook({ n: 1, amount: 50_000, content: 'chuyen tien' }), 'unmatched');
  assert.equal(viaHook({ n: 2, amount: 50_000, content: 'PCC22222222' }), 'unmatched');
  assert.equal(viaHook({ n: 3, amount: 50_000, content: `${code} ${other}` }), 'review');
  assert.equal(wallet.balance('300') + wallet.balance('301'), 0);
  assert.equal(rows().length, 3);
});

test('wallet codes are found in the text banks really send', () => {
  const code = 'PCCABCDEFGH';
  for (const text of [code, code.toLowerCase(), `MBVCB.99.${code}.CT`, `NGUYENVANA${code}`, 'PCCABC DEFGH', `PCC${code}`]) {
    assert.ok(walletCodesIn(text).includes(code), text);
  }
  assert.deepEqual(walletCodesIn('chuyen khoan', '', 'PCC12'), []);
});

test('outgoing money and other accounts are ignored, malformed transfers are errors', () => {
  const tx = { n: 1, amount: 50_000, content: 'x' };
  assert.equal(fromWebhook(hook({ ...tx, out: true }), account), undefined);
  assert.equal(fromApi(item({ ...tx, account: '999' }), account), undefined);
  assert.equal(fromApi({ ...item(tx), amount_in: tx.amount + '.00' }, account)!.amount, tx.amount, 'API trả số tiền dạng chuỗi');
  for (const amount of ['50000.5', '-1', '5e4', '']) assert.throws(() => fromApi({ ...item(tx), amount_in: amount }, account), /amount/);
  for (const change of [{ transferAmount: 0 }, { transferAmount: 1.5 }, { transferAmount: '50000' }, { id: null }, { transactionDate: 'hôm qua' }]) {
    assert.throws(() => fromWebhook({ ...hook(tx), ...change }, account), JSON.stringify(change));
  }
});

test('payments poll interval is validated', () => {
  const env = {
    PC_CLOUD_PAYMENTS: '1', PC_CLOUD_PLATFORM_FEE_PERCENT: '20', PC_CLOUD_BANK: 'MBBank', PC_CLOUD_BANK_ACCOUNT: account,
    PC_CLOUD_BANK_ACCOUNT_NAME: 'X', SEPAY_WEBHOOK_SECRET: secret, SEPAY_API_TOKEN: 'x',
  };
  const start = (seconds?: string) => new Settings('x', ':memory:', '', {}, false, { payments: paymentsFromEnv({ ...env, SEPAY_POLL_SECONDS: seconds }) }).payments!.pollSeconds;
  assert.deepEqual([start(), start(''), start('30')], [600, 600, 30]);
  for (const bad of ['1', '4000', 'abc', '10.5']) assert.throws(() => start(bad), /SEPAY_POLL_SECONDS/, bad);
});

// SePay API và vietqr.app giả.
async function services(t: TestContext) {
  const state = { items: [] as unknown[], requests: [] as Array<{ url: URL; auth?: string }>, fail: false, image: png };
  const server = createServer((request: IncomingMessage, response) => {
    const url = new URL(request.url!, 'http://x');
    state.requests.push({ url, auth: request.headers.authorization });
    if (state.fail) return response.writeHead(500).end();
    if (url.pathname === '/img') return response.writeHead(200, { 'Content-Type': 'image/png' }).end(state.image);
    const page = Number(url.searchParams.get('page'));
    const size = Number(url.searchParams.get('per_page'));
    response.writeHead(200).end(JSON.stringify({
      status: 'success', data: state.items.slice((page - 1) * size, page * size), meta: { pagination: { has_more: page * size < state.items.length } },
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { state, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

async function running(t: TestContext, enabled = true) {
  const dir = mkdtempSync(join(tmpdir(), 'pc-sepay-'));
  const { state, base } = await services(t);
  const settings = new Settings('test-api', join(dir, 'x.db'), 'proxy', {}, false, enabled ? { payments: payments({ apiUrl: base, qrUrl: base + '/img' }) } : {});
  const warn = t.mock.method(console, 'warn', () => {});
  const app = await createApp(settings, false);
  await app.listen(0, '127.0.0.1');
  warn.mock.restore();
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const url = `${await app.getUrl()}/api/v1/payments`;
  const db = app.get(Database).connection;
  // Người thuê đăng nhập app (Bearer) hoặc web (cookie).
  const bearer = (discord: string) => {
    db.prepare('INSERT INTO pilot_discord_accounts VALUES(?,?) ON CONFLICT DO NOTHING').run(discord, 'renter-' + discord);
    const token = randomBytes(32);
    db.prepare('INSERT INTO pilot_logins VALUES(?,?,?,unixepoch()+9999)').run(createHash('sha256').update(token).digest(), discord, 'renter-' + discord);
    return { ...secure, Authorization: 'Bearer ' + token.toString('hex') };
  };
  const cookie = (discord: string) => {
    db.prepare('INSERT INTO pilot_web_sessions VALUES(?,?,unixepoch()+9999)').run(createHash('sha256').update('web-' + discord).digest(), discord);
    return { ...secure, Cookie: '__Host-pc-web=web-' + discord };
  };
  const post = (body: string, headers: Record<string, string>) => fetch(url + '/sepay', { method: 'POST', body, headers: { ...secure, 'Content-Type': 'application/json', ...headers } });
  return { app, state, url, db, bearer, cookie, post, wallet: app.get(Wallet), reconcile: app.get(SepayReconcile) };
}

function signed(body: string, at = Math.floor(Date.now() / 1000), key = secret) {
  return { 'X-SePay-Timestamp': String(at), 'X-SePay-Signature': 'sha256=' + createHmac('sha256', key).update(`${at}.${body}`).digest('hex') };
}

test('webhook credits the wallet only with a fresh valid signature over HTTPS', async (t) => {
  const { post, wallet, db } = await running(t);
  const code = wallet.code('300');
  const body = JSON.stringify(hook({ n: 1, amount: 50_000, content: code }));
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await post(body, {})).status, 401);
  assert.equal((await post(body, signed(body, now, 'khoa-sai-0123456789'))).status, 401);
  assert.equal((await post(body, signed(body, now - 301))).status, 401);
  assert.equal((await post(body, signed(body, now + 400))).status, 401);
  assert.equal((await post(body.replace('50000', '90000'), signed(body))).status, 401);
  assert.equal((await post(body, { ...signed(body), 'X-PC-Cloud-Proxy': 'sai' })).status, 403);
  assert.equal(wallet.balance('300'), 0);

  for (let i = 0; i < 2; i++) {
    const ok = await post(body, signed(body));
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { success: true });
  }
  assert.equal(wallet.balance('300'), 50_000);

  // Không cộng được vẫn báo đã nhận để SePay thôi gửi lại; sai dạng thì báo lỗi.
  for (const tx of [{ n: 2, amount: 9_000, content: 'khong ma' }, { n: 3, amount: 9_000, content: code, out: true }]) {
    const text = JSON.stringify(hook(tx));
    assert.equal((await post(text, signed(text))).status, 200);
  }
  assert.equal((await post('{}x', signed('{}x'))).status, 400);
  assert.equal(wallet.balance('300'), 50_000);
  assert.equal(db.prepare('SELECT count(*) AS n FROM bank_transactions').get()!.n, 2, 'tiền ra không lưu');
});

test('reconciliation reads every page, credits what the webhook missed and survives SePay errors', async (t) => {
  const { state, reconcile, wallet, post } = await running(t);
  const code = wallet.code('300');
  const text = JSON.stringify(hook({ n: 1, amount: 10_000, content: code }));
  assert.equal((await post(text, signed(text))).status, 200);
  state.items = [...Array(150)].map((_, i) => item({ n: i + 1, amount: 10_000, content: i % 2 ? 'nguoi khac' : code, date: `${day} 10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}` }));
  state.items.splice(3, 0, { id: 'hỏng', transfer_type: 'in', account_number: account, amount_in: 'x' });
  state.requests.length = 0;
  assert.equal(await reconcile.run(), 149);
  assert.equal(await reconcile.run(), 0);
  assert.equal(wallet.balance('300'), 750_000);
  const { url, auth } = state.requests[0];
  assert.equal(auth, 'Bearer api-token');
  assert.equal(url.pathname, '/v2/transactions');
  assert.equal(url.searchParams.get('transaction_date_sort'), 'asc');
  const from = Date.parse(url.searchParams.get('transaction_date_from')!.replace(' ', 'T') + '+07:00');
  assert.ok(Math.abs(Date.now() - 3 * 86400_000 - from) < 60_000, 'quét lại 3 ngày theo giờ Việt Nam');
  state.fail = true;
  await assert.rejects(reconcile.run(), /HTTP 500/);
  state.fail = false;
  assert.equal(await reconcile.run(), 0);
});

test('renters see their own top-up details and QR from the app and the web', async (t) => {
  const { url, state, bearer, cookie, wallet, db } = await running(t);
  const app = bearer('300');
  const web = cookie('300');
  const info = await (await fetch(url + '/topup', { headers: app })).json();
  assert.deepEqual(info, { bank: 'MBBank', account, account_name: 'CONG TY TEST', code: wallet.code('300'), min: 10_000, max: 20_000_000, suggested: [50_000, 100_000, 200_000, 500_000] });
  assert.deepEqual(await (await fetch(url + '/topup', { headers: web })).json(), info);
  assert.notEqual((await (await fetch(url + '/topup', { headers: bearer('301') })).json()).code, info.code);

  state.requests.length = 0;
  for (const headers of [app, web]) {
    const image = await fetch(url + '/topup/qr?amount=50000', { headers });
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  }
  assert.equal(state.requests.length, 1, 'ảnh giống nhau chỉ lấy một lần');
  assert.deepEqual(Object.fromEntries(state.requests[0].url.searchParams), { acc: account, bank: 'MBBank', amount: '50000', des: info.code });

  for (const amount of ['', '9999', '20000001', '1e5', '-50000', '50000.5']) {
    assert.equal((await fetch(`${url}/topup/qr?amount=${amount}`, { headers: app })).status, 400, amount);
  }
  state.image = Buffer.from('<svg onload="x">');
  assert.equal((await fetch(url + '/topup/qr?amount=60000', { headers: app })).status, 502);

  // Chưa đăng nhập, chỉ là chủ máy, hoặc không qua HTTPS.
  assert.equal((await fetch(url + '/topup', { headers: secure })).status, 401);
  assert.equal((await fetch(url + '/topup', { headers: { ...secure, Authorization: 'Bearer ' + 'a'.repeat(64) } })).status, 401);
  db.prepare("INSERT INTO pilot_owners VALUES('200')").run();
  assert.equal((await fetch(url + '/topup', { headers: cookie('200') })).status, 403);
  assert.equal((await fetch(url + '/topup', { headers: { ...app, 'X-PC-Cloud-Proxy': 'sai' } })).status, 403);
  const statuses = [];
  for (let i = 0; i < 35; i++) statuses.push((await fetch(url + '/topup/qr?amount=50000', { headers: app })).status);
  assert.ok(statuses.includes(429), 'giới hạn số lần lấy ảnh');
});

test('with payments off nothing is reachable and SePay is never called', async (t) => {
  const { url, state, post, bearer } = await running(t, false);
  const body = JSON.stringify(hook({ n: 1, amount: 50_000, content: 'x' }));
  assert.equal((await post(body, signed(body))).status, 404);
  assert.equal((await fetch(url + '/topup', { headers: bearer('300') })).status, 404);
  assert.equal((await fetch(url + '/topup/qr?amount=50000', { headers: bearer('300') })).status, 404);
  assert.equal(state.requests.length, 0);
});
