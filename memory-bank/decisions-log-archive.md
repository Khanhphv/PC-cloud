# Decisions Log — Archive

> Các mục cũ chuyển ra từ `decisions-log.md` khi file chính vượt ngưỡng ~60-80 dòng (xem `CLAUDE.md` § Memory bank, quy tắc 4). Không còn ai cần tra nhanh — chỉ đọc khi phải tra lịch sử cũ.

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
