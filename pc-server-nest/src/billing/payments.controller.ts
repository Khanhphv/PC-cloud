import { Controller, Get, Logger, Post, Query, RawBodyRequest, Req, Res } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { PeerRateLimit } from '../peer-limit';
import { deviceTokenHash } from '../hosts/client-device.use-case';
import { PilotAccounts } from '../pilot/pilot-accounts';
import { reply, replyAsync } from '../pilot/pilot-client.controller';
import { PilotError } from '../pilot/transaction';
import { isSecure } from '../request-security';
import { Settings } from '../settings';
import { WebAuth } from '../web/web-auth';
import { BankTransactions } from './bank-transactions';
import type { PaymentSettings } from './payment-settings';
import { fromWebhook, validSignature } from './sepay';
import { maxTopup, minTopup, suggestedTopups, TopupQr } from './topup-qr';
import { Wallet } from './wallet';

// Nạp tiền vào ví. Tắt PC_CLOUD_PAYMENTS thì mọi route ở đây trả 404.
@Controller('api/v1/payments')
export class PaymentsController {
  private readonly logger = new Logger(PaymentsController.name);
  private readonly qrLimit = new PeerRateLimit(30);

  constructor(
    private readonly settings: Settings,
    private readonly transactions: BankTransactions,
    private readonly wallet: Wallet,
    private readonly qr: TopupQr,
    private readonly accounts: PilotAccounts,
    private readonly web: WebAuth,
  ) {}

  // SePay gọi khi có biến động số dư. Phải trả đúng {"success": true}; mã khác 2xx thì SePay gửi lại.
  // Giao dịch chưa khớp ai vẫn trả thành công vì đã lưu cho quản trị, gửi lại cũng không khác.
  @Post('sepay')
  webhook(@Req() request: RawBodyRequest<IncomingMessage>, @Res() response: ServerResponse) {
    reply(response, () => {
      const payments = this.enabled(request);
      const body = request.rawBody;
      if (!body || !validSignature(payments.webhookSecret, body, request.headers['x-sepay-signature'], request.headers['x-sepay-timestamp'])) {
        this.warnRejected();
        throw new PilotError(401, 'invalid signature');
      }
      let transfer;
      try {
        transfer = fromWebhook(JSON.parse(body.toString()), payments.account);
      } catch {
        this.logger.warn('Webhook SePay đúng chữ ký nhưng sai dạng dữ liệu');
        throw new PilotError(400, 'invalid payload');
      }
      if (transfer) this.transactions.record(transfer);
      return { success: true };
    });
  }

  // Thông tin để người thuê tự chuyển khoản, dùng chung cho app (token đăng nhập) và web (cookie).
  @Get('topup')
  topup(@Req() request: IncomingMessage, @Res() response: ServerResponse) {
    reply(response, () => {
      const { bank, account, accountName } = this.enabled(request);
      return { bank, account, account_name: accountName, code: this.wallet.code(this.payer(request)), min: minTopup, max: maxTopup, suggested: suggestedTopups };
    });
  }

  @Get('topup/qr')
  async image(@Req() request: IncomingMessage, @Res() response: ServerResponse, @Query('amount') value: unknown) {
    await replyAsync(response, async () => {
      this.enabled(request);
      const payer = this.payer(request);
      const amount = typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : 0;
      if (amount < minTopup || amount > maxTopup) throw new PilotError(400, 'Số tiền nạp không hợp lệ', 'topup_invalid');
      if (!this.qrLimit.allow(payer)) throw new PilotError(429, 'Thử lại sau 1 phút', 'too_many_requests');
      const image = await this.qr.image(this.wallet.code(payer), amount);
      response.setHeader('Content-Type', 'image/png');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Cache-Control', 'no-store');
      response.end(image);
      return null; // đã trả ảnh, send() bỏ qua vì header đã gửi
    });
  }

  // Ai cũng gọi được địa chỉ này: ghi log tối đa 1 lần/phút để không làm trôi log quản trị.
  private rejectedAt = -Infinity;
  private warnRejected() {
    const now = Date.now();
    if (now - this.rejectedAt < 60_000) return;
    this.rejectedAt = now;
    this.logger.warn('Từ chối webhook SePay: sai chữ ký hoặc lệch giờ');
  }

  private enabled(request: IncomingMessage): PaymentSettings {
    if (!this.settings.payments) throw new PilotError(404, 'payments disabled', 'payments_paused');
    if (!isSecure(request, this.settings.proxySecret)) throw new PilotError(403, 'HTTPS required');
    return this.settings.payments;
  }

  // Discord ID của người đang đăng nhập; không bao giờ nhận tài khoản từ tham số.
  private payer(request: IncomingMessage): string {
    if (request.headers.authorization === undefined) return this.web.require(request, 'renter').discord;
    const hash = deviceTokenHash(request.headers.authorization);
    const renter = hash && this.accounts.renterForDevice(hash);
    const discord = renter && this.accounts.discordForRenter(renter);
    if (!discord) throw new PilotError(401, 'unauthorized');
    return discord;
  }
}
