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

- `-show-creds` đang mặc định `true` (chỉ để DEV). Trước khi phát hành cho host khác: đổi mặc định thành `false`.
- Phần Windows Firewall (`firewall_windows.go`) chưa chạy trên Windows thật.
- Tự nâng cấp Sunshine (`upgradeIfOld`) chưa chạy trên Windows thật: cần xác nhận `msiexec /i` đè được bản v2026.914 và client pair lại được 1 lần là xong.
- Mac dev chưa cài Go: build bằng Docker (`./build.sh` tự fallback) hoặc `brew install go`.
