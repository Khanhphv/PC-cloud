import type { DatabaseSync } from 'node:sqlite';

// Tín hiệu "GPU đang mã hóa hình" mà agent gửi sẵn trong metrics mỗi 15 giây (chỉ có ở NVIDIA).
// Tổng của mọi GPU: máy 2 GPU có thể quay màn hình ở GPU này, stream ở GPU kia. Số lớn hơn 0 chưa chắc
// là khách (chủ máy có thể đang quay) nên bằng chứng đang chơi phải cao hơn mức nền lúc giữ máy. Dùng ts
// của mẫu: agent gửi bù số liệu cũ sau khi mất mạng.

// Tính một lần lúc nhận rồi lưu vào metrics.encoding. Dữ liệu do máy của chủ máy gửi nên sai dạng là
// chuyện phải chịu được: trả null (không biết), và phần tính tiền không bao giờ đọc lại JSON đó.
export function encoderSessions(gpus: unknown): number | null {
  if (!Array.isArray(gpus)) return null;
  let total: number | null = null;
  for (const gpu of gpus as unknown[]) {
    if (gpu === null || typeof gpu !== 'object') return null;
    const sessions = (gpu as Record<string, unknown>).enc_sessions;
    if (sessions === undefined || sessions === null) continue;
    if (!Number.isInteger(sessions) || (sessions as number) < 0 || (sessions as number) > 1000) return null;
    total = (total ?? 0) + (sessions as number);
  }
  return total;
}

const samples = 'SELECT ts, encoding FROM metrics WHERE agent_id=?1 AND ts>?2 AND ts<=?3';

const seconds = (ms: number) => Math.floor(ms / 1000);

// Mức nền hiện tại; undefined: PC không có tín hiệu này (không phải NVIDIA, số liệu cũ, đồng hồ chạy chậm).
export function encoderBase(db: DatabaseSync, agent: string, now: number): number | undefined {
  const row = db.prepare(`SELECT max(encoding) AS base FROM (${samples})`).get(agent, seconds(now) - 120, seconds(now));
  return row?.base == null ? undefined : Number(row.base);
}

// Lần cuối trong (from, to] có hình đang được mã hóa cao hơn mức nền; 0 nếu không có.
export function lastEncoding(db: DatabaseSync, agent: string, base: number, from: number, to: number): number {
  const row = db.prepare(`SELECT max(ts) AS ts FROM (${samples}) WHERE encoding>?4`).get(agent, seconds(from), seconds(to), base);
  return Number(row?.ts ?? 0) * 1000;
}

// Chắc chắn không có gì đang stream suốt khoảng (from, now]: đủ mẫu, mẫu cuối còn mới, mẫu nào cũng
// bằng 0. Không so với mức nền: chủ máy tắt quay trong lúc khách chơi thì số cũng bằng mức nền. Thiếu số
// liệu (host mất mạng) thì không kết luận được, trả false.
export function encoderIdle(db: DatabaseSync, agent: string, from: number, now: number): boolean {
  const row = db.prepare(`SELECT count(encoding) AS n, max(encoding) AS top, max(CASE WHEN encoding IS NOT NULL THEN ts END) AS latest
    FROM (${samples})`).get(agent, seconds(from), seconds(now))!;
  const expected = (now - from) / 15_000;
  return Number(row.n) >= expected * 0.75 && Number(row.top) === 0 && seconds(now) - Number(row.latest) <= 60;
}
