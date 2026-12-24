import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, TestContext } from 'node:test';
import { BankTransactions, BankTransfer } from '../src/billing/bank-transactions';
import { Ledger } from '../src/billing/ledger';
import { Wallet } from '../src/billing/wallet';
import { otherId, ownerId, renterId, server } from './rental-server';

const adminId = '100000000000000000';

async function finance(t: TestContext, options = {}) {
  const s = await server(t, options);
  s.db().prepare("INSERT INTO pilot_admins(discord,added_by) VALUES(?,'test')").run(adminId);
  s.login(otherId);
  const bank = s.app().get(BankTransactions);
  t.mock.method((bank as unknown as { logger: { warn(): void } }).logger, 'warn', () => {});
  let id = 0;
  const transfer = (change: Partial<BankTransfer>) => {
    id++;
    return bank.record({
      source: 'webhook', externalId: String(id), account: '0123456789', reference: 'FT' + id, amount: 50_000, content: 'khong ma', code: '',
      bank: 'MBBank', paidAt: '2026-12-20 10:00:00', ...change,
    });
  };
  // Một phiên đã trừ 4.200 đ (21 phút): chủ máy 3.360, nền tảng 840.
  const charged = async () => {
    s.db().prepare('DELETE FROM pilot_leases').run();
    const attempt = await s.play(60);
    s.rewind(attempt, 20.5);
    await s.renter('/session/end?attempt=' + attempt);
    return attempt;
  };
  return { ...s, admin: s.web(adminId), me: s.web(renterId), owner: s.web(ownerId), other: s.web(otherId), transfer, charged };
}

const manual = (amount: number, reason = 'lý do test') => ({ request: randomUUID(), amount, reason });

test('money routes check the role on every request and never take the account from the renter or owner', async (t) => {
  const s = await finance(t);
  const attempt = await s.charged();
  const reads = ['', '/pending', '/bank', '/rentals', '/rentals/' + attempt, '/accounts/renter/' + renterId, '/fees'];
  const writes = ['/bank/1/credit', '/bank/1/ignore', `/accounts/renter/${renterId}/adjust`, `/accounts/owner/${ownerId}/payout`,
    `/rentals/${attempt}/refund`, `/rentals/${attempt}/reviewed`, '/fees/platform'];
  for (const user of [s.me, s.owner]) {
    for (const path of reads) assert.equal((await user('/admin/finance' + path)).status, 403, path);
    for (const path of writes) assert.equal((await user('/admin/finance' + path, { ...manual(1000), discord: renterId, percent: '2' })).status, 403, path);
  }
  for (const path of ['/renter/wallet', '/renter/entries', '/renter/rentals']) {
    assert.equal((await s.owner(path)).status, 403, path);
    assert.equal((await s.me(path)).status, 200, path);
  }
  assert.equal((await s.me('/host/revenue')).status, 403);
  // Tham số lạ không đổi được tài khoản đang xem.
  assert.equal((await s.other(`/renter/wallet?discord=${renterId}`)).body.balance, 0);
  assert.deepEqual((await s.other(`/renter/rentals?discord=${renterId}`)).body.items, []);
  assert.deepEqual((await s.other(`/renter/entries?discord=${renterId}`)).body.items, []);
  assert.equal((await s.me('/renter/entries?before=x')).status, 400);
});

test('renters see balance, money in and rentals without owner names, admin names or raw transfers', async (t) => {
  const s = await finance(t);
  const code = s.app().get(Wallet).code(renterId);
  assert.equal(s.transfer({ content: `${code} loi nhan rieng tu`, amount: 30_000 }), 'credited');
  const attempt = await s.charged();
  await s.admin(`/admin/finance/rentals/${attempt}/refund`, manual(1_000, 'máy giật'));
  s.db().prepare('INSERT INTO pilot_grants VALUES(?,?,10)').run('renter-' + otherId, 'host-1');
  s.db().prepare("INSERT INTO pilot_sessions(renter,agent,attempt,minutes,wait_until,deadline) VALUES(?,'host-1','free-1',10,1,2)").run('renter-' + otherId);

  assert.deepEqual((await s.me('/renter/wallet')).body, { enabled: true, balance: 126_800, held: 0, available: 126_800 });
  const entries = await s.me('/renter/entries');
  const [refund, topup] = entries.body.items;
  assert.deepEqual([refund.kind, refund.amount, refund.reason, refund.name], ['refund', 1_000, 'máy giật', 'Máy host-1']);
  assert.deepEqual([topup.kind, topup.amount, topup.bank, topup.reference], ['topup', 30_000, 'MBBank', 'FT1']);
  const rentals = await s.me('/renter/rentals');
  const [rental] = rentals.body.items;
  assert.deepEqual([rental.name, rental.minutes, rental.used_minutes, rental.charged, rental.refunded, rental.end_reason], ['Máy host-1', 60, 21, 4_200, 1_000, 'end']);
  assert.deepEqual(rentals.body.free, [], 'phiên trả tiền không lặp lại ở lượt miễn phí');
  assert.equal((await s.other('/renter/rentals')).body.free[0].attempt, 'free-1');
  const seen = JSON.stringify([entries.body, rentals.body]);
  for (const secret of [ownerId, adminId, 'rieng tu', 'fee', 'earning']) assert.ok(!seen.includes(secret), secret);
});

test('long histories page without gaps or repeats', async (t) => {
  const s = await finance(t, { money: 0 });
  for (let i = 0; i < 120; i++) s.app().get(Ledger).append({ book: 'renter', account: renterId, kind: 'topup', amount: i + 1, ref: 'x' + i });
  const amounts: number[] = [];
  let next: number | null = null;
  let pages = 0;
  do {
    const { body } = await s.me('/renter/entries' + (next ? '?before=' + next : ''));
    amounts.push(...body.items.map((item: { amount: number }) => item.amount));
    next = body.next;
    pages++;
  } while (next);
  assert.equal(pages, 3);
  assert.deepEqual(amounts, Array.from({ length: 120 }, (_, i) => 120 - i));

  const insert = s.db().prepare(`INSERT INTO rentals(attempt,agent,renter,owner,price,fee_bps,minutes,hold,created_ms,until_ms,enc_base,status)
    VALUES(?,'host-1',?,?,12000,2000,60,12000,1,1,0,'released')`);
  for (let i = 0; i < 51; i++) insert.run('lan-' + i, renterId, ownerId);
  const first = (await s.me('/renter/rentals')).body;
  const second = (await s.me('/renter/rentals?before=' + first.next)).body;
  assert.deepEqual([first.items.length, second.items.map((item: { attempt: string }) => item.attempt), second.next], [50, ['lan-0'], null]);
});

test('admin assigns or ignores a transfer once, and the bank reporting it again adds nothing', async (t) => {
  const s = await finance(t, { money: 0 });
  assert.equal(s.transfer({ reference: 'FT-A' }), 'unmatched');
  assert.equal(s.transfer({ amount: 70_000 }), 'unmatched');
  const pending = (await s.admin('/admin/finance/bank?pending=1')).body.items;
  assert.deepEqual(pending.map((row: { status: string }) => row.status), ['unmatched', 'unmatched']);
  const [second, first] = pending.map((row: { id: number }) => row.id);
  const url = `/admin/finance/bank/${first}`;

  assert.equal((await s.admin(url + '/credit', { discord: '999999999999999999' })).status, 404, 'gõ nhầm Discord ID');
  for (let i = 0; i < 2; i++) assert.equal((await s.admin(url + '/credit', { discord: renterId })).status, 200);
  assert.equal((await s.admin(url + '/credit', { discord: otherId })).status, 409);
  assert.equal((await s.admin(url + '/ignore', { reason: 'nhầm' })).status, 409);
  assert.equal(s.transfer({ source: 'api', externalId: 'uuid-1', reference: 'FT-A' }), 'duplicate');
  assert.equal((await s.me('/renter/wallet')).body.balance, 50_000);
  assert.deepEqual((await s.me('/renter/entries')).body.items.map((e: { bank: string; reference: string }) => [e.bank, e.reference]), [['MBBank', 'FT-A']]);

  assert.equal((await s.admin(`/admin/finance/bank/${second}/ignore`, { reason: '' })).status, 400);
  assert.equal((await s.admin(`/admin/finance/bank/${second}/ignore`, { reason: 'tiền cá nhân' })).status, 200);
  const all = (await s.admin('/admin/finance/bank')).body.items;
  assert.deepEqual([all[0].status, all[0].reason, all[0].handled_by], ['ignored', 'tiền cá nhân', adminId]);
  assert.deepEqual([all[1].status, all[1].discord, all[1].handled_by], ['credited', renterId, adminId]);
  assert.deepEqual((await s.admin('/admin/finance/bank?pending=1')).body.items, []);
  assert.equal((await s.admin('/admin/finance/bank/99/credit', { discord: renterId })).status, 404);
});

test('refunds never exceed the charge, repeat safely and take back the exact owner share', async (t) => {
  const s = await finance(t);
  const attempt = await s.charged();
  const url = `/admin/finance/rentals/${attempt}/refund`;
  const balances = async () => [(await s.me('/renter/wallet')).body.balance, s.earned()];
  assert.deepEqual(await balances(), [95_800, 3_360]);
  const first = manual(1_001);
  for (let i = 0; i < 2; i++) assert.equal((await s.admin(url, first)).status, 200);
  assert.deepEqual(await balances(), [96_801, 2_560], 'chủ máy chịu 80%');
  assert.equal((await s.admin(url, { ...first, amount: 2_000 })).status, 409, 'cùng mã yêu cầu, khác số tiền');
  assert.equal((await s.admin(url, manual(3_200))).status, 409, 'vượt số đã trừ');
  assert.deepEqual(await balances(), [96_801, 2_560], 'bị từ chối thì không ghi gì');
  assert.equal((await s.admin(url, manual(1_099))).status, 200);
  assert.equal((await s.admin(url, manual(2_100))).status, 200);
  assert.deepEqual(await balances(), [100_000, 0], 'hoàn hết thì về đúng như chưa thuê');
  assert.equal((await s.admin(url, manual(1))).status, 409);
  const summary = (await s.admin('/admin/finance')).body;
  assert.deepEqual([summary.platform, summary.owed, summary.wallets], [0, 0, 100_000]);

  const held = await (async () => { s.db().prepare('DELETE FROM pilot_leases').run(); return s.play(60); })();
  assert.equal((await s.admin(`/admin/finance/rentals/${held}/refund`, manual(1_000))).status, 409, 'phiên đang chạy');
  assert.equal((await s.admin('/admin/finance/rentals/khong-co/refund', manual(1_000))).status, 404);
});

test('manual adjustments need a reason and cannot touch money held for a running rental', async (t) => {
  const s = await finance(t, { money: 15_000 });
  await s.play(60); // giữ 12.000, còn khả dụng 3.000
  const url = `/admin/finance/accounts/renter/${renterId}/adjust`;
  assert.equal((await s.admin(url, manual(-3_001))).status, 409);
  for (const bad of [manual(0), manual(1.5), manual(200_000_000), manual(100, ' '), { ...manual(100), request: 'ngan' }, { ...manual(100), amount: '100' }]) {
    assert.equal((await s.admin(url, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await s.admin('/admin/finance/accounts/khac/' + renterId + '/adjust', manual(100))).status, 404);
  assert.equal((await s.admin(url, manual(-3_000, 'trừ tiền nạp nhầm'))).status, 200);
  assert.deepEqual((await s.me('/renter/wallet')).body, { enabled: true, balance: 12_000, held: 12_000, available: 0 });
  const [entry] = (await s.admin(`/admin/finance/accounts/renter/${renterId}`)).body.items;
  assert.deepEqual([entry.kind, entry.amount, entry.created_by, entry.note], ['adjust', -3_000, adminId, 'trừ tiền nạp nhầm']);
});

test('owners see what they earned and are owed, and a payout is recorded once and never above the debt', async (t) => {
  const s = await finance(t);
  const attempt = await s.charged();
  const url = `/admin/finance/accounts/owner/${ownerId}/payout`;
  assert.equal((await s.admin(url, manual(3_361))).status, 409);
  assert.equal((await s.admin(url, manual(-1_000))).status, 400);
  const paid = manual(3_000, 'FT-TRA-1');
  // Bấm hai lần cùng lúc.
  assert.deepEqual((await Promise.all([s.admin(url, paid), s.admin(url, paid)])).map((r) => r.status), [200, 200]);
  const { body } = await s.owner('/host/revenue');
  assert.deepEqual([body.owed, body.earned, body.earned_month, body.paid], [360, 3_360, 3_360, 3_000]);
  assert.deepEqual([body.items[0].kind, body.items[0].amount, body.items[0].reason], ['payout', -3_000, 'FT-TRA-1']);
  assert.deepEqual([body.items[1].name, body.items[1].used_minutes, body.items[1].charged, body.items[1].fee], ['Máy host-1', 21, 4_200, 840]);
  assert.ok(!JSON.stringify(body).includes(renterId), 'chủ máy không thấy danh tính người thuê');
  assert.equal((await s.admin('/admin/finance')).body.owners_list[0].owed, 360);

  // Hoàn tiền sau khi đã trả chủ máy: số nợ âm, trừ vào lần trả sau.
  await s.admin(`/admin/finance/rentals/${attempt}/refund`, manual(4_200));
  assert.equal((await s.owner('/host/revenue')).body.owed, -3_000);
  assert.equal((await s.admin(url, manual(1))).status, 409);
});

test('flagged rentals are listed until an admin reviews them, and old data stays readable with payments off', async (t) => {
  const s = await finance(t);
  const attempt = await s.charged();
  s.db().prepare('UPDATE rentals SET flagged=1').run();
  assert.equal((await s.admin('/admin/finance')).body.flagged, 1);
  assert.deepEqual((await s.admin('/admin/finance/pending')).body, { count: 1 });
  assert.equal((await s.admin('/admin/finance/rentals?flagged=1')).body.items[0].attempt, attempt);
  assert.equal((await s.admin(`/admin/finance/rentals/${attempt}/reviewed`, {})).status, 200);
  assert.deepEqual((await s.admin('/admin/finance/rentals?flagged=1')).body.items, []);
  assert.deepEqual((await s.admin('/admin/finance/pending')).body, { count: 0 });
  assert.equal((await s.admin('/admin/finance/rentals')).body.items.length, 1);
  const events = s.db().prepare("SELECT detail FROM attempt_events WHERE attempt=? AND kind='reviewed'").all(attempt);
  assert.deepEqual(events.map((e) => e.detail), ['đã xem: ' + adminId]);

  const off = await finance(t, { payments: false });
  assert.equal((await off.me('/renter/wallet')).body.enabled, false);
  assert.equal((await off.me('/renter/rentals')).status, 200);
  assert.equal((await off.owner('/host/revenue')).body.enabled, false);
});

test('admins change the platform fee with a reason, see its history, and owners only see the current rate', async (t) => {
  const s = await finance(t);
  const before = (await s.admin('/admin/finance/fees')).body;
  assert.deepEqual([before.platform.bps, before.platform.by, before.items.length, before.next], [2_000, 'env', 1, null]);
  assert.equal((await s.admin('/admin/finance')).body.fee_bps, 2_000);
  assert.equal((await s.owner('/host/revenue')).body.fee_bps, 2_000);

  const url = '/admin/finance/fees/platform';
  for (const percent of ['abc', '-1', '100.01', '12.345', '', 1e21]) {
    assert.equal((await s.admin(url, { request: randomUUID(), percent, reason: 'thử' })).status, 400, String(percent));
  }
  assert.equal((await s.admin(url, { request: randomUUID(), percent: '2.5', reason: 'ab' })).status, 400, 'thiếu lý do');
  assert.equal((await s.admin(url, { request: 'ngan', percent: '2.5', reason: 'lý do đủ dài' })).status, 400, 'mã yêu cầu sai');
  const change = { request: randomUUID(), percent: '2.5', reason: 'khuyến mãi tháng 1' };
  // Bấm hai lần cùng lúc: một dòng.
  assert.deepEqual((await Promise.all([s.admin(url, change), s.admin(url, change)])).map((r) => r.status), [200, 200]);
  assert.equal((await s.admin(url, { ...change, percent: '4' })).status, 409, 'cùng mã mà khác tỷ lệ: không ghi, không báo thành công');
  assert.equal((await s.admin(url, { request: randomUUID(), percent: 3, reason: 'số thay vì chuỗi' })).status, 200);

  const after = (await s.admin('/admin/finance/fees')).body;
  assert.deepEqual([after.platform.bps, after.platform.by, after.platform.note], [300, adminId, 'số thay vì chuỗi']);
  assert.deepEqual(after.items.map((row: { bps: number; created_by: string }) => [row.bps, row.created_by]), [[300, adminId], [250, adminId], [2_000, 'env']]);
  assert.equal((await s.admin('/admin/finance')).body.fee_bps, 300);
  const revenue = (await s.owner('/host/revenue')).body;
  assert.equal(revenue.fee_bps, 300);
  assert.ok(!JSON.stringify(revenue).includes('khuyến mãi'), 'chủ máy không thấy lý do đổi phí');
  assert.equal((await s.me('/admin/finance/fees')).status, 403);

  // Phiên thuê sau đó chịu 3%, lịch sử phân trang không hở.
  const attempt = await s.charged();
  assert.deepEqual((await s.admin('/admin/finance/rentals/' + attempt)).body.fee, 126);
  for (let i = 0; i < 60; i++) assert.equal((await s.admin(url, { request: randomUUID(), percent: String(i), reason: 'lần ' + i })).status, 200);
  const first = (await s.admin('/admin/finance/fees')).body;
  const second = (await s.admin('/admin/finance/fees?before=' + first.next)).body;
  assert.deepEqual([first.items.length, second.items.length, second.next], [50, 13, null]);
  assert.equal(first.items[0].bps, 5_900);
  assert.equal(second.items.at(-1).created_by, 'env');
});
