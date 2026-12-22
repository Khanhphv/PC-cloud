import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { Database } from '../database';
import { PilotError, transaction } from '../pilot/transaction';
import { Settings } from '../settings';

// Loại phí. Hiện chỉ có phí nền tảng trên tiền thuê; thêm loại mới thì thêm vào đây và nơi dùng.
export type FeeKind = 'platform';

export interface FeeRate { id: number; bps: number; since: number; by: string; note: string }

export interface FeeChange { request: string; bps: number; reason: string; by: string }

// Tỷ lệ phí (docs/payments-plan.md § Dữ liệu). Bảng fee_rates chỉ thêm: tỷ lệ hiện hành là dòng mới nhất của
// mỗi loại, đổi phí là thêm dòng. Nơi tính tiền không gọi current() lúc chốt hay hoàn: dùng tỷ lệ đã chụp
// vào rentals lúc giữ máy (fee_bps + fee_id), nên đổi phí không ảnh hưởng phiên đã giữ.
@Injectable()
export class FeeRates implements OnModuleInit {
  private readonly db: DatabaseSync;
  private readonly logger = new Logger(FeeRates.name);

  constructor(database: Database, private readonly settings: Settings) {
    this.db = database.connection;
  }

  // Bật thanh toán khi bảng còn trống: chép tỷ lệ từ cấu hình (PC_CLOUD_PLATFORM_FEE_PERCENT hoặc mặc định)
  // vào bảng. Bảng là nguồn duy nhất: quản trị đã đặt phí trên web trước khi bật thì giữ tỷ lệ đó, và từ đó
  // về sau đổi biến môi trường không còn tác dụng.
  onModuleInit() {
    const { payments } = this.settings;
    if (!payments) return;
    const seeded = this.seed('platform', payments.feeBps);
    if (seeded) this.logger.log(`Phí nền tảng ${payments.feeBps / 100}% chép từ cấu hình vào bảng fee_rates; từ giờ đổi ở web quản trị`);
  }

  seed(kind: FeeKind, bps: number): boolean {
    return transaction(this.db, () => {
      if (this.current(kind)) return false;
      this.db.prepare('INSERT INTO fee_rates(kind,bps,created_by,note,created_ms) VALUES(?,?,?,?,?)')
        .run(kind, bps, 'env', 'chép từ cấu hình lúc bật thanh toán', Date.now());
      return true;
    });
  }

  // Tỷ lệ đang áp dụng cho phiên giữ máy từ giờ. undefined: chưa seed (thanh toán chưa từng bật).
  current(kind: FeeKind): FeeRate | undefined {
    const row = this.db.prepare('SELECT id,bps,created_ms,created_by,note FROM fee_rates WHERE kind=? ORDER BY id DESC LIMIT 1').get(kind);
    return row && { id: Number(row.id), bps: Number(row.bps), since: Number(row.created_ms), by: String(row.created_by), note: String(row.note) };
  }

  // Như current() nhưng không có thì là lỗi: không được giữ máy khi không biết sẽ thu phí bao nhiêu.
  require(kind: FeeKind): FeeRate {
    const rate = this.current(kind);
    if (!rate) throw new PilotError(500, 'fee rate not configured');
    return rate;
  }

  // Đổi phí: thêm dòng mới. request là mã web sinh một lần cho mỗi lần mở form: gửi lại cùng mã và cùng tỷ lệ
  // thì không ghi thêm (bấm hai lần không thành hai lần đổi); cùng mã mà khác tỷ lệ là lỗi thật (409), như
  // Ledger.append, để web không báo "đã đổi" khi tỷ lệ cũ vẫn còn. true: đã ghi.
  set(kind: FeeKind, change: FeeChange): boolean {
    if (!/^[A-Za-z0-9-]{16,80}$/.test(change.request)) throw new PilotError(400, 'Mã yêu cầu không hợp lệ');
    if (!Number.isInteger(change.bps) || change.bps < 0 || change.bps > 10_000) throw new PilotError(400, 'Phần trăm phí từ 0 đến 100, tối đa 2 số lẻ');
    if (change.reason.length < 3 || change.reason.length > 200) throw new PilotError(400, 'Cần ghi lý do từ 3 đến 200 ký tự');
    return transaction(this.db, () => {
      const seen = this.db.prepare('SELECT kind,bps FROM fee_rates WHERE request=?').get(change.request);
      if (seen) {
        if (seen.kind === kind && Number(seen.bps) === change.bps) return false;
        throw new PilotError(409, 'Mã yêu cầu này đã ghi với tỷ lệ khác. Xem lại lịch sử phí rồi mở lại form để đổi tiếp');
      }
      this.db.prepare('INSERT INTO fee_rates(kind,bps,created_by,note,request,created_ms) VALUES(?,?,?,?,?,?)')
        .run(kind, change.bps, change.by, change.reason, change.request, Date.now());
      return true;
    });
  }
}
