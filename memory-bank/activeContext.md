# Active Context

> File này mô tả **đang làm gì ngay bây giờ**. Luôn là nguồn thông tin mới nhất — ghi đè khi trọng tâm đổi, không tích lũy lịch sử (lịch sử nằm ở `decisions-log.md`).

## Trọng tâm hiện tại

Bước 3 trong lộ trình (xem `CLAUDE.md` § Lộ trình): **chạy thật trên PC Windows**, xác nhận/sửa các điểm trong `CLAUDE.md` § "Những điểm CHƯA kiểm chứng trên Windows thật".

## Vừa làm

- Xóa ngrok khỏi dự án: `docker-compose.yml`, `.env.example`, các README, `CLAUDE.md` — chuyển sang tự port-forward/reverse proxy cổng `8080` khi cần truy cập server từ Internet (2026-11-25).
- Rà soát `CLAUDE.md` và `README.md` ở root đối chiếu với code thực tế (tên service Sunshine, URL MSI, tên trường CSRF, Docker image, Task Scheduler, chu kỳ gửi message) — khớp hoàn toàn, không cần sửa (2026-11-25).
- Thêm memory bank này + rule đọc/cập nhật trong `CLAUDE.md` (2026-11-25).

## Tiếp theo

- Cài `pc-agent` lên một PC Windows + GPU NVIDIA thật, theo dõi `C:\pc-agent\agent.log`, `sunshine-install.log`, `tailscale-install.log`.
- Với mỗi điểm chưa kiểm chứng, khi có log thật: sửa code, rồi cập nhật cả `CLAUDE.md` (bỏ khỏi danh sách "chưa kiểm chứng") và `progress.md`.

## Quyết định đang mở (chưa chốt)

- Chưa có.
