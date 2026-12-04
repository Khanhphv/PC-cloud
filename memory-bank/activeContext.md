# Active Context

> File này mô tả **đang làm gì ngay bây giờ**. Luôn là nguồn thông tin mới nhất — ghi đè khi trọng tâm đổi, không tích lũy lịch sử (lịch sử nằm ở `decisions-log.md`).

## Trọng tâm hiện tại

Vẫn bước 3 trong lộ trình (xem `CLAUDE.md` § Lộ trình), nhưng vừa thêm 1 nhánh việc mới: **chuyển control-plane NAT traversal sang self-hosted Headscale** (xem `CLAUDE.md` § Quyết định thiết kế, `decisions-log.md` 2026-12-04). Phần code đã xong (ghim version Tailscale, docs); phần hạ tầng (`pc-server/headscale/`) **chưa deploy lên VPS thật** — xem "Tiếp theo".

## Vừa làm

- **Chuyển sang self-hosted Headscale**: thêm `pc-server/headscale/` (docker-compose cho `headscale` + `derper` (tự build từ source) + `caddy`, config.yaml/derp.yaml, README hướng dẫn deploy VPS + tạo preauthkey). Ghim version client Tailscale trong `hostsetup.go` (`PinnedTailscaleVersion=1.106.3` + SHA256 lấy thật từ `pkgs.tailscale.com`, theo đúng pattern Sunshine), thêm field `TailscaleSHA256`/flag `-tailscale-sha256`. Cập nhật `CLAUDE.md`, `pc-server/README.md`, `.env.example`, `pc-agent/README.md`. Chưa đổi `proto.go` (không cần — hook `LoginServer` đã có sẵn từ trước). Chưa deploy VPS thật, chưa chạy `gofmt`/`go vet` sau đợt sửa này (2026-12-04).
- **Sửa lỗi cài Sunshine 404 trên Windows thật** (log thật 2026-12-03: `tải file: HTTP 404`): bản ghim `v2026.1128.53041` trong `hostsetup.go` **không hề tồn tại** trên GitHub — tag đó không có, và `LizardByte/Sunshine` giờ chỉ redirect 301 sang `SunshineStream/Sunshine`. Lịch sử release thật nhảy thẳng từ `v2026.914.233613` sang `v2026.1202.204451`. Đổi `PinnedSunshineVersion` → `2026.1202.222431` (bản mới nhất có PR #5737 fix pair), `DefaultSunshineMSI` → trỏ thẳng `SunshineStream/Sunshine` (không qua redirect), `DefaultSunshineSHA256` → tự tải file thật từ GitHub và tính lại SHA256 (đối chiếu đúng kích thước API trả về). `MinSunshineVersion` → `2026.1202.204451` (bản thật đầu tiên có fix, thay cho `2026.1128.40447` cũng không tồn tại). Đã sửa `CLAUDE.md` và `pc-agent/README.md` theo. Đã `gofmt`/`go vet` (cả `GOOS=windows`) qua Docker (2026-12-04).
- `pc-agent`: ghim Sunshine `v2026.1128.53041` + SHA256 thay cho `latest`; thêm `upgradeIfOld` tự cài đè khi bản đang có < `MinSunshineVersion` (`2026.1128.40447`), `stage=error` nếu vẫn còn bản cũ; xử lý `msiexec` mã 1638. Nguyên nhân: host đang chạy v2026.914.233613 bị lỗi pair (Moonlight 401). Đã `gofmt`/`go vet` (cả `GOOS=windows`) + test tạm phần so sánh phiên bản (2026-12-01).
- `pc-agent`: thêm flag `-show-creds` (mặc định `true`, giai đoạn DEV) — in user/mật khẩu quản trị Sunshine + URL web UI ra console/`agent.log` khi khởi động và khi tạo tài khoản mới; cả chế độ `-once`. Không đưa vào `HostStatus`, không gửi lên server (2026-12-01).
- Thêm phần **Windows Firewall** vào `pc-agent` (`internal/hostsetup/firewall.go` + `firewall_windows.go`): mỗi vòng `Ensure` đọc firewall; mode `auto` + admin thì tạo lại 2 rule group `pc-agent` cho port stream Sunshine và tắt rule Block nhắm vào `sunshine.exe`. Trạng thái gửi lên qua `HostStatus.Firewall` (sửa `proto.go` cả 3 project). Firewall chặn → `stage=error`. `pc-server`: `/connect` trả thêm `firewall` + hint, `detail.firewall`, và không gửi lệnh cài Tailscale khi firewall đang chặn. Đã `gofmt`/`go vet` (cả `GOOS=windows`) + test tạm cho phần so khớp rule/parse JSON; script PowerShell **chưa chạy trên Windows thật** (2026-12-01).
- Tổ chức lại code: `pc-server/main.go` (644 dòng, nhồi WebSocket+SQLite+API) và `pc-agent/main.go` (534 dòng, nhồi connection loop+command handler+các vòng thu thập) đều tách thành nhiều file theo concern trong cùng `package main` (`ws.go`/`connect.go`/`api.go` ở `pc-server`; `conn.go`/`hostloop.go`/`collectloop.go`/`outbox.go`/`pingstats.go`/`util.go` ở `pc-agent`). `pc-simulator/main.go` cũng tách nhẹ (`model.go`/`sim.go`). Không đổi hành vi, chỉ di chuyển code; đã `go build`+`go vet` (cả `GOOS=windows` cho `pc-agent`) qua container `golang:1.26-alpine` để xác nhận không vỡ gì. Thêm rule "Tổ chức code trong từng module" vào `CLAUDE.md` để giữ quy ước này về sau (2026-11-26).
- `pc-agent`: thêm log chi tiết ra console/`agent.log` khi chạy mode thường (không `-once`) — GPU/display lúc khởi động, CPU/RAM/idle/network/GPU util mỗi 15s (`metricsLoop`). Trước đây phần metrics chỉ nhét vào outbox gửi server, không server thì vô hình — giờ luôn in ra để dùng được cho test thủ công (Track A: chạy agent độc lập, không cần `pc-server`) (2026-11-26).
- Xóa ngrok khỏi dự án: `docker-compose.yml`, `.env.example`, các README, `CLAUDE.md` — chuyển sang tự port-forward/reverse proxy cổng `8080` khi cần truy cập server từ Internet (2026-11-25).
- Rà soát `CLAUDE.md` và `README.md` ở root đối chiếu với code thực tế (tên service Sunshine, URL MSI, tên trường CSRF, Docker image, Task Scheduler, chu kỳ gửi message) — khớp hoàn toàn, không cần sửa (2026-11-25).
- Thêm memory bank này + rule đọc/cập nhật trong `CLAUDE.md` (2026-11-25).

## Tiếp theo

- Cài `pc-agent` lên một PC Windows + GPU NVIDIA thật, theo dõi `C:\pc-agent\agent.log`, `sunshine-install.log`, `tailscale-install.log`.
- Với mỗi điểm chưa kiểm chứng, khi có log thật: sửa code, rồi cập nhật cả `CLAUDE.md` (bỏ khỏi danh sách "chưa kiểm chứng") và `progress.md`.
- Thuê VPS gần VN/SG, deploy `pc-server/headscale/` thật theo README, xác nhận: Caddy xin cert cho `HEADSCALE_DOMAIN` ở cổng 8443 không xung đột `derper` ở cổng 443 trên cùng VPS, `derper` tự xin Let's Encrypt thành công, agent Windows join đúng Headscale (không phải `controlplane.tailscale.com`) khi điền `TS_AUTHKEY`/`TS_LOGIN_SERVER` thật.
- Chạy `gofmt -l . && go vet ./...` (+ `GOOS=windows go vet ./...` cho `pc-agent`) sau đợt sửa Headscale — chưa chạy trong lượt vừa rồi.

## Quyết định đang mở (chưa chốt)

- Chưa có.
