import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bankStatus, endReason, formatPercent, formatSigned, freeStart, freeStatus, lastEntry, manualError, mergeFirst, mergeOlder, normalizePercent, pastedAmount,
  percentError, reasonError, received, rentalMinutes, rentalMoney, rentalStatus, topupError,
} from '../web/src/lib/money';

const rows = (...ids: number[]) => ids.map((id) => ({ id }));
const ids = (list: { items: Array<{ id: number }> }) => list.items.map((item) => item.id);

test('refreshing the first page keeps older pages without losing or repeating rows', () => {
  let list = mergeFirst(undefined, { items: rows(9, 8, 7), next: 7 });
  list = mergeOlder(list, 7, { items: rows(6, 5, 4), next: 4 });
  assert.deepEqual([ids(list), list.next], [[9, 8, 7, 6, 5, 4], 4]);
  // Dòng 10 mới vào đẩy dòng 7 khỏi trang đầu: vẫn còn trong danh sách.
  list = mergeFirst(list, { items: rows(10, 9, 8), next: 8 });
  assert.deepEqual([ids(list), list.next], [[10, 9, 8, 7, 6, 5, 4], 4]);
  assert.equal(mergeOlder(list, 7, { items: rows(6, 5, 4), next: 4 }), list, 'bấm Xem thêm hai lần không nhân đôi dòng');
  assert.deepEqual(mergeFirst(list, { items: rows(10), next: null }), { items: rows(10), next: null }, 'danh sách ngắn lại thì bỏ dòng cũ');
  assert.deepEqual(mergeFirst(list, { items: rows(30, 29, 28), next: 28 }), { items: rows(30, 29, 28), next: 28 },
    'hơn một trang dòng mới: tải lại từ đầu, không để hổng dòng 11-27');
  assert.deepEqual(mergeFirst(list, { items: [], next: null }), { items: [], next: null });
});

test('pasted amounts read both separators as thousands', () => {
  for (const text of ['500000', '500.000', '500,000', '500,000 VND', ' 500.000 đ', '+500,000', '500000.00', '500,000.00', '500 000'])
    assert.equal(pastedAmount(text), 500_000, text);
  assert.equal(pastedAmount('1,500,000'), 1_500_000);
  assert.equal(pastedAmount('-500,000'), -500_000);
  for (const text of ['', 'abc', '1,5', '50,00,000', '1.500,000', '500.000 đ và 20.000 đ', '99999999999999999999']) assert.equal(pastedAmount(text), undefined, text);
});

test('top-up amount limits and detecting money that has just arrived', () => {
  assert.equal(topupError(100_000, 10_000, 20_000_000), undefined);
  assert.equal(topupError(10_000, 10_000, 20_000_000), undefined);
  for (const bad of ['', 9_999, 20_000_001, 50_000.5, 'abc']) assert.match(topupError(bad, 10_000, 20_000_000)!, /^Từ 10\.000/);
  const before = [{ id: 5, kind: 'topup', amount: 50_000 }, { id: 3, kind: 'refund', amount: 1_000 }];
  const since = lastEntry(before);
  assert.equal(since, 5);
  assert.equal(lastEntry([]), 0);
  assert.equal(received(before, since), 0, 'khoản cũ không báo lại');
  assert.equal(received([{ id: 8, kind: 'topup', amount: 20_000 }, { id: 7, kind: 'refund', amount: 9_000 }, { id: 6, kind: 'topup', amount: 30_000 }, ...before], since),
    50_000, 'chỉ cộng khoản nạp mới');
});

test('rental rows say what was charged and why the session ended', () => {
  const held = { status: 'held', started_ms: 0, ended_ms: 0, end_reason: '', minutes: 60, used_minutes: 0, hold: 12_000, charged: 0, refunded: 0 };
  assert.equal(rentalStatus(held).label, 'Đang giữ máy');
  assert.equal(rentalStatus({ ...held, started_ms: 1 }).label, 'Đang chơi');
  assert.equal(rentalStatus({ ...held, started_ms: 1, ended_ms: 2 }).label, 'Đang chốt tiền');
  assert.deepEqual(rentalMoney(held), { text: '12.000\u00a0đ', note: 'đang giữ, chưa trừ' });
  assert.equal(rentalMinutes(held), 'đặt 60 phút');
  const settled = { ...held, status: 'settled', started_ms: 1, end_reason: 'end', used_minutes: 20, charged: 4_000, refunded: 1_000 };
  assert.deepEqual(rentalMoney(settled), { text: '4.000\u00a0đ', note: 'đã hoàn 1.000\u00a0đ' });
  assert.equal(rentalMinutes(settled), '20/60 phút');
  assert.equal(endReason(settled, true), 'Bạn bấm kết thúc');
  assert.equal(endReason(settled, false), 'Khách bấm kết thúc');
  const released = { ...held, status: 'released', end_reason: 'expired' };
  assert.equal(rentalStatus(released).label, 'Không trừ tiền');
  assert.equal(rentalMoney(released).text, '0\u00a0đ');
  assert.equal(endReason(released, true), 'Quá thời gian chờ, chưa lên hình');
  assert.equal(endReason({ ...settled, end_reason: 'expired' }, true), 'Hết giờ');
  assert.equal(endReason({ ...settled, end_reason: 'lost' }, true), 'Mất kết nối');
  assert.equal(endReason({ ...settled, end_reason: 'revoke' }, true), 'Quản trị ngắt phiên');
  assert.equal(endReason(held, true), '');
});

test('free sessions show as finished to the renter while the owner is still cleaning', () => {
  const now = 1_000_000_000;
  const free = { minutes: 10, wait_until: now, deadline: 0, phase: '' };
  assert.equal(freeStatus(free, now).label, 'Chưa lên hình');
  assert.equal(freeStatus({ ...free, phase: 'armed' }, now).label, 'Chờ hình đầu');
  assert.equal(freeStatus({ ...free, phase: 'running', deadline: now + 1 }, now).label, 'Đang chơi');
  assert.equal(freeStatus({ ...free, phase: 'running', deadline: now }, now).label, 'Đã kết thúc');
  assert.equal(freeStatus({ ...free, phase: 'dirty', deadline: now - 1 }, now).label, 'Đã kết thúc');
  assert.equal(freeStart({ ...free, deadline: now + 540_000 }), now - 60_000);
  assert.equal(freeStart(free), now);
});

test('admin money forms check the same limits as the server', () => {
  assert.equal(manualError(5_000), undefined);
  assert.ok(manualError(''));
  assert.ok(manualError(0));
  assert.ok(manualError(1.5));
  assert.ok(manualError(-5_000));
  assert.ok(manualError(100_000_001));
  assert.match(manualError(4_001, 4_000)!, /4\.000/);
  assert.ok(reasonError('  a  '));
  assert.ok(reasonError('x'.repeat(201)));
  assert.equal(reasonError('hoàn do lag'), undefined);
  assert.equal(formatSigned(5_000), '+5.000\u00a0đ');
  assert.equal(formatSigned(-5_000), '-5.000\u00a0đ');
  assert.deepEqual(['credited', 'unmatched', 'review', 'ignored'].map((status) => bankStatus(status).tone), ['green', 'yellow', 'yellow', 'gray']);
});

test('the fee form shows basis points as percent and checks the same percent format as the server', () => {
  assert.deepEqual([0, 100, 250, 705, 1_250, 10_000].map(formatPercent), ['0%', '1%', '2,5%', '7,05%', '12,5%', '100%']);
  for (const ok of ['0', '1', ' 2,5 ', '12.5', '7.05', '100']) assert.equal(percentError(ok), undefined, ok);
  for (const bad of ['', 'abc', '-1', '100.01', '12.345', '1e1', '1,5,5', '101']) assert.ok(percentError(bad), bad);
  assert.equal(normalizePercent(' 2,5 '), '2.5');
});
