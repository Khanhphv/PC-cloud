import { settingsFromEnv } from './settings-env';

// Kiểm tra .env trước khi khởi động lại server (docs/payments.md § Bật): .env sai thì cả bản mới lẫn
// bản cũ đều không chạy được. Không mở DB, không gọi mạng, không in giá trị bí mật.
try {
  const settings = settingsFromEnv(process.env);
  const { payments } = settings;
  console.log(payments
    ? `Cấu hình hợp lệ. Thanh toán: BẬT, phí nền tảng ${payments.feeBps / 100}%, nhận tiền vào ${payments.bank} ${payments.account} (${payments.accountName}).`
    : 'Cấu hình hợp lệ. Thanh toán: tắt.');
} catch (error) {
  console.error('Cấu hình lỗi: ' + (error instanceof Error ? error.message : 'không rõ'));
  process.exitCode = 1;
}
