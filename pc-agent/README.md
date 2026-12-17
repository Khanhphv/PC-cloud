# pc-agent

Agent chạy trên máy host (Windows + GPU NVIDIA). Agent tự kết nối ra server qua WebSocket và làm 2 việc:

1. **Thu thập số liệu:** phần cứng, CPU/RAM/GPU realtime, máy có người dùng không (`idle_sec`), kiểu NAT, speedtest.
2. **Quản lý Sunshine:** tự cài, tự cấu hình (UPnP, NVENC), giữ tài khoản quản trị, nhận lệnh ghép nối PIN Moonlight từ server. Khi server yêu cầu thì tự cài Tailscale.

## Cài lên PC Windows
1. Chép thư mục `dist/` sang PC.
2. Chuột phải `install-agent.bat` → **Run as administrator**.
   Agent được cài vào `C:\pc-agent`, tự chạy khi đăng nhập Windows với quyền cao nhất. Log ghi ở `C:\pc-agent\agent.log`.

Chạy tay để test:
```
pc-agent.exe -server ws://<dia-chi-server>/ws -token <AGENT_TOKEN>
pc-agent.exe -once | Out-Host   # in toàn bộ số liệu + trạng thái Sunshine rồi thoát, không cài hay sửa gì
```
`pc-agent.exe` bản Windows build dạng GUI (`-H windowsgui`) để chạy nền qua Task Scheduler không bật cửa sổ console. Chạy tay từ cmd/PowerShell thì agent tự gắn vào console của terminal, nhưng terminal không đợi agent chạy xong — thêm `| Out-Host` (PowerShell) hoặc `| more` (cmd) để terminal chờ và output không lẫn với dấu nhắc lệnh. Log đầy đủ luôn nằm trong `agent.log`.

## Tray (icon khay hệ thống)
`pc-cloud-tray.exe` (`cmd/pc-cloud-tray`, Go/Win32 thuần, không CGO) chạy quyền user thường trong phiên desktop, chỉ đọc `pilot-status\state.json` do agent ghi (định dạng ở `internal/traystate`). Thoát tray không ảnh hưởng agent.

| | |
|---|---|
| Icon | Màn hình + chấm màu: xanh lá **Sẵn sàng**, xanh dương **Đang kiểm tra**, vàng **Cần xử lý**, đỏ **Mất kết nối** (hoặc agent không ghi file quá 45 giây) |
| Thông báo | Khi trạng thái đổi (bỏ qua "Đang kiểm tra"; lần đầu mở chỉ báo nếu đang lỗi) |
| Click trái | Cửa sổ **Chi tiết**: từng mục kiểm tra (server, Sunshine, Windows Firewall, Tailscale, phần mềm bảo mật) kèm bước xử lý; tự cập nhật khi đang mở |
| Menu chuột phải | Xem chi tiết, Đăng nhập Discord (pilot), Mở quản lý PC (pilot), Sao chép chẩn đoán, Mở thư mục agent, Thoát tray |
| Sao chép chẩn đoán | Trạng thái + 40 dòng cuối `agent.log`; bỏ dòng có mật khẩu/token/auth key, che chuỗi hex dài và phần `#`/`?` của URL; không chứa link đăng nhập |

Agent ghi `state.json` ngay khi khởi động, mỗi khi trạng thái đổi và ít nhất 10 giây/lần, kể cả khi không ở chế độ pilot (khi đó không có link đăng nhập/quản lý).

**Nâng cấp từ tray cũ (`pilot-tray.ps1`):** agent tự cập nhật chỉ thay `pc-agent.exe`, không thay tray. Tray PowerShell cũ vẫn đọc được `state.json` mới, nhưng muốn có tray mới thì chạy lại `install-release.ps1` (hoặc `install-agent.bat`).

## Flag
| Flag | Mặc định | |
|---|---|---|
| `-server` | `wss://server.pc-cloud.vsharp.net:8443/ws` | URL WebSocket của server (`wss://` nếu server đứng sau TLS/reverse proxy) |
| `-token` | | Token agent |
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

## Lưu ý
- Cần quyền Administrator để cài và cấu hình. Không có quyền thì trạng thái báo `need_admin`.
- Phải chạy trong phiên đăng nhập của user (Task Scheduler như file .bat), không chạy dạng Windows Service, vì service không đọc được `idle_sec`.
- Trên Mac agent chỉ thu thập số liệu, phần Sunshine báo `unsupported`.

## Build
```bash
./build.sh     # dùng Go nếu có, không có thì build bằng Docker → ra dist/
```

`internal/proto` là định dạng message dùng chung với `pc-server` và `pc-simulator`. Sửa ở đây thì phải chép sang 2 project kia.
