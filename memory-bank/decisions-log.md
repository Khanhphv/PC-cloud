# Decisions Log

> Nhật ký các quyết định/thay đổi quan trọng theo thời gian, mới nhất lên đầu. Quyết định **thiết kế dài hạn** (giữ nguyên trừ khi được yêu cầu đổi) thì chuyển vào `CLAUDE.md` § Quyết định thiết kế, chỉ ghi ở đây một dòng trỏ tới đó.

## 2026-11-25

- Xóa ngrok khỏi dự án theo yêu cầu: bỏ service `ngrok` trong `pc-server/docker-compose.yml`, bỏ `NGROK_AUTHTOKEN` trong `.env.example`, cập nhật mọi README (root, pc-server, pc-agent, pc-simulator) và `CLAUDE.md` sang hướng dẫn tự port-forward/reverse proxy cổng `8080` khi cần truy cập từ Internet. Không đổi code Go (chỉ là docs/config); `X-Forwarded-For` ở `pc-server/main.go` giữ nguyên vì đó là xử lý chung cho reverse proxy, không riêng ngrok.
- Tạo memory bank (`memory-bank/`) + thêm rule trong `CLAUDE.md` yêu cầu luôn đọc memory bank đầu phiên làm việc và cập nhật lại sau khi có thay đổi đáng kể.
- Rà soát `CLAUDE.md`/`README.md` ở root đối chiếu code thực tế — không phát hiện sai lệch.
- Quyết định: giữ 1 git repo cho cả 3 Go module (không tách thành 3 repo riêng), vì `internal/proto/proto.go` phải sửa đồng bộ ở cả 3 nơi và dự án hiện do một người phát triển.
