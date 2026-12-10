# pc-agent

Agent chạy trên máy host (Windows + GPU NVIDIA). Agent tự kết nối ra server qua WebSocket và làm 2 việc:

1. **Thu thập số liệu:** phần cứng, CPU/RAM/GPU realtime, máy có người dùng không (`idle_sec`), kiểu NAT, speedtest.
2. **Quản lý Sunshine:** tự cài, tự cấu hình (UPnP, NVENC), giữ tài khoản quản trị, nhận lệnh ghép nối PIN Moonlight từ server. Khi server yêu cầu thì tự cài Tailscale.

## Cài lên PC Windows
1. Chép thư mục `dist/` sang PC.
2. Sửa 2 dòng trong `install-agent.bat`:
   ```bat
   set SERVER=ws://<dia-chi-server>/ws
   set TOKEN=<AGENT_TOKEN trong .env của pc-server>
   ```
3. Chuột phải `install-agent.bat` → **Run as administrator**.
   Agent được cài vào `C:\pc-agent`, tự chạy khi đăng nhập Windows với quyền cao nhất. Log ghi ở `C:\pc-agent\agent.log`.

Chạy tay để test:
```
pc-agent.exe -server ws://<dia-chi-server>/ws -token <AGENT_TOKEN>
pc-agent.exe -once        # in toàn bộ số liệu + trạng thái Sunshine rồi thoát, không cài hay sửa gì
```

## Flag
| Flag | Mặc định | |
|---|---|---|
| `-server` | `ws://127.0.0.1:8080/ws` | URL WebSocket của server (`wss://` nếu server đứng sau TLS/reverse proxy) |
| `-token` | | Token agent |
| `-sunshine` | `auto` | `auto` = tự cài + cấu hình, `check` = chỉ báo cáo, `off` = tắt |
| `-sunshine-msi` | bản ghim `v2026.1210.14002` trên GitHub | URL file MSI Sunshine (cũng dùng để tự nâng cấp khi Sunshine đang có cũ hơn `2026.1202.204451`) |
| `-sunshine-sha256` | SHA đã ghim (khi dùng URL mặc định) | Kiểm tra SHA256 của file MSI |
| `-tailscale-msi` | bản ghim `v1.106.3` trên `pkgs.tailscale.com` | URL file MSI Tailscale |
| `-tailscale-sha256` | SHA đã ghim (khi dùng URL mặc định) | Kiểm tra SHA256 của file MSI Tailscale |
| `-host-interval` | `5m` | Chu kỳ kiểm tra lại Sunshine |
| `-metrics-interval` | `15s` | Chu kỳ gửi chỉ số |
| `-nettest-interval` | `2h` | Chu kỳ test mạng |
| `-speedtest` | `true` | `false` để không chạy speedtest |

Để cài Sunshine offline, đặt `Sunshine-Windows-AMD64-installer.msi` cạnh `pc-agent.exe`. Khi dùng URL mặc định, agent ưu tiên file này và xác minh SHA-256 trước khi cài. Nếu thiếu file, agent tải từ URL đã ghim. Nếu file sai SHA-256, agent báo lỗi.

## Agent làm gì với Sunshine
| Bước | Chi tiết |
|---|---|
| Kiểm tra | `C:\Program Files\Sunshine\sunshine.exe` và service Sunshine |
| Cài | Tải MSI → `msiexec /quiet /norestart` (log ở `sunshine-install.log`) |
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
