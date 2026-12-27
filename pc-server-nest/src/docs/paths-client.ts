import { bool, empty, int, list, nullable, obj, choice, ref, Reply, Routes, Schema, str } from './spec';

const devices = 'App: thiết bị và máy';
const renting = 'App: thuê máy';
const version: Record<string, Schema> = { 'X-PC-Cloud-Version': str('Phiên bản app, dạng 1.2.3. Thiếu thì bị coi là bản cũ khi server có đặt phiên bản tối thiểu') };
const upgrade: Record<number, Reply> = { 426: { description: 'App cũ hơn phiên bản tối thiểu', type: 'application/json', schema: ref('UpgradeRequired') } };
const uuid4 = (what: string) => str(what, { format: 'uuid' });
const pin = str('4 chữ số hiện trên Moonlight', { pattern: '^[0-9]{4}$' });
const crashErrors = { 400: 'Báo cáo sai dạng', 413: 'Quá 64 KiB', 429: 'Quá 30 báo cáo mỗi phút từ một IP' };

const notRenter = 'Tài khoản web không có vai trò người thuê, hoặc cần HTTPS';

const sessionQuery = {
  agent: str('Mã agent của PC'), attempt: str('Mã lần kết nối đang giữ'),
};
const sessionErrors = {
  400: 'Số phút không hợp lệ', 402: 'Ví không đủ tiền', 403: 'Không có lượt ở PC này, phiên của tài khoản khác, hoặc cần HTTPS', 404: 'Thao tác không tồn tại',
  409: 'PC bận, offline, đóng cho thuê, đổi giá, chờ dọn, hoặc mã lần kết nối đã cũ', 410: 'Phiên hoặc hạn chờ đã hết', 503: 'Host hoặc cơ sở dữ liệu không sẵn sàng',
};

// /api/v1/*: app PC Cloud, pc-agent và webhook SePay.
export const clientPaths: Routes = {
  // ---- Thiết bị và máy (src/hosts) ----
  'POST /api/v1/clients/enroll': {
    tag: devices, summary: 'Đăng ký thiết bị', auth: 'clientToken', failure: 'json',
    headers: { 'X-PC-Cloud-Version': str('Phiên bản app, lưu lại cho trang quản trị. Thiếu hoặc sai dạng vẫn đăng ký được') },
    note: 'App tự sinh token 32 byte và gửi trong header Authorization; server chỉ lưu bản băm. Gọi lại với cùng mã và token là an toàn, tên đăng ký lần đầu giữ nguyên. Tối đa 30 lần mỗi phút từ một IP.',
    body: obj({ client_id: uuid4('UUID v4 của thiết bị, chữ thường'), name: str('Tên máy, tối đa 255 byte') }, ['name']),
    replies: { 204: empty() },
    errors: { 400: 'Mã, tên hoặc token sai dạng', 401: null, 403: 'Cần HTTPS, hoặc mã đã thuộc token khác hay bị thu hồi', 429: 'Thử lại sau 60 giây', 503: 'Lỗi cơ sở dữ liệu' },
  },
  'GET /api/v1/hosts': {
    tag: devices, summary: 'Các host thiết bị này được dùng', auth: 'clientToken', failure: 'json', headers: version, ok: list(ref('Host')), replies: upgrade,
  },
  'GET /api/v1/hosts/resolve': {
    tag: devices, summary: 'Tìm host theo địa chỉ IP', auth: 'clientToken', failure: 'json', headers: version,
    query: { ip: str('IPv4 hoặc IPv6', { required: true }), port: int('Cổng Sunshine, 1 đến 65535') },
    ok: list(ref('Host')), replies: upgrade, errors: { 400: 'IP hoặc cổng không hợp lệ' },
  },
  'GET /api/v1/hosts/events': {
    tag: devices, summary: 'Theo dõi danh sách host (SSE)', auth: 'clientToken', failure: 'json', headers: version,
    note: 'Mỗi 3 giây gửi `data:` với JSON giống `GET /api/v1/hosts` khi có thay đổi, không đổi thì gửi `: heartbeat`. Kết nối không tự đóng nên *Execute* ở đây sẽ chờ mãi; dùng `curl -N`.',
    replies: { 200: { description: 'Luồng sự kiện', type: 'text/event-stream', schema: str() }, ...upgrade },
  },
  'POST /api/v1/hosts/{id}/pair': {
    tag: devices, summary: 'Nhập PIN Moonlight vào Sunshine', auth: 'clientToken', failure: 'json', headers: version,
    note: 'uuid, port và address phải khớp trạng thái hiện tại của host, để PIN không gửi nhầm máy. Gửi lại cùng attempt_id là an toàn. PC pilot đã có chủ phải dùng `POST /api/v1/pilot/pair`. ' +
      'Lỗi ở bước ghép nối trả chữ `relay incomplete`, lỗi quyền và phiên bản trả JSON.',
    body: obj({ pin, uuid: str('UUID Sunshine'), port: int(), address: str(), attempt_id: uuid4('UUID v4, mã lần ghép nối'), name: str('Tên hiện trong Sunshine') }, ['name']),
    replies: { 202: empty('Lần ghép nối này đang chạy'), 204: empty('Đã ghép nối'), ...upgrade },
    errors: {
      400: 'Dữ liệu sai dạng', 403: 'Không có quyền với host, hoặc cần HTTPS', 409: 'Trạng thái host đã đổi, hoặc host đang ghép nối với máy khác',
      429: 'Quá 5 lần mỗi phút', 502: 'Sunshine từ chối PIN, hoặc mất liên lạc với agent', 503: 'Agent offline hoặc đang cập nhật', 504: 'Agent không phản hồi trong 20 giây',
    },
  },
  'POST /api/v1/hosts/{id}/headscale-key': {
    tag: devices, summary: 'Xin khóa vào mạng Tailscale', auth: 'clientToken', failure: 'json', headers: version, ok: ref('HeadscaleKey'), replies: upgrade,
    errors: { 403: 'Không có quyền với host, hoặc cần HTTPS', 409: 'Host không dùng Tailscale', 502: 'Headscale lỗi', 503: 'Server chưa cấu hình Headscale' },
  },
  'POST /api/v1/attempts/{attempt}/result': {
    tag: devices, summary: 'Báo kết quả ghép nối của Moonlight', auth: 'clientToken', failure: 'json',
    path: { attempt: uuid4('attempt_id đã gửi lúc ghép nối') }, body: obj({ result: choice(['paired', 'failed']) }),
    replies: { 204: empty() }, errors: { 400: 'Kết quả không hợp lệ', 404: 'Không có lần ghép nối này, hoặc đã ghi kết quả khác' },
  },
  'POST /api/v1/clients/logs': {
    tag: devices, summary: 'Gửi log của app', auth: 'clientToken', failure: 'json', headers: version,
    body: obj({ lines: list(str(), 'Tối đa 500 dòng; mỗi dòng cắt ở 4096 byte') }), replies: { 204: empty(), ...upgrade },
    errors: { 400: 'Sai dạng hoặc quá 64 KiB', 413: 'Quá 500 dòng' },
  },
  'POST /api/v1/clients/crashes': {
    tag: devices, summary: 'Gửi báo cáo crash của app', auth: 'clientToken', note: 'Cố ý không kiểm phiên bản tối thiểu. Gửi lại cùng báo cáo không tạo thêm dòng.',
    body: ref('Crash'), replies: { 200: empty() }, errors: crashErrors,
  },

  // ---- Agent ----
  'POST /api/v1/agents/enroll': {
    tag: 'Agent', summary: 'Xin hoặc gia hạn token của agent', auth: 'none',
    note: '`pending` tới khi chủ máy đăng nhập Discord trên tray, rồi `active` kèm token 24 giờ. Tối đa 300 lần mỗi phút từ một IP.',
    body: obj({
      agent_id: str('1 đến 128 ký tự A-Z a-z 0-9 . _ -', { pattern: '^[A-Za-z0-9._-]{1,128}$' }), install: str('Khóa cài đặt của máy, 64 ký tự hex'), claim: str('sha256 của claim trên tray, 64 ký tự hex'),
    }),
    ok: {
      oneOf: [
        obj({ status: choice(['active']), token: str('64 ký tự hex'), expires: int('Hết hạn (Unix giây)') }),
        obj({ status: choice(['pending']), login_result: str('Kết quả đăng nhập gần nhất trên tray'), login_updated: int('Unix giây') }),
      ],
    },
    errors: { 400: 'Thiếu dữ liệu hoặc agent_id sai dạng', 403: 'Khóa cài đặt hoặc claim sai dạng, không khớp, đã thuộc PC khác, hoặc cần HTTPS', 429: 'Thử lại sau 60 giây' },
  },
  'POST /api/v1/agents/crashes': {
    tag: 'Agent', summary: 'Gửi báo cáo crash của agent', auth: 'agentToken',
    body: { allOf: [ref('Crash'), obj({ agent_id: str('Phải đúng agent của token') })] }, replies: { 200: empty() }, errors: crashErrors,
  },

  // ---- Thuê máy (src/pilot) ----
  'GET /api/v1/pilot/discord': {
    tag: renting, summary: 'Cấu hình đăng nhập Discord của app', auth: 'none', ok: obj({ client_id: str(), redirect_uri: str() }),
    errors: { 403: 'Cần HTTPS', 503: 'Server chưa cấu hình Discord' },
  },
  'POST /api/v1/pilot/discord': {
    tag: renting, summary: 'Đổi mã Discord lấy token đăng nhập', auth: 'none', note: 'Token nhớ 30 ngày, tự gia hạn khi còn dùng. Tối đa 60 lần mỗi phút từ một IP.',
    body: obj({ code: str('Mã OAuth của Discord'), verifier: str('PKCE code_verifier') }), ok: obj({ token: str('64 ký tự hex') }),
    errors: { 400: 'Dữ liệu sai dạng', 401: 'Discord từ chối mã', 403: 'Tài khoản chưa được mời, hoặc cần HTTPS', 429: 'Thử lại sau 60 giây', 503: 'Server chưa cấu hình Discord' },
  },
  'POST /api/v1/pilot/logout': {
    tag: renting, summary: 'Đăng xuất app', auth: 'renterToken', note: 'Token không còn hợp lệ vẫn trả 200.', replies: { 200: empty() }, errors: { 401: null },
  },
  'GET /api/v1/pilot/session': {
    tag: renting, summary: 'Trạng thái phiên hiện tại', auth: 'renterToken',
    note: 'Với phiên trả tiền, gửi `attempt` mà không có `catalog` là hỏi đúng phiên đó, kể cả khi đã xong (có `rental` làm biên nhận). Các trường hợp khác trả phiên đang chạy trước, rồi tới lượt chưa dùng. ' +
      'Không có lượt nào thì trả `empty` nếu có `catalog=1`, không thì 403.',
    query: { ...sessionQuery, catalog: choice(['1'], 'Kèm danh sách PC, lượt thử, số dư ví, chu kỳ làm mới và phiên bản điều khoản') }, ok: ref('PilotSession'),
    errors: { 403: 'Không có lượt nào, hoặc cần HTTPS', 409: 'Đang giữ một PC khác với `agent`' },
  },
  'POST /api/v1/pilot/session/alive': {
    tag: renting, summary: 'Nhịp 30 giây khi thuê trả tiền', auth: 'renterToken',
    query: { attempt: str('Mã lần kết nối', { required: true }), state: { ...choice(['streaming', 'holding'], 'streaming: đang chơi; holding: Giữ máy'), required: true } },
    ok: obj({ status: choice(['active']), deadline: int('Hạn ngắt (Unix mili giây)') }),
    errors: { 400: 'state không hợp lệ', 409: 'Mã lần kết nối đã cũ, hoặc thiết bị khác đang giữ phiên', 410: 'Phiên đã dừng, thôi gửi' },
  },
  'POST /api/v1/pilot/session/{action}': {
    tag: renting, summary: 'Giữ máy, báo hình đầu, kết nối lại, chuyển thiết bị, hủy hoặc kết thúc', auth: 'renterToken',
    note: '`reserve` cần `agent`; thêm `minutes` và `price` là thuê trả tiền và **giữ tiền trong ví**. Các thao tác khác cần `attempt`. Lỗi có mã thì trả mã ở header `X-PC-Error`; gửi `X-PC-Lang` thì câu lỗi theo ngôn ngữ đó. `cancel` chỉ dùng được trước khi có hình. ' +
      '`frame` bắt đầu tính giờ; `end` chốt tiền theo số phút đã dùng (ít nhất 1 phút) và trả phần còn lại. ' +
      'Mỗi phiên chỉ một thiết bị giữ: thiết bị khác của cùng tài khoản bị 409 `session on another device` cho tới khi gọi `takeover`.',
    path: { action: choice(['reserve', 'cancel', 'frame', 'resume', 'takeover', 'end']) },
    query: { ...sessionQuery, minutes: int('Số phút thuê trả tiền: 30 đến 480, bội của 30'), price: int('Giá mỗi giờ app đang hiện; khác giá hiện tại thì 409') },
    ok: ref('PilotSession'), errors: sessionErrors,
  },
  'GET /api/v1/pilot/wallet': { tag: renting, summary: 'Số dư ví', auth: 'renterToken', ok: ref('Wallet'), errors: { 404: 'Server tắt thanh toán' } },
  'POST /api/v1/pilot/pair': {
    tag: renting, summary: 'Ghép nối Moonlight cho phiên đang giữ', auth: 'renterToken',
    body: obj({ pin, attempt: str('Mã lần kết nối của phiên'), attempt_id: uuid4('UUID v4, mã lần ghép nối') }), replies: { 200: empty('Đã ghép nối') },
    errors: { 400: 'PIN hoặc mã sai dạng', 401: 'Token sai dạng', 403: 'Token hết hạn, phiên chưa sẵn sàng để ghép nối, thiết bị khác đang giữ phiên, hoặc cần HTTPS', 409: 'Host offline', 502: 'Sunshine từ chối PIN, hoặc mất liên lạc với agent', 503: 'Agent không sẵn sàng', 504: 'Agent không phản hồi' },
  },
  'POST /api/v1/pilot/hosts/{id}/headscale-key': {
    tag: renting, summary: 'Xin khóa Tailscale cho phiên đang giữ', auth: 'renterToken', headers: version, query: { attempt: str('Mã lần kết nối', { required: true }) },
    ok: ref('HeadscaleKey'), replies: upgrade,
    errors: { 401: 'Token sai dạng', 403: 'Token hết hạn, phiên này không giữ PC đó, thiết bị khác đang giữ phiên, hoặc cần HTTPS', 409: 'Host không dùng Tailscale', 502: 'Headscale lỗi', 503: 'Server chưa cấu hình Headscale' },
  },

  // ---- Nạp tiền (src/billing) ----
  'GET /api/v1/payments/topup': {
    tag: 'Nạp tiền', summary: 'Thông tin chuyển khoản nạp ví', auth: ['webSession', 'renterToken'], note: 'Có header Authorization thì dùng token app, không thì dùng phiên web của người thuê.',
    ok: obj({ bank: str(), account: str('Số tài khoản'), account_name: str(), code: str('Mã nạp cố định, ghi trong nội dung chuyển khoản'), min: int(), max: int(), suggested: list(int(), 'Các mức gợi ý') }),
    errors: { 403: notRenter, 404: 'Server tắt thanh toán' },
  },
  'GET /api/v1/payments/topup/qr': {
    tag: 'Nạp tiền', summary: 'Ảnh QR chuyển khoản', auth: ['webSession', 'renterToken'], query: { amount: int('Số tiền, 10.000 đến 20.000.000 đồng', { required: true }) },
    replies: { 200: { description: 'Ảnh PNG', type: 'image/png', schema: str() } },
    errors: { 400: 'Số tiền không hợp lệ', 403: notRenter, 404: 'Server tắt thanh toán', 429: 'Quá 30 lần mỗi phút', 502: 'Dịch vụ tạo QR lỗi' },
  },
  'POST /api/v1/payments/sepay': {
    tag: 'Nạp tiền', summary: 'Webhook biến động số dư của SePay', auth: 'sepaySignature',
    note: 'SePay gọi, không dành cho người dùng. Tiền ra hoặc tài khoản khác được bỏ qua nhưng vẫn trả thành công. Không gọi thử được từ đây vì chữ ký tính trên đúng từng byte của body.',
    headers: { 'X-SePay-Timestamp': str('Unix giây', { required: true }) },
    body: obj({
      id: int('Mã giao dịch của SePay'), gateway: str('Tên ngân hàng'), transactionDate: str('Giờ Việt Nam, YYYY-MM-DD HH:MM:SS'), accountNumber: str(),
      code: nullable(str('Mã thanh toán SePay nhận ra')), content: str(), transferType: choice(['in', 'out']), transferAmount: int('Đồng'), referenceCode: str(),
    }, ['gateway', 'code', 'content', 'referenceCode']),
    ok: obj({ success: bool() }), errors: { 400: 'Dữ liệu sai dạng', 404: 'Server tắt thanh toán' },
  },
};
