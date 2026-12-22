import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, TestContext } from 'node:test';
import { FeeRates } from '../src/billing/fee-rates';
import { Ledger, LedgerEntry } from '../src/billing/ledger';
import { paymentsFromEnv } from '../src/billing/payment-settings';
import { Wallet, walletCodePattern } from '../src/billing/wallet';
import { Database } from '../src/database';
import { billingSchema } from '../src/schema';
import { transaction } from '../src/pilot/transaction';
import { Settings } from '../src/settings';

const env = {
  PC_CLOUD_PAYMENTS: '1', PC_CLOUD_PLATFORM_FEE_PERCENT: '20', PC_CLOUD_BANK: 'MBBank', PC_CLOUD_BANK_ACCOUNT: '0123456789',
  PC_CLOUD_BANK_ACCOUNT_NAME: 'CONG TY TEST', SEPAY_WEBHOOK_SECRET: 'bi-mat-webhook-0123456789', SEPAY_API_TOKEN: 'bi-mat-token',
};

function billing(t: TestContext, path = ':memory:') {
  const database = new Database(new Settings('test-api', path));
  t.after(() => { if (database.connection.isOpen) database.onApplicationShutdown(); });
  const ledger = new Ledger(database);
  return { database, db: database.connection, ledger, wallet: new Wallet(database, ledger) };
}

const topup = (ref: string, amount: number, account = '300'): LedgerEntry => ({ book: 'renter', account, kind: 'topup', amount, ref });

test('balance is the sum of entries and each account and book is separate', (t) => {
  const { ledger, wallet } = billing(t);
  assert.equal(wallet.balance('300'), 0);
  ledger.append(topup('bank-1', 100_000));
  ledger.append(topup('bank-2', 50_000));
  ledger.append({ book: 'renter', account: '300', kind: 'charge', amount: -30_000, ref: 'attempt-1' });
  ledger.append(topup('bank-3', 7_000, '301'));
  // Cùng một người vừa thuê vừa cho thuê: tiền chủ máy không lẫn vào ví.
  ledger.append({ book: 'owner', account: '300', kind: 'earning', amount: 24_000, ref: 'attempt-1' });
  assert.equal(wallet.balance('300'), 120_000);
  assert.equal(wallet.balance('301'), 7_000);
  assert.equal(ledger.balance('owner', '300'), 24_000);
});

test('repeating an entry changes nothing, reusing its reference for something else is an error', (t) => {
  const { ledger, wallet } = billing(t);
  assert.equal(ledger.append(topup('bank-1', 100_000)), true);
  assert.equal(ledger.append(topup('bank-1', 100_000)), false);
  assert.equal(wallet.balance('300'), 100_000);
  assert.throws(() => ledger.append(topup('bank-1', 200_000)), { status: 409 });
  assert.throws(() => ledger.append(topup('bank-1', 100_000, '301')), { status: 409 });
  assert.equal(wallet.balance('300'), 100_000);
  assert.equal(wallet.balance('301'), 0);
});

test('ledger rejects wrong signs, kinds, fractions and missing references', (t) => {
  const { ledger, db } = billing(t);
  const bad: Array<Partial<LedgerEntry>> = [
    { amount: -1 }, { amount: 0 }, { amount: 1.5 }, { amount: Number.NaN }, { amount: Number.MAX_SAFE_INTEGER + 1 },
    { kind: 'charge', amount: 1 }, { kind: 'refund', amount: -1 }, { kind: 'earning' }, { kind: 'payout', amount: -1 },
    { book: 'owner' }, { book: 'owner', kind: 'payout', amount: 1 }, { book: 'owner', kind: 'refund', amount: 1 },
    { account: '' }, { ref: '' },
  ];
  for (const change of bad) assert.throws(() => ledger.append({ ...topup('x', 1_000), ...change }), JSON.stringify(change));
  assert.equal(db.prepare('SELECT count(*) AS n FROM ledger').get()!.n, 0);
  ledger.append({ ...topup('adjust-1', -5_000), kind: 'adjust', by: 'local:admin', note: 'cộng nhầm' });
  assert.deepEqual(ledger.entries('renter', '300').map(({ amount, by, note }) => ({ amount, by, note })),
    [{ amount: -5_000, by: 'local:admin', note: 'cộng nhầm' }]);
});

test('database itself refuses to edit or delete ledger entries', (t) => {
  const { ledger, db, wallet } = billing(t);
  ledger.append(topup('bank-1', 100_000));
  assert.throws(() => db.exec('UPDATE ledger SET amount=1'), /append-only/);
  assert.throws(() => db.exec('DELETE FROM ledger'), /append-only/);
  // REPLACE xóa dòng cũ mà không chạy trigger DELETE, nên phải chặn riêng (theo ref và theo id).
  db.exec("INSERT OR REPLACE INTO ledger(book,account,kind,amount,ref,created_ms) VALUES('renter','300','topup',999,'bank-1',1)");
  db.exec("INSERT OR REPLACE INTO ledger(id,book,account,kind,amount,ref,created_ms) VALUES((SELECT id FROM ledger),'renter','300','topup',5,'khác',1)");
  assert.deepEqual(ledger.entries('renter', '300').map(({ ref, amount }) => ({ ref, amount })), [{ ref: 'bank-1', amount: 100_000 }]);
  assert.throws(() => db.exec("INSERT INTO ledger(book,account,kind,amount,ref,created_ms) VALUES('renter','300','topup',1.5,'y',1)"));
  assert.equal(wallet.balance('300'), 100_000);
});

test('entries written in a failed transaction leave no trace', (t) => {
  const { ledger, db, wallet } = billing(t);
  assert.throws(() => transaction(db, () => {
    ledger.append(topup('bank-1', 100_000));
    throw new Error('lỗi giữa chừng');
  }), /giữa chừng/);
  assert.equal(wallet.balance('300'), 0);
  assert.equal(ledger.append(topup('bank-1', 100_000)), true, 'thử lại vẫn ghi được');
});

test('history is newest first and pages without gaps', (t) => {
  const { ledger } = billing(t);
  for (let i = 1; i <= 5; i++) ledger.append(topup(`bank-${i}`, i * 1_000));
  ledger.append(topup('khác', 9_000, '301'));
  const first = ledger.entries('renter', '300', 2);
  const second = ledger.entries('renter', '300', 2, first.at(-1)!.id);
  const third = ledger.entries('renter', '300', 2, second.at(-1)!.id);
  assert.deepEqual([first, second, third].map((page) => page.map((row) => row.ref)),
    [['bank-5', 'bank-4'], ['bank-3', 'bank-2'], ['bank-1']]);
  // SQLite hiểu LIMIT âm là không giới hạn.
  assert.equal(ledger.entries('renter', '300', -1).length, 1);
});

test('each account keeps one top-up code that survives restarts and never collides', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-billing-'));
  const path = join(dir, 'billing.db');
  const first = billing(t, path);
  const code = first.wallet.code('300');
  assert.match(code, walletCodePattern);
  assert.equal(first.wallet.code('300'), code);
  assert.equal(first.wallet.accountForCode(code.toLowerCase()), '300');
  assert.equal(first.wallet.accountForCode('PCC22222222'), undefined);
  // Mã ngẫu nhiên đầu tiên trùng của người khác thì lấy mã sau.
  const candidates = [code, 'PCCABCDEFGH'];
  assert.equal(first.wallet.code('301', () => candidates.shift()!), 'PCCABCDEFGH');
  assert.throws(() => first.wallet.code('302', () => code), /could not allocate/);
  assert.throws(() => first.wallet.code('local:admin'), /Discord/);
  first.ledger.append(topup('bank-1', 100_000));
  first.database.onApplicationShutdown();

  const second = billing(t, path);
  assert.equal(second.wallet.code('300'), code);
  assert.equal(second.wallet.balance('300'), 100_000);
  second.database.onApplicationShutdown();
  rmSync(dir, { recursive: true, force: true });
});

test('existing fractional PC prices are rounded to whole VND when the server opens the database', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-billing-'));
  const path = join(dir, 'old.db');
  const first = billing(t, path);
  first.db.exec(`INSERT INTO pilot_pcs(agent,install_hash,claim,price) VALUES('a',x'01',x'01',15000.4),('b',x'02',x'02',12000)`);
  first.database.onApplicationShutdown();
  billing(t, path).database.onApplicationShutdown();
  const db = new DatabaseSync(path);
  assert.deepEqual(db.prepare('SELECT price FROM pilot_pcs ORDER BY agent').all().map((row) => row.price), [15000, 12000]);
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('payments stay off by default and refuse to start half configured', () => {
  assert.equal(paymentsFromEnv({}), undefined);
  assert.equal(paymentsFromEnv({ ...env, PC_CLOUD_PAYMENTS: '0' }), undefined);
  assert.equal(new Settings('test-api', ':memory:').payments, undefined);

  const start = (change: Record<string, string>) => new Settings('test-api', ':memory:', '', {}, false, { payments: paymentsFromEnv({ ...env, ...change }) });
  assert.equal(start({}).payments!.feeBps, 2_000);
  // Không điền phí thì dùng mặc định 1%, không phải lỗi và không phải 0%.
  assert.equal(start({ PC_CLOUD_PLATFORM_FEE_PERCENT: '' }).payments!.feeBps, 100);
  assert.equal(start({ PC_CLOUD_PLATFORM_FEE_PERCENT: '  ' }).payments!.feeBps, 100);
  assert.equal(paymentsFromEnv({ ...env, PC_CLOUD_PLATFORM_FEE_PERCENT: undefined })!.feeBps, 100);
  for (const [percent, bps] of [['0', 0], ['1', 100], ['12.5', 1_250], ['7.05', 705], ['100', 10_000]] as const) {
    assert.equal(start({ PC_CLOUD_PLATFORM_FEE_PERCENT: percent }).payments!.feeBps, bps);
  }
  for (const percent of ['abc', '-1', '100.01', '12.345', '1e1']) {
    assert.throws(() => start({ PC_CLOUD_PLATFORM_FEE_PERCENT: percent }), /PC_CLOUD_PLATFORM_FEE_PERCENT/, percent);
  }
  assert.throws(() => start({ SEPAY_WEBHOOK_SECRET: 'quá-ngắn' }), /SEPAY_WEBHOOK_SECRET must be at least 16/);
  for (const name of ['PC_CLOUD_BANK', 'PC_CLOUD_BANK_ACCOUNT', 'PC_CLOUD_BANK_ACCOUNT_NAME', 'SEPAY_WEBHOOK_SECRET', 'SEPAY_API_TOKEN']) {
    assert.throws(() => start({ [name]: ' ' }), (error: Error) => error.message.includes(name) && !error.message.includes('bi-mat'), name);
  }
});

test('the fee table is seeded from the environment once, then the environment is ignored', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-fee-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'x.db');
  const open = (change: Record<string, string> = {}) => {
    const settings = new Settings('test-api', path, '', {}, false, { payments: paymentsFromEnv({ ...env, ...change }) });
    const database = new Database(settings);
    t.after(() => { if (database.connection.isOpen) database.onApplicationShutdown(); });
    const fees = new FeeRates(database, settings);
    fees.onModuleInit();
    return { fees, db: database.connection };
  };
  // Thanh toán tắt: không chép gì, và không có phí thì không được giữ máy.
  const off = open({ PC_CLOUD_PAYMENTS: '0' });
  assert.equal(off.fees.current('platform'), undefined);
  assert.throws(() => off.fees.require('platform'), { status: 500 });
  off.db.close();

  const first = open();
  const seeded = first.fees.current('platform')!;
  assert.deepEqual([seeded.bps, seeded.by], [2_000, 'env']);
  first.fees.onModuleInit();
  assert.equal(first.db.prepare('SELECT count(*) AS n FROM fee_rates').get()!.n, 1, 'khởi động lại không chép thêm');
  first.db.close();

  // Đổi .env sang 5% sau khi đã có bảng: bỏ qua, tỷ lệ thật vẫn là dòng trong bảng.
  const second = open({ PC_CLOUD_PLATFORM_FEE_PERCENT: '5' });
  assert.equal(second.fees.current('platform')!.bps, 2_000);
  assert.equal(second.fees.require('platform').id, seeded.id);
  assert.equal(second.db.prepare('SELECT count(*) AS n FROM fee_rates').get()!.n, 1);
  second.db.close();

  // Quản trị đặt phí trên web khi thanh toán còn tắt, rồi mới bật: giữ tỷ lệ đã đặt, không chép đè từ cấu hình.
  const other = join(dir, 'y.db');
  const paused = new Database(new Settings('test-api', other));
  new FeeRates(paused, new Settings('test-api', other)).set('platform', { request: 'dat-truoc-0000000001', bps: 50, reason: 'đặt trước khi bật', by: '100' });
  paused.onApplicationShutdown();
  const enabled = new Database(new Settings('test-api', other, '', {}, false, { payments: paymentsFromEnv(env) }));
  t.after(() => { if (enabled.connection.isOpen) enabled.onApplicationShutdown(); });
  const fees = new FeeRates(enabled, new Settings('test-api', other, '', {}, false, { payments: paymentsFromEnv(env) }));
  fees.onModuleInit();
  assert.deepEqual([fees.current('platform')!.bps, enabled.connection.prepare('SELECT count(*) AS n FROM fee_rates').get()!.n], [50, 1]);
});

test('a database from before the fee table opens with the old rentals untouched and a nullable fee_id', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-fee-old-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'x.db');
  // Schema cũ: rentals chưa có fee_id (bản gốc trong schema.ts vẫn không có cột này, database.ts mới thêm).
  const old = new DatabaseSync(path);
  old.exec(billingSchema.replace(/CREATE TABLE IF NOT EXISTS fee_rates[\s\S]*?\n`?$/m, ''));
  assert.equal(old.prepare("SELECT count(*) AS n FROM pragma_table_info('rentals') WHERE name='fee_id'").get()!.n, 0);
  old.prepare(`INSERT INTO rentals(attempt,agent,renter,owner,price,fee_bps,minutes,hold,created_ms,until_ms,enc_base,status)
    VALUES('cu','host-1','300','200',12000,2000,60,12000,1,1,0,'held')`).run();
  old.close();

  const { db } = billing(t, path);
  const row = db.prepare('SELECT fee_bps,fee_id,status FROM rentals WHERE attempt=?').get('cu')!;
  assert.deepEqual([row.fee_bps, row.fee_id, row.status], [2_000, null, 'held'], 'phiên cũ giữ nguyên tỷ lệ đã chụp, fee_id trống');
  assert.equal(db.prepare('SELECT count(*) AS n FROM fee_rates').get()!.n, 0, 'không bật thanh toán thì không seed');
});

test('changing a fee appends a row with who and why, once per request, and the table cannot be edited', (t) => {
  const { database, db } = billing(t);
  const settings = new Settings('test-api', ':memory:', '', {}, false, { payments: paymentsFromEnv(env) });
  const fees = new FeeRates(database, settings);
  fees.onModuleInit();
  const change = { request: 'req-0123456789abcdef', bps: 150, reason: 'giảm cho tháng khai trương', by: '100' };
  assert.equal(fees.set('platform', change), true);
  assert.equal(fees.set('platform', change), false, 'gửi lại cùng mã thì không ghi thêm');
  // Cùng mã mà khác tỷ lệ: lần trước đã ghi 1,5% rồi, báo lỗi thật để web không hiện "đã đổi" trong khi phí vẫn 1,5%.
  assert.throws(() => fees.set('platform', { ...change, bps: 300 }), { status: 409 });
  const now = fees.current('platform')!;
  assert.deepEqual([now.bps, now.by, now.note], [150, '100', 'giảm cho tháng khai trương']);
  assert.equal(db.prepare('SELECT count(*) AS n FROM fee_rates').get()!.n, 2);

  for (const bad of [{ bps: -1 }, { bps: 10_001 }, { bps: 1.5 }, { bps: Number.NaN }, { reason: 'ab' }, { reason: 'x'.repeat(201) }, { request: 'ngan' }, { request: 'có dấu cách 0123456789' }]) {
    assert.throws(() => fees.set('platform', { ...change, request: 'req-' + Math.random().toString(16).slice(2).padEnd(16, '0'), ...bad }), { status: 400 }, JSON.stringify(bad));
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM fee_rates').get()!.n, 2, 'đầu vào sai không để lại dòng');
  assert.throws(() => db.prepare('UPDATE fee_rates SET bps=0').run(), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM fee_rates').run(), /append-only/);
  assert.throws(() => db.prepare("INSERT INTO fee_rates(kind,bps,created_ms) VALUES('topup',100,1)").run(), /CHECK/);
});
