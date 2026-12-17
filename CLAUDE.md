# CLAUDE.md — PC Cloud

Nền tảng cho thuê máy tính chơi game từ xa ("tiệm net online"). Giai đoạn hiện tại: **máy tính cá nhân Windows + GPU NVIDIA làm host**. Mục tiêu sau này là mở rộng ra tiệm net.

Trả lời và viết comment bằng **tiếng Việt**, giữ nguyên thuật ngữ kỹ thuật tiếng Anh.

Debug ca Moonlight/Sunshine không kết nối được (timeout, refused...): tra `docs/moonlight-connectivity-checklist.md` trước — liệt kê các lớp có thể chặn (client, Tailscale/Headscale, Windows Firewall, antivirus, Sunshine, router) và agent đã tự kiểm tra được gì/chưa. Tìm ra nguyên nhân mới thì cập nhật luôn file đó (bảng đúng lớp + mục "Lịch sử cập nhật"), không chỉ sửa code.

## Memory bank (bắt buộc)

Thư mục `memory-bank/` lưu trạng thái làm việc mà `CLAUDE.md` không theo kịp (vì phần này ổn định, ít đổi):

| File | Nội dung |
|---|---|
| `memory-bank/activeContext.md` | Đang làm gì ngay bây giờ, vừa làm gì, bước tiếp theo |
| `memory-bank/progress.md` | Trạng thái từng phần của lộ trình, vấn đề đang theo dõi |
| `memory-bank/decisions-log.md` | Nhật ký quyết định/thay đổi theo thời gian, mới nhất lên đầu |

**Quy tắc:**
1. **Đầu phiên làm việc:** đọc `activeContext.md` trước (file đổi thường xuyên nhất, cho biết trọng tâm hiện tại). Chỉ đọc thêm `progress.md`/`decisions-log.md` khi việc đang làm cần tra lại trạng thái lộ trình hoặc quyết định cũ — không đọc "phòng hờ" cả 3 file cho câu hỏi đơn thuần hoặc việc không liên quan tới lịch sử dự án.
2. **Sau khi có thay đổi đáng kể** (xong một phần việc, đổi trọng tâm, phát hiện/sửa một điểm trong danh sách "chưa kiểm chứng", chốt một quyết định mới): cập nhật `activeContext.md` và/hoặc `progress.md` ngay, không để cuối phiên mới làm. Quyết định đáng ghi nhớ thì thêm một dòng vào `decisions-log.md` (ngày + nội dung ngắn). Không ghi các bước trung gian không ai cần tra lại sau này (log debug, thử rồi bỏ...).
3. Quyết định **thiết kế dài hạn** (giữ nguyên trừ khi được yêu cầu đổi) thì viết vào `CLAUDE.md` § Quyết định thiết kế, không chỉ để trong memory bank.
4. **`decisions-log.md` giữ gọn:** khi file vượt khoảng 60-80 dòng, chuyển các mục cũ (không còn ai cần tra nhanh) sang `memory-bank/decisions-log-archive.md`, chỉ giữ lại các mục gần đây/còn liên quan ở file chính. File chính luôn được đọc đầu phiên (khi cần), file archive chỉ đọc khi phải tra lịch sử cũ.

## Quy trình unit test (bắt buộc)

@AGENTS.md

Áp dụng quy trình UT chung cho mọi thay đổi hành vi của code, kể cả bản sửa lỗi một dòng. Chỉ báo hoàn tất khi bộ test của các module bị ảnh hưởng đã pass.

## Quy trình làm việc với AI (bắt buộc)

Áp dụng cho yêu cầu có thay đổi code (tính năng mới, sửa lỗi không phải 1 dòng, refactor...). Không áp dụng cho câu hỏi đơn thuần, đọc/giải thích code, hay sửa lỗi nhỏ hiển nhiên.

**Việc nhỏ/vừa** (ước lượng xong trong ~1 task, đổi ≤ 2 file, không cần quyết định kiến trúc) thì làm gọn: kiểm tra code liên quan → giải thích ngắn gọn cách làm → sửa code → tự rà lại diff trước khi báo hoàn tất. Không cần Plan nhiều bước, không cần hỏi "từng task hay toàn bộ" (chỉ có 1 task), không cần subagent Opus review riêng.

Việc **lớn** (nhiều phần độc lập, đổi nhiều file/module, hoặc có đánh đổi kiến trúc cần cân nhắc) thì theo đủ các bước sau:

1. **Kiểm tra code hiện tại** liên quan đến yêu cầu trước khi đề xuất cách làm.
2. **Lên kế hoạch** cho toàn bộ yêu cầu (dùng chế độ Plan nếu có).
3. **Chia kế hoạch thành các task nhỏ**, mỗi task là một đơn vị việc làm và kiểm tra được độc lập.
4. **Hỏi người dùng** trước khi bắt đầu: làm **từng task một** (chờ xác nhận giữa các task) hay làm **toàn bộ** luôn.
5. Nếu người dùng chọn làm **từng task**: sau khi xong 1 task, **dừng lại và chờ người dùng bảo "làm tiếp"** mới sang task kế tiếp — không tự ý làm tiếp khi chưa được xác nhận.
6. Khi triển khai mỗi task: **giải thích ngắn gọn cách làm** (hướng tiếp cận, đánh đổi nếu có) trước, sau đó nêu rõ **các thay đổi code** đã thực hiện.
7. **Sau khi xong toàn bộ** các task (hoặc toàn bộ yêu cầu nếu người dùng chọn làm 1 lần): tạo 1 subagent dùng **model cao hơn** (Opus) để review lại toàn bộ thay đổi và báo cáo kết quả cho người dùng. Nếu không chắc việc là nhỏ/vừa hay lớn, hỏi người dùng trước khi chọn quy trình.

## Cấu trúc

3 Go module độc lập, không có module dùng chung, cộng 1 module Qt/C++ (`pc-client/`):

```
pc-cloud/
├── pc-server/     Server điều phối: WebSocket cho agent, SQLite, API JSON. Chạy bằng Docker
├── pc-agent/      Agent trên máy host: thu thập số liệu + tự cài/cấu hình Sunshine (+ Tailscale)
├── pc-simulator/  Giả lập nhiều máy gửi số liệu để test báo cáo (không bắt buộc)
└── pc-client/     App client (fork moonlight-qt, Qt/C++, không phải Go) — xem dưới
```

**`internal/proto/proto.go` được chép giống hệt nhau ở cả 3 project Go.** Sửa định dạng message thì phải sửa cả 3 bản, rồi `go vet ./...` ở từng project.

**`pc-client/` là fork `moonlight-qt`** (gốc `https://github.com/moonlight-stream/moonlight-qt`, nhánh `master`, commit `141ac1a289c8d42d009eac23a48ae877c3d3ed34` lúc gộp vào — xem `decisions-log-archive.md` 2026-12-06). Track trực tiếp trong repo này (đã bỏ `.git` con + 3 submodule gốc `moonlight-common-c`/`qmdnsengine`/`SDL_GameControllerDB`, giờ là file thường), **không phải git submodule** — đơn giản hơn cho 1 operator, đổi lại không `git pull` cập nhật từ upstream được (nếu cần bản mới hơn thì clone lại rồi áp lại patch tay). License gốc **GPL-3.0** (`pc-client/LICENSE`) — chưa phát hành cho khách thật nên chưa cần xử lý, nhưng phải xem lại trước bước 6/7. Build Windows cần MSVC thật (Visual Studio + Qt kit MSVC) trên Windows hoặc qua GitHub Actions (`.github/workflows/pc-client-windows-build.yml`, trigger khi đổi file trong `pc-client/`) — không build được bằng Docker/MinGW. **Tên hiển thị với khách là "PC Cloud", không dùng "Moonlight"** (đổi 2026-12-17): file chạy `PCCloud.exe`, QSettings org/app `"PC Cloud"`, log `%TEMP%\PCCloud-*.log`. Tên nội bộ không ai nhìn thấy (`moonlight-common-c`, `moonlight-qt.pro`, `wix/Moonlight`, Id WiX) giữ nguyên để dễ đối chiếu upstream. `UpgradeCode` của `wix/Moonlight/Product.wxs` không được đổi (đổi là bản cũ không tự nâng cấp được). **Giao diện dùng style Qt Quick Controls `FluentWinUI3`, luôn ở chế độ tối** (`app/appstyle.cpp`), không dùng Material. Không `import QtQuick.Controls.Material` trong QML. `scripts/build-arch.bat` phải deploy cả `FluentWinUI3` lẫn `Fusion` (style dự phòng của nó).

## Tổ chức code trong từng module (không dồn vào 1 file)

Mỗi module vẫn là 1 `package main` duy nhất (không tách thêm `internal/` package chỉ để chia nhỏ logic nghiệp vụ), nhưng **chia nhiều file theo từng concern** — không dồn hết vào `main.go`:

- `main.go` **chỉ** làm: đọc flag, khởi tạo (mở DB, tạo manager...), đăng ký route/khởi động goroutine, rồi chạy. Không chứa handler, không chứa logic nghiệp vụ.
- Mỗi file còn lại gom hàm/kiểu của **đúng 1 concern**. Ví dụ hiện tại:
  - `pc-server`: `ws.go` (WebSocket + lưu message vào SQLite), `connect.go` (xác định đường Moonlight: public IP/Tailscale), `api.go` (handler HTTP `/api`).
  - `pc-agent`: `conn.go` (kết nối WebSocket tới server + xử lý lệnh server gửi xuống), `hostloop.go` (vòng kiểm tra/cài Sunshine), `collectloop.go` (các vòng thu thập + chế độ `-once`), `outbox.go`/`pingstats.go` (kiểu dữ liệu riêng), `traypub.go` (ghi trạng thái cho tray), `util.go` (tiện ích nhỏ).
  - `pc-simulator`: `model.go` (dữ liệu mẫu + type `venue`/`machine`), `sim.go` (vòng đời 1 máy giả lập).
- Biến dùng chung giữa các file trong cùng module (db, token, map kết nối online...) vẫn khai báo `var` ở package level — không cần bọc vào struct nếu chỉ dùng trong 1 binary, 1 tiến trình.
- Chỉ tách thành package riêng dưới `internal/` khi logic **dùng lại được giữa nhiều nơi** hoặc **cần build khác theo OS** (như `internal/collect`, `internal/hostsetup`, `internal/proto`, `internal/traystate` ở `pc-agent`) — không tách package chỉ vì file dài.
- **Ngoại lệ binary thứ 2 trong `pc-agent`: `cmd/pc-cloud-tray/`** (icon khay hệ thống, thêm 2026-12-17). Tách binary vì tray phải chạy quyền user thường còn agent chạy quyền cao nhất, và tray luôn build `-H windowsgui`. Tray chỉ đọc `pilot-status/state.json`; logic dùng chung với agent (định dạng, tính trạng thái, lọc chẩn đoán) nằm ở `internal/traystate`. Không thêm binary khác nếu không có lý do tương tự.
- Ngưỡng tham khảo: khi 1 file vượt ~300-400 dòng hoặc gộp rõ nhiều concern (vd vừa DB vừa HTTP vừa WebSocket trong cùng file) thì tách ngay, không chờ đến khi khó đọc mới tách.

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

### Mô hình kết nối khi dùng Tailscale (qua Headscale tự host)

```
                     ┌─ Headscale (control-plane, tự host) ──┐
                     │  "IP ảo của máy B là gì, key của nó?" │
[Tailscale client    │                                       │  [Tailscale client
 trên PC host]  ──── đăng ký 1 lần khi join, không ở đường stream ──── trên máy khách, nếu có]
       │                                                              │
       └──────────────── thử nối P2P trực tiếp trước ─────────────────┘
                              │
                     thất bại (CGNAT khó xuyên)
                              ▼
                   ┌─ derper (relay, tự host gần VN/SG) ─┐
                   │  chỉ dùng khi không P2P được        │
                   └──────────────────────────────────────┘
```

- **Headscale**: chỉ điều phối (trao đổi địa chỉ/key giữa các node), không chuyển tiếp dữ liệu stream.
- **derper**: lưới an toàn khi 2 máy không hole-punch P2P trực tiếp được; đặt gần VN/SG để nếu phải relay thì ping vẫn chấp nhận được.
- Mục tiêu thiết kế là P2P trực tiếp thành công trong đa số trường hợp — Headscale và derper không nằm trên đường stream khi đó. Chi tiết hạ tầng/cổng: `pc-server/headscale/README.md`.

| Agent → Server | Khi nào |
|---|---|
| `hello` | Mỗi lần kết nối: phần cứng, GPU, màn hình |
| `metrics` | 15s một lần: CPU/RAM/GPU, `idle_sec`, mạng, RTT tới server |
| `network` | Khởi động, 2h một lần, hoặc khi server yêu cầu: STUN (kiểu NAT), speedtest |
| `host.status` | 5 phút một lần, hoặc khi có lệnh: trạng thái Sunshine/Tailscale |
| `sunshine.pair.result` | Trả kết quả lệnh pair |
| `agent.log` | 2s một lần (có dòng mới): lô dòng log agent, xem § Quyết định thiết kế "log tập trung" |

| Server → Agent | |
|---|---|
| `network.test` | Test mạng ngay |
| `host.refresh` | Kiểm tra/cài/cấu hình lại Sunshine ngay |
| `sunshine.pair` | `{req_id, pin, name}`: nhập PIN Moonlight |
| `tailscale.setup` | `{auth_key, login_server}`: cài và join Tailscale |

## Quyết định thiết kế (giữ nguyên trừ khi được yêu cầu đổi)

- **App client (fork `moonlight-qt`, `pc-client/`): OS hỗ trợ chính thức chỉ Windows**, không phân phối bản macOS/Linux cho khách. Lý do: host luôn là Windows + GPU NVIDIA (xem đầu file), khách thuê máy để chơi game cũng chủ yếu dùng Windows — build thêm macOS/Linux chỉ tăng chi phí bảo trì (CI, ký app, bug riêng từng platform) mà không phục vụ MVP. Có thể build bản macOS trên máy dev (Mac) trong lúc phát triển/patch code — **chỉ để dev/test nội bộ, không phải bản phân phối cho khách.**
- **Stream dùng Sunshine + Moonlight**, không dùng Parsec, vì Parsec khó tự động hóa cho mục đích thương mại.
- **Moonlight/Sunshine không tự xuyên NAT.** Thứ tự ưu tiên: UPnP/IP public → Tailscale (tự cài khi server có `-ts-authkey`).
- **Control-plane NAT traversal: tự host Headscale, không dùng Tailscale cloud.** Client vẫn là Tailscale chính hãng (NAT traversal/hole-punching của nó trưởng thành nhất, quan trọng vì CGNAT phổ biến ở ISP Việt Nam ảnh hưởng trực tiếp tới ping stream game) — chỉ đổi server nó join vào, qua `TailscaleSetup.LoginServer`/flag `-ts-login-server` đã có sẵn trong code. Lý do đổi: tránh ràng buộc ToS/giới hạn tài khoản của Tailscale Inc., và tự chọn vị trí DERP relay gần VN để kiểm soát ping khi fallback khỏi P2P trực tiếp (quan trọng hơn khi tự host, vì mặc định Headscale vẫn rơi về DERP công khai của Tailscale nếu không tắt `derp.urls`). Đã cân nhắc và loại Nebula/Netbird/Netmaker vì cùng lý do NAT traversal kém trưởng thành hơn Tailscale với CGNAT. Hạ tầng tự host (Headscale + DERP + Caddy) ở `pc-server/headscale/`, chạy trên VPS riêng gần VN/SG (không chạy tại nhà vì không có IP tĩnh) — xem `pc-server/headscale/README.md`. Pre-auth key dùng 1 key tĩnh tái sử dụng (đủ cho quy mô 1 operator hiện tại; mint key riêng theo từng agent là việc của roadmap mục 7 "mở rộng tiệm net").
- **Hạ tầng Singapore dựng bằng Terraform (AWS, `ap-southeast-1`), 1 instance chung cho `pc-server` + Headscale/derper/Caddy.** Code ở `terraform/` (root, ngoài 3 Go module — không phải Go, không đụng `internal/proto`). 1 instance EC2 duy nhất vì quy mô 1 operator và 3 stack không đụng cổng nhau (`pc-server` `8080`; Headscale qua Caddy `80`+`8443`; `derper` `443`+`3478/udp`). Domain thật: `headscale.pc-cloud.vsharp.net`, `derp.pc-cloud.vsharp.net`, `server.pc-cloud.vsharp.net` — **DNS trỏ tay**, Terraform không quản DNS (không dùng provider Cloudflare/Route53 trong Terraform). State **local** (`terraform/terraform.tfstate`, gitignore) — đủ cho 1 operator, chưa cần remote backend. SSH key tạo mới riêng cho VPS này (`ssh-keygen` riêng, không dùng chung key cá nhân). **Terraform chỉ dựng hạ tầng** (network/security group/EC2/Elastic IP, cài Docker qua `cloud-init.sh`) — không tự `docker compose up`, không đẩy secrets (`.env`) vào state/user-data, vì user-data đọc được qua EC2 instance metadata. Việc deploy app (`docker compose up -d --build`, điền `.env`) vẫn làm tay qua SSH như `pc-server/README.md`/`pc-server/headscale/README.md`. Chưa làm CI/CD — để sau khi verify xong 1 lần deploy tay thật. Elastic IP riêng (không dùng IP public mặc định của instance) để IP không đổi khi phải thay instance. Không thêm Nginx/reverse-proxy định tuyến theo SNI: 3 domain dùng 3 cổng khác nhau trên cùng IP (`8080`/`8443`/`443`) nên không cần route theo hostname.
- **Ghim phiên bản Tailscale client:** giống lý do ghim Sunshine — agent tải MSI theo phiên bản cố định + SHA256 (`PinnedTailscaleVersion`, `DefaultTailscaleMSI`, `DefaultTailscaleSHA256` trong `hostsetup.go`), không dùng `-latest-`. Nâng phiên bản ghim thì đổi cả 2 hằng số (lấy SHA256 từ `https://pkgs.tailscale.com/stable/<file>.sha256`).
- **Mật khẩu quản trị Sunshine không bao giờ rời khỏi máy host.** Agent tạo user `pcagent` với mật khẩu ngẫu nhiên, lưu mã hóa DPAPI (`sunshine_creds.dat`). Server chỉ gửi lệnh mức cao (pair PIN), agent tự gọi API nội bộ. Giai đoạn phát triển: flag `-show-creds` (mặc định `true`) in user/mật khẩu ra console + `agent.log` **trên máy host** — nhớ đổi mặc định thành `false` trước khi đưa cho người khác dùng. Dòng log này (chứa `pass=`) bị `pc-agent/logship.go:sensitiveLogLine` chặn, không rời máy host dù có log tập trung ở bullet dưới.
- **Log tập trung từ mọi thiết bị lên server, trong giai đoạn phát triển (thêm 2026-12-13).** Mục tiêu: xem log chi tiết của `pc-agent` (nhiều máy host) và `pc-client` (app khách) tập trung trên `pc-server`, không cần SSH/RDP vào từng máy. `pc-agent` ghép thêm 1 `io.Writer` vào `log.SetOutput` (`logship.go`), gom dòng mới mỗi 2s rồi gửi message `agent.log` qua **hàng đợi WebSocket riêng** (không chung với hàng đợi `metrics`/`hello`/`host.status` — log dồn dập lúc lỗi không được chiếm chỗ của các message quan trọng hơn cho việc kết nối lại/pairing). `pc-client` không có kênh thường trực tới server nên hook thẳng vào điểm log chung `logToLoggerStream()` (`main.cpp`, cũng là nơi ghi `PCCloud-*.log`, trước 2026-12-17 là `Moonlight-*.log`) rồi gửi theo lô qua `POST /api/v1/clients/logs` (cùng token thiết bị đã enroll) mỗi khi `m_PcCloudPollTimer` chạy (10s). Server lưu SQLite (bảng `device_logs`, `pc-server/device_logs.go`), tối đa 5000 dòng/thiết bị (dòng cũ bị xóa dần) — bền qua restart, khác `serverLogs` (log của chính pc-server, ring buffer RAM). Xem tại `/admin/logs/devices` (yêu cầu `dashboardLogin`, không public). An toàn: dòng log chứa mật khẩu quản trị Sunshine bị lọc ở agent trước khi vào hàng đợi (xem bullet trên); `pc-client` không có thông tin tương đương nên không cần lọc riêng, nhưng vẫn kế thừa redact `rikey`/`rikeyid`/`clientcert` đã có sẵn ở `logToLoggerStream()`.
- **Ghim phiên bản Sunshine:** agent tải MSI theo phiên bản cố định + SHA256 (`PinnedSunshineVersion`, `DefaultSunshineMSI`, `DefaultSunshineSHA256` trong `hostsetup.go`), không dùng `releases/latest`. Bản thấp hơn `MinSunshineVersion` (hiện `2026.1202.204451`) thì agent tự cài đè (mode `auto` + admin), thất bại thì 1 giờ sau mới thử lại. Lý do: v2026.906/v2026.914 có lỗi pair (bản ghi trùng cert → "Client certificate identity is not enabled", Moonlight báo 401). Nâng phiên bản ghim thì đổi cả 3 hằng số. Repo đổi tên thành `SunshineStream/Sunshine` (`LizardByte/Sunshine` cũ giờ chỉ redirect 301) — dùng thẳng tên mới trong `DefaultSunshineMSI`.
- **Sửa `sunshine.conf` tối thiểu:** chỉ `upnp = enabled` là ghi đè. `encoder`, `origin_web_ui_allowed`, `sunshine_name` chỉ đặt khi chưa có. Luôn sao lưu `.pcagent.bak`, giữ nguyên các thiết lập khác.
- **Agent chạy trong phiên đăng nhập của user** (Task Scheduler ONLOGON, `/RL HIGHEST`), không chạy dạng Windows Service, vì service ở session 0 không đọc được `idle_sec` (`GetLastInputInfo`).
- **Giao diện chủ máy trên host = tray Go/Win32 (`pc-cloud-tray.exe`), không dùng PowerShell/WinForms, Wails hay webview** (đổi 2026-12-17, thay `pilot-tray.ps1`). Chỉ dùng `golang.org/x/sys/windows` (không thêm dependency, không CGO); cửa sổ chi tiết là `TaskDialogIndirect` (comctl32 v6 bật lúc chạy bằng activation context từ manifest tạm, vì Go không nhúng manifest). Tray chạy quyền user thường, chỉ đọc `state.json` — không nói chuyện với server/agent, link chỉ mở nếu là `https` không có user:pass. `pc-agent.exe` bản Windows build `-H windowsgui` (không bật console khi chạy nền); mọi lệnh con phải ẩn cửa sổ (`hideWindow`/`hideChild`), và output console đi qua `setupConsole()` (không ghi thẳng `os.Stdout` trong `io.MultiWriter`, vì không có console thì writer lỗi chặn luôn `agent.log`). Chỉ xem lại Wails nếu cần wizard nhiều màn hình.
- **Windows Firewall:** agent tự quản 2 rule Allow inbound trong group `pc-agent` (TCP P-5,P,P+21; UDP P+9..P+11,P+13,P+21, gắn `sunshine.exe`), tạo lại cả group khi lệch. **Không mở P+1 (web UI).** Rule Block nhắm vào `sunshine.exe` thì chỉ **tắt**, không xóa. Không đụng rule khác của người dùng.
- Agent bản này **chỉ điều khiển Sunshine/Tailscale**. Chưa khóa máy, chưa reset máy, chưa tính tiền.
- Không dùng CGO: SQLite dùng `modernc.org/sqlite`, để cross-compile và build Docker đơn giản.
- Server tin `agent_id` từ header `X-Agent-ID` đã xác thực bằng token, không tin giá trị trong body.
- **Web quản trị 3 vai trò + tài khoản/ví làm trên NestJS (`pc-server-nest`), không dùng Laravel** (chốt 2026-12-17, kế hoạch `docs/web-plan.md`; P0 đã làm: `src/pilot/`, `src/web/`, SPA `web/` phục vụ tại `/app/`). Lý do: một backend duy nhất, dùng chung DB với điều phối agent. Frontend là **SPA React + Vite** trong `pc-server-nest/web/`, Nest serve bản build cùng origin (không thêm container, cookie phiên cùng origin). Một web app, phân quyền theo vai trò: `/me` (người thuê), `/host` (chủ máy), `/admin` (quản trị); kiểm tra quyền luôn ở server. Đăng nhập Discord dùng chung tài khoản với tray/client. Luồng pilot đang ở server Go cũ (`pc-server/pilot_*.go`) được chuyển sang Nest, **giữ nguyên API/message mà `pc-client`/`pc-agent` đang dùng**; dữ liệu cũ chuyển bằng script, không làm lại từ đầu.

## Lệnh thường dùng

```bash
# Server (Docker)
cd pc-server && cp .env.example .env     # điền AGENT_TOKEN, API_TOKEN
docker compose up -d --build
docker compose logs -f server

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
- `internal/hostsetup/firewall.go` (logic chung) + `firewall_windows.go` (PowerShell `NetSecurity`): rule Windows Firewall cho port stream Sunshine.
- Lệnh con trên Windows phải gọi `hideWindow(cmd)` (package `main`: `hideChild(cmd)`) để không bật cửa sổ console — agent build GUI nên lệnh con không có console chung.
- `console_{windows,other}.go`: gắn console của terminal cha khi chạy tay bản GUI.
- `cmd/pc-cloud-tray/*_windows.go`: tray Win32 (Shell_NotifyIcon, menu, TaskDialog). `icon.go`/`content.go`/`internal/traystate` là Go thuần, có UT chạy mọi OS.

## Những điểm CHƯA kiểm chứng trên Windows thật

Khi có log thực tế thì ưu tiên sửa các điểm sau:
- Tên service Sunshine: đang thử lần lượt `SunshineService`, `sunshinesvc`, `Sunshine`.
- URL MSI ghim `v2026.1202.222431` (tên file `Sunshine-Windows-AMD64-installer.msi`) — đã tự tải lại và đối chiếu SHA256 với GitHub thật (2026-12-04), khác bản `v2026.1128.53041` cũ: bản đó **không tồn tại** trên GitHub (tag không có, lỗi 404 khi agent tải — thấy trong log thật), và `LizardByte/Sunshine` giờ chỉ redirect 301 sang `SunshineStream/Sunshine`. Chưa thử: `msiexec /i` đè lên bản cũ có nâng cấp được không (hay báo 1638 → phải gỡ tay), và `ProductVersion` của `sunshine.exe` có đúng dạng `2026.914.233613` không (không đọc được thì agent bỏ qua, không nâng cấp).
- Tên trường CSRF token từ `GET /api/csrf-token`: đang thử `csrf_token`, `token`, `csrfToken`.
- `sunshine.exe --creds` khi service đang chạy, và việc có cần restart sau đó không.
- Thuộc tính MSI Tailscale `TS_UNATTENDEDMODE=always`.
- URL MSI ghim Tailscale `v1.106.3` — đã tải SHA256 thật từ `pkgs.tailscale.com/stable/tailscale-setup-1.106.3-amd64.msi.sha256` (2026-12-04), chưa thử cài thật trên Windows.
- `terraform/` (hạ tầng AWS Singapore): **đã `apply` thật lên AWS** (2026-12-04, Elastic IP `52.76.171.207`) — security group/key pair/EC2/Elastic IP tạo đúng. Lưu ý đã rút ra: AWS **không nhận ký tự có dấu** trong `description` của security group (đã sửa sang ASCII trong `network.tf`). `cloud-init.sh` (bản dùng repo chính thức Docker) đã cài Docker thành công — **vẫn chưa kiểm chứng chạy tự động từ đầu** (chưa `terraform destroy`+`apply` lại 1 instance mới để xác nhận `cloud-init.sh` tự chạy đúng không cần can thiệp tay).
- **Stack `pc-server/headscale/` (`headscale`+`derper`+`caddy`): đã deploy thật + verify xong từ bên ngoài (2026-12-05) — hết chưa kiểm chứng.** `curl` từ máy ngoài VPS xác nhận `https://headscale.pc-cloud.vsharp.net:8443/health` → `200` và `https://derp.pc-cloud.vsharp.net/` → trang debug derper, cert Let's Encrypt hợp lệ cả 2 domain, sơ đồ cổng (derper 443+3478/udp, Headscale qua Caddy 8443, Caddy ACME HTTP-01 ở 80) không xung đột. Chi tiết 6 lỗi thật đã sửa trong quá trình deploy: xem `memory-bank/decisions-log-archive.md` mục 2026-12-05 (derper version pin + `GOBIN`, flag `-stun-port`, `-http-port=-1` tránh đụng cổng 80, `dns.override_local_dns`/`dns.magic_dns` ở `config.yaml`). DNS đã trỏ (Cloudflare, "DNS only" — xác nhận đúng, không Proxied).
- **Deploy stack `pc-server/` trên cùng EC2: chưa làm** — xem `memory-bank/activeContext.md` § Tiếp theo.
- Agent có tự mở firewall port UDP của Tailscale (41641) hay MSI tự làm — chưa kiểm chứng, hiện `firewall.go` chỉ quản port Sunshine.
- Docker image (`golang:1.26-alpine`, `alpine:3.22`) của `pc-server` (không phải `derper.Dockerfile`, đã build+chạy thật) chưa build thử.
- Script PowerShell firewall (`firewall_windows.go`): `Get-NetFirewallApplicationFilter`/`Get-NetFirewallRule -Direction Inbound -Action Block` (thêm 2026-12-11, quét rule Block theo port không gắn `sunshine.exe`) quét toàn bộ rule có chậm không, JSON từ PowerShell 5.1 có parse được không, `New-NetFirewallRule -Group` có chạy đúng không.
- Bảng `avSignatures` (`antivirus.go`, thêm 2026-12-11): tên tiến trình của ~15 hãng antivirus phổ biến lấy từ hiểu biết chung, chưa đối chiếu với bản cài thật của từng hãng trên Windows — có thể sai tên tiến trình hoặc thiếu hãng mới.
- `tsShieldsUp()` (`tailscale.go`, thêm 2026-12-11): gọi `tailscale debug prefs` rồi đọc field JSON `ShieldsUp` — subcommand và tên field lấy từ hiểu biết chung về `ipn.Prefs`, **chưa đối chiếu với bản Tailscale ghim (`1.106.3`) trên Windows thật**. Lỗi/không parse được thì agent coi là "không đọc được" (không phải lỗi), nhưng nếu subcommand/field sai thì tính năng này luôn báo "không đọc được" một cách im lặng — cần verify khi có máy Windows thật.
- **Log tập trung (`agent.log`/`/api/v1/clients/logs`, thêm 2026-12-13): mới verify bằng UT + `pc-simulator` + Qt Test (`shipLogs*`), chưa chạy với agent Windows thật/app client thật.** Cần xác nhận: agent thật gửi `agent.log` qua WebSocket không bị WAF/proxy chặn (message nhỏ, tần suất 2s — khác hẳn traffic metrics đã quen); `/admin/logs/devices` hiển thị đúng khi nhiều agent cùng gửi; `pc-client` thật (không phải MockNetwork) gửi `POST /api/v1/clients/logs` không bị `requireTLS`/CORS chặn qua Caddy giống các route `/api/v1/*` khác.

- **Luồng pilot + web 3 vai trò trên `pc-server-nest` (thêm 2026-12-17): mới verify bằng test tích hợp (agent/Discord giả) + xem SPA với dữ liệu mẫu.** Chưa: đăng nhập Discord thật (web + app client), tray liên kết PC qua `/pilot/connect` với agent thật, `pc-client` thật chạy hết luồng giữ máy → hình đầu → hết hạn trên Nest, chạy `migrate-go-db` với DB Go thật trên EC2, cutover compose Go → Nest.

- **Tray `pc-cloud-tray.exe` + agent build GUI (thêm 2026-12-17): đã chạy thật trên máy dev Windows 11** (state.json giả: cửa sổ chi tiết, nút sao chép, tự cập nhật, báo agent ngừng; agent GUI chạy nền không console vẫn ghi `agent.log`/`state.json`). **Chưa kiểm chứng:** cài thật qua `install-release.ps1`/`install-agent.bat` trên host (task `pc-cloud-tray` chạy đúng user desktop, đọc được `pilot-status` với ACL), nâng cấp từ máy đang chạy `pilot-tray.ps1`, menu chuột phải + thông báo balloon + icon sau khi Explorer khởi động lại (không tự kiểm tra được vì taskbar của Windows 11 không cho chụp/click), màn hình DPI >100%, và agent tự cập nhật từ bản console sang bản GUI.

File log để debug: `C:\pc-agent\agent.log`, `sunshine-install.log`, `tailscale-install.log`.

## Lưu ý khi chạy server ở nhà

- Không còn dùng ngrok để lộ server ra Internet. Muốn agent ở xa kết nối vào thì tự port-forward cổng `8080` trên router, hoặc đặt sau reverse proxy/VPN riêng.
- Nếu đặt sau reverse proxy, IP thật của agent lấy từ header `X-Forwarded-For` do proxy gắn vào.
- Phép thử "vào được Sunshine từ Internet" (TCP tới `IP_public:47989`) chạy từ máy chạy server. Nếu PC host cùng mạng LAN với máy đó, kết quả phụ thuộc router có hỗ trợ NAT loopback không. Muốn biết chính xác thì test bằng Moonlight qua 4G.
- Server mở ra Internet nên **luôn đặt `API_TOKEN`**. Không commit `.env` lên git.

## Lộ trình

1. ✅ Agent thu thập số liệu + server + báo cáo
2. ✅ Agent tự cài/cấu hình Sunshine, xác định đường kết nối, pair PIN qua API
3. ⏳ Chạy thật trên PC Windows, sửa các điểm chưa kiểm chứng ở trên
4. Đo đường truyền trực tiếp khách ↔ host bằng UDP (RTT, jitter, bitrate tối đa). Đã bàn, tạm hoãn
5. Phiên thuê: khóa/mở máy, giới hạn thời gian, reset sau phiên
6. Backend NestJS (`pc-server-nest`) + web quản trị: tài khoản, ví, thanh toán VietQR, tính tiền theo phút — xem `docs/web-plan.md`
7. Mở rộng ra tiệm net: boot không ổ cứng (diskless), nhiều máy một IP, chia sẻ băng thông upload
