# Progress

> Trạng thái từng phần. Cập nhật mỗi khi một mục đổi trạng thái — đừng để file này lệch với code thật.

## Lộ trình (đồng bộ với `AGENTS.md` § Lộ trình)

| # | Việc | Trạng thái |
|---|---|---|
| 1 | Agent thu thập số liệu + server + báo cáo | ✅ Xong |
| 2 | Agent tự cài/cấu hình Sunshine, xác định đường kết nối, pair PIN qua API | ✅ Xong |
| 3 | Chạy thật trên PC Windows, sửa các điểm chưa kiểm chứng | ⏳ Đang làm |
| 4 | Đo đường truyền trực tiếp khách ↔ host bằng UDP (RTT, jitter, bitrate) | ⏸️ Tạm hoãn |
| 5 | Phiên thuê: khóa/mở máy, giới hạn thời gian, reset sau phiên | ⏳ Pilot đã code (Go + Nest + agent + client), chờ nghiệm thu V02–V05 |
| 6 | Backend NestJS + web quản trị: tài khoản, ví, thanh toán VietQR, tính tiền theo phút (`docs/web-plan.md`) | ⏳ P0 (T1–T10) đã code + test tự động, production từ 2026-12-17. P1 thanh toán (`docs/payments-plan.md`) đã merge (PR #23, phí `fee_rates` PR #25) và **đã bật trên production 2026-12-22**, chưa có giao dịch thật; app `pc-client-v0.4.0` đã build MSVC qua workflow release. Chưa có gì chạy với agent/client Windows thật |
| 7 | Mở rộng ra tiệm net: diskless, nhiều máy một IP, chia băng thông upload | ⬜ Chưa bắt đầu |

## Trạng thái từng thành phần

| Thành phần | Trạng thái |
|---|---|
| `pc-server-nest` | Server chính, có CI, **production trên EC2 (autodeploy từ `main`)**. Đủ API client/admin, cập nhật (tự đọc GitHub Releases, `/download/*`), pilot, web 3 vai trò (SPA `/app/`), kích hoạt agent bằng Discord (token riêng từng máy, không còn `AGENT_TOKEN`). |
| `pc-server` (Go) | Đã dừng trên EC2 (Nest thay từ 2026-12-15/17). Không còn CI. |
| `pc-agent` + tray | Bản mới nhất `pc-agent-v0.5.2` (2026-12-22, domain `pc-gaming.cloud` không cổng; chưa cài thử trên host thật) (kích hoạt Discord, tray tự cập nhật cùng agent). Host `desktop-bkvhgv2` (RTX 5070) còn bản cũ, phải cài lại bằng `PCCloudAgentSetup.cmd`. |
| `pc-client` | "PC Cloud" `v0.4.0` (2026-12-22): domain mới, ví, nạp QR, chọn thời lượng, thuê trả tiền; trước đó `v0.3.x`: nhớ đăng nhập 30 ngày, thẻ PC, nhắc giờ trong stream, Kết thúc phiên, tiếng Việt mặc định, cập nhật nền. Build Windows qua Actions. Chưa thử trên máy khách thật. |
| Hạ tầng | EC2 Singapore (Terraform) + Headscale/derper/Caddy đã deploy, verify từ ngoài. |
| Pilot | Code xong, đã merge và phát hành: `pc-agent-v0.5.2` ghim SHA của `sunshine-pilot-v2026.1216.54335-pc1`. Còn: thử cài đè trên host thật rồi nghiệm thu V02–V05 (`docs/pc-cloud-pilot-tasks.md`). PC tự dọn sau phiên: code xong 2026-12-26, chưa phát hành, chưa thử trên Windows. |

## Những điểm chưa kiểm chứng trên Windows thật

Danh sách đầy đủ và chi tiết nằm ở `docs/unverified-on-windows.md` (tên service Sunshine, URL MSI, tên trường CSRF, `--creds` khi service đang chạy, `TS_UNATTENDEDMODE`, pilot/tray/Nest...). Khi xác nhận được điểm nào trên máy thật, sửa code trước, rồi:
1. Xóa điểm đó khỏi danh sách "chưa kiểm chứng" trong `docs/unverified-on-windows.md`.
2. Ghi một dòng vào `decisions-log.md` (ngày + điều vừa xác nhận/sửa).

## Vấn đề đang theo dõi

- **Vòng đời app (2026-12-24, `feat/app-lifecycle`):** code xong, chờ CI Windows và merge. Còn thiếu so với quy trình phát hành chuẩn: chữ ký số cho exe/MSI (cần mua chứng thư), test giao diện web tự động, nghiệm thu trên máy thật.
- **Bỏ `:8443` (2026-12-22) — xong, đã lên production:** Caddy nghe 443 cho 4 hostname (domain gốc = trang giới thiệu, `server.` = web `/app/`+API+WS), derper plain HTTP sau Caddy, 8443 giữ song song cho bản cũ; default agent/client/deploy/docs đã bỏ cổng (PR #25). Kiểm từ ngoài: 4 host 200 qua 443, 8443 còn chạy, redirect Discord không cổng. Chưa xác nhận: DERP qua Caddy (`tailscale netcheck`), `TS_LOGIN_SERVER`, biến GitHub. Agent/client bản mới đã phát hành (`pc-agent-v0.5.2`, `pc-client-v0.4.0`). Còn: webhook SePay Gửi thử, cài lại trên máy thật, node Tailscale cũ join lại, rồi mới bỏ 8443 — `activeContext.md` § Tiếp theo.
- **Thanh toán đã bật trên production (2026-12-22) khi chưa đủ 4 điều kiện của `docs/payments.md`** (người dùng quyết). Đã xong: vá bảo mật (PR #23), cổng 8080 đóng (`terraform apply`), bộ `deploy/ec2` cài lại trên EC2 (2026-12-23). **Chưa:** mật khẩu `admin` chưa đổi, `enc_sessions` chưa kiểm trên GPU thật, chưa hỏi pháp lý ví trả trước. **Backup ngoài EC2 đã bỏ hẳn** (người dùng quyết 2026-12-23): DB chỉ có trên ổ EC2 + bản `before-deploy-*` cùng ổ.
- **Tray `pc-cloud-tray.exe` + agent build GUI (2026-12-17):** mới chạy thật trên máy dev với `state.json` giả. Cần cài thật trên host qua `install-release.ps1` (nâng cấp từ máy đang chạy `pilot-tray.ps1`) và `install-agent.bat`, xác nhận icon/menu/balloon và agent tự cập nhật sang bản GUI. Host cũ chỉ có tray mới khi chạy lại bộ cài (auto-update chỉ thay `pc-agent.exe`; `pc-cloud-tray.exe` cũng chưa nằm trong release descriptor ký số).
- `terraform/` (hạ tầng AWS Singapore): **đã `apply` thật** (EC2 `i-0cbcdbf9a32781ecb`, Elastic IP `52.76.171.207`). Đã xác nhận: security group tạo đúng (sau khi sửa description bỏ dấu tiếng Việt — AWS chỉ nhận ASCII), Elastic IP gắn instance thành công. `cloud-init.sh` bản sửa (dùng repo chính thức Docker) đã cài Docker thành công tay trên instance hiện có — **vẫn chưa kiểm chứng chạy tự động từ đầu** (chưa `destroy`+`apply` lại 1 instance mới để xác nhận `cloud-init.sh` tự chạy đúng không cần can thiệp tay). DNS đã trỏ qua Cloudflare, "DNS only" (không Proxied) — xác nhận đúng vì derper tự xin cert LE thành công.
- **Stack `pc-server/headscale/` (`headscale`+`derper`+`caddy`) đã deploy thật + verify xong từ bên ngoài (2026-12-05) — xong, hết "chưa kiểm chứng".** `curl` từ máy ngoài VPS xác nhận `https://headscale.pc-cloud.vsharp.net:8443/health` → `200` và `https://derp.pc-cloud.vsharp.net/` → trang debug derper, cert Let's Encrypt hợp lệ cả 2. Chi tiết các lỗi thật đã sửa: xem `decisions-log-archive.md` mục 2026-12-05. Sơ đồ cổng (derper 443+3478/udp, Headscale qua Caddy 8443, Caddy ACME HTTP-01 ở 80) đã xác nhận không xung đột.
- **Deploy stack `pc-server/` trên cùng EC2: đã deploy thật + verify xong từ ngoài (2026-12-05) — xong.** Headscale có user `pccloud` + 1 preauth key tĩnh tái sử dụng (hạn 1 năm) đã điền vào `.env`. Headscale user `pccloud-client` (id 2) cho client. **Còn lại: agent Windows trỏ `wss://...:8443/ws`** — xem `activeContext.md`.
- IP của operator để SSH vào EC2 là **IP động** (ISP nhà/mạng hiện tại), đã đổi 1 lần ngay trong buổi test đầu (`113.190.252.125` → `13.192.172.154`). Nếu lần sau không SSH được: kiểm tra lại bằng `curl ifconfig.me`, sửa `terraform/terraform.tfvars` (`allowed_ssh_cidr`), `terraform apply` lại.
- Phần Windows Firewall (`firewall_windows.go`) chưa chạy trên Windows thật.
- **Log tập trung từ `pc-agent`/`pc-client` lên `pc-server` (thêm 2026-12-13, xem `docs/design-decisions.md`): chỉ verify bằng UT + `pc-simulator` + Qt Test, chưa có agent Windows/`pc-client` thật gửi log qua.**
- Tự nâng cấp Sunshine (`upgradeIfOld`) chưa chạy trên Windows thật: cần xác nhận `msiexec /i` đè được bản v2026.914 và client pair lại được 1 lần là xong.
- Máy dev hiện là Windows: Go 1.27.5 + Docker Desktop, Qt `F:\Qt\6.12.1`, Node 24 cài qua winget (`node` trong PATH vẫn là 20). Test cả 4 module tại chỗ: `python scripts/check.py`.
- **Lag khi stream Moonlight↔Sunshine qua Tailscale (phát hiện 2026-12-01, chưa khắc phục):** đọc log client Moonlight (macOS, `/tmp/Moonlight-*.log`) khi stream thật tới host Windows (`desktop-eekk86e`, Tailscale IP `100.127.99.121`). Kết nối Tailscale là `direct` (không qua relay DERP), nhưng `tailscale status`/ping cho RTT dao động mạnh (~5-90ms, stddev ~20-28ms, 0% mất gói ICMP) — tức đường đi qua Internet thật (không phải LAN nội bộ dù IP nội bộ trùng dạng `192.168.x.x`), không ổn định ở bitrate cao. Từ giờ stream `00:14:42` trở đi (quan sát liên tục >4 phút, chưa thấy dừng): trung bình ~1,9s/lần phải xin full IDR frame (161 lần trong 5 phút), rớt 193 frame video + rớt/hỏng audio hàng trăm lần — rất nặng, trong khi 14 phút đầu stream gần như sạch (chỉ vài lần "queue overflow"/rớt 1-2 frame rải rác mỗi 1-3 phút). Đã loại trừ: không do pc-agent (tắt agent không đổi gì, agent không nằm trên đường stream — đúng kiến trúc), không do decode (Mac dùng VideoToolbox/Metal, "Test decode successful"). Nghi ngờ chính: nghẽn băng thông/jitter trên đường WAN qua Tailscale ở bitrate 20 Mbps đang đặt, cộng thêm host không hỗ trợ "Reference frame invalidation" (Sunshine) nên mỗi lần rớt gói phải chờ full IDR (nặng) thay vì vá nhỏ. Hướng điều tra tiếp: thử giảm bitrate (~10-12 Mbps), kiểm tra tải mạng ở đầu host đúng lúc xảy ra (có tiến trình nào chiếm băng thông upload không), test lại bằng dây LAN nếu một đầu đang dùng Wi-Fi. Liên quan lộ trình mục 4 (`AGENTS.md`) — đo đường truyền UDP trực tiếp, trước đó ghi "tạm hoãn" nhưng giờ có số liệu thật cho thấy đáng làm sớm hơn.

- **Cập nhật Windows x64:** đã triển khai workflow bản phát hành ký Ed25519, menu cập nhật client, hàng đợi và rollback agent, trang quản trị và ngưỡng phiên bản cho luồng PC Cloud. Khóa phát hành và HTTPS/WSS đã có (release ký Ed25519 qua `pc-cloud-release.yml`, server tự đọc GitHub Releases). Còn: kiểm thử nâng cấp đầu-cuối trên Windows thật (agent tự cập nhật, client cập nhật nền).
