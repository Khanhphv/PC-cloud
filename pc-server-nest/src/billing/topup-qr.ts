import { Injectable } from '@nestjs/common';
import { PilotError } from '../pilot/transaction';
import { Settings } from '../settings';

export const minTopup = 10_000;
export const maxTopup = 20_000_000;
// Các mức gợi ý trong hộp nạp tiền của app và web.
export const suggestedTopups = [50_000, 100_000, 200_000, 500_000];
const maxImageBytes = 512 * 1024;
const maxCached = 200;
const pngHeader = Buffer.from('89504e470d0a1a0a', 'hex');

// Ảnh QR chuyển khoản do vietqr.app vẽ, server lấy về rồi trả lại cùng origin: CSP của web giữ
// nguyên img-src 'self', và app/web không gọi thẳng dịch vụ ngoài.
@Injectable()
export class TopupQr {
  private readonly cache = new Map<string, Buffer>();

  constructor(private readonly settings: Settings) {}

  async image(code: string, amount: number): Promise<Buffer> {
    const { account, bank, qrUrl = 'https://vietqr.app/img' } = this.settings.payments!;
    const key = `${code}:${amount}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    let image: Buffer;
    try {
      const response = await fetch(`${qrUrl}?${new URLSearchParams({ acc: account, bank, amount: String(amount), des: code })}`, {
        redirect: 'error', signal: AbortSignal.timeout(8000),
      });
      if (!response.ok || Number(response.headers.get('content-length') ?? 0) > maxImageBytes) throw new Error('unavailable');
      image = Buffer.from(await response.arrayBuffer());
      if (image.length > maxImageBytes || !image.subarray(0, 8).equals(pngHeader)) throw new Error('not a PNG');
    } catch {
      throw new PilotError(502, 'Chưa tạo được mã QR. Bạn vẫn chuyển khoản được bằng số tài khoản và mã nạp.', 'qr_failed');
    }
    if (this.cache.size >= maxCached) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, image);
    return image;
  }
}
