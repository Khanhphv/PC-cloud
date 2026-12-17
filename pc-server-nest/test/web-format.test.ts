import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  allowedSection, formatRemaining, homePath, phaseLabel, requestId, sessionLabel, validDiscordId,
} from '../web/src/lib/format';

test('SPA opens the main area of the strongest role and guards other areas', () => {
  assert.equal(homePath(['renter', 'admin']), '/app/admin');
  assert.equal(homePath(['owner', 'renter']), '/app/host');
  assert.equal(homePath(['renter']), '/app/me');
  assert.equal(homePath([]), '/app/login');
  assert.equal(allowedSection('/app/admin', ['owner']), false);
  assert.equal(allowedSection('/app/host/x', ['owner']), true);
  assert.equal(allowedSection('/app/me', ['admin']), false);
  assert.equal(allowedSection('/app/login', []), true);
});

test('session labels follow the server status rules', () => {
  const now = 1_000_000;
  assert.equal(sessionLabel({ deadline: 0, wait_until: 0, phase: '' }, now), 'Chưa dùng');
  assert.equal(sessionLabel({ deadline: 0, wait_until: now + 1, phase: '' }, now), 'Chờ hình đầu');
  assert.equal(sessionLabel({ deadline: now + 1, wait_until: 0, phase: '' }, now), 'Đang chơi');
  assert.equal(sessionLabel({ deadline: now - 1, wait_until: 0, phase: '' }, now), 'Đã dùng');
  assert.equal(sessionLabel({ deadline: now - 1, wait_until: 0, phase: 'dirty' }, now), 'Chờ chủ máy xác nhận sạch');
  assert.equal(phaseLabel(''), 'Đã kết thúc');
});

test('formatting and input helpers', () => {
  assert.equal(formatRemaining(90_000, 0), '1 phút 30 giây');
  assert.equal(formatRemaining(3_900_000, 0), '1 giờ 5 phút');
  assert.equal(formatRemaining(0, 5), '0 phút 0 giây');
  assert.ok(validDiscordId(' 123456789012345678 '));
  assert.ok(!validDiscordId('0123'));
  assert.ok(!validDiscordId('12a'));
  const id = requestId();
  assert.ok(id.length >= 24 && id.length <= 80, 'đủ dài cho kiểm tra 16–80 ký tự của server');
  assert.notEqual(requestId(), id);
});
