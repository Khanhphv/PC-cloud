import { policyNote } from './paths-admin';
import { any, bool, empty, int, list, nullable, num, obj, choice, ref, Routes, str } from './spec';

const script = 'Script: vận hành';
const open = 'Công khai';
const missing = { 404: 'Không có host này' };
const offline = { 404: 'Agent không online', 502: 'Không gửi được lệnh' };
const legacy = 'Cho client thử nghiệm cũ. Mặc định tắt (404), bật bằng `PC_CLOUD_LEGACY_PUBLIC=1`.';
const version = { 'X-PC-Cloud-Version': str('Phiên bản app') };
const legacyErrors = { 404: 'Route đang tắt, hoặc host không có', 426: 'App cũ hơn phiên bản tối thiểu' };
const pairReply = any('Kết quả agent trả về');
const pairErrors = { 400: 'PIN hoặc tên không hợp lệ', 403: 'PC thuộc pilot, hoặc cần HTTPS', 404: 'Agent không online', 502: 'Sunshine từ chối PIN, hoặc mất liên lạc với agent', 503: 'Agent không sẵn sàng', 504: 'Agent không phản hồi' };

// Route cho script/CLI (API_TOKEN) và route công khai.
export const operationsPaths: Routes = {
  'GET /api/agents': { tag: script, summary: 'Mọi agent', auth: 'apiToken', failure: 'json', ok: list(ref('Agent')) },
  'GET /api/agents/{id}': {
    tag: script, summary: 'Cấu hình phần cứng của agent', auth: 'apiToken', failure: 'json', note: 'Nguyên văn message `hello` gần nhất của agent (`Hello` trong `proto.go`).', ok: nullable(any()), errors: missing,
  },
  'GET /api/agents/{id}/metrics': {
    tag: script, summary: 'Số liệu CPU, GPU, mạng', auth: 'apiToken', failure: 'json', query: { hours: int('Số giờ gần nhất, mặc định 24') }, ok: list(ref('Metric')),
  },
  'GET /api/agents/{id}/network': {
    tag: script, summary: 'Các lần test mạng', auth: 'apiToken', failure: 'json', query: { limit: int('Số dòng, mặc định 50') }, ok: list(ref('NetworkTest')),
  },
  'GET /api/agents/{id}/connect': { tag: script, summary: 'Đường kết nối Moonlight tới host', auth: 'apiToken', failure: 'json', ok: ref('Connect'), errors: missing },
  'POST /api/agents/{id}/network-test': { tag: script, summary: 'Yêu cầu test mạng ngay', auth: 'apiToken', failure: 'json', note: 'Speedtest chiếm đường truyền của host.', ok: obj({ status: str() }), errors: offline },
  'POST /api/agents/{id}/refresh': {
    tag: script, summary: 'Kiểm tra và cấu hình lại Sunshine', auth: 'apiToken', failure: 'json', note: 'Có thể khởi động lại Sunshine và ngắt người đang chơi.', ok: obj({ status: str() }), errors: offline,
  },
  'POST /api/agents/{id}/pair': { tag: script, summary: 'Nhập PIN Moonlight', auth: 'apiToken', failure: 'json', body: ref('PairInput'), ok: pairReply, errors: pairErrors },
  'GET /api/report/idle-by-hour': {
    tag: script, summary: 'Tỷ lệ máy rảnh theo giờ trong ngày', auth: 'apiToken', failure: 'json',
    query: { agent: str('Chỉ một agent'), idle_min: int('Số phút không thao tác thì coi là rảnh, mặc định 5'), days: int('Số ngày gần nhất, mặc định 14') },
    ok: list(obj({ agent_id: str(), hour: int('0 đến 23, theo TZ_OFFSET'), idle_pct: num(), avg_cpu: nullable(num()), avg_gpu: nullable(num()), avg_up_mbps_used: nullable(num()), samples: int() })),
  },
  'GET /api/report/network': {
    tag: script, summary: 'Chất lượng mạng theo IP công khai', auth: 'apiToken', failure: 'json',
    ok: list(obj({
      public_ip: str(), isp: str(), machines: int(), nat_types: str('Các kiểu NAT, cách nhau bằng dấu phẩy'), avg_down: nullable(num()), min_up: nullable(num()), avg_up: nullable(num()),
      avg_ping: nullable(num()), tests: int(),
    })),
  },
  'GET /api/admin/agents/updates': { tag: script, summary: 'Trạng thái cập nhật các agent', auth: 'apiToken', failure: 'json', ok: list(ref('UpdateHost')) },
  'POST /api/admin/agents/{id}/update': {
    tag: script, summary: 'Xếp lịch cập nhật một agent', auth: 'apiToken', failure: 'json', body: obj({ immediate: bool('true: cài ngay, **có thể ngắt phiên đang chơi**; false: chờ máy rảnh', { default: false }) }, ['immediate']),
    replies: { 202: empty('Đã xếp lịch') }, errors: { 400: 'Dữ liệu sai dạng', 404: 'Không có agent này', 409: 'Đang cài, đã mới nhất, hoặc nguồn phát hành lỗi' },
  },
  'PUT /api/admin/updates/{component}/policy': {
    tag: script, summary: 'Đặt phiên bản tối thiểu', auth: 'apiToken', failure: 'json', note: policyNote + 'Thiếu hoặc rỗng là tắt.',
    body: obj({ minimum: str('Dạng 1.2.3 hoặc rỗng') }, ['minimum']), replies: { 204: empty() }, errors: { 400: 'Phiên bản sai, hoặc chưa có gói cài đáp ứng' },
  },

  'GET /healthz': {
    tag: open, summary: 'Server còn khỏe không', auth: 'none',
    replies: {
      200: { description: '`ok`', type: 'text/plain', schema: str() }, 503: { description: '`database`: không ghi được; `disk`: ổ đĩa còn dưới 500 MB', type: 'text/plain', schema: choice(['database', 'disk']) },
    },
  },
  'GET /api/public/terms': {
    tag: open, summary: 'Điều khoản sử dụng', auth: 'none',
    query: { lang: choice(['vi', 'en', 'zh'], 'Bỏ trống là tiếng Việt') },
    ok: obj({ lang: choice(['vi', 'en', 'zh'], 'Là `vi` khi bản dịch thiếu hoặc khác phiên bản với bản gốc'), version: str(), effective: str('YYYY-MM-DD'), url: str(), markdown: str() }), errors: { 503: 'Bản build thiếu điều khoản' },
  },
  'GET /api/public/updates/{component}': { tag: open, summary: 'Bản phát hành mới nhất', auth: 'none', failure: 'json', ok: ref('Release'), errors: { 404: '`component` không tồn tại' } },
  'GET /api/public/hosts': {
    tag: open, summary: 'Host đang online (cũ)', auth: 'none', failure: 'json', note: legacy, headers: version, ok: list(obj({ agent_id: str(), hostname: str(), online: bool() })), errors: legacyErrors,
  },
  'GET /api/public/hosts/{id}/connect': {
    tag: open, summary: 'Đường kết nối tới host (cũ)', auth: 'none', failure: 'json', note: legacy, headers: version, ok: obj({ mode: str(), address: str(), port: int() }),
    errors: { ...legacyErrors, 503: 'Agent đang cập nhật hoặc quá cũ' },
  },
  'POST /api/public/hosts/{id}/pair': {
    tag: open, summary: 'Nhập PIN Moonlight (cũ)', auth: 'none', failure: 'json', note: legacy, headers: version, body: ref('PairInput'), ok: pairReply,
    errors: { ...pairErrors, ...legacyErrors, 403: 'PC thuộc pilot', 404: 'Route đang tắt, hoặc agent không online' },
  },
};
