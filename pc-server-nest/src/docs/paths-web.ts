import { before, bool, int, list, nullable, obj, okReply, choice, page, ref, Routes, str } from './spec';

const account = 'Web: tài khoản';
const renter = 'Web: người thuê';
const owner = 'Web: chủ máy';

export const hoursQuery = { hours: int('Số giờ gần nhất, 1 đến 168; sai hoặc thiếu thì là 6') };
export const commandPath = { command: choice(['network-test', 'refresh'], 'network-test: đo mạng; refresh: kiểm tra và cấu hình lại Sunshine') };
export const commandErrors = { 404: 'Lệnh không tồn tại', 409: 'PC đang có người thuê hoặc offline', 502: 'Không gửi được lệnh' };
const cursorError = { 400: '`before` không hợp lệ' };
const notOwned = { 403: 'PC không thuộc bạn, sai vai trò hoặc cần HTTPS' };

// /api/web/* phần tài khoản, người thuê và chủ máy (SPA /app/). Quản trị ở paths-admin.ts.
export const webPaths: Routes = {
  // ---- Tài khoản ----
  'GET /api/web/info': {
    tag: account, summary: 'Server đang bật tính năng nào', auth: 'none', ok: obj({ open_signup: bool('Đăng ký tự do'), payments: bool('Thanh toán') }),
  },
  'GET /api/web/me': {
    tag: account, summary: 'Tài khoản đang đăng nhập', auth: 'webSession',
    ok: obj({
      discord_id: nullable(str()), roles: list(choice(['admin', 'owner', 'renter'])), kind: choice(['discord', 'local'], 'local: tài khoản username và password'),
      username: nullable(str()), must_change: bool('Phải đổi mật khẩu ban đầu trước khi dùng API khác'),
    }),
    errors: { 403: 'Cần HTTPS hoặc khác origin' },
  },
  'POST /api/web/login': {
    tag: account, summary: 'Quản trị đăng nhập bằng mật khẩu', auth: 'none', note: 'Đặt cookie `__Host-pc-web`, thay phiên hiện tại của trình duyệt. Sai 5 lần thì IP bị khóa 15 phút.',
    body: obj({ username: str(), password: str(undefined, { format: 'password' }) }), ok: obj({ must_change: bool() }),
    errors: { 401: 'Sai tên đăng nhập hoặc mật khẩu', 403: 'Cần HTTPS hoặc khác origin', 413: 'Quá 1 KiB', 429: 'Thử lại sau 15 phút' },
  },
  'POST /api/web/password': {
    tag: account, summary: 'Đổi mật khẩu quản trị', auth: 'webSession', note: 'Chỉ tài khoản username và password. Các phiên khác của tài khoản bị đăng xuất.',
    body: obj({ current: str(undefined, { format: 'password' }), next: str('12 đến 256 ký tự', { format: 'password', minLength: 12, maxLength: 256 }) }), ok: okReply,
    errors: { 400: 'Mật khẩu mới không đạt', 403: 'Mật khẩu hiện tại sai, tài khoản Discord, cần HTTPS hoặc khác origin', 413: 'Quá 1 KiB', 429: 'Thử lại sau 15 phút' },
  },

  // ---- Người thuê ----
  'GET /api/web/renter/overview': {
    tag: renter, summary: 'PC, lượt thử và lịch sử lượt miễn phí', auth: 'webSession',
    ok: obj({
      offers: list(ref('Offer')), grants: list(ref('Grant')),
      history: list(obj({ agent: str(), name: str(), attempt: str(), minutes: int(), wait_until: int('Unix mili giây'), deadline: int('Unix mili giây'), phase: str() })),
      trial: choice(['closed', 'available', 'reserved', 'cleanup', 'used']),
    }),
  },
  'GET /api/web/renter/wallet': {
    tag: renter, summary: 'Số dư ví', auth: 'webSession',
    ok: obj({ enabled: bool('Server có bật thanh toán'), balance: int('Đồng'), held: int('Đồng, đang giữ'), available: int('Đồng, dùng được') }),
  },
  'GET /api/web/renter/entries': {
    tag: renter, summary: 'Lịch sử nạp, hoàn và điều chỉnh', auth: 'webSession', query: { before }, ok: page(ref('RenterEntry')), errors: cursorError,
  },
  'GET /api/web/renter/rentals': {
    tag: renter, summary: 'Lịch sử thuê trả tiền', auth: 'webSession', note: 'Trang đầu (không có `before`) kèm `free`: các lượt miễn phí.', query: { before },
    ok: obj({ items: list(ref('RenterRental')), next: nullable(int()), free: list(ref('FreeSession')) }, ['free']), errors: cursorError,
  },

  // ---- Chủ máy ----
  'POST /api/web/host/join': {
    tag: owner, summary: 'Tự nhận vai trò chủ máy', auth: 'webSession', ok: okReply, errors: { 403: 'Không phải tài khoản Discord, đã bị thu hồi quyền chủ máy, cần HTTPS hoặc khác origin' },
  },
  'GET /api/web/host/discord': {
    tag: owner, summary: 'Bot Discord có nhắn riêng được cho tôi không', auth: 'webSession',
    ok: obj({ state: choice(['ok', 'outside', 'blocked'], 'outside: chưa vào server Discord; blocked: lần nhắn gần nhất bị từ chối'), invite: str('Link mời, rỗng khi server không bắt buộc') }),
  },
  'POST /api/web/host/discord/test': {
    tag: owner, summary: 'Nhờ bot gửi thử một tin nhắn riêng', auth: 'webSession', ok: obj({ sent: bool() }), errors: { 403: 'Cần HTTPS hoặc khác origin', 429: 'Quá 5 lần mỗi phút', 503: 'Discord đang lỗi hoặc server chưa đặt bot' },
  },
  'GET /api/web/host/pcs': { tag: owner, summary: 'PC của tôi', auth: 'webSession', ok: list(ref('Pc')) },
  'PUT /api/web/host/pcs/{agent}': {
    tag: owner, summary: 'Đổi tên, giá, lượt thử và mở cho thuê', auth: 'webSession',
    body: obj({ name: str('1 đến 100 ký tự'), price: int('Đồng mỗi giờ, 0 đến 10.000.000'), minutes: int('Thời lượng lượt thử, 1 đến 1440'), enabled: bool('Mở cho thuê'), auto_clean: bool('Tự dọn sau phiên; bỏ trống thì giữ nguyên') }, ['auto_clean']),
    ok: okReply, errors: { 400: 'Tên, giá hoặc thời lượng không hợp lệ', ...notOwned, 413: 'Quá 4 KiB' },
  },
  'DELETE /api/web/host/pcs/{agent}': {
    tag: owner, summary: 'Gỡ PC khỏi tài khoản', auth: 'webSession', note: 'Agent bị ngắt và mất token, phải đăng nhập Discord lại trên tray.', ok: okReply,
    errors: { ...notOwned, 409: 'PC đang có phiên hoặc chờ xác nhận sạch' },
  },
  'POST /api/web/host/pcs/{agent}/clean': {
    tag: owner, summary: 'Xác nhận desktop đã sạch', auth: 'webSession', note: 'Chỉ cần khi PC tắt tự dọn hoặc agent bản cũ chưa biết tự dọn. PC đã tự mở lại mà còn sót thì gửi clean_attempt để tắt lời nhắc.', body: obj({ attempt: str('Mã lần kết nối đang chờ dọn') }), ok: okReply,
    errors: { 403: 'PC không thuộc bạn, hoặc lần kết nối này không chờ dọn', 413: 'Quá 4 KiB' },
  },
  'GET /api/web/host/pcs/{agent}/metrics': { tag: owner, summary: 'Số liệu CPU, GPU, mạng', auth: 'webSession', query: hoursQuery, ok: list(ref('Metric')), errors: notOwned },
  'GET /api/web/host/pcs/{agent}/network': { tag: owner, summary: '20 lần test mạng gần nhất', auth: 'webSession', ok: list(ref('NetworkTest')), errors: notOwned },
  'POST /api/web/host/pcs/{agent}/{command}': {
    tag: owner, summary: 'Gửi lệnh cho PC', auth: 'webSession', path: commandPath, ok: okReply, errors: { ...notOwned, ...commandErrors },
  },
  'GET /api/web/host/revenue': {
    tag: owner, summary: 'Doanh thu và các bút toán', auth: 'webSession', query: { before },
    ok: obj({
      enabled: bool('Server có bật thanh toán'), fee_bps: nullable(int('Phí nền tảng, phần vạn')), owed: int('Đồng, chưa trả'), earned: int('Đồng, tổng thu'),
      earned_month: int('Đồng, tháng này theo giờ Việt Nam'), paid: int('Đồng, đã trả'), items: list(ref('OwnerEntry')), next: nullable(int()),
    }),
    errors: cursorError,
  },
};
