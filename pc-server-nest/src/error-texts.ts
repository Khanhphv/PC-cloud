// Bản dịch lỗi mà người thuê và chủ máy gặp trên web. Mỗi dòng: [vi, en, zh]; test/error-lang.test.ts
// kiểm đủ ba bản và khớp tham số. Lỗi không có mã thì luôn trả nguyên văn.
type Phrase = readonly [vi: string, en: string, zh: string];

export const errorTexts = {
  unavailable: ['Server đang bận, thử lại sau.', 'The server is busy. Please try again later.', '服务器繁忙，请稍后重试。'],
  too_many_requests: ['Thử lại sau 1 phút', 'Please try again in a minute', '请 1 分钟后重试'],
  login_required: ['Cần đăng nhập', 'Please sign in', '请先登录'],
  password_change_required: ['Cần đổi mật khẩu trước khi tiếp tục', 'Change your password to continue', '请先修改密码再继续'],
  role_required: ['Tài khoản không có quyền làm việc này', 'Your account is not allowed to do this', '你的账号无权执行此操作'],

  discord_unavailable: ['Discord đang bận, thử lại sau.', 'Discord is busy. Please try again later.', 'Discord 繁忙，请稍后重试。'],
  discord_required: ['Cần đăng nhập Discord', 'You need to sign in with Discord', '需要使用 Discord 登录'],
  owner_revoked: [
    'Tài khoản đã bị thu hồi quyền chủ máy.', 'This account is no longer allowed to rent out PCs.', '此账号的机主权限已被撤销。',
  ],
  pc_limit: [
    'Mỗi tài khoản liên kết tối đa {max} PC. Gỡ PC không dùng trên web hoặc liên hệ quản trị.',
    'Each account can link up to {max} PCs. Remove a PC you no longer use on the website, or contact an admin.',
    '每个账号最多可关联 {max} 台主机。请在网页上移除不再使用的主机，或联系管理员。',
  ],
  pc_not_linkable: [
    'PC chưa kết nối hoặc đã thuộc tài khoản khác.', 'This PC is not connected yet or already belongs to another account.', '该主机尚未连接，或已属于其他账号。',
  ],
  not_invited: ['Tài khoản chưa được mời', 'This account has not been invited yet', '此账号尚未获得邀请'],

  pc_unavailable: ['PC này không còn trong tài khoản của bạn', 'This PC is no longer in your account', '该主机已不在你的账号中'],
  attempt_unavailable: [
    'PC này không còn chờ xác nhận sạch', 'This PC is no longer waiting for cleanup', '该主机已无需确认清理',
  ],
  pc_in_use: ['PC đang có người thuê', 'This PC is being rented right now', '该主机正在被租用'],
  pc_has_session: [
    'PC đang có phiên thuê hoặc chờ xác nhận sạch', 'This PC has an active session or is waiting for cleanup', '该主机有正在进行的会话或等待确认清理',
  ],
  pc_settings_invalid: ['Tên, giá hoặc thời lượng không hợp lệ', 'The name, price or trial length is not valid', '名称、价格或时长无效'],
  pc_offline: ['PC đang offline', 'This PC is offline', '该主机处于离线状态'],
  command_failed: ['Không gửi được lệnh', 'Could not send the command', '命令发送失败'],

  // Lỗi khi giữ máy trong app: app hiện nguyên câu theo X-PC-Lang nó gửi (pc-client/app/backend/pilotapi.cpp).
  minutes_invalid: ['Thời lượng này không còn. Hãy chọn lại.', 'This duration is no longer offered. Please choose again.', '该时长已不可选，请重新选择。'],
  balance_low: [
    'Ví không đủ tiền cho thời lượng này. Nạp thêm hoặc chọn ngắn hơn.',
    'Your wallet does not have enough for this duration. Top up or choose a shorter one.', '钱包余额不足以支付该时长，请充值或选择更短的时长。',
  ],
  price_changed: [
    'Giá của máy vừa đổi. Hãy xem lại giá rồi chọn lại.', 'The price of this PC just changed. Check it and choose again.', '该主机的价格刚刚变更，请确认价格后重新选择。',
  ],
  paid_unavailable: [
    'Máy này hiện không thuê trả tiền được. Hãy chọn máy khác.', 'This PC cannot be rented right now. Please choose another one.', '该主机目前无法付费租用，请选择其他主机。',
  ],
  session_active: ['Bạn đang có một phiên khác.', 'You already have another session.', '你已有另一个会话。'],
  trial_left: [
    'Bạn còn lượt miễn phí ở máy này, hãy dùng lượt đó trước.', 'You still have a free trial on this PC. Use it first.', '你在该主机上还有免费试用，请先使用。',
  ],
  cleanup_limit: [
    'Bạn vừa giữ 2 máy mà chưa chơi. Hãy đợi chủ máy dọn xong rồi thuê máy khác.',
    'You reserved 2 PCs without playing. Wait until their owners finish cleaning up, then rent another one.',
    '你刚预留了 2 台主机但未使用，请等待机主清理完成后再租用其他主机。',
  ],
  trial_waiting: [
    'Lượt miễn phí tạm chưa dùng được, sẽ mở lại sau.', 'Your free trial is on hold for now and will be available again later.', '免费试用暂时不可用，稍后会恢复。',
  ],
  pc_closed: ['Chủ máy vừa tắt cho thuê. Hãy chọn máy khác.', 'The owner just closed this PC for renting. Please choose another one.', '机主刚刚关闭了出租，请选择其他主机。'],
  pc_cleaning: ['Máy đang chờ dọn sau phiên trước. Hãy chọn máy khác.', 'This PC is waiting for cleanup after the last session. Please choose another one.', '该主机正在等待上次会话后的清理，请选择其他主机。'],
  other_pc_reserved: ['Bạn đang giữ một máy khác.', 'You are already holding another PC.', '你正在占用另一台主机。'],
  pc_not_ready: ['Máy vừa mất kết nối. Hãy chọn máy khác hoặc thử lại sau vài phút.', 'This PC just went offline. Choose another one or try again in a few minutes.', '该主机刚刚断开连接，请选择其他主机或几分钟后重试。'],
  pc_taken: ['Máy vừa có người khác giữ. Hãy chọn máy khác.', 'Someone else just took this PC. Please choose another one.', '该主机刚被其他人占用，请选择其他主机。'],
  pc_owner_active: [
    'Chủ máy đang dùng PC này. Hãy chọn máy khác hoặc thử lại sau vài phút.', 'The owner is using this PC. Choose another one or try again in a few minutes.', '机主正在使用该主机，请选择其他主机或几分钟后重试。',
  ],
  session_elsewhere: ['Phiên đang ở thiết bị khác.', 'The session is on another device.', '会话正在其他设备上进行。'],
  session_other_account: ['Phiên này của tài khoản khác.', 'This session belongs to another account.', '该会话属于其他账号。'],

  payments_paused: ['Đang tạm ngừng nạp tiền', 'Top-ups are paused for now', '充值功能暂停使用'],
  topup_invalid: ['Số tiền nạp không hợp lệ', 'The top-up amount is not valid', '充值金额无效'],
  qr_failed: [
    'Chưa tạo được mã QR. Bạn vẫn chuyển khoản được bằng số tài khoản và mã nạp.',
    'Could not create the QR code. You can still transfer using the account number and transfer note.',
    '二维码生成失败，你仍可使用账号和转账附言进行转账。',
  ],

  login_wrong: ['Sai tên đăng nhập hoặc mật khẩu', 'Wrong username or password', '用户名或密码错误'],
  login_locked: ['Sai quá nhiều lần, thử lại sau 15 phút', 'Too many wrong attempts. Try again in 15 minutes', '错误次数过多，请 15 分钟后重试'],
  password_length: ['Mật khẩu mới cần {min}–256 ký tự', 'The new password must be {min}–256 characters', '新密码需为 {min}–256 个字符'],
  password_same: ['Mật khẩu mới phải khác mật khẩu cũ', 'The new password must be different from the old one', '新密码不能与旧密码相同'],
  password_wrong: ['Mật khẩu hiện tại không đúng', 'The current password is not correct', '当前密码不正确'],

  web_login_limited: [
    'Đăng nhập quá nhiều lần. Đợi 1 phút rồi thử lại.', 'Too many sign-in attempts. Wait a minute and try again.', '登录次数过多，请等待 1 分钟后重试。',
  ],
  web_login_cancelled: [
    'Đăng nhập đã hủy. Bạn có thể thử lại từ tray.', 'Sign-in was canceled. You can try again from the system tray.', '登录已取消，你可以从系统托盘重试。',
  ],
  web_login_expired: [
    'Lượt đăng nhập đã hết hạn. Mở lại trang đăng nhập rồi thử lại.', 'This sign-in has expired. Open the sign-in page and try again.', '本次登录已过期，请重新打开登录页面再试。',
  ],
  web_login_failed: [
    'Không đăng nhập được bằng Discord. Thử lại sau.', 'Could not sign in with Discord. Please try again.', '无法使用 Discord 登录，请重试。',
  ],
  web_login_off: ['Chưa bật đăng nhập Discord', 'Discord sign-in is not available', 'Discord 登录暂不可用'],
  activation_invalid: [
    'Link kích hoạt không hợp lệ. Mở lại từ biểu tượng PC Cloud ở khay hệ thống.',
    'This activation link is not valid. Open it again from the PC Cloud icon in the system tray.',
    '激活链接无效，请从系统托盘中的 PC Cloud 图标重新打开。',
  ],

  release_missing: [
    'Chưa có bản phát hành, thử lại sau ít phút.', 'No release is available yet. Try again in a few minutes.', '暂无可用版本，请几分钟后重试。',
  ],
  file_missing: ['Không có file này.', 'This file does not exist.', '文件不存在。'],
} satisfies Record<string, Phrase>;

export type ErrorCode = keyof typeof errorTexts;
