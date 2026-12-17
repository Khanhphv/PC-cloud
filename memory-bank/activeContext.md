# Active Context

> Ảnh chụp **đang làm gì ngay bây giờ** — ghi đè khi trọng tâm đổi, giữ dưới ~50 dòng (quy tắc 5, `CLAUDE.md` § Memory bank). Lịch sử: `decisions-log.md`; bản chi tiết cũ của file này: `decisions-log-archive.md` § "Bản lưu `activeContext.md` cũ".

Cập nhật lần cuối: 2026-12-18 (nhánh `feat/agent-enroll`: kích hoạt agent bằng Discord + rà UX client).

## Trọng tâm hiện tại

Pilot thuê thử (lộ trình bước 5) + chuyển server sang **`pc-server-nest`** (bước 6, `docs/web-plan.md`). Code đã đủ ở cả 2 phía: pilot C/P/A/W trên Go, T1–T10 (pilot + web 3 vai trò, SPA `/app/`) trên Nest, tray Go/Win32 cho chủ máy. **Chưa có gì chạy thật đầu-cuối**: production EC2 vẫn là server Go, Nest chưa deploy, host Windows chưa cài agent/tray bản mới, Sunshine bản vá chưa build.

## Production EC2 thực tế (kiểm tra 2026-12-17)

- **Production = Nest `:main`, tự deploy (từ 2026-12-17 16:11 UTC)**: systemd timer `pc-server-autodeploy.timer` mỗi 5 phút, code ở `~/pc-cloud-deploy/current/` (compose project `pc-cloud-server`, container `pc-server-nest`, `user 10001`, `.env` chép từ `nest-main/.env`). Đang chạy image build từ `e9591cc` (code server = `0737bb5`). Log: `journalctl -u pc-server-autodeploy`; tạm dừng: `sudo systemctl stop pc-server-autodeploy.timer`. Bản trước giữ tag `pc-server-nest-local:previous`, backup DB `~/pc-cloud-deploy/backups/before-deploy-*.db`. DB vẫn là `~/PC-cloud/pc-server/data/pcdata.db`. Mật khẩu `admin` đầu đã in log, **chưa đổi**. `nest-main/`, `nest-d6db80c/` là bộ tay cũ, không dùng nữa.
- Từ 2026-12-15 tới khi nâng cấp chạy Nest `d6db80c` (không pilot/web), Go đã dừng. Lúc nâng cấp không agent nào online (lần cuối 2026-12-16 21:39 UTC). Đã dọn `pc-server-log-test` + tag Go release/rollback, đĩa `/` còn ~1.7G (79%); giữ `pc-server-server:latest` (container Go đã dừng) và `pc-server-nest:d6db80c`.
- SSH: `ssh -i ~/.ssh/pc-cloud-sgp ubuntu@52.76.171.207`, Security Group chỉ mở cổng 22 cho IP cụ thể.

## Vừa làm (2026-12-17 → 18)

- **Nhánh `feat/agent-enroll` (Claude, 2026-12-18): rà UX chủ máy + người thuê, code xong A1–D1, đang review Opus + chờ CI client.** Chủ máy: không còn `AGENT_TOKEN`, cài bằng `PCCloudAgentSetup.cmd` → tray tự mở trang kích hoạt Discord → token máy 24h tự gia hạn; web Chủ máy có hướng dẫn 3 bước, tải bộ cài (`/download/agent-setup`), Gỡ máy; tray tự cập nhật cùng agent (nhúng trong gói agent). Server tự đọc GitHub Releases (kiểm chữ ký). Người thuê: nhớ đăng nhập 30 ngày (DPAPI), thẻ PC, nhắc giờ khi stream + Ctrl+Alt+Shift+T, Kết thúc phiên, Tailscale báo trước UAC/hỏi khi đang ở mạng khác, mặc định tiếng Việt, cập nhật nền. Sau đó: merge (autodeploy Nest), release `pc-agent-v0.5.0` + `pc-client-v0.3.0`, người dùng xoá `AGENT_TOKEN` khỏi `.env` EC2. Agent ≤ v0.4.0 không kết nối được nữa (phải cài lại).
- **Đã release `pc-agent-v0.4.0` + `pc-client-v0.2.0`** (GitHub Release, ký bằng khoá Ed25519 mới). Chưa cài lên host/máy khách; server chưa cấu hình `PC_CLOUD_UPDATE_KEY`/`RELEASE_CATALOG`. Xem `decisions-log.md` 2026-12-18.
- **Đăng ký tự do cho người thuê (`PC_CLOUD_OPEN_SIGNUP`, mặc định tắt), nhánh `feat/nest-open-signup`, PR mở, chưa merge.** Ai đăng nhập Discord cũng thuê được, 1 lượt thử/tài khoản. `npm test` 32 pass trong Docker `node:24`. EC2: đã thêm `PC_CLOUD_OPEN_SIGNUP=1` vào `~/pc-cloud-deploy/current/.env` (backup `.env.bak-20261217171808`), có hiệu lực khi code này lên `main` và autodeploy chạy. Cloudscape đã merge (PR #10) + deploy 17:14 UTC. Xem `decisions-log.md` 2026-12-18.
- **CD server Nest kiểu kéo (PR #8 đã merge, đã cài + bật trên EC2):** `pc-server-image.yml` đẩy `:main`, timer EC2 tự deploy (backup DB, smoke, HTTPS, tự quay lại). Lần deploy thật đầu tiên 16:11 UTC OK (~2s gián đoạn). Cách vận hành: `pc-server-nest/deploy/ec2/README.md`.
- **Tài khoản admin username/password cho web Nest (PR #6, đã merge + deploy EC2):** thay `PC_CLOUD_ADMIN_DISCORD_ID`; mật khẩu đầu in log lần chạy đầu, bắt đổi; quên thì `docker exec pc-server-nest node dist/src/reset-admin-password.js`. Xem `decisions-log.md`.
- **Pipeline Sunshine bản vá pilot (nhánh `feat/sunshine-pilot-build`, chưa merge):** release `sunshine-pilot-v2026.1216.54335-pc1` đã có, SHA MSI ghim trong agent. `.github/workflows/sunshine-pilot-build.yml` build từ commit upstream ghim (`pc-agent/sunshine/upstream.env`, `v2026.1216.54335`) + `apply-pilot.py`, phát hành MSI ở Release repo này; agent cài đè Sunshine thiếu `PcCloudLeaseGate`; job CI `sunshine-patch`. Tag ghim cũ đã bị upstream xoá. Xem `decisions-log.md`.
- **PR #2:** P0 web/pilot trên Nest (`src/pilot/`, `src/web/`, SPA React+Vite `web/`, `migrate-go-db.ts`, `docker-compose.yml` cổng 8080). Khác Go có chủ đích — xem `decisions-log.md` 2026-12-17. `npm test` 27 pass/1 skip trong Docker `node:24`.
- **Web `/app/` chuyển sang Cloudscape (giao diện kiểu AWS Console, dark), đã merge (PR #10) và tự deploy lên production 2026-12-17 17:14 UTC.** `npm test` 32/32 pass (Docker `node:24`, gồm test đăng ký tự do); đã chạy thử local các trang đăng nhập, đổi mật khẩu, Quản trị (desktop + mobile, font qua CSP OK). Trang Chủ máy/Người thuê chưa thử thật (cần tài khoản Discord có vai trò). Image `golang:1.26` (Debian) trên máy dev bị hỏng, build simulator bằng `golang:1.26-alpine`. Xem `decisions-log.md`.

## Điểm chặn

- **Sunshine bản vá pilot: đã build + release, SHA đã ghim.** Còn: merge PR, phát hành agent mới, thử cài đè trên host thật (`/serverinfo` có gate). Chặn V04.
- **Discord app thật:** đã có `DISCORD_CLIENT_ID`/`SECRET` (máy dev + `~/pc-cloud-deploy/nest-main/.env` trên EC2). Còn thiếu: xác nhận khai báo 2 redirect `http://127.0.0.1:47831/discord/callback` + `https://server.pc-cloud.vsharp.net:8443/pilot/callback` trên Developer Portal.
- Agent Windows thật chưa xác nhận trỏ `wss://server.pc-cloud.vsharp.net:8443/ws` (không có WSS thì không relay PIN).

## Tiếp theo

1. Thử cài agent `v0.4.0` (đã gồm Sunshine bản vá) → cài đè Sunshine trên host pilot (`pc-agent/sunshine/README.md`).
2. Đăng nhập `/app/login` bằng `admin`, đổi mật khẩu; test agent/tray/client thật với Nest `main` trên production (đăng nhập Discord, liên kết PC, relay PIN).
3. Cài agent bản mới lên host bằng `PCCloudAgentSetup.cmd` (agent ≤ v0.4.0 phải cài lại: không còn token chung), kích hoạt bằng Discord trên tray.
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
