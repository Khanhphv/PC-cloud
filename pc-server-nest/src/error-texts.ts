// Bản dịch lỗi mà người thuê và chủ máy gặp trên web. Mỗi dòng: [vi, en, zh]; test/error-lang.test.ts
// kiểm đủ ba bản và khớp tham số. Lỗi không có mã thì luôn trả nguyên văn.
type Phrase = readonly [vi: string, en: string, zh: string];

export const errorTexts = {
  unavailable: ['Server đang bận, thử lại sau.', 'The server is busy. Please try again later.', '服务器繁忙，请稍后重试。'],
  too_many_requests: ['Thử lại sau 1 phút', 'Please try again in a minute', '请 1 分钟后重试'],
  login_required: ['Cần đăng nhập', 'Please sign in', '请先登录'],
  password_change_required: ['Cần đổi mật khẩu trước khi tiếp tục', 'Change your password to continue', '请先修改密码再继续'],
  role_required: ['Tài khoản không có quyền làm việc này', 'Your account is not allowed to do this', '你的账号无权执行此操作'],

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
