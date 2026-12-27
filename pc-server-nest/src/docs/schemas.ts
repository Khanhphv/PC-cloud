import { any, bool, int, list, nullable, num, obj, choice, ref, Schema, str } from './spec';

const ms = (what: string) => int(what + ' (Unix mili giây, 0 là chưa có)');
const sec = (what: string) => int(what + ' (Unix giây)');
const sec0 = (what: string) => int(what + ' (giây)');
const vnd = (what: string) => int(what + ' (đồng)');
const flag = (what: string) => int(what, { enum: [0, 1] });

const phase = choice(['', 'arming', 'armed', 'committing', 'running', 'cleanup', 'dirty'], 'Giai đoạn giữ máy; rỗng là không giữ');
const rentalStatus = choice(['held', 'settled', 'released'], 'held: đang giữ tiền; settled: đã trừ; released: trả lại hết');

const host: Record<string, Schema> = {
  agent_id: str(), hostname: str(), address: str('Địa chỉ Moonlight nối tới'), connect_mode: str('public, tailscale, none hoặc rỗng'),
  port: int('Cổng gốc của Sunshine'), uuid: str('UUID Sunshine, rỗng khi chưa có health'), online: bool(),
  ready: bool('Đủ điều kiện để Moonlight kết nối ngay'),
};

// Schema dùng lại ở nhiều route. test/docs.test.ts so với response thật.
export const schemas: Record<string, Schema> = {
  JsonError: {
    type: 'object', description: 'Lỗi dạng JSON: của Nest {statusCode, message, error?} hoặc {error, minimum?}',
    properties: { statusCode: int(), message: str(), error: str(), minimum: str('Phiên bản tối thiểu, chỉ có khi phải cập nhật') },
  },
  UpgradeRequired: obj({ error: choice(['client_update_required']), minimum: str('Phiên bản app tối thiểu') }),
  Host: obj(host),
  HeadscaleKey: obj({ login_server: str(), auth_key: str('Khóa dùng một lần, hết hạn sau 5 phút') }),
  Wallet: obj({ balance: vnd('Số dư'), held: vnd('Đang giữ cho phiên chưa chốt'), available: vnd('Dùng được') }),
  Crash: obj({
    version: str('Tối đa 32 ký tự'), title: str('Nơi crash, dùng để gom nhóm; tối đa 200 ký tự'), detail: str('Tối đa 16384 ký tự'), at: sec('Lúc crash'),
  }),
  Release: obj({
    version: str('Rỗng khi chưa có bản nào'), url: str(), sha256: str(), signature: str('Chữ ký Ed25519'),
    minimum: str('Phiên bản tối thiểu bắt buộc; rỗng là không bắt buộc'), catalog_error: bool('Chỉ có khi nguồn phát hành lỗi'),
  }, ['catalog_error']),
  UpdateHost: obj({
    id: str(), hostname: str(), version: str(), can_update: bool('Agent tự cập nhật được'), online: bool(),
    target: str('Phiên bản đang xếp lịch'), status: str('queued, waiting, installing, installed, failed, cancelled hoặc rỗng'), detail: str(),
  }),

  // ---- Phiên thuê của app ----
  Receipt: obj({
    agent: str(), status: rentalStatus, price: vnd('Giá mỗi giờ'), minutes: int('Số phút đã đặt'), hold: vnd('Tiền giữ'), charged: vnd('Đã trừ'),
    refunded: vnd('Đã hoàn'), used_minutes: int(), started_at: ms('Hình đầu'), ended_at: ms('Kết thúc'),
    end_reason: str('cancel, end, stop, revoke, expired, lost, refused hoặc rỗng'), holding: bool('Khách đang chọn Giữ máy'), until: ms('Hạn ngắt'),
  }),
  Offer: obj({
    agent: str(), minutes: int('Số phút lượt thử còn lại, 0 là không có'), name: str(), price: vnd('Giá mỗi giờ'), gpu: str(), ram_mb: int(),
    connect_mode: str('public hoặc tailscale'), rtt_ms: nullable(int('RTT từ host tới server')), mode: choice(['trial', 'rent', 'none'], 'Khách làm được gì với PC này: dùng lượt thử, thuê trả tiền, hoặc không được'),
    reason: choice(['', 'own_pc', 'cleanup_limit', 'trial_waiting', 'trial_used', 'no_trial'], 'Vì sao không được, rỗng khi mode khác none'),
    paid: bool('Thuê trả tiền được; chỉ có khi bật thanh toán'),
    packages: list(obj({ minutes: int(), hold: vnd('Tiền giữ trước') }), 'Gói thời lượng, rỗng khi paid là false; chỉ có khi bật thanh toán. Bấm thuê được hay không xem mode'),
  }, ['paid', 'packages']),
  PilotSession: obj({
    status: choice(['empty', 'available', 'arming', 'pending', 'committing', 'active', 'expired', 'cleanup'],
      'empty: không có lượt nào; arming: chờ host cài hạn; pending: chờ hình đầu; active: đang chơi; cleanup: chờ dọn máy'),
    now: int('Giờ server (Unix mili giây), để app tính đúng thời gian còn lại'),
    agent: str(), name: str('Tên PC'), minutes: int(), attempt: str('Mã lần kết nối, 32 ký tự hex; rỗng khi chưa giữ máy'), deadline: ms('Hạn ngắt'),
    rental: ref('Receipt'), host: ref('Host'), offers: list(ref('Offer')),
    trial: choice(['closed', 'available', 'reserved', 'cleanup', 'used'], 'Lượt thử tự động'), wallet: ref('Wallet'),
    refresh: obj({
      active: sec0('Danh sách PC khi đang dùng app'), background: sec0('Danh sách PC khi app ở sau cửa sổ khác'), topup_fast: sec0('Số dư lúc mới chờ tiền về'),
      topup_fast_for: sec0('Hỏi nhanh trong bao lâu'), topup_slow: sec0('Số dư sau khoảng đó'),
    }), terms_version: str('Phiên bản điều khoản đang áp dụng, để app biết khi nào phải tải lại'),
    other_device: bool('true khi thiết bị khác của cùng tài khoản đang giữ phiên: phải `takeover` trước khi làm gì khác'),
  }, ['other_device', 'agent', 'name', 'minutes', 'attempt', 'deadline', 'rental', 'host', 'offers', 'trial', 'wallet', 'refresh', 'terms_version']),

  // ---- PC và phiên trên web ----
  Pc: obj({
    agent: str(), name: str(), hostname: str(), owner: str('Discord ID chủ máy, rỗng khi chưa kích hoạt'), cpu: str(), gpu: str(), ram_mb: int(),
    price: vnd('Giá mỗi giờ'), minutes: int('Thời lượng lượt thử'), enabled: bool('Đang mở cho thuê'), agent_version: str(), sunshine_version: str(),
    connect_mode: str(), last_seen: sec('Lần cuối thấy agent'),
    lease: { oneOf: [obj({ attempt: str(), phase, until: ms('Hạn') }), { type: 'null' }] },
    online: bool(), ready: bool(), desktop: bool('Sunshine có mục Desktop'), pilot_lease_gate: bool('Sunshine bản vá tự kiểm tra hạn'),
    auto_clean: bool('Chủ máy cho tự dọn sau phiên'), can_clean: bool('Agent hỗ trợ tự dọn'), clean_error: str('Phần tự dọn còn sót mà chủ máy chưa kiểm tra, tiếng Việt; rỗng là không có'), clean_attempt: str('Lần kết nối để lại phần còn sót đó'),
    state: choice(['offline', 'renting', 'needs_action', 'closed', 'ready']), status: str('Trạng thái bằng tiếng Việt'), advice: str('Việc cần làm, tiếng Việt'),
    advice_code: choice(['', 'link_account', 'clean_desktop', 'auto_cleaning', 'clean_incomplete', 'install_patched_sunshine', 'agent_offline', 'host_refused', 'other_tailnet', 'check_firewall', 'check_sunshine', 'in_use'], 'Mã của advice để dịch'),
  }),
  Grant: obj({
    discord_id: str(), agent: str(), minutes: int(), name: str('Tên PC'), attempt: nullable(str()), deadline: ms('Hạn ngắt'), wait_until: ms('Hạn chờ hình'), phase,
  }),
  FreeSession: obj({ attempt: str(), name: str('Tên PC'), minutes: int(), wait_until: ms('Hạn chờ hình'), deadline: ms('Hạn ngắt'), phase }),
  Session: obj({
    attempt: str(), agent: str(), name: str('Tên PC'), discord_id: str(), minutes: int(), wait_until: ms('Hạn chờ hình'), deadline: ms('Hạn ngắt'), phase,
    until_ms: ms('Hạn của lease'), reserved_at: ms('Lúc giữ máy'), frame_at: ms('Hình đầu'),
    ended_by: choice(['', 'cancel', 'end', 'stop', 'revoke', 'expired', 'lost', 'refused'], 'Sự kiện làm phiên dừng'),
  }),
  Metric: obj({
    time: str('Giờ theo TZ_OFFSET, dạng YYYY-MM-DD HH:MM:SS'), cpu_pct: num(), ram_pct: num(), gpu_util: num(), gpu_temp: num(), vram_used_mb: num(),
    enc_sessions: int('Số phiên mã hóa của GPU'), idle_sec: int('-1 là không đo được'), net_rx_kbps: num(), net_tx_kbps: num(),
    rtt_avg_ms: num('RTT tới server; -1 là không đo được'), rtt_max_ms: num(), jitter_ms: num(), ping_loss_pct: num(),
  }),
  NetworkTest: obj({
    time: str('Giờ theo TZ_OFFSET'), trigger: str('startup, schedule hoặc server'), public_ip: str(), isp: str(), nat_mapping: str(), port_preserved: flag('Router giữ nguyên cổng'),
    down_mbps: num(), up_mbps: num(), ping_ms: num(), jitter_ms: num(), stun_error: str(), speedtest_error: str(),
  }),
  AttemptEvent: obj({
    source: choice(['server', 'host', 'client', 'owner', 'admin']), kind: str('reserve, pair, frame, resume, end, settle...'), detail: str(), at_ms: ms('Lúc xảy ra'),
    agent: str(), attempt: str(),
  }, ['agent', 'attempt']),

  // ---- Tiền ----
  RenterEntry: obj({
    id: int(), kind: choice(['topup', 'refund', 'adjust']), amount: vnd('Dương là cộng'), at: ms('Lúc ghi'), reason: str(), bank: str(), reference: str('Mã giao dịch ngân hàng'),
    name: str('Tên PC, khi bút toán thuộc một phiên'),
  }),
  RenterRental: obj({
    id: int(), attempt: str(), name: str('Tên PC'), status: rentalStatus, price: vnd('Giá mỗi giờ'), minutes: int(), hold: vnd('Tiền giữ'), used_minutes: int(),
    charged: vnd('Đã trừ'), refunded: vnd('Đã hoàn'), created_ms: ms('Lúc giữ máy'), started_ms: ms('Hình đầu'), ended_ms: ms('Kết thúc'), end_reason: str(),
  }),
  OwnerEntry: obj({
    id: int(), kind: choice(['earning', 'refund', 'adjust', 'payout']), amount: vnd('Âm là trừ'), at: ms('Lúc ghi'), reason: str(), agent: str(), name: str('Tên PC'),
    used_minutes: int(), charged: vnd('Khách trả'), fee: vnd('Phí nền tảng'),
  }),
  LedgerEntry: obj({ id: int(), kind: str('topup, charge, refund, adjust, earning hoặc payout'), amount: vnd('Âm là trừ'), ref: str(), created_by: str(), note: str(), created_ms: ms('Lúc ghi') }),
  BankTransaction: obj({
    id: int(), account: str(), reference: str(), amount: vnd('Số tiền'), content: str('Nội dung chuyển khoản'), bank: str(), paid_at: str('Giờ Việt Nam như SePay gửi'),
    status: choice(['credited', 'unmatched', 'review', 'ignored'], 'unmatched: không thấy mã nạp; review: không chắc nên chưa cộng (nghi trùng, thiếu mã tham chiếu, hoặc nội dung có mã của nhiều người)'), reason: str(), discord: str('Người được cộng, rỗng khi chưa có'),
    handled_by: str(), handled_ms: ms('Lúc quản trị xử lý'), created_ms: ms('Lúc nhận'),
  }),
  AdminRental: obj({
    id: int(), attempt: str(), agent: str(), renter: str('Discord ID'), owner: str('Discord ID'), name: str('Tên PC'), price: vnd('Giá mỗi giờ'),
    fee_bps: int('Phí nền tảng, phần vạn'), fee_id: nullable(int('Dòng fee_rates đã chụp')), minutes: int(), hold: vnd('Tiền giữ'), created_ms: ms('Lúc giữ máy'), until_ms: ms('Hạn'),
    started_ms: ms('Hình đầu'), confirmed: flag('Host đã nhận hạn ngắt'), ended_ms: ms('Kết thúc'), end_reason: str(), alive_ms: ms('Nhịp cuối của app'),
    resumed_ms: ms('Lần cuối kết nối lại'), used_until: ms('Lần cuối có bằng chứng đang chơi'), holding: flag('Đang Giữ máy'), enc_base: int('Số phiên mã hóa trước khi thuê'),
    status: rentalStatus, used_minutes: int(), charged: vnd('Đã trừ'), fee: vnd('Phí nền tảng'), earning: vnd('Phần chủ máy'), refunded: vnd('Đã hoàn'),
    owner_refunded: vnd('Phần hoàn chủ máy chịu'), flagged: flag('Cần quản trị xem'), settled_ms: ms('Lúc chốt'),
  }),
  FeeRate: obj({ id: int(), bps: int('Phần vạn: 100 là 1%'), since: ms('Áp dụng từ'), by: str(), note: str() }),
  FeeChange: obj({ id: int(), kind: choice(['platform']), bps: int('Phần vạn'), created_by: str(), note: str(), created_ms: ms('Lúc đổi') }),
  ManualEntry: obj({
    request: str('Mã sinh một lần cho mỗi lần thao tác, 16 đến 80 ký tự A-Z a-z 0-9 -. Gửi lại cùng mã không ghi thêm', { pattern: '^[A-Za-z0-9-]{16,80}$' }),
    amount: vnd('Số nguyên khác 0, tối đa 100.000.000; chỉ `adjust` nhận số âm'), reason: str('3 đến 200 ký tự', { minLength: 3, maxLength: 200 }),
  }),

  // ---- Công cụ server ----
  Agent: obj({
    agent_id: str(), hostname: str(), version: str(), cpu: str(), ram_mb: int(), gpu: str(), gpu_vendor: str(), encoder: str(), remote_addr: str(),
    last_network: str('Tóm tắt lần test mạng gần nhất'), host_stage: str('ready, not_installed, need_admin, error, unsupported, disabled hoặc rỗng'), connect_mode: str(), connect_addr: str(),
    first_seen: str('Giờ UTC, YYYY-MM-DD HH:MM:SS'), last_seen: str('Giờ UTC, YYYY-MM-DD HH:MM:SS'), online: bool(),
  }),
  CrashGroup: obj({
    id: int('Báo cáo mới nhất của nhóm'), source: choice(['agent', 'client']), title: str(), reports: int(), devices: int(), versions: list(str()), first_at: sec('Lần đầu'), last_at: sec('Lần cuối'),
  }),
  CrashReport: obj({ id: int(), device_id: str(), name: str(), version: str(), at: sec('Lúc crash'), detail: str() }),
  Connect: obj({
    mode: str('public, tailscale, none hoặc rỗng'), address: str(), lan_addresses: { oneOf: [list(str()), { type: 'null' }] }, tailscale_ip: str(), stage: str(), error: str(),
    sunshine: any('Trạng thái Sunshine agent gửi lên (host.status)'), firewall: any('Trạng thái Windows Firewall agent gửi lên'), checked_at: str('Giờ UTC'), detail: any(), hint: str('Hướng dẫn cho người dùng'),
  }),
  PairInput: obj({ pin: str('4 chữ số hiện trên Moonlight', { pattern: '^[0-9]{4}$' }), name: str('Tối đa 255 byte') }, ['name']),
  Download: obj({
    url: str('Link /download/* đang trỏ tới; rỗng là chưa tải được'), version: str(), tag: str('Tag GitHub; rỗng khi lấy từ RELEASE_CATALOG'),
    from: choice(['github', 'file', '']),
  }),
  UpdateStatus: obj({
    client: ref('Release'), agent: ref('Release'), hosts: list(ref('UpdateHost')),
    apps: obj({
      items: list(obj({
        id: str(), name: str('Tên máy'), last_seen: sec('Lần mở app gần nhất'),
        version: nullable(str('null: chưa mở lại app từ khi server ghi phiên bản; rỗng: app không gửi')),
      })),
      more: bool('Còn máy cũ hơn không trả về'),
    }),
    source: obj({
      repo: str('Rỗng khi không đọc GitHub'), checked_at: ms('Lần cuối đọc được GitHub Releases'), error: str('Lỗi của lần đọc gần nhất'),
      skipped: list(str('Tag bị bỏ qua, kèm lý do')), downloads: obj({ client: ref('Download'), agent: ref('Download') }),
    }),
  }),
};
