import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canStop, firstFrame, formatElapsed, grantStatus, matchesSession, remaining, sessionCounts, SessionRow, sessionStatus, sessionSteps,
} from '../web/src/lib/sessions';

const now = Date.parse('2026-12-18T10:00:00+07:00');
const row = (extra: Partial<SessionRow> = {}): SessionRow =>
  ({ phase: '', deadline: 0, wait_until: now, reserved_at: now - 60_000, frame_at: 0, ended_by: '', ...extra });

test('session status tells cancelled, stopped and never-showed-a-frame apart', () => {
  assert.equal(sessionStatus(row({ ended_by: 'expired' })).label, 'Không lên hình');
  assert.equal(sessionStatus(row({ ended_by: 'cancel' })).label, 'Khách hủy');
  assert.equal(sessionStatus(row({ ended_by: 'stop' })).label, 'Bị ngắt');
  assert.equal(sessionStatus(row({ ended_by: 'stop', frame_at: now, deadline: now })).label, 'Đã kết thúc');
  assert.equal(sessionStatus(row({ deadline: now - 1, reserved_at: 0 })).label, 'Đã kết thúc', 'phiên cũ không còn sự kiện');
  assert.deepEqual(sessionStatus(row({ phase: 'dirty' })), { tone: 'yellow', label: 'Chờ xác nhận sạch' });
  assert.equal(canStop({ phase: 'running' }) && !canStop({ phase: 'cleanup' }) && !canStop({ phase: '' }), true);
});

test('first frame and remaining time', () => {
  assert.equal(firstFrame(row({ frame_at: now - 55_800 }), now), '4,2 giây');
  assert.equal(firstFrame(row({ phase: 'armed', reserved_at: now - 42_000 }), now), 'đang chờ 0:42');
  assert.equal(firstFrame(row(), now), 'không có hình');
  assert.equal(firstFrame(row({ deadline: now, reserved_at: 0 }), now), '—');
  assert.deepEqual(remaining(row({ phase: 'running', deadline: now + 43 * 60_000 }), now), { text: '43 phút', urgent: false });
  assert.deepEqual(remaining(row({ phase: 'running', deadline: now + 30_000 }), now), { text: 'dưới 1 phút', urgent: true });
  assert.equal(remaining(row({ phase: 'running', deadline: now - 1 }), now).text, 'Đã hết giờ');
  assert.equal(remaining(row(), now).text, 'Không trừ lượt');
  assert.equal(formatElapsed(59_990), '0:59');
  assert.equal(formatElapsed(1_000_000), '16:40');
  assert.equal(formatElapsed(3_725_000), '1:02:05');
});

test('progress steps follow the lease phase', () => {
  const view = (extra: Partial<SessionRow>) => sessionSteps(row(extra)).map((s) => (s.current ? '*' : '') + (s.done ? 1 : 0)).join(' ');
  assert.equal(view({ phase: 'armed' }), '*1 0 0 0 0');
  assert.equal(view({ phase: 'running', frame_at: now }), '1 1 *1 0 0');
  assert.equal(view({ phase: 'cleanup', frame_at: now }), '1 1 1 *0 0');
  assert.equal(view({ phase: 'dirty', frame_at: now }), '1 1 1 *1 0');
  assert.equal(view({}), '1 0 0 1 *1', 'không lên hình: bỏ qua hai bước giữa');
});

test('session filters and counts', () => {
  assert.equal(matchesSession(row({ phase: 'dirty' }), 'active', now), true);
  assert.equal(matchesSession(row(), 'active', now), false);
  assert.equal(matchesSession(row(), 'noframe', now), true);
  assert.equal(matchesSession(row({ phase: 'armed' }), 'noframe', now), false, 'còn đang chờ');
  assert.equal(matchesSession(row({ reserved_at: Date.parse('2026-12-17T23:59:00+07:00') }), 'today', now), false);
  assert.equal(matchesSession(row({ reserved_at: Date.parse('2026-12-18T00:01:00+07:00') }), 'today', now), true);
  assert.deepEqual(sessionCounts([{ phase: 'running' }, { phase: 'committing' }, { phase: 'dirty' }, { phase: '' }]),
    { arming: 0, armed: 0, playing: 2, cleanup: 0, dirty: 1 });
});

test('only an untouched grant counts as unused', () => {
  assert.deepEqual(grantStatus({ phase: 'cleanup', deadline: 0 }), { group: 'active', tone: 'yellow', label: 'Chờ dọn' }, 'cùng chữ với trạng thái PC và tray');
  assert.equal(grantStatus({ phase: '', deadline: 0 }, now).group, 'unused');
  assert.equal(grantStatus({ phase: 'dirty', deadline: 0 }, now).group, 'active', 'máy chưa dọn xong');
  assert.equal(grantStatus({ phase: 'dirty', deadline: now - 1 }, now).group, 'used');
  assert.equal(grantStatus({ phase: 'running', deadline: now + 1 }, now).group, 'active');
});
