import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  adminTab, allowedSection, canonicalPath, formatClock, returnPath, homePath, phaseLabel, readiness, requestId,
  shortId, validDiscordId,
} from '../web/src/lib/format';
import { compareValues, filterRows, sortRows } from '../web/src/lib/table';

test('SPA opens the main area of the strongest role and guards other areas', () => {
  assert.equal(homePath(['renter', 'admin']), '/app/admin');
  assert.equal(homePath(['owner', 'renter']), '/app/host');
  assert.equal(homePath(['renter']), '/app/me');
  assert.equal(homePath([]), '/app/login');
  assert.equal(allowedSection('/app/admin', ['owner']), false);
  assert.equal(allowedSection('/app/host/x', ['owner']), true);
  assert.equal(allowedSection('/app/me', ['renter']), true);
  assert.equal(allowedSection('/app/me', ['owner']), false, 'ví và lịch sử thuê chỉ của người thuê');
  assert.equal(allowedSection('/app/login', []), true);
});

test('formatting and input helpers', () => {
  assert.equal(phaseLabel(''), 'Đã kết thúc');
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

test('admin pages have their own URL and short links resolve to one', () => {
  assert.equal(canonicalPath('/app/', ['admin', 'owner']), '/app/admin/overview');
  assert.equal(canonicalPath('/app', ['owner']), '/app/host');
  assert.equal(canonicalPath('/app/admin', ['admin']), '/app/admin/overview');
  assert.equal(canonicalPath('/app/admin/fleet', ['admin']), '/app/admin/fleet');
  assert.equal(adminTab('/app/admin/users'), 'users');
  assert.equal(adminTab('/app/admin/overview'), 'overview');
  assert.equal(adminTab('/app/admin/finance'), 'finance');
  assert.equal(formatClock(Date.UTC(2026, 11, 18, 9, 11, 5)), '16:11:05 18-12', 'dòng log có giây, giờ VN (ICU vi-VN dùng gạch ngang)');
  assert.equal(adminTab('/app/admin/device-logs'), 'device-logs');
  assert.equal(adminTab('/app/admin/crashes'), 'crashes');
  assert.equal(adminTab('/app/admin/updates/'), 'updates');
  assert.equal(adminTab('/app/admin/khac'), undefined);
  assert.equal(adminTab('/app/host'), undefined);
});

test('login returns only to the PC link opened from the tray', () => {
  assert.equal(returnPath('/app/host?pc=pc%201&action=clean', ['owner', 'admin']), '/app/host?pc=pc%201&action=clean');
  assert.equal(returnPath('/app/host?pc=a', ['owner']), '/app/host?pc=a');
  for (const bad of [null, '', '/app/host', '//evil.example', 'https://evil.example/app/host?pc=a', '/app/host?pc=a&next=//evil', '/app/admin/users'])
    assert.equal(returnPath(bad, ['owner']), undefined, String(bad));
  assert.equal(returnPath('/app/host?pc=a', ['renter']), undefined);
});

test('long Discord IDs are shortened for reading', () => {
  assert.equal(shortId('663014925117702144'), '6630…2144');
  assert.equal(shortId('admin'), 'admin');
});

test('table filter and sort', () => {
  const rows = [{ name: 'PC-10', n: 2, lease: { phase: 'running' } }, { name: 'PC-2', n: 10, lease: null }, { name: '', n: 1, lease: null }];
  assert.deepEqual(filterRows(rows, ' pc  RUNNING ').map((r) => r.name), ['PC-10']);
  assert.equal(filterRows(rows, ' ').length, 3);
  assert.deepEqual(sortRows(rows, (a, b) => compareValues(a.name, b.name), false).map((r) => r.name), ['', 'PC-2', 'PC-10']);
  assert.deepEqual(sortRows(rows, (a, b) => compareValues(a.n, b.n), true).map((r) => r.n), [10, 2, 1]);
  assert.equal(rows[0].name, 'PC-10', 'không sửa mảng gốc');
});
