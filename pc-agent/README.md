# pc-agent

Agent chạy trên máy host (Windows + GPU NVIDIA). Agent tự kết nối ra server qua WebSocket và làm 2 việc:

1. **Thu thập số liệu:** phần cứng, CPU/RAM/GPU realtime, máy có người dùng không (`idle_sec`), kiểu NAT, speedtest.
2. **Quản lý Sunshine:** tự cài, tự cấu hình (UPnP, NVENC), giữ tài khoản quản trị, nhận lệnh ghép nối PIN Moonlight từ server. Khi server yêu cầu thì tự cài Tailscale.

## Cài lên PC Windows
Chủ máy dùng `PCCloudAgentSetup.cmd` của release (README gốc § Tải và cài đặt). Bộ cài gọi `scripts/install-release.ps1`: cài vào `C:\Program Files\PC Cloud Agent`, tạo `pilot-private` (chỉ admin đọc: khóa cài đặt + token) và `pilot-status` (tray đọc), tạo task `pc-agent` + `pc-cloud-tray`. Log ở `agent.log` trong thư mục cài.

**Kích hoạt (không còn token dùng chung, 2026-12-18):** agent gọi `POST /api/v1/agents/enroll` bằng khóa cài đặt. PC chưa có chủ thì tray hiện "Chưa kích hoạt" và tự mở `/pilot/connect` để chủ máy đăng nhập Discord; khi đã có chủ, server cấp token 24h, agent lưu ở `pilot-private/agent-token` và tự gia hạn (`enroll.go`). Server trả 401 (máy bị gỡ) thì agent quay về chờ kích hoạt.

Chạy tay để test:
```
pc-agent.exe -server ws://127.0.0.1:8081/ws   # ws:// chỉ cho server local; server thật luôn wss://
pc-agent.exe -once | Out-Host   # in toàn bộ số liệu + trạng thái Sunshine rồi thoát, không cài hay sửa gì
```
Máy đã cài agent thì chạy `Disable-ScheduledTask pc-agent` rồi `Stop-ScheduledTask pc-agent` (PowerShell Admin) trước, xong việc thì `Enable-ScheduledTask pc-agent`. Chỉ dừng mà không tắt thì trong vòng 1 phút task mở lại agent, hai agent cùng định danh sẽ đá nhau khỏi server.

`pc-agent.exe` bản Windows build dạng GUI (`-H windowsgui`) để chạy nền qua Task Scheduler không bật cửa sổ console. Chạy tay từ cmd/PowerShell thì agent tự gắn vào console của terminal, nhưng terminal không đợi agent chạy xong — thêm `| Out-Host` (PowerShell) hoặc `| more` (cmd) để terminal chờ và output không lẫn với dấu nhắc lệnh. Log đầy đủ luôn nằm trong `agent.log`.

## Tray (icon khay hệ thống)
`pc-cloud-tray.exe` (`cmd/pc-cloud-tray`, Go/Win32 thuần, không CGO) chạy quyền user thường trong phiên desktop, chỉ đọc `pilot-status\state.json` do agent ghi (định dạng ở `internal/traystate`). Thoát tray không ảnh hưởng agent.

| | |
|---|---|
| Icon | Màn hình + chấm màu: xanh lá **Sẵn sàng**, xanh dương **Đang thuê**, vàng **Chờ dọn**, đỏ **Cần xử lý**, vòng xám rỗng **Đang kiểm tra**, xám đặc **Offline** (hoặc agent không ghi file quá 45 giây) |
| Thông báo | Khi trạng thái đổi (bỏ qua "Đang kiểm tra"; lần đầu mở chỉ báo nếu đang lỗi) |
| Click trái | Cửa sổ **Chi tiết**: từng mục kiểm tra (server, Sunshine, Windows Firewall, Tailscale, phần mềm bảo mật) kèm bước xử lý; tự cập nhật khi đang mở |
| Menu chuột phải | Xem chi tiết, Kích hoạt PC / Đăng nhập Discord, Mở quản lý PC, Sao chép chẩn đoán, Mở thư mục agent, Thoát tray |
| Sao chép chẩn đoán | Trạng thái + 40 dòng cuối `agent.log`; bỏ dòng có mật khẩu/token/auth key, che chuỗi hex dài và phần `#`/`?` của URL; không chứa link đăng nhập |

Agent ghi `state.json` ngay khi khởi động, mỗi khi trạng thái đổi và ít nhất 10 giây/lần, kể cả khi không ở chế độ pilot (khi đó không có link đăng nhập/quản lý).

**Tray tự cập nhật cùng agent (từ v0.5.0):** bản release nhúng `pc-cloud-tray.exe` vào `pc-agent.exe` (build tag `embedtray`, chữ ký gói agent phủ cả tray); agent mới khởi động thấy tray đã cài khác bản nhúng thì dừng tray, thay file, chạy lại (`traysync.go`). Máy đang chạy agent ≤ v0.4.0 vẫn cần chạy lại bộ cài một lần.

**Nâng cấp từ tray cũ (`pilot-tray.ps1`):** chạy lại bộ cài. Tray PowerShell cũ vẫn đọc được `state.json` mới, nhưng muốn có tray mới thì chạy lại bộ cài.

## Flag
| Flag | Mặc định | |
|---|---|---|
| `-server` | `wss://server.pc-gaming.cloud/ws` | URL WebSocket của server (`wss://` nếu server đứng sau TLS/reverse proxy) |
| `-sunshine` | `auto` | `auto` = tự cài + cấu hình, `check` = chỉ báo cáo, `off` = tắt |
| `-sunshine-msi` | Sunshine **bản vá pilot** ghim ở Release của repo này (xem `sunshine/README.md`) | URL file MSI Sunshine (cũng dùng để tự nâng cấp khi Sunshine cũ hơn `2026.1202.204451` hoặc chưa có cổng kiểm hạn pilot) |
| `-sunshine-sha256` | SHA đã ghim (khi dùng URL mặc định) | Kiểm tra SHA256 của file MSI |
| `-tailscale-msi` | bản ghim `v1.106.3` trên `pkgs.tailscale.com` | URL file MSI Tailscale |
| `-tailscale-sha256` | SHA đã ghim (khi dùng URL mặc định) | Kiểm tra SHA256 của file MSI Tailscale |
| `-host-interval` | `5m` | Chu kỳ kiểm tra lại Sunshine |
| `-metrics-interval` | `15s` | Chu kỳ gửi chỉ số |
| `-nettest-interval` | `2h` | Chu kỳ test mạng |
| `-speedtest` | `true` | `false` để không chạy speedtest |

Để cài Sunshine offline, đặt `Sunshine-pc-cloud-pilot-Windows-AMD64.msi` cạnh `pc-agent.exe` (`go run . -download-sunshine <dir>` tải và kiểm sẵn). Khi dùng URL mặc định, agent ưu tiên file này và xác minh SHA-256 trước khi cài. Nếu thiếu file, agent tải từ URL đã ghim. Nếu file sai SHA-256, agent báo lỗi.

## Agent làm gì với Sunshine
| Bước | Chi tiết |
|---|---|
| Kiểm tra | `C:\Program Files\Sunshine\sunshine.exe` và service Sunshine |
| Cài | Tải MSI bản vá pilot → `msiexec /quiet /norestart` (log ở `sunshine-install.log`). PC đã liên kết chủ máy pilot mà Sunshine đang chạy không có `PcCloudLeaseGate` (bản chính hãng) thì cài đè, 1 lần/giờ, tối đa 3 lần |
| Tài khoản | Tạo user `pcagent` với mật khẩu ngẫu nhiên (`sunshine --creds`), lưu mã hóa DPAPI trong `sunshine_creds.dat`. Không gửi lên server |
| Cấu hình | `upnp = enabled`. Chỉ đặt khi chưa có: `encoder = nvenc`, `origin_web_ui_allowed = pc`, `sunshine_name = <hostname>`. Bản gốc sao lưu ở `sunshine.conf.pcagent.bak` |
| Firewall | Tạo 2 rule Allow inbound (group `pc-agent`) cho `sunshine.exe`: TCP 47984,47989,48010 + UDP 47998-48000,48002,48010 (tính theo `port` trong `sunshine.conf`). Không mở 47990 (web UI). Rule Block đang chặn `sunshine.exe` bị **tắt** (không xóa). Mode `check`/không có quyền admin thì chỉ báo cáo |
| Theo dõi | Cứ 5 phút kiểm tra lại, tự bật service nếu bị tắt |

## Agent tự dọn desktop sau phiên thuê
Lúc giữ máy, agent ghi lại file, tiến trình và mục tự khởi động đang có vào `pilot-private\clean-baseline.json`. Hết phiên, server gửi `pilot.clean`; agent đóng ứng dụng, đăng xuất launcher và trình duyệt, xóa file mới rồi báo kết quả. Dọn lỗi thì chủ máy xác nhận tay trên web như trước. Mã ở `internal/cleanup` và `pilot_clean.go`; launcher, trình duyệt được dọn khai ở `internal/cleanup/targets.go`. Phạm vi và giới hạn: `docs/design-decisions.md`.

## Lưu ý
- Cần quyền Administrator để cài và cấu hình. Không có quyền thì trạng thái báo `need_admin`.
- Phải chạy trong phiên đăng nhập của user (Task Scheduler như file .bat), không chạy dạng Windows Service, vì service không đọc được `idle_sec`.
- Trên Mac agent chỉ thu thập số liệu, phần Sunshine báo `unsupported`.

## Build
```bash
./build.sh     # dùng Go nếu có, không có thì build bằng Docker → ra dist/
```

`internal/proto` là định dạng message dùng chung với `pc-server` và `pc-simulator`. Sửa ở đây thì phải chép sang 2 project kia.
