import type { DatabaseSync } from 'node:sqlite';

// node:sqlite chạy đồng bộ: cả hàm fn chạy trọn trong 1 lượt event loop, nên 2 request
// đồng thời (vd 2 người cùng giữ 1 máy) luôn được xếp tuần tự — người commit trước thắng.
// fn không được await bên trong.
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// Lỗi nghiệp vụ trả thẳng mã HTTP và thông điệp, giống http.Error của server Go.
export class PilotError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}
