# Progress

> Trạng thái từng phần. Cập nhật mỗi khi một mục đổi trạng thái — đừng để file này lệch với code thật.

## Lộ trình (đồng bộ với `CLAUDE.md` § Lộ trình)

| # | Việc | Trạng thái |
|---|---|---|
| 1 | Agent thu thập số liệu + server + báo cáo | ✅ Xong |
| 2 | Agent tự cài/cấu hình Sunshine, xác định đường kết nối, pair PIN qua API | ✅ Xong |
| 3 | Chạy thật trên PC Windows, sửa các điểm chưa kiểm chứng | ⏳ Đang làm |
| 4 | Đo đường truyền trực tiếp khách ↔ host bằng UDP (RTT, jitter, bitrate) | ⏸️ Tạm hoãn |
| 5 | Phiên thuê: khóa/mở máy, giới hạn thời gian, reset sau phiên | ⬜ Chưa bắt đầu |
| 6 | Backend Laravel: tài khoản, ví, thanh toán VietQR, tính tiền theo phút | ⬜ Chưa bắt đầu |
| 7 | Mở rộng ra tiệm net: diskless, nhiều máy một IP, chia băng thông upload | ⬜ Chưa bắt đầu |

## Những điểm chưa kiểm chứng trên Windows thật

Danh sách đầy đủ và chi tiết nằm ở `CLAUDE.md` § "Những điểm CHƯA kiểm chứng trên Windows thật" (tên service Sunshine, URL MSI, tên trường CSRF, `--creds` khi service đang chạy, `TS_UNATTENDEDMODE`, build Docker image). Khi xác nhận được điểm nào trên máy thật, sửa code trước, rồi:
1. Xóa điểm đó khỏi danh sách "chưa kiểm chứng" trong `CLAUDE.md`.
2. Ghi một dòng vào `decisions-log.md` (ngày + điều vừa xác nhận/sửa).

## Vấn đề đang theo dõi

- `terraform/` (hạ tầng AWS Singapore): **đã `apply` thật** (EC2 `i-0cbcdbf9a32781ecb`, Elastic IP `52.76.171.207`). Đã xác nhận: security group tạo đúng (sau khi sửa description bỏ dấu tiếng Việt — AWS chỉ nhận ASCII), Elastic IP gắn instance thành công. **`cloud-init.sh` bản đầu không cài được Docker** (log thật: `docker-compose-plugin` không có trong apt repo Ubuntu mặc định → cả lệnh install thất bại) — đã sửa sang dùng repo chính thức Docker, **chưa kiểm chứng bản sửa trên 1 instance mới từ đầu** (đang cài tay trên instance hiện có để không chặn tiến độ). DNS đã trỏ qua Cloudflare — phải để "DNS only", không Proxied. Deploy 2 stack đang làm.
- IP của operator để SSH vào EC2 là **IP động** (ISP nhà/mạng hiện tại), đã đổi 1 lần ngay trong buổi test đầu (`113.190.252.125` → `13.192.172.154`). Nếu lần sau không SSH được: kiểm tra lại bằng `curl ifconfig.me`, sửa `terraform/terraform.tfvars` (`allowed_ssh_cidr`), `terraform apply` lại.
- `-show-creds` đang mặc định `true` (chỉ để DEV). Trước khi phát hành cho host khác: đổi mặc định thành `false`.
- Phần Windows Firewall (`firewall_windows.go`) chưa chạy trên Windows thật.
- Tự nâng cấp Sunshine (`upgradeIfOld`) chưa chạy trên Windows thật: cần xác nhận `msiexec /i` đè được bản v2026.914 và client pair lại được 1 lần là xong.
- Mac dev chưa cài Go: build bằng Docker (`./build.sh` tự fallback) hoặc `brew install go`.
- **Lag khi stream Moonlight↔Sunshine qua Tailscale (phát hiện 2026-12-01, chưa khắc phục):** đọc log client Moonlight (macOS, `/tmp/Moonlight-*.log`) khi stream thật tới host Windows (`desktop-eekk86e`, Tailscale IP `100.127.99.121`). Kết nối Tailscale là `direct` (không qua relay DERP), nhưng `tailscale status`/ping cho RTT dao động mạnh (~5-90ms, stddev ~20-28ms, 0% mất gói ICMP) — tức đường đi qua Internet thật (không phải LAN nội bộ dù IP nội bộ trùng dạng `192.168.x.x`), không ổn định ở bitrate cao. Từ giờ stream `00:14:42` trở đi (quan sát liên tục >4 phút, chưa thấy dừng): trung bình ~1,9s/lần phải xin full IDR frame (161 lần trong 5 phút), rớt 193 frame video + rớt/hỏng audio hàng trăm lần — rất nặng, trong khi 14 phút đầu stream gần như sạch (chỉ vài lần "queue overflow"/rớt 1-2 frame rải rác mỗi 1-3 phút). Đã loại trừ: không do pc-agent (tắt agent không đổi gì, agent không nằm trên đường stream — đúng kiến trúc), không do decode (Mac dùng VideoToolbox/Metal, "Test decode successful"). Nghi ngờ chính: nghẽn băng thông/jitter trên đường WAN qua Tailscale ở bitrate 20 Mbps đang đặt, cộng thêm host không hỗ trợ "Reference frame invalidation" (Sunshine) nên mỗi lần rớt gói phải chờ full IDR (nặng) thay vì vá nhỏ. Hướng điều tra tiếp: thử giảm bitrate (~10-12 Mbps), kiểm tra tải mạng ở đầu host đúng lúc xảy ra (có tiến trình nào chiếm băng thông upload không), test lại bằng dây LAN nếu một đầu đang dùng Wi-Fi. Liên quan lộ trình mục 4 (`CLAUDE.md`) — đo đường truyền UDP trực tiếp, trước đó ghi "tạm hoãn" nhưng giờ có số liệu thật cho thấy đáng làm sớm hơn.
