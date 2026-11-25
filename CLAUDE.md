# CLAUDE.md — PC Cloud

Nền tảng cho thuê máy tính chơi game từ xa ("tiệm net online"). Giai đoạn hiện tại: **máy tính cá nhân Windows + GPU NVIDIA làm host**. Mục tiêu sau này là mở rộng ra tiệm net.

Trả lời và viết comment bằng **tiếng Việt**, giữ nguyên thuật ngữ kỹ thuật tiếng Anh.

## Memory bank (bắt buộc)

Thư mục `memory-bank/` lưu trạng thái làm việc mà `CLAUDE.md` không theo kịp (vì phần này ổn định, ít đổi):

| File | Nội dung |
|---|---|
| `memory-bank/activeContext.md` | Đang làm gì ngay bây giờ, vừa làm gì, bước tiếp theo |
| `memory-bank/progress.md` | Trạng thái từng phần của lộ trình, vấn đề đang theo dõi |
| `memory-bank/decisions-log.md` | Nhật ký quyết định/thay đổi theo thời gian, mới nhất lên đầu |

**Quy tắc:**
1. **Đầu phiên làm việc:** đọc cả 3 file trong `memory-bank/` trước khi bắt đầu, để biết trọng tâm hiện tại và tránh làm lại việc đã quyết.
2. **Sau khi có thay đổi đáng kể** (xong một phần việc, đổi trọng tâm, phát hiện/sửa một điểm trong danh sách "chưa kiểm chứng", chốt một quyết định mới): cập nhật `activeContext.md` và/hoặc `progress.md` ngay, không để cuối phiên mới làm. Quyết định đáng ghi nhớ thì thêm một dòng vào `decisions-log.md` (ngày + nội dung ngắn).
3. Quyết định **thiết kế dài hạn** (giữ nguyên trừ khi được yêu cầu đổi) thì viết vào `CLAUDE.md` § Quyết định thiết kế, không chỉ để trong memory bank.

## Cấu trúc

3 Go module độc lập, không có module dùng chung:

```
pc-cloud/
├── pc-server/     Server điều phối: WebSocket cho agent, SQLite, API JSON. Chạy bằng Docker + ngrok
├── pc-agent/      Agent trên máy host: thu thập số liệu + tự cài/cấu hình Sunshine (+ Tailscale)
└── pc-simulator/  Giả lập nhiều máy gửi số liệu để test báo cáo (không bắt buộc)
```

**`internal/proto/proto.go` được chép giống hệt nhau ở cả 3 project.** Sửa định dạng message thì phải sửa cả 3 bản, rồi `go vet ./...` ở từng project.

## Kiến trúc

```
[pc-agent trên PC Windows] --WebSocket (agent tự kết nối RA)--> [pc-server] <-- API JSON (curl / UI sau này)
        │                                                         │
        └─ quản lý Sunshine (localhost:47990)                     └─ SQLite (./data/pcdata.db)

[Moonlight của khách] ===stream trực tiếp (UPnP/IP public hoặc Tailscale)===> [Sunshine trên PC]
```

- **Server chỉ điều phối, không nằm trên đường đi của stream.**
- Agent luôn tự kết nối ra ngoài (NAT-friendly), server không gọi ngược vào agent.
- Message: `proto.Envelope{type, agent_id, ts, data}` từ agent lên; `proto.Command{type, data}` từ server xuống.

| Agent → Server | Khi nào |
|---|---|
| `hello` | Mỗi lần kết nối: phần cứng, GPU, màn hình |
| `metrics` | 15s một lần: CPU/RAM/GPU, `idle_sec`, mạng, RTT tới server |
| `network` | Khởi động, 2h một lần, hoặc khi server yêu cầu: STUN (kiểu NAT), speedtest |
| `host.status` | 5 phút một lần, hoặc khi có lệnh: trạng thái Sunshine/Tailscale |
| `sunshine.pair.result` | Trả kết quả lệnh pair |

| Server → Agent | |
|---|---|
| `network.test` | Test mạng ngay |
| `host.refresh` | Kiểm tra/cài/cấu hình lại Sunshine ngay |
| `sunshine.pair` | `{req_id, pin, name}`: nhập PIN Moonlight |
| `tailscale.setup` | `{auth_key, login_server}`: cài và join Tailscale |

## Quyết định thiết kế (giữ nguyên trừ khi được yêu cầu đổi)

- **Stream dùng Sunshine + Moonlight**, không dùng Parsec, vì Parsec khó tự động hóa cho mục đích thương mại.
- **Moonlight/Sunshine không tự xuyên NAT.** Thứ tự ưu tiên: UPnP/IP public → Tailscale (tự cài khi server có `-ts-authkey`).
- **Mật khẩu quản trị Sunshine không bao giờ rời khỏi máy host.** Agent tạo user `pcagent` với mật khẩu ngẫu nhiên, lưu mã hóa DPAPI (`sunshine_creds.dat`). Server chỉ gửi lệnh mức cao (pair PIN), agent tự gọi API nội bộ.
- **Sửa `sunshine.conf` tối thiểu:** chỉ `upnp = enabled` là ghi đè. `encoder`, `origin_web_ui_allowed`, `sunshine_name` chỉ đặt khi chưa có. Luôn sao lưu `.pcagent.bak`, giữ nguyên các thiết lập khác.
- **Agent chạy trong phiên đăng nhập của user** (Task Scheduler ONLOGON, `/RL HIGHEST`), không chạy dạng Windows Service, vì service ở session 0 không đọc được `idle_sec` (`GetLastInputInfo`).
- Agent bản này **chỉ điều khiển Sunshine/Tailscale**. Chưa khóa máy, chưa reset máy, chưa tính tiền.
- Không dùng CGO: SQLite dùng `modernc.org/sqlite`, để cross-compile và build Docker đơn giản.
- Server tin `agent_id` từ header `X-Agent-ID` đã xác thực bằng token, không tin giá trị trong body.

## Lệnh thường dùng

```bash
# Server (Docker + ngrok)
cd pc-server && cp .env.example .env     # điền AGENT_TOKEN, API_TOKEN, NGROK_AUTHTOKEN
docker compose up -d --build
docker compose logs -f server
curl -s localhost:4040/api/tunnels | grep -o 'https://[^"]*'   # URL public

# Server không cần Docker
cd pc-server && go run . -token abc

# Agent
cd pc-agent && ./build.sh                # ra dist/pc-agent.exe + bản Mac
go run . -once                           # in số liệu + trạng thái Sunshine, không cài/sửa gì
go run . -server ws://127.0.0.1:8080/ws -token abc

# Simulator
cd pc-simulator && go run . -token abc -venues 3 -machines 10

# Kiểm tra trước khi xong việc (chạy ở từng project)
gofmt -l . && go vet ./...
GOOS=windows go vet ./...                # bắt buộc với pc-agent (có code chỉ dành cho Windows)
```

## Code theo hệ điều hành (pc-agent)

- `internal/collect/idle_{windows,darwin,other}.go`: idle, GPU/màn hình trên macOS (`ioreg`, `system_profiler`).
- `internal/collect/gpu.go`: NVIDIA qua `nvidia-smi`; Windows qua WMI (PowerShell `Get-CimInstance`).
- `internal/hostsetup/platform_{windows,other}.go`: cài MSI, service, DPAPI. Ngoài Windows trả `unsupported`.
- Lệnh con trên Windows phải gọi `hideWindow(cmd)` để không bật cửa sổ console.

## Những điểm CHƯA kiểm chứng trên Windows thật

Khi có log thực tế thì ưu tiên sửa các điểm sau:
- Tên service Sunshine: đang thử lần lượt `SunshineService`, `sunshinesvc`, `Sunshine`.
- URL MSI: `https://github.com/LizardByte/Sunshine/releases/latest/download/Sunshine-Windows-AMD64-installer.msi`.
- Tên trường CSRF token từ `GET /api/csrf-token`: đang thử `csrf_token`, `token`, `csrfToken`.
- `sunshine.exe --creds` khi service đang chạy, và việc có cần restart sau đó không.
- Thuộc tính MSI Tailscale `TS_UNATTENDEDMODE=always`.
- Docker image (`golang:1.26-alpine`, `alpine:3.22`) chưa build thử.

File log để debug: `C:\pc-agent\agent.log`, `sunshine-install.log`, `tailscale-install.log`.

## Lưu ý khi chạy server ở nhà qua ngrok

- URL ngrok bản miễn phí đổi mỗi lần chạy lại. Dùng static domain thì sửa `command:` trong `docker-compose.yml`.
- IP thật của agent lấy từ `X-Forwarded-For`.
- Phép thử "vào được Sunshine từ Internet" (TCP tới `IP_public:47989`) chạy từ máy chạy server. Nếu PC host cùng mạng LAN với máy đó, kết quả phụ thuộc router có hỗ trợ NAT loopback không. Muốn biết chính xác thì test bằng Moonlight qua 4G.
- Server mở ra Internet nên **luôn đặt `API_TOKEN`**. Không commit `.env` lên git.

## Lộ trình

1. ✅ Agent thu thập số liệu + server + báo cáo
2. ✅ Agent tự cài/cấu hình Sunshine, xác định đường kết nối, pair PIN qua API
3. ⏳ Chạy thật trên PC Windows, sửa các điểm chưa kiểm chứng ở trên
4. Đo đường truyền trực tiếp khách ↔ host bằng UDP (RTT, jitter, bitrate tối đa). Đã bàn, tạm hoãn
5. Phiên thuê: khóa/mở máy, giới hạn thời gian, reset sau phiên
6. Backend Laravel: tài khoản, ví, thanh toán VietQR, tính tiền theo phút
7. Mở rộng ra tiệm net: boot không ổ cứng (diskless), nhiều máy một IP, chia sẻ băng thông upload
