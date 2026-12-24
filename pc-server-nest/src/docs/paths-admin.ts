import { commandErrors, commandPath, hoursQuery } from './paths-web';
import { before, bool, int, list, nullable, obj, okReply, choice, orNull, page, ref, Routes, str } from './spec';

const people = 'Quản trị: người dùng và lượt thử';
const fleet = 'Quản trị: PC và phiên';
const money = 'Quản trị: tiền';
const tools = 'Quản trị: công cụ server';

const discordBody = obj({ discord: str('Discord user ID') });
const badDiscord = { 400: 'Discord user ID không hợp lệ' };
const tooLarge = { 413: 'Quá 4 KiB' };
const cursorError = { 400: '`before` không hợp lệ' };
const manualErrors = { 400: 'Mã yêu cầu, số tiền hoặc lý do không hợp lệ', ...tooLarge };
const warn = '**Ghi tiền thật vào sổ cái, không xóa được.** ';
const retry = 'Gửi lại cùng `request` không ghi thêm: khác số tiền hoặc tài khoản thì 409, chỉ khác lý do thì bỏ qua.';
const transferId = { id: int('Mã giao dịch ngân hàng') };
export const policyNote = '**Có tác dụng ngay.** App cũ hơn bị từ chối (426) tới khi cập nhật. Agent cũ hơn không ghép nối qua API cũ được (503) và tự cập nhật khi máy rảnh. ';

// /api/web/admin/*: vai trò admin.
export const adminPaths: Routes = {
  // ---- Người dùng và lượt thử ----
  'GET /api/web/admin/users': {
    tag: people, summary: 'Người thuê, chủ máy và quản trị', auth: 'webSession',
    ok: obj({
      renters: list(obj({ discord_id: str(), renter: str('Mã nội bộ'), grants: int('Số lượt'), client_login_expires: nullable(int('Unix giây')) })),
      owners: list(obj({ discord_id: str(), pcs: int() })), legacy: list(str(), 'Mã người thuê cũ chưa gắn Discord'),
      admins: list(obj({ discord_id: str(), added_by: str(), created: int('Unix giây') })), open_signup: bool(),
    }),
  },
  'POST /api/web/admin/invites': {
    tag: people, summary: 'Mời người thuê hoặc chủ máy', auth: 'webSession', note: 'Mời lại người đã bị thu hồi thì bỏ chặn.',
    body: obj({ discord: str(), role: choice(['renter', 'owner']), legacy: str('Mã người thuê cũ cần gắn, chỉ với renter') }, ['legacy']), ok: okReply,
    errors: { 400: 'Discord ID, vai trò hoặc mã cũ không hợp lệ', 409: 'Tài khoản đã liên kết khác', ...tooLarge },
  },
  'POST /api/web/admin/revoke': {
    tag: people, summary: 'Thu hồi quyền thuê', auth: 'webSession', note: 'Ngắt ngay mọi phiên đang chạy (phiên trả tiền được chốt), đăng xuất app và chặn người này tự đăng ký lại tới khi được mời. Tiền trong ví giữ nguyên.',
    body: discordBody, ok: obj({ ok: bool(), stopped: int('Số phiên đã ngắt') }), errors: { ...badDiscord, ...tooLarge },
  },
  'DELETE /api/web/admin/owners/{discord}': {
    tag: people, summary: 'Bỏ vai trò chủ máy', auth: 'webSession', note: 'Mọi PC của người này bị gỡ và ngắt kết nối.', ok: obj({ ok: bool(), released: int('Số PC đã gỡ') }),
    errors: { 404: 'Không phải chủ máy', 409: 'Có PC đang thuê hoặc chờ dọn' },
  },
  'POST /api/web/admin/admins': { tag: people, summary: 'Thêm quản trị', auth: 'webSession', body: discordBody, ok: okReply, errors: { ...badDiscord, ...tooLarge } },
  'DELETE /api/web/admin/admins/{discord}': { tag: people, summary: 'Bỏ quyền quản trị', auth: 'webSession', ok: okReply, errors: { 404: 'Không phải quản trị' } },
  'GET /api/web/admin/grants': { tag: people, summary: 'Các lượt thử đã cấp', auth: 'webSession', ok: list(ref('Grant')) },
  'POST /api/web/admin/grants': {
    tag: people, summary: 'Cấp lượt thử', auth: 'webSession',
    note: '**Mỗi lần cấp phải dùng `request` mới.** Mã đã dùng thì vẫn trả thành công nhưng không cấp gì, kể cả khi khác người hoặc PC.',
    body: obj({
      request: str('Mã sinh một lần, 16 đến 80 ký tự', { pattern: '^[A-Za-z0-9-]{16,80}$' }), discord: str(), agent: str(),
      minutes: nullable(int('1 đến 1440; bỏ trống thì theo cấu hình của PC')),
    }, ['minutes']),
    ok: okReply, errors: { 400: 'Thiếu dữ liệu, sai thời lượng, hoặc người thuê hay PC không tồn tại', 409: 'Đã có lượt chưa dùng ở PC này', ...tooLarge },
  },
  'DELETE /api/web/admin/grants/{discord}/{agent}': {
    tag: people, summary: 'Thu lại lượt chưa dùng', auth: 'webSession', ok: okReply, errors: { 404: 'Không có lượt này', 409: 'Lượt đang dùng, đã dùng hoặc máy chưa dọn' },
  },

  // ---- PC và phiên ----
  'GET /api/web/admin/overview': {
    tag: fleet, summary: 'Các lần kết nối hôm nay (giờ Việt Nam)', auth: 'webSession',
    ok: obj({
      hours: list(obj({ framed: int(), failed: int() }), '24 phần tử, mỗi giờ một phần tử'), framed: int('Lên hình'), failed: int('Không lên hình'), canceled: int(), waiting: int(),
      first_frame_ms: int('Thời gian trung bình tới hình đầu'),
    }),
  },
  'GET /api/web/admin/pcs': {
    tag: fleet, summary: 'Mọi PC và agent', auth: 'webSession',
    ok: obj({
      pcs: list(ref('Pc')),
      agents: list(obj({
        agent_id: str(), hostname: str(), version: str(), host_stage: str(), connect_mode: str(), last_seen: str('Giờ UTC'), online: bool(), pilot: bool('Có trong pcs'),
      })),
    }),
  },
  'DELETE /api/web/admin/pcs/{agent}': {
    tag: fleet, summary: 'Gỡ PC khỏi chủ máy', auth: 'webSession', note: 'Agent bị ngắt và mất token. PC bỏ dở việc dọn sau phiên (chờ chủ máy xác nhận, hoặc đã quá hạn phiên mà host không báo lại, kể cả khi mất hẳn giữa phiên) vẫn gỡ được.',
    ok: okReply, errors: { 404: 'PC chưa có chủ', 409: 'PC đang có phiên, hoặc phiên vừa dừng mà chưa quá hạn' },
  },
  'GET /api/web/admin/pcs/{agent}/metrics': { tag: fleet, summary: 'Số liệu CPU, GPU, mạng', auth: 'webSession', query: hoursQuery, ok: list(ref('Metric')) },
  'GET /api/web/admin/pcs/{agent}/events': { tag: fleet, summary: '20 sự kiện gần nhất của PC', auth: 'webSession', ok: list(ref('AttemptEvent')) },
  'POST /api/web/admin/pcs/{agent}/{command}': { tag: fleet, summary: 'Gửi lệnh cho PC', auth: 'webSession', path: commandPath, ok: okReply, errors: commandErrors },
  'GET /api/web/admin/sessions': { tag: fleet, summary: '200 phiên gần nhất, đang chạy đứng trước', auth: 'webSession', ok: list(ref('Session')) },
  'POST /api/web/admin/sessions/{attempt}/stop': {
    tag: fleet, summary: 'Ngắt phiên đang chạy', auth: 'webSession', note: 'Khách bị ngắt ngay. Phiên trả tiền được chốt theo thời gian đã dùng.', ok: okReply, errors: { 409: 'Phiên không còn chạy' },
  },
  'GET /api/web/admin/attempts/{attempt}/events': { tag: fleet, summary: 'Dòng thời gian của một lần kết nối', auth: 'webSession', note: 'Giữ 90 ngày.', ok: list(ref('AttemptEvent')) },

  // ---- Tiền ----
  'GET /api/web/admin/finance': {
    tag: money, summary: 'Tổng hợp tiền, ví và chủ máy', auth: 'webSession',
    ok: obj({
      wallets: int('Tổng số dư ví'), held: int('Tổng tiền đang giữ'), owed: int('Tổng nợ chủ máy'), platform: int('Phí nền tảng đã thu'), bank_pending: int('Giao dịch chờ xử lý'),
      flagged: int('Phiên cần xem'), enabled: bool('Đang bật thanh toán'), fee_bps: nullable(int('Phí hiện hành, phần vạn')),
      wallets_list: list(obj({ discord_id: str(), balance: int(), held: int(), active: int('1 là còn quyền thuê', { enum: [0, 1] }) })),
      owners_list: list(obj({ discord_id: str(), owed: int(), earned: int(), paid: int(), paid_at: int('Lần trả gần nhất (Unix mili giây)') })),
    }),
  },
  'GET /api/web/admin/finance/pending': { tag: money, summary: 'Số việc chờ xử lý', auth: 'webSession', ok: obj({ count: int() }) },
  'GET /api/web/admin/finance/bank': {
    tag: money, summary: 'Giao dịch ngân hàng', auth: 'webSession', query: { pending: choice(['1'], 'Chỉ giao dịch chờ xử lý'), before }, ok: page(ref('BankTransaction')), errors: cursorError,
  },
  'POST /api/web/admin/finance/bank/{id}/credit': {
    tag: money, summary: 'Cộng giao dịch vào ví một người thuê', auth: 'webSession', note: warn + 'Gửi lại cho đúng người đó không cộng thêm.', path: transferId, body: discordBody, ok: okReply,
    errors: { 404: 'Không có giao dịch hoặc người thuê này', 409: 'Đã cộng cho người khác', ...tooLarge },
  },
  'POST /api/web/admin/finance/bank/{id}/ignore': {
    tag: money, summary: 'Bỏ qua giao dịch', auth: 'webSession', path: transferId, body: obj({ reason: str('3 đến 200 ký tự') }), ok: okReply,
    errors: { 400: 'Lý do không hợp lệ', 404: 'Không có giao dịch này', 409: 'Đã cộng vào ví', ...tooLarge },
  },
  'GET /api/web/admin/finance/rentals': {
    tag: money, summary: 'Các phiên trả tiền', auth: 'webSession', query: { flagged: choice(['1'], 'Chỉ phiên cần xem'), before }, ok: page(ref('AdminRental')), errors: cursorError,
  },
  'GET /api/web/admin/finance/rentals/{attempt}': { tag: money, summary: 'Một phiên trả tiền', auth: 'webSession', ok: ref('AdminRental'), errors: { 404: 'Không có phiên này' } },
  'POST /api/web/admin/finance/rentals/{attempt}/refund': {
    tag: money, summary: 'Hoàn tiền phiên cho người thuê', auth: 'webSession', note: warn + 'Phần chủ máy bị trừ theo tỷ lệ đã chia. Hoàn nhiều lần được, tổng không quá số đã trừ. ' + retry,
    body: ref('ManualEntry'), ok: okReply, errors: { ...manualErrors, 404: 'Không có phiên này', 409: 'Phiên chưa trừ tiền, hoàn quá số đã trừ, hoặc trùng `request`' },
  },
  'POST /api/web/admin/finance/rentals/{attempt}/reviewed': {
    tag: money, summary: 'Đánh dấu đã xem phiên', auth: 'webSession', ok: okReply, errors: { 404: 'Không có phiên này', ...tooLarge },
  },
  'GET /api/web/admin/finance/accounts/{book}/{discord}': {
    tag: money, summary: 'Bút toán của một tài khoản', auth: 'webSession', query: { before }, ok: page(ref('LedgerEntry')), errors: { ...cursorError, 404: '`book` không tồn tại' },
  },
  'POST /api/web/admin/finance/accounts/{book}/{discord}/adjust': {
    tag: money, summary: 'Cộng hoặc trừ tay', auth: 'webSession', note: warn + 'Ở đây `amount` âm là trừ. ' + retry, body: ref('ManualEntry'), ok: okReply,
    errors: { ...manualErrors, 404: 'Không có tài khoản này', 409: 'Ví không đủ số dư khả dụng, hoặc trùng `request`' },
  },
  'POST /api/web/admin/finance/accounts/owner/{discord}/payout': {
    tag: money, summary: 'Ghi nhận đã trả tiền cho chủ máy', auth: 'webSession',
    note: warn + 'Chỉ ghi sổ, server không chuyển khoản. `reason` nên là mã giao dịch ngân hàng. ' + retry, body: ref('ManualEntry'), ok: okReply,
    errors: { ...manualErrors, 404: 'Không có chủ máy này', 409: 'Vượt số còn nợ, hoặc trùng `request`' },
  },
  'GET /api/web/admin/finance/fees': {
    tag: money, summary: 'Phí nền tảng và lịch sử đổi', auth: 'webSession', query: { before },
    ok: obj({ platform: orNull('FeeRate'), items: list(ref('FeeChange')), next: nullable(int()) }), errors: cursorError,
  },
  'POST /api/web/admin/finance/fees/platform': {
    tag: money, summary: 'Đổi phí nền tảng', auth: 'webSession', note: '**Áp dụng ngay cho mọi phiên giữ máy từ lúc này.** Phiên đang chạy và đã chốt không đổi. Gửi lại cùng `request` không ghi thêm: khác tỷ lệ thì 409, chỉ khác lý do thì bỏ qua.',
    body: obj({
      request: str('Mã sinh một lần, 16 đến 80 ký tự A-Z a-z 0-9 -', { pattern: '^[A-Za-z0-9-]{16,80}$' }), percent: str('0 đến 100, tối đa 2 số lẻ, ví dụ "12.5"'), reason: str('3 đến 200 ký tự'),
    }),
    ok: okReply, errors: { 400: 'Mã yêu cầu, phần trăm hoặc lý do không hợp lệ', 409: 'Trùng `request` nhưng khác tỷ lệ', ...tooLarge },
  },

  // ---- Công cụ server ----
  'GET /api/web/admin/logs/server': {
    tag: tools, summary: '500 dòng log server gần nhất', auth: 'webSession', note: 'Chỉ từ lần khởi động gần nhất, mới nhất trước.',
    ok: obj({ entries: list(obj({ seq: int(), at_ms: int('Unix mili giây'), level: choice(['log', 'warn', 'error']), text: str() })) }),
  },
  'GET /api/web/admin/logs/devices': {
    tag: tools, summary: 'Thiết bị đã gửi log', auth: 'webSession',
    ok: list(obj({ source: choice(['agent', 'client']), device_id: str(), name: str(), lines: int(), last_seen: int('Unix giây'), online: bool('Luôn false với client') })),
  },
  'GET /api/web/admin/logs/devices/{source}/{id}': {
    tag: tools, summary: 'Log của một thiết bị', auth: 'webSession', path: { source: choice(['agent', 'client']), id: str('device_id') },
    query: { before, q: str('Chỉ dòng chứa chuỗi này, tối đa 200 ký tự') }, ok: page(obj({ id: int(), at: int('Unix giây'), line: str() })), errors: { 404: '`source` không tồn tại' },
  },
  'GET /api/web/admin/crashes': { tag: tools, summary: 'Các nhóm crash', auth: 'webSession', ok: list(ref('CrashGroup')) },
  'GET /api/web/admin/crashes/{id}': {
    tag: tools, summary: 'Các báo cáo cùng nhóm crash', auth: 'webSession', path: { id: int('Mã một báo cáo trong nhóm') }, query: { before },
    ok: obj({ source: choice(['agent', 'client']), title: str(), items: list(ref('CrashReport')), next: nullable(int()) }), errors: { 404: 'Không còn báo cáo này' },
  },
  'GET /api/web/admin/updates': { tag: tools, summary: 'Bản phát hành và trạng thái cập nhật', auth: 'webSession', ok: ref('UpdateStatus') },
  'PUT /api/web/admin/updates/{component}/policy': {
    tag: tools, summary: 'Đặt phiên bản tối thiểu', auth: 'webSession', note: policyNote + 'Chuỗi rỗng là tắt.',
    body: obj({ minimum: str('Dạng 1.2.3 hoặc rỗng') }), ok: okReply, errors: { 400: 'Phiên bản sai dạng, hoặc chưa có gói cài đáp ứng', ...tooLarge },
  },
  'POST /api/web/admin/updates/agents/{id}': {
    tag: tools, summary: 'Xếp lịch cập nhật một agent', auth: 'webSession', body: obj({ immediate: bool('true: cài ngay, **có thể ngắt phiên đang chơi**; false: chờ máy rảnh', { default: false }) }, ['immediate']), ok: okReply,
    errors: { 400: 'immediate không hợp lệ', 404: 'Không có máy này', 409: 'Đang cài, đã mới nhất, hoặc nguồn phát hành lỗi', ...tooLarge },
  },
};
