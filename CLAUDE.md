# CLAUDE.md — PC Cloud

Toàn bộ quy tắc dùng chung cho mọi AI agent (Claude Code, Codex) nằm ở `AGENTS.md` — memory bank, quy trình làm việc, unit test, cấu trúc, kiến trúc, lệnh, lộ trình:

@AGENTS.md

Phần dài, đọc khi việc đang làm cần: `docs/design-decisions.md` (quyết định thiết kế phải giữ), `docs/unverified-on-windows.md` (điểm chưa kiểm chứng trên Windows thật).

## Riêng cho Claude Code

- **Không viết quy tắc dùng chung vào file này** — Codex không đọc `CLAUDE.md`. Quy tắc mới cho mọi agent thì sửa `AGENTS.md` (giữ dưới 32 KiB, phần dài đưa sang `docs/`); file này chỉ giữ điều chỉ Claude Code dùng.
- Việc lớn, bước 7 (review độc lập): tạo subagent dùng model **Opus** review toàn bộ thay đổi, rồi báo kết quả cho người dùng.
- Lập kế hoạch việc lớn: dùng chế độ Plan.
- Máy dev Windows này test được cả 4 module tại chỗ bằng `python scripts/check.py` (có Node 24 cài qua winget, Qt `F:\Qt\6.12.1`, MSVC Build Tools). `node` trong PATH vẫn là bản 20, đừng gọi `npm test` trực tiếp.

## Tham chiếu cũ "xem CLAUDE.md § ..." trong comment code

Trước 2026-12-17 mọi quy tắc nằm ở file này; comment code cũ vẫn trỏ về đây. Ánh xạ:

| Tham chiếu cũ | Giờ ở |
|---|---|
| § Tổ chức code, § Kiến trúc, § Lộ trình, quy trình "việc lớn" | `AGENTS.md` (cùng tên mục) |
| § Quyết định thiết kế, "log tập trung", "Hạ tầng Singapore", OS hỗ trợ | `docs/design-decisions.md` |
| § "chưa kiểm chứng" | `docs/unverified-on-windows.md` |

Khi sửa file có comment kiểu này thì tiện tay đổi sang chỗ mới.
