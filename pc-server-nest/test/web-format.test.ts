import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  allowedSection, formatRemaining, homePath, phaseLabel, readiness, requestId, sessionLabel, validDiscordId,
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

test('owner readiness checklist explains what is missing', () => {
  const ready = readiness({ online: true, sunshine_version: '2026.1', gpu: 'NVIDIA GeForce RTX 3060', connect_mode: 'tailscale', enabled: true });
  assert.ok(ready.every((check) => check.ok));
  const fresh = readiness({ online: true, sunshine_version: '', gpu: 'Intel UHD', connect_mode: '', enabled: false });
  assert.deepEqual(fresh.map((check) => [check.ok, !!check.pending]), [[true, false], [false, true], [false, false], [false, true], [false, false]]);
  assert.equal(fresh[1].text, 'Đang cài…');
  const offline = readiness({ online: false, sunshine_version: '', gpu: '', connect_mode: 'none', enabled: false });
  assert.equal(offline[0].text, 'PC đang tắt hoặc mất mạng');
  assert.equal(offline[1].pending, false);
  assert.equal(offline[3].text, 'Chưa có');
});
