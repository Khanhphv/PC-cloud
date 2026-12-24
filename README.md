# PC Cloud

Nền tảng cho thuê máy tính chơi game từ xa. Chủ máy cài **PC Cloud Agent** lên PC Windows có GPU NVIDIA; người thuê dùng app **PC Cloud** để stream máy đó về.

| Project | Vai trò |
|---|---|
| `pc-server-nest/` | Server chính (NestJS): WebSocket agent, API client/admin, web `/app/`, pilot |
| `pc-server/` | Server Go cũ (đã thay bằng `pc-server-nest`), chứa cấu hình `headscale/` |
| `pc-agent/` | Agent trên máy host Windows: thu thập số liệu, tự cài/cấu hình Sunshine, tray cho chủ máy |
| `pc-client/` | App PC Cloud cho người thuê (Qt/C++, fork moonlight-qt) |
| `pc-simulator/` | Giả lập nhiều máy để test (không bắt buộc) |
| `terraform/` | Hạ tầng AWS Singapore (EC2) |

## Tải và cài đặt

Mọi bản phát hành nằm ở [GitHub Releases](https://github.com/Khanhphv/PC-cloud/releases). Bản chính thức có tag `pc-agent-vX.Y.Z` và `pc-client-vX.Y.Z`. Các bản `main-build-*` chỉ để thử nghiệm.

| Thành phần | Tải bản mới nhất | Dành cho |
|---|---|---|
| PC Cloud (app người thuê) | [`/download/client`](https://server.pc-gaming.cloud/download/client) | Máy của người thuê, Windows 10/11 x64 |
| PC Cloud Agent | [`/download/agent-setup`](https://server.pc-gaming.cloud/download/agent-setup) | PC Windows 10/11 x64 có GPU NVIDIA cho thuê |

Hai link trên luôn trỏ tới bản phát hành mới nhất, nên file này không ghi số phiên bản.

Các file chưa ký Authenticode. Windows SmartScreen có thể cảnh báo khi chạy: chọn **More info → Run anyway**.

### App PC Cloud (người thuê)

1. Tải `pc-client-windows-x64.msi` từ release `pc-client-v…`.
2. Chạy file `.msi` và làm theo trình cài đặt. Bản mới cài đè lên bản cũ, không cần gỡ trước.
3. Mở **PC Cloud** từ Start Menu, đăng nhập Discord rồi chọn máy để thuê.

Log khi cần gửi cho quản trị: `%TEMP%\PCCloud-*.log`.

### PC Cloud Agent (chủ máy)

Cần tài khoản Administrator trên máy và một tài khoản Discord. Không cần xin token hay chờ quản trị duyệt.

1. Vào [trang Chủ máy](https://server.pc-gaming.cloud/app/host), đăng nhập Discord, bấm **Tải bộ cài** (hoặc tải `PCCloudAgentSetup.cmd` từ release `pc-agent-v…`).
2. Nháy đúp `PCCloudAgentSetup.cmd`, bấm **Yes** ở hộp UAC.
3. Trình duyệt tự mở trang kích hoạt → **Authorize** trên Discord. PC hiện ngay trên trang Chủ máy: đặt tên, giá rồi bật **Mở cho thuê**.

Bộ cài tự tải agent và tray của đúng bản đó và kiểm SHA-256 trước khi cài. Sau đó nó:
- Cài agent vào `C:\Program Files\PC Cloud Agent\`.
- Tạo scheduled task `pc-agent` (quyền cao nhất) và `pc-cloud-tray` (quyền user), chạy khi đăng nhập Windows; `pc-agent` còn tự chạy lại trong khoảng 1 phút nếu bị crash.
- Khởi động ngay cả hai. Agent tự cài Sunshine bản vá pilot; icon PC Cloud hiện ở khay hệ thống.

Lỡ đóng trình duyệt: bấm icon PC Cloud ở khay → **Kích hoạt PC (đăng nhập Discord)**.

- **Nâng cấp hoặc cài lại:** tải `PCCloudAgentSetup.cmd` của bản mới và nháy đúp; máy đã kích hoạt thì không phải đăng nhập lại. Quản trị cũng cập nhật được agent và tray từ xa.
- **Chuyển máy cho tài khoản khác / ngừng cho thuê hẳn:** trên trang Chủ máy bấm **Gỡ máy**. PC về trạng thái chưa kích hoạt; đăng nhập Discord trên tray để gắn lại.
- **Đổi server:** tải `pc-agent-windows-x64.exe`, `pc-cloud-tray.exe`, `install-release.ps1` vào cùng thư mục, rồi trong PowerShell Admin chạy `powershell -ExecutionPolicy Bypass -File .\install-release.ps1 -Server wss://<server>/ws`.
- **Log:** `C:\Program Files\PC Cloud Agent\agent.log`.
- **Gỡ cài đặt:** Settings → Apps → **PC Cloud Agent** → Uninstall, rồi bấm **Gỡ máy** trên trang Chủ máy. Bộ gỡ dọn task, rule firewall và thư mục cài, và hỏi trước khi gỡ Sunshine, Tailscale. Đang có phiên thuê thì nó từ chối gỡ. PC tự rời mạng Tailscale của PC Cloud kể cả khi bạn giữ Tailscale. Muốn dùng Sunshine cho riêng mình thì gỡ rồi cài lại bản chính hãng: agent đã thay nó bằng bản chỉ nhận phiên thuê PC Cloud, kể cả khi trước đó bạn tự cài. Log: `%TEMP%\pc-cloud-uninstall.log`.
- **Agent bị tắt hoặc crash** thì Windows tự mở lại trong khoảng 1 phút. Muốn dừng hẳn: tắt (Disable) task `pc-agent` trong Task Scheduler, bấm End thôi thì một phút sau nó chạy lại.

## Dành cho người phát triển

- Phát hành bản mới: đẩy tag `pc-agent-vX.Y.Z` hoặc `pc-client-vX.Y.Z` lên `main`. Workflow [`pc-cloud-release.yml`](.github/workflows/pc-cloud-release.yml) sẽ build, ký descriptor Ed25519 rồi tạo GitHub Release. Workflow cần biến repo `PC_CLOUD_UPDATE_KEY`, `PC_CLOUD_SERVER_URL` và secret `PC_CLOUD_SIGNING_KEY` (environment `pc-cloud-release`). Số phiên bản phải tăng so với bản đang chạy thì cập nhật tự động mới nhận.
- Chạy server: xem [`pc-server-nest/README.md`](pc-server-nest/README.md). Cách phân phối cập nhật qua server: xem [`pc-server/README.md`](pc-server/README.md#phát-hành-và-cập-nhật-pc-cloud-windows-x64).
- Khi sửa code, làm theo [quy trình unit test](AGENTS.md) trước khi đánh dấu hoàn tất.
