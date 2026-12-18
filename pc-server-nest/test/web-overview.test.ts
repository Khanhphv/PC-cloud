import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attentionList, chartSummary, Day, frameRate, longOffline } from '../web/src/lib/overview';
import type { Pc } from '../web/src/lib/pcs';

const day = (framed: number, failed: number, first = 0): Day => ({
  hours: Array.from({ length: 24 }, (_, i) => (i === 10 ? { framed, failed } : { framed: 0, failed: 0 })), framed, failed, canceled: 0, waiting: 0, first_frame_ms: first,
});

test('overview reads the day in words', () => {
  assert.equal(frameRate(day(0, 0)), 'Chưa có lần kết nối nào xong');
  assert.equal(frameRate(day(21, 2, 4300)), '91% lên hình · hình đầu sau 4,3 giây');
  assert.equal(frameRate(day(0, 2)), '0% lên hình');
  assert.equal(chartSummary(day(0, 0)), 'Hôm nay chưa có lần kết nối nào.');
  assert.equal(chartSummary(day(6, 1)), '6 lần lên hình, 1 lần không lên hình. Đông nhất lúc 10 giờ với 7 lần.');
});

test('attention list puts broken PCs first and skips healthy ones', () => {
  const now = 10_000_000_000;
  const pc = (name: string, over: Partial<Pc>) => ({ name, online: true, lease: null, state: 'ready', advice: '', last_seen: now / 1000, ...over }) as Pc;
  const pcs = [
    pc('ok', {}), pc('dirty', { state: 'offline', online: false, lease: { attempt: 'a', phase: 'dirty', until: 0 }, last_seen: now / 1000 - 7200 }),
    pc('broken', { state: 'needs_action', advice: 'Sunshine không phản hồi' }),
  ];
  const list = attentionList(pcs, now);
  assert.deepEqual(list.map((item) => [item.pc.name, item.tone]), [['broken', 'red'], ['dirty', 'yellow']]);
  assert.equal(list[0].text, 'Sunshine không phản hồi');
  assert.match(list[1].text, /offline, thấy lần cuối 2 giờ trước/);
  assert.equal(longOffline(pcs, now), 1);
});
