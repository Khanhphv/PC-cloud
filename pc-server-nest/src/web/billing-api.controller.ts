import { Body, Controller, Get, Param, Post, Query, RawBodyRequest, Req, Res } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { FeeRates } from '../billing/fee-rates';
import { FinanceAdmin, ManualEntry } from '../billing/finance-admin';
import { FinanceQueries } from '../billing/finance-queries';
import { percentToBps } from '../billing/payment-settings';
import { Rentals } from '../billing/rentals';
import { replyAsync } from '../pilot/pilot-client.controller';
import { PilotError } from '../pilot/transaction';
import { bounded, type JsonBody, str } from './body';
import { WebAuth, WebUser } from './web-auth';

type Request = RawBodyRequest<IncomingMessage>;

// Tiền trên web. Tắt PC_CLOUD_PAYMENTS vẫn xem và xử lý được dữ liệu cũ; field enabled để web ẩn phần tiền.
// Nạp tiền và mã QR dùng chung với app: /api/v1/payments/topup.
@Controller('api/web')
export class BillingApiController {
  constructor(
    private readonly auth: WebAuth,
    private readonly queries: FinanceQueries,
    private readonly finance: FinanceAdmin,
    private readonly rentals: Rentals,
    private readonly fees: FeeRates,
  ) {}

  // ---- Người thuê (/app/me): luôn là dữ liệu của chính người đăng nhập ----

  @Get('renter/wallet')
  wallet(@Req() request: Request, @Res() response: ServerResponse) {
    return replyAsync(response, async () => {
      const { discord } = this.auth.require(request, 'renter');
      return { enabled: this.rentals.enabled, ...this.rentals.wallet(discord) };
    });
  }

  @Get('renter/entries')
  renterEntries(@Req() request: Request, @Res() response: ServerResponse, @Query('before') before: unknown) {
    return replyAsync(response, async () => this.queries.renterEntries(this.auth.require(request, 'renter').discord, cursor(before)));
  }

  @Get('renter/rentals')
  renterRentals(@Req() request: Request, @Res() response: ServerResponse, @Query('before') before: unknown) {
    return replyAsync(response, async () => {
      const { discord } = this.auth.require(request, 'renter');
      const page = this.queries.renterRentals(discord, cursor(before));
      return before === undefined ? { ...page, free: this.queries.freeSessions(discord) } : page;
    });
  }

  // ---- Chủ máy (/app/host) ----

  @Get('host/revenue')
  revenue(@Req() request: Request, @Res() response: ServerResponse, @Query('before') before: unknown) {
    return replyAsync(response, async () => {
      const { discord } = this.auth.require(request, 'owner');
      // Chủ máy biết tỷ lệ đang áp dụng, không thấy lịch sử hay lý do đổi.
      return {
        enabled: this.rentals.enabled, fee_bps: this.fees.current('platform')?.bps ?? null,
        ...this.queries.ownerSummary(discord), ...this.queries.ownerEntries(discord, cursor(before)),
      };
    });
  }

  // ---- Quản trị (/app/admin/finance) ----

  @Get('admin/finance')
  summary(@Req() request: Request, @Res() response: ServerResponse) {
    return this.read(request, response, () => ({ ...this.queries.summary(), wallets_list: this.queries.wallets(), owners_list: this.queries.owners() }));
  }

  // Số đếm trên menu, mọi trang quản trị hỏi 30 giây một lần: không tính lại cả sổ cái.
  @Get('admin/finance/pending')
  pending(@Req() request: Request, @Res() response: ServerResponse) {
    return this.read(request, response, () => ({ count: this.queries.pending() }));
  }

  @Get('admin/finance/bank')
  bank(@Req() request: Request, @Res() response: ServerResponse, @Query() query: Record<string, unknown>) {
    return this.read(request, response, () => this.queries.bank(query.pending === '1', cursor(query.before)));
  }

  @Get('admin/finance/rentals')
  adminRentals(@Req() request: Request, @Res() response: ServerResponse, @Query() query: Record<string, unknown>) {
    return this.read(request, response, () => this.queries.adminRentals(query.flagged === '1', cursor(query.before)));
  }

  @Get('admin/finance/rentals/:attempt')
  adminRental(@Req() request: Request, @Res() response: ServerResponse, @Param('attempt') attempt: string) {
    return this.read(request, response, () => {
      const rental = this.queries.adminRental(attempt);
      if (!rental) throw new PilotError(404, 'Không tìm thấy phiên trả tiền');
      return rental;
    });
  }

  @Get('admin/finance/accounts/:book/:discord')
  entries(@Req() request: Request, @Res() response: ServerResponse, @Param('book') book: string, @Param('discord') discord: string, @Query('before') before: unknown) {
    return this.read(request, response, () => this.queries.entries(bookOf(book), discord, cursor(before)));
  }

  // Phí nền tảng: tỷ lệ hiện hành + lịch sử đổi. Trang sau: ?before=<id>.
  @Get('admin/finance/fees')
  feeHistory(@Req() request: Request, @Res() response: ServerResponse, @Query('before') before: unknown) {
    return this.read(request, response, () => ({ platform: this.fees.current('platform') ?? null, ...this.queries.feeHistory(cursor(before)) }));
  }

  // {request, percent, reason}: percent là chuỗi như trong .env ("1", "12.5"). Chỉ áp dụng cho phiên giữ
  // máy từ giờ; không đụng phiên đang chạy hay đã chốt.
  @Post('admin/finance/fees/platform')
  setFee(@Req() request: Request, @Res() response: ServerResponse, @Body() body: JsonBody) {
    return this.write(request, response, (user) => {
      const percent = typeof body?.percent === 'number' ? String(body.percent) : str(body?.percent);
      this.fees.set('platform', { request: str(body?.request), bps: percentToBps(percent), reason: str(body?.reason), by: user.discord });
    });
  }

  @Post('admin/finance/bank/:id/credit')
  credit(@Req() request: Request, @Res() response: ServerResponse, @Param('id') id: string, @Body() body: JsonBody) {
    return this.write(request, response, (user) => this.finance.creditTransfer(Number(id), str(body?.discord), user.discord));
  }

  @Post('admin/finance/bank/:id/ignore')
  ignore(@Req() request: Request, @Res() response: ServerResponse, @Param('id') id: string, @Body() body: JsonBody) {
    return this.write(request, response, (user) => this.finance.ignoreTransfer(Number(id), str(body?.reason), user.discord));
  }

  @Post('admin/finance/accounts/:book/:discord/adjust')
  adjust(@Req() request: Request, @Res() response: ServerResponse, @Param('book') book: string, @Param('discord') discord: string, @Body() body: JsonBody) {
    return this.write(request, response, (user) => this.finance.adjust(bookOf(book), discord, entry(body, user)));
  }

  @Post('admin/finance/accounts/owner/:discord/payout')
  payout(@Req() request: Request, @Res() response: ServerResponse, @Param('discord') discord: string, @Body() body: JsonBody) {
    return this.write(request, response, (user) => this.finance.payout(discord, entry(body, user)));
  }

  @Post('admin/finance/rentals/:attempt/refund')
  refund(@Req() request: Request, @Res() response: ServerResponse, @Param('attempt') attempt: string, @Body() body: JsonBody) {
    return this.write(request, response, (user) => this.finance.refund(attempt, entry(body, user)));
  }

  @Post('admin/finance/rentals/:attempt/reviewed')
  reviewed(@Req() request: Request, @Res() response: ServerResponse, @Param('attempt') attempt: string) {
    return this.write(request, response, (user) => this.finance.reviewed(attempt, user.discord));
  }

  private read(request: Request, response: ServerResponse, fn: () => unknown) {
    return replyAsync(response, async () => {
      this.auth.require(request, 'admin');
      return fn();
    });
  }

  private write(request: Request, response: ServerResponse, fn: (user: WebUser) => void) {
    return replyAsync(response, async () => {
      const user = this.auth.require(request, 'admin');
      bounded(request);
      fn(user);
      return { ok: true };
    });
  }
}

function entry(body: JsonBody, user: WebUser): ManualEntry {
  return { request: str(body?.request), amount: typeof body?.amount === 'number' ? body.amount : NaN, reason: str(body?.reason), by: user.discord };
}

function bookOf(value: string): 'renter' | 'owner' {
  if (value !== 'renter' && value !== 'owner') throw new PilotError(404, 'not found');
  return value;
}

// before: id dòng cuối của trang trước.
function cursor(value: unknown): number {
  if (value === undefined) return Number.MAX_SAFE_INTEGER;
  if (typeof value !== 'string' || !/^\d{1,15}$/.test(value)) throw new PilotError(400, 'invalid cursor');
  return Number(value);
}
