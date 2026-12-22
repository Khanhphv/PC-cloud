// Cấu hình thanh toán (docs/payments-plan.md). undefined = công tắc tắt: không nạp, không thuê trả tiền.
export interface PaymentSettings {
  // Phí nền tảng, đơn vị phần vạn (2000 = 20%), để tính bằng số nguyên. Chỉ là giá trị seed cho bảng
  // fee_rates lần đầu bật thanh toán (src/billing/fee-rates.ts); sau đó tỷ lệ thật nằm trong bảng.
  feeBps: number;
  // Tài khoản ngân hàng nhận tiền nạp. bank: mã ngân hàng của VietQR (vd MBBank).
  bank: string;
  account: string;
  accountName: string;
  // SePay: khóa ký webhook (HMAC) và token đọc giao dịch để đối soát.
  webhookSecret: string;
  apiToken: string;
  pollSeconds: number; // chu kỳ đối soát
  // Chỉ test đổi để trỏ tới dịch vụ giả lập.
  apiUrl?: string;
  qrUrl?: string;
}

type Env = Record<string, string | undefined>;

// Phí nền tảng khi không điền PC_CLOUD_PLATFORM_FEE_PERCENT (người dùng chốt 2026-12-22): 1%.
export const DEFAULT_FEE_BPS = 100;

// Đọc từ biến môi trường. Phí bỏ trống dùng mặc định; điền sai dạng là lỗi, không phải 0%.
export function paymentsFromEnv(env: Env): PaymentSettings | undefined {
  if (env.PC_CLOUD_PAYMENTS !== '1') return undefined;
  const feePercent = env.PC_CLOUD_PLATFORM_FEE_PERCENT?.trim() ?? '';
  return {
    feeBps: feePercent === '' ? DEFAULT_FEE_BPS : percentToBps(feePercent),
    bank: env.PC_CLOUD_BANK?.trim() ?? '',
    account: env.PC_CLOUD_BANK_ACCOUNT?.trim() ?? '',
    accountName: env.PC_CLOUD_BANK_ACCOUNT_NAME?.trim() ?? '',
    webhookSecret: env.SEPAY_WEBHOOK_SECRET?.trim() ?? '',
    apiToken: env.SEPAY_API_TOKEN?.trim() ?? '',
    pollSeconds: Number(env.SEPAY_POLL_SECONDS?.trim() || 600),
  };
}

// "20" → 2000, "12.5" → 1250. Tối đa 2 chữ số thập phân; sai dạng trả NaN để nơi gọi báo lỗi.
export function percentToBps(text: string): number {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim());
  return match ? Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : Number.NaN;
}

// Bật thanh toán mà cấu hình thiếu/sai thì server không khởi động, tránh nhận tiền rồi không cộng được.
// Lỗi chỉ nêu tên biến, không in giá trị.
export function validatePayments(payments: PaymentSettings) {
  if (!Number.isInteger(payments.feeBps) || payments.feeBps < 0 || payments.feeBps > 10_000) {
    throw new Error('PC_CLOUD_PLATFORM_FEE_PERCENT must be between 0 and 100 with at most 2 decimals');
  }
  if (!/^[A-Za-z0-9]{2,20}$/.test(payments.bank)) throw new Error('PC_CLOUD_BANK must be a VietQR bank code');
  if (!/^[A-Za-z0-9]{4,30}$/.test(payments.account)) throw new Error('PC_CLOUD_BANK_ACCOUNT is missing or invalid');
  if (!payments.accountName) throw new Error('PC_CLOUD_BANK_ACCOUNT_NAME is required');
  // Đoán được khóa này là tự cộng tiền vào ví được.
  if (payments.webhookSecret.length < 16) throw new Error('SEPAY_WEBHOOK_SECRET must be at least 16 characters');
  if (!payments.apiToken) throw new Error('SEPAY_API_TOKEN is required');
  if (!Number.isInteger(payments.pollSeconds) || payments.pollSeconds < 10 || payments.pollSeconds > 3600) {
    throw new Error('SEPAY_POLL_SECONDS must be between 10 and 3600');
  }
}
