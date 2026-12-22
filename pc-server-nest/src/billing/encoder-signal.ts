import type { DatabaseSync } from 'node:sqlite';

// Tín hiệu "GPU đang mã hóa hình" mà agent gửi sẵn trong metrics mỗi 15 giây (chỉ có ở NVIDIA).
// Lấy GPU có nhiều phiên mã hóa nhất. Số lớn hơn 0 chưa chắc là khách (chủ máy có thể đang quay màn
// hình) nên luôn so với mức nền lúc giữ máy. Dùng ts của mẫu: agent gửi bù số liệu cũ sau khi mất mạng.

const samples = `SELECT m.ts, (SELECT max(CAST(json_extract(g.value,'$.enc_sessions') AS INTEGER))
  FROM json_each(m.raw,'$.gpus') g) AS encoding FROM metrics m WHERE m.agent_id=?1 AND m.ts>?2 AND m.ts<=?3`;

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

// Chắc chắn không có gì đang stream suốt khoảng (from, now]: đủ mẫu, mẫu cuối còn mới, mẫu nào cũng ở
// mức nền. Thiếu số liệu (host mất mạng) thì không kết luận được, trả false.
export function encoderIdle(db: DatabaseSync, agent: string, base: number, from: number, now: number): boolean {
  const row = db.prepare(`SELECT count(encoding) AS n, max(encoding) AS top, max(CASE WHEN encoding IS NOT NULL THEN ts END) AS latest
    FROM (${samples})`).get(agent, seconds(from), seconds(now))!;
  const expected = (now - from) / 15_000;
  return Number(row.n) >= expected * 0.75 && Number(row.top) <= base && seconds(now) - Number(row.latest) <= 60;
}
