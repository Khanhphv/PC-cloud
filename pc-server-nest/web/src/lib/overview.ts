// Cách đọc trang Tổng quan (hàm thuần, test ở test/web-overview.test.ts).
import { ago, needsAttention, Pc, pcGroup, pcReason } from './pcs';

// Các lần kết nối của một ngày (giờ Việt Nam), server tính từ timeline (attempt_events).
// failed: kết thúc mà không có hình; canceled: khách hủy hoặc bị ngắt trước khi có hình.
export interface Day {
  hours: Array<{ framed: number; failed: number }>;
  framed: number; failed: number; canceled: number; waiting: number; first_frame_ms: number;
}

// Tỉ lệ lên hình không tính lần khách tự hủy và lần còn đang chờ.
export function frameRate(day: Day): string {
  const total = day.framed + day.failed;
  if (!total) return 'Chưa có lần kết nối nào xong';
  const rate = `${Math.round((day.framed / total) * 100)}% lên hình`;
  return day.first_frame_ms ? `${rate} · hình đầu sau ${(day.first_frame_ms / 1000).toFixed(1).replace('.', ',')} giây` : rate;
}

export function chartSummary(day: Day): string {
  const total = day.framed + day.failed;
  if (!total) return 'Hôm nay chưa có lần kết nối nào.';
  const size = (h: Day['hours'][number]) => h.framed + h.failed;
  const peak = day.hours.reduce((best, hour, i) => (size(hour) > size(day.hours[best]) ? i : best), 0);
  return `${day.framed} lần lên hình, ${day.failed} lần không lên hình. Đông nhất lúc ${peak} giờ với ${size(day.hours[peak])} lần.`;
}

// PC cần người xử lý, lỗi trước rồi tới chờ dọn.
export function attentionList(pcs: Pc[], now = Date.now()): Array<{ pc: Pc; tone: 'red' | 'yellow'; title: string; text: string }> {
  return pcs.filter(needsAttention).map((pc) => {
    const cleaning = pcGroup(pc) === 'cleaning';
    return {
      pc, tone: cleaning ? 'yellow' as const : 'red' as const,
      title: `${pc.name} · ${cleaning ? 'chờ dọn' : 'cần xử lý'}`,
      text: pcReason(pc, now) + (pc.online ? '' : ` · offline, thấy lần cuối ${ago(pc.last_seen * 1000, now)}`),
    };
  }).sort((a, b) => a.tone.localeCompare(b.tone));
}

export function longOffline(pcs: Pc[], now = Date.now()): number {
  return pcs.filter((pc) => !pc.online && now - pc.last_seen * 1000 > 3_600_000).length;
}
