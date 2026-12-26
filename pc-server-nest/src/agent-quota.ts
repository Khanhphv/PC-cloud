// Giới hạn dữ liệu mỗi agent gửi lên. Ai có Discord cũng tự kích hoạt được PC, nên một agent xấu
// không được phép làm đầy ổ đĩa: đầy ổ thì server không ghi được cả phiên thuê lẫn tiền.
// Vượt mức thì bỏ message chứ không ngắt kết nối; message điều khiển (host.health,
// pilot.lease-ack, pilot.lease-error, pilot.clean-result, kết quả pair, cập nhật) không tính vào hạn mức lưu trữ.

// Message lớn nhất được xử lý, trừ agent.log (agent chia lô 256 KB, pc-agent/logship.go).
export const maxMessageBytes = 64 * 1024;

interface Limit {
  burst: number; // byte dồn được một lúc: đủ cho hàng đợi gửi bù sau khi mất mạng
  perSecond: number; // byte/giây gửi đều
  minimum: number; // mỗi message tính ít nhất từng này (chi phí một dòng DB kèm index)
}

// Mọi message, xét trước khi parse JSON để đỡ tốn CPU: ~8000 message dồn một lúc, 64 message/giây.
const traffic: Limit = { burst: 32 << 20, perSecond: 256 * 1024, minimum: 4096 };
// Phần được lưu thêm dòng vào DB. metrics thật ~0,5 KB mỗi 15 giây; hạn mức ~11 MB/ngày.
const stored: Record<string, Limit> = {
  metrics: { burst: 8 << 20, perSecond: 128, minimum: 512 },
  network: { burst: 512 * 1024, perSecond: 8, minimum: 512 },
  // Bảng log tự giữ 5000 dòng mỗi máy; hạn mức này chỉ chặn ghi/xóa liên tục.
  'agent.log': { burst: 32 << 20, perSecond: 32 * 1024, minimum: 512 },
};
const warnEveryMs = 10 * 60_000;

interface Bucket { left: number; at: number }

// Giữ theo agent chứ không theo kết nối, để nối lại liên tục không được hạn mức mới.
// Chỉ agent đã xác thực mới vào đây nên số mục không vượt số PC đã kích hoạt.
export class AgentQuota {
  private readonly agents = new Map<string, { buckets: Map<string, Bucket>; warned: number }>();

  constructor(private readonly warn: (agent: string) => void = () => {}) {}

  // Gọi trước khi parse. false = bỏ message.
  receive(agent: string, bytes: number, now = Date.now()): boolean {
    return this.take(agent, 'traffic', traffic, bytes, now);
  }

  // Gọi sau khi biết loại message, trước khi xử lý. false = bỏ message.
  store(agent: string, type: string, bytes: number, now = Date.now()): boolean {
    if (type !== 'agent.log' && bytes > maxMessageBytes) return this.refuse(agent, now);
    const limit = Object.hasOwn(stored, type) ? stored[type] : undefined;
    return !limit || this.take(agent, type, limit, bytes, now);
  }

  private take(agent: string, name: string, limit: Limit, bytes: number, now: number): boolean {
    const { buckets } = this.entry(agent);
    const bucket = buckets.get(name) ?? { left: limit.burst, at: now };
    buckets.set(name, bucket);
    bucket.left = Math.min(limit.burst, bucket.left + Math.max(0, now - bucket.at) / 1000 * limit.perSecond);
    bucket.at = now;
    const cost = Math.max(bytes, limit.minimum);
    if (bucket.left < cost) return this.refuse(agent, now);
    bucket.left -= cost;
    return true;
  }

  // Cảnh báo thưa để log quản trị không bị chính agent xấu làm trôi.
  private refuse(agent: string, now: number): false {
    const entry = this.entry(agent);
    if (now - entry.warned >= warnEveryMs) {
      entry.warned = now;
      this.warn(agent);
    }
    return false;
  }

  private entry(agent: string) {
    let entry = this.agents.get(agent);
    if (!entry) this.agents.set(agent, entry = { buckets: new Map(), warned: -Infinity });
    return entry;
  }
}
