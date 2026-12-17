# Active Context

> Ảnh chụp **đang làm gì ngay bây giờ** — ghi đè khi trọng tâm đổi, giữ dưới ~50 dòng (quy tắc 5, `CLAUDE.md` § Memory bank). Lịch sử: `decisions-log.md`; bản chi tiết cũ của file này: `decisions-log-archive.md` § "Bản lưu `activeContext.md` cũ".

Cập nhật lần cuối: 2026-12-17 (sau khi merge PR #1 tray, PR #2 web/pilot Nest — `main` = `6e4c09f`).

## Trọng tâm hiện tại

Pilot thuê thử (lộ trình bước 5) + chuyển server sang **`pc-server-nest`** (bước 6, `docs/web-plan.md`). Code đã đủ ở cả 2 phía: pilot C/P/A/W trên Go, T1–T10 (pilot + web 3 vai trò, SPA `/app/`) trên Nest, tray Go/Win32 cho chủ máy. **Chưa có gì chạy thật đầu-cuối**: production EC2 vẫn là server Go, Nest chưa deploy, host Windows chưa cài agent/tray bản mới, Sunshine bản vá chưa build.

## Production EC2 thực tế (kiểm tra 2026-12-17)

- **Production = Nest `main` `0737bb5` (nâng 2026-12-17 ~12:00 UTC)**: image `ghcr.io/khanhphv/pc-server-nest:sha-0737bb5`, compose `~/pc-cloud-deploy/nest-main/` (project `pc-cloud-nest-main`, `upgrade.sh` tự quay lại nếu smoke lỗi), `user 10001`, `env_file` = `nest-main/.env` (Go `.env` + Discord + `PC_CLOUD_LEGACY_PUBLIC=1`), DB vẫn là `~/PC-cloud/pc-server/data/pcdata.db` (đã thêm bảng pilot + `web_admin_accounts`). Mật khẩu `admin` đầu đã in log, **chưa đổi**. Backup trước nâng cấp: `~/pc-cloud-deploy/backups/before-nest-main-*.db`. Quay lại: `docker compose -p pc-cloud-nest-main -f nest-main/compose.yaml down && docker compose -p pc-cloud-nest -f nest-d6db80c/compose.yaml up -d`.
- Từ 2026-12-15 tới khi nâng cấp chạy Nest `d6db80c` (không pilot/web), Go đã dừng. Lúc nâng cấp không agent nào online (lần cuối 2026-12-16 21:39 UTC). Đĩa `/` còn ~1.2G (85%): có thể dọn image cũ (`pc-server-log-test`, `pc-server-*`).
- SSH: `ssh -i ~/.ssh/pc-cloud-sgp ubuntu@52.76.171.207`, Security Group chỉ mở cổng 22 cho IP cụ thể.

## Vừa làm (2026-12-17)

- **CD server Nest kiểu kéo (nhánh `feat/nest-ec2-autodeploy`, chưa merge, chưa cài lên EC2):** `pc-server-image.yml` đẩy `:main` (đã chạy thật OK); `pc-server-nest/deploy/ec2/` = systemd timer 5 phút + `autodeploy.sh`/`deploy.sh` (backup DB, smoke, HTTPS, tự quay lại). Test stub 52 pass, đã sửa theo review Opus. Sau khi merge: cài theo `deploy/ec2/README.md` § Cài.
- **Tài khoản admin username/password cho web Nest (PR #6, đã merge + deploy EC2):** thay `PC_CLOUD_ADMIN_DISCORD_ID`; mật khẩu đầu in log lần chạy đầu, bắt đổi; quên thì `docker exec pc-server-nest node dist/src/reset-admin-password.js`. Xem `decisions-log.md`.
- **Pipeline Sunshine bản vá pilot (nhánh `feat/sunshine-pilot-build`, chưa merge):** release `sunshine-pilot-v2026.1216.54335-pc1` đã có, SHA MSI ghim trong agent. `.github/workflows/sunshine-pilot-build.yml` build từ commit upstream ghim (`pc-agent/sunshine/upstream.env`, `v2026.1216.54335`) + `apply-pilot.py`, phát hành MSI ở Release repo này; agent cài đè Sunshine thiếu `PcCloudLeaseGate`; job CI `sunshine-patch`. Tag ghim cũ đã bị upstream xoá. Xem `decisions-log.md`.
- **PR #2:** P0 web/pilot trên Nest (`src/pilot/`, `src/web/`, SPA React+Vite `web/`, `migrate-go-db.ts`, `docker-compose.yml` cổng 8080). Khác Go có chủ đích — xem `decisions-log.md` 2026-12-17. `npm test` 27 pass/1 skip trong Docker `node:24`.
- **PR #1:** tray `pc-cloud-tray.exe` (Go/Win32) thay `pilot-tray.ps1`; `pc-agent.exe` build `-H windowsgui`; agent luôn ghi `pilot-status/state.json` (schema 2, `checks[]`). Chạy thật trên máy dev với state giả.
- `pc-client` đổi tên "PC Cloud" + FluentWinUI3 dark (`530dd49`); CI chuyển sang test Nest (`308cc5b`).
- Rà lại tài liệu cho AI + rút gọn memory bank; chuyển quy tắc dùng chung từ `CLAUDE.md` sang `AGENTS.md` (Codex đọc được), tách `docs/design-decisions.md` + `docs/unverified-on-windows.md`.

## Điểm chặn

- **Sunshine bản vá pilot: đã build + release, SHA đã ghim.** Còn: merge PR, phát hành agent mới, thử cài đè trên host thật (`/serverinfo` có gate). Chặn V04.
- **Discord app thật:** đã có `DISCORD_CLIENT_ID`/`SECRET` (máy dev + `~/pc-cloud-deploy/nest-main/.env` trên EC2). Còn thiếu: xác nhận khai báo 2 redirect `http://127.0.0.1:47831/discord/callback` + `https://server.pc-cloud.vsharp.net:8443/pilot/callback` trên Developer Portal.
- Agent Windows thật chưa xác nhận trỏ `wss://server.pc-cloud.vsharp.net:8443/ws` (không có WSS thì không relay PIN).

## Tiếp theo

0. Merge `feat/nest-ec2-autodeploy` → cài autodeploy lên EC2 (cần operator đồng ý: đổi production), dọn image Go cũ cho đủ đĩa.
1. Merge `feat/sunshine-pilot-build` → phát hành agent mới → thử cài đè Sunshine trên host pilot (`pc-agent/sunshine/README.md`).
2. Đăng nhập `/app/login` bằng `admin`, đổi mật khẩu; test agent/tray/client thật với Nest `main` trên production (đăng nhập Discord, liên kết PC, relay PIN).
3. Cài agent + tray bản mới lên host qua `install-release.ps1`/`install-agent.bat` (host cũ chỉ có tray khi chạy lại bộ cài — auto-update chỉ thay `pc-agent.exe`).
4. Nghiệm thu pilot V02–V05 (`docs/pilot-windows-run.md`).
5. Rà UI `pc-client` dưới FluentWinUI3 (Settings, PcView, dialog).

## Việc nhỏ còn treo

- `pc-agent/pc-agent-windows-x64.zip` đang được track trong git (artifact build, nên bỏ khỏi repo + `.gitignore`).
- Field `CanUpdate` lệch giữa `pc-simulator/internal/proto/proto.go` và 2 bản còn lại.
- `pc-server/dashboard.go` lệch `gofmt` (Go cũ, không còn CI).
- Vài chỗ trong `pccloudclient.cpp` chỉ check `reply->error()`, không check `HttpStatusCodeAttribute`.
- `Ensure()` (pc-agent) giữ `m.mu` lâu (~35s thêm) có thể làm `Pair()` trễ.
- Headscale: `HEADSCALE_CLIENT_API_KEY` hết hạn ~2027-03-10; chưa có ACL cho user `pccloud-client`.
- `-show-creds` mặc định `true` — đổi `false` trước khi đưa host khác dùng.

## Quyết định đang mở

- License GPL-3.0 của `pc-client` — phải quyết trước khi phát hành cho khách (bước 6/7).
- Timeout chờ hình 120s của pilot chưa chốt (V04).
