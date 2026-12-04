# Decisions Log

> Nhật ký các quyết định/thay đổi quan trọng theo thời gian, mới nhất lên đầu. Quyết định **thiết kế dài hạn** (giữ nguyên trừ khi được yêu cầu đổi) thì chuyển vào `CLAUDE.md` § Quyết định thiết kế, chỉ ghi ở đây một dòng trỏ tới đó.

## 2026-12-04

- **Chuyển sang self-hosted Headscale thay Tailscale cloud làm control-plane NAT traversal** — quyết định dài hạn, đã chuyển vào `CLAUDE.md` § Quyết định thiết kế (bullet "Control-plane NAT traversal"). 3 lý do: tránh ràng buộc ToS/giới hạn tài khoản của Tailscale Inc., tự kiểm soát vị trí DERP relay (đặt gần VN/SG) để ổn định ping khi stream phải fallback khỏi P2P trực tiếp, và vẫn giữ nguyên client Tailscale (không đổi sang Nebula/Netbird/Netmaker) vì NAT traversal/hole-punching của Tailscale trưởng thành nhất với CGNAT phổ biến ở ISP Việt Nam. Code hook (`TailscaleSetup.LoginServer`, flag `-ts-login-server`) đã có sẵn từ trước — việc làm thêm: hạ tầng tự host (`pc-server/headscale/`: Headscale + derper + Caddy, chạy VPS riêng gần VN/SG), ghim version+SHA256 client Tailscale (`v1.106.3`, giống cách ghim Sunshine), viết docs. Pre-auth key dùng 1 key tĩnh tái sử dụng (đủ quy mô hiện tại). Chưa đụng tới vấn đề lag Tailscale ở mục 2026-12-01 dưới — đó là vấn đề riêng, không do đổi control-plane giải quyết được.
- **Phát hiện từ log thật trên Windows:** agent báo `sunshine: tải ... cài Sunshine lỗi: tải file: HTTP 404` ngay khi khởi động. Nguyên nhân: bản Sunshine ghim ngày 2026-12-01 (`v2026.1128.53041`, xem mục 2026-12-01 dưới) **chưa bao giờ tồn tại** trên GitHub — không có tag đó, và repo `LizardByte/Sunshine` giờ chỉ redirect 301 sang `SunshineStream/Sunshine` (đã đổi tên org). `MinSunshineVersion` ghim cùng lúc (`2026.1128.40447`) cũng không tồn tại. Đã sửa: ghim lại `PinnedSunshineVersion=2026.1202.222431`, `MinSunshineVersion=2026.1202.204451` (bản thật đầu tiên chứa PR #5737), `DefaultSunshineMSI` trỏ thẳng `SunshineStream/Sunshine`, `DefaultSunshineSHA256` tự tải file thật rồi tính lại (không còn khớp SHA256 cũ — SHA256 cũ cũng không kiểm được vì file chưa từng tồn tại, dù quyết định 2026-12-01 ghi "SHA256 đã kiểm từ GitHub"). Bài học: không ghi "đã kiểm từ GitHub" cho phiên bản MSI ghim nếu chưa thực sự tải file đó về và đối chiếu SHA256 — xem `CLAUDE.md` § "Những điểm CHƯA kiểm chứng trên Windows thật".

## 2026-12-01

- Đọc log Moonlight client (macOS) khi stream thật qua Tailscale tới host Windows: phát hiện đợt lag nặng liên tục (>4 phút, chưa dừng khi quan sát) từ giờ stream `00:14:42` — ~1,9s/lần phải xin full IDR, rớt hàng trăm frame video+audio. Tailscale là `direct` (không relay) nhưng RTT qua WAN jitter cao (~20-28ms stddev, đỉnh ~90ms). Loại trừ nguyên nhân pc-agent (tắt agent không đổi gì) và decode (Mac hardware decode ổn). Nghi ngờ chính: nghẽn băng thông/jitter WAN ở bitrate 20Mbps + host không hỗ trợ reference-frame-invalidation. Xem chi tiết `progress.md` § Vấn đề đang theo dõi.
- Lỗi Moonlight 401 "Certificate verification failed" trên máy khách, Sunshine log "Client certificate identity is not enabled": do Sunshine v2026.914.233613 (agent cài qua link `latest`) thêm bản ghi trùng cert mỗi lần pair lại rồi từ chối client. Sửa ở Sunshine #5737 (từ v2026.1128.40447). Agent: ghim MSI v2026.1128.53041 + SHA256, tự nâng cấp khi bản đang có < `MinSunshineVersion` — xem `CLAUDE.md` § Quyết định thiết kế.
- Giai đoạn DEV: cho phép in mật khẩu quản trị Sunshine ra log cục bộ trên host (flag `-show-creds`, mặc định `true`). Nguyên tắc "mật khẩu không rời máy host" vẫn giữ: không gửi lên server.
- Agent tự quản Windows Firewall cho Sunshine — xem `CLAUDE.md` § Quyết định thiết kế (group `pc-agent`, không mở web UI, chỉ tắt chứ không xóa rule Block). Server không gửi lệnh Tailscale khi firewall host đang chặn, vì Tailscale cũng đi qua firewall đó.

## 2026-11-26

- Tách `pc-server/main.go` và `pc-agent/main.go` (đang dồn hết logic vào 1 file) thành nhiều file theo concern, cùng `package main`, không đổi hành vi. Tách nhẹ `pc-simulator/main.go` tương tự. Thêm rule vào `CLAUDE.md` § "Tổ chức code trong từng module" — xem đó để biết quy ước (file-per-concern trong `package main`, chỉ tách `internal/` package khi dùng lại được hoặc cần build riêng theo OS).

## 2026-11-25

- Xóa ngrok khỏi dự án theo yêu cầu: bỏ service `ngrok` trong `pc-server/docker-compose.yml`, bỏ `NGROK_AUTHTOKEN` trong `.env.example`, cập nhật mọi README (root, pc-server, pc-agent, pc-simulator) và `CLAUDE.md` sang hướng dẫn tự port-forward/reverse proxy cổng `8080` khi cần truy cập từ Internet. Không đổi code Go (chỉ là docs/config); `X-Forwarded-For` ở `pc-server/main.go` giữ nguyên vì đó là xử lý chung cho reverse proxy, không riêng ngrok.
- Tạo memory bank (`memory-bank/`) + thêm rule trong `CLAUDE.md` yêu cầu luôn đọc memory bank đầu phiên làm việc và cập nhật lại sau khi có thay đổi đáng kể.
- Rà soát `CLAUDE.md`/`README.md` ở root đối chiếu code thực tế — không phát hiện sai lệch.
- Quyết định: giữ 1 git repo cho cả 3 Go module (không tách thành 3 repo riêng), vì `internal/proto/proto.go` phải sửa đồng bộ ở cả 3 nơi và dự án hiện do một người phát triển.
