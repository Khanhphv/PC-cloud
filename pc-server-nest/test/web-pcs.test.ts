import assert from 'node:assert/strict';
import test from 'node:test';
import { abandoned, ago, countGroups, fleetCsv, needsAttention, Pc, pcGroup, pcReason, pcSpecs, pcStatus, runEach, toCsv } from '../web/src/lib/pcs';

const now = 1_800_000_000_000;
const pc = (extra: Partial<Pc> = {}): Pc => ({
  agent: 'host-1', name: 'Máy A', hostname: 'A', owner: '200', cpu: 'i5', gpu: 'NVIDIA GeForce RTX 3060', ram_mb: 16384, price: 15000, minutes: 30,
  enabled: true, agent_version: '0.5.0', sunshine_version: '1', connect_mode: 'tailscale', last_seen: now / 1000, lease: null,
  online: true, ready: true, state: 'ready', status: '', advice: '', advice_code: '',
  auto_clean: true, can_clean: true, clean_error: '', ...extra,
});
const lease = (phase: string, until = now) => ({ attempt: 'x', phase, until });

test('waiting for cleanup is separate from needing a fix', () => {
  assert.equal(pcGroup(pc({ state: 'needs_action', lease: lease('dirty') })), 'cleaning');
  assert.equal(pcGroup(pc({ state: 'offline', online: false, lease: lease('dirty') })), 'cleaning', 'PC tắt vẫn cần chủ máy xác nhận');
  assert.equal(pcGroup(pc({ state: 'offline', online: false, lease: lease('cleanup') })), 'offline');
  assert.equal(pcGroup(pc({ lease: lease('cleanup') })), 'cleaning');
  assert.equal(pcStatus(pc({ state: 'needs_action' })).label, 'Cần xử lý');
  assert.equal(pcGroup(pc({ state: 'kieu-moi' })), 'offline');
  const list = [pc(), pc({ state: 'needs_action' }), pc({ state: 'needs_action', lease: lease('dirty') }), pc({ state: 'renting', lease: lease('running') })];
  const stuck = (phase: string, until: number) => abandoned({ phase, until }, 1000);
  assert.deepEqual([stuck('dirty', 2000), stuck('cleanup', 1000), stuck('cleanup', 1001), stuck('running', 1), stuck('running', 1001)], [true, true, false, true, false]);
  assert.deepEqual(countGroups(list), { ready: 1, renting: 1, cleaning: 1, needs_action: 1, closed: 0, offline: 0 });
  assert.equal(list.filter(needsAttention).length, 2);
});

test('a PC cleaning itself asks nobody for help, a failed cleanup does', () => {
  const cleaning = pc({ state: 'needs_action', lease: lease('dirty'), advice_code: 'auto_cleaning', advice: 'x' });
  assert.deepEqual([pcGroup(cleaning), pcStatus(cleaning).label, needsAttention(cleaning)], ['cleaning', 'Đang tự dọn', false]);
  assert.match(pcReason(cleaning, now, true), /tự mở lại/);
  const failed = pc({ state: 'needs_action', lease: lease('dirty'), advice_code: 'clean_failed', clean_error: 'còn ứng dụng đang mở' });
  assert.deepEqual([pcStatus(failed).label, needsAttention(failed)], ['Chờ dọn', true]);
  assert.equal(pcReason(failed, now, true), 'Không tự dọn được: còn ứng dụng đang mở');
});

test('reason column says what is happening and who must act', () => {
  assert.equal(pcReason(pc({ state: 'renting', lease: lease('running', now + 43 * 60_000 + 5) }), now), 'Đang chơi · còn 43 phút');
  assert.equal(pcReason(pc({ state: 'renting', lease: lease('armed', now + 60_000) }), now), 'Chờ hình đầu');
  assert.equal(pcReason(pc({ lease: lease('dirty') }), now), 'Chờ chủ máy xác nhận sạch');
  assert.equal(pcReason(pc({ lease: lease('dirty') }), now, true), 'Chờ bạn xác nhận sạch');
  assert.equal(pcReason(pc({ state: 'offline', online: false, last_seen: now / 1000 - 3 * 3600 }), now), 'Mất kết nối 3 giờ trước');
  assert.equal(pcReason(pc({ state: 'needs_action', advice: 'Kiểm tra Sunshine' }), now), 'Kiểm tra Sunshine');
  assert.equal(pcReason(pc(), now), '—');
  assert.equal(ago(now - 72 * 3600_000, now), '3 ngày trước');
  assert.equal(pcSpecs(pc()), 'RTX 3060 · 16 GB · i5');
});

test('CSV escapes quotes and neutralises spreadsheet formulas', () => {
  assert.equal(toCsv([['a,b', 'nói "hi"', '=HYPERLINK(1)', -5]]), '\ufeff"a,b","nói ""hi""",\'=HYPERLINK(1),-5');
  const lines = fleetCsv([pc()], now).split('\r\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[0].split(',').length, lines[1].split(',').length);
});

test('bulk work keeps going after a failure and names the PC that failed', async () => {
  const visited: number[] = [];
  const result = await runEach([pc({ name: 'A' }), pc({ name: 'B' }), pc({ name: 'C' })], async (i) => {
    visited.push(i);
    if (i === 1) throw new Error('PC đang offline');
  }, 'Đã lưu');
  assert.deepEqual(visited, [0, 1, 2]);
  assert.deepEqual(result, { ok: false, text: 'Đã lưu 2 PC. 1 PC lỗi: B (PC đang offline).' });
});
