# Active Context

> Ảnh chụp **đang làm gì ngay bây giờ** — ghi đè khi trọng tâm đổi, giữ dưới ~50 dòng (quy tắc 5, `CLAUDE.md` § Memory bank). Lịch sử: `decisions-log.md`; bản chi tiết cũ của file này: `decisions-log-archive.md` § "Bản lưu `activeContext.md` cũ".

Cập nhật lần cuối: 2026-12-22 (phase thanh toán, P1–P7 code xong trên nhánh `feat/payments`; đổi domain sang `pc-gaming.cloud` và bỏ `:8443` trên nhánh `feat/fee-rates`).

## Trọng tâm hiện tại

Pilot thuê thử (lộ trình bước 5) + chuyển server sang **`pc-server-nest`** (bước 6, `docs/web-plan.md`). Code đã đủ ở cả 2 phía: pilot C/P/A/W trên Go, T1–T10 (pilot + web 3 vai trò, SPA `/app/`) trên Nest, tray Go/Win32 cho chủ máy. **Chưa có gì chạy thật đầu-cuối**: production EC2 đã chạy Nest (mục dưới), nhưng host Windows chưa cài agent/tray bản mới và Sunshine bản vá (đã build) chưa thử trên host thật.

**Đang code: thanh toán** (`docs/payments-plan.md`, nhánh `feat/payments`, làm liền P5–P7, mỗi task có subagent review rồi sửa; không push, không merge khi chưa hỏi). P1 (sổ cái, ví), P2 (webhook SePay, đối soát, QR), P3 (giữ tiền, chốt tiền, tự kết thúc khi khách đã thoát), P4 (API web 3 vai trò), P5 (web) đã xong và đã review; mới test với SePay và agent giả, chưa push. P6 (ví, thuê trả tiền, nhịp báo trong app) code xong, Qt Test pass trên Mac; **chưa build MSVC, chưa chạy Windows** (CI chỉ chạy khi push). P7 (backup hằng ngày, `docs/payments.md`, vá bảo mật) code xong. Review từng phần và review tổng đã xong, lỗi đã sửa. Phí nền tảng đã chốt mặc định **1%** (2026-12-22). **Người dùng quyết bật thanh toán trên production ngay, bỏ qua checklist 5 điều của `docs/payments.md`** (chưa có phiên thật, chưa backup ngoài, chưa đổi mật khẩu admin). Đã làm 2026-12-22 (Claude): `feat/payments` đã merge (PR #23) và production chạy bản đó; bộ script `deploy/ec2` mới đã cài trên EC2 (`apply-env.sh`, `backup.sh`, unit backup chưa bật), rclone đã cài nhưng chưa `rclone config`; `.env` đã thêm khối thanh toán với `PC_CLOUD_PAYMENTS=0`, phí `=1`, các khóa SePay/tài khoản ngân hàng **trống chờ người dùng tự điền** (bản cũ `.env.bak-*`, đã bỏ `AGENT_TOKEN`); Security Group đổi CIDR SSH sang IP máy dev hiện tại và đã đóng cổng 8080. **Còn chờ:** người dùng merge PR phí 1% (nhánh đã push), điền khóa vào `.env` rồi `apply-env.sh check` → `apply-env.sh`, chọn đích backup (`rclone config`, `backup.env`, `install.sh --enable-backup`), nạp thử 10.000 đ.

**Mới (2026-12-22, Claude, nhánh `feat/fee-rates` tách từ `feat/payments`, chưa push):** phí nền tảng chuyển sang bảng `fee_rates` chỉ thêm, env chỉ seed lần đầu; `rentals.fee_id` chụp dòng phí lúc giữ máy; web quản trị có tab "Phí nền tảng" + form Đổi phí; chủ máy thấy % hiện hành. Review Opus xong, đã sửa hết (chi tiết `decisions-log.md`). Khi lên production: bật thanh toán với bảng trống sẽ tự chép 1% vào bảng, từ đó đổi phí trên web, không sửa `.env`; rollback về bản cũ thì phải đặt lại `.env` bằng % hiện hành.

## Production EC2 thực tế (kiểm tra 2026-12-17)

- **Production = Nest `:main`, tự deploy (từ 2026-12-17 16:11 UTC)**: systemd timer `pc-server-autodeploy.timer` mỗi 5 phút, code ở `~/pc-cloud-deploy/current/` (compose project `pc-cloud-server`, container `pc-server-nest`, `user 10001`, `.env` chép từ `nest-main/.env`). Đang chạy image build từ `e9591cc` (code server = `0737bb5`). Log: `journalctl -u pc-server-autodeploy`; tạm dừng: `sudo systemctl stop pc-server-autodeploy.timer`. Bản trước giữ tag `pc-server-nest-local:previous`, backup DB `~/pc-cloud-deploy/backups/before-deploy-*.db`. DB vẫn là `~/PC-cloud/pc-server/data/pcdata.db`. Mật khẩu `admin` đầu đã in log, **chưa đổi**. `nest-main/`, `nest-d6db80c/` là bộ tay cũ, không dùng nữa.
- Từ 2026-12-15 tới khi nâng cấp chạy Nest `d6db80c` (không pilot/web), Go đã dừng. Lúc nâng cấp không agent nào online (lần cuối 2026-12-16 21:39 UTC). Đã dọn `pc-server-log-test` + tag Go release/rollback, đĩa `/` còn ~1.7G (79%); giữ `pc-server-server:latest` (container Go đã dừng) và `pc-server-nest:d6db80c`.
- SSH: `ssh -i ~/.ssh/pc-cloud-sgp ubuntu@52.76.171.207`, Security Group chỉ mở cổng 22 cho IP cụ thể.

## Vừa làm (2026-12-17 → 19)

- **Đồng bộ app/tray với web (2026-12-19, Claude, đã merge PR #21, web đã lên production):** sửa thông báo hết lượt/hết giờ sai, icon + accent cam, màu/chữ trạng thái tray, ghi chú chưa thu tiền. **Đã phát hành `pc-agent-v0.5.1` (sửa bộ cài lỗi của v0.5.0), `/download/agent-setup` đã trỏ bản này; chưa cài thử trên host thật.** Client mới (giao diện mới) chưa phát hành. Đã đề xuất tự phát hành khi tăng số phiên bản, người dùng chưa duyệt.

- **Giao diện mới theo bản thiết kế (Claude, đã merge PR #18, #19, #20):** code xong W1–W6, A1–A3, C1–C3.
  - Web: Mantine 9 thay Cloudscape, trang giới thiệu `/`, Tổng quan `/app/admin/overview`, bỏ web người thuê.
  - Tray: trạng thái "Đang thuê"/"Chờ dọn", menu và cửa sổ Chi tiết mới; bộ cài có bước, mã lỗi, log `%TEMP%\pc-cloud-setup.log`.
  - App người thuê: `PilotView.qml` giữ trạng thái, vẽ ở `PilotWelcome/Offers/Connect/Session.qml`, có nút Hủy; nhắc giờ có dấu (Be Vietnam Pro).
  - **Review Opus xong, đã sửa hết 7 lỗi.** Nặng nhất: `install-release.ps1` gán `$trayExe` đè tham số `$TrayExe` nên dừng giữa chừng; `pc-agent-v0.5.0` có lỗi này, đã sửa ở `v0.5.1`.
  - Đã test: Nest trong Docker, Go, Qt Test C++/QML trên Linux. Chưa: build MSVC (CI), thuê thật đầu-cuối. **Merge vào `main` là production tự deploy web, phải hỏi người dùng.**

- **MSI client tự mở app sau khi cài (2026-12-18, Claude, đã merge PR #17):** người dùng cài MSI client trên laptop dev, tưởng là agent, thấy "không có gì xảy ra" vì MSI không mở app. `Product.wxs` thêm `WixShellExec` sau `InstallFinalize`, chỉ khi `UILevel = 5` (nhấp đúp). Tự cập nhật `/passive` đã tự mở lại app, còn `/qn`/bundle thì không mở. `smoke-install-msi.ps1` kiểm bảng MSI và kiểm `/qn` không mở app. Chưa thử nhấp đúp trên Windows thật. Laptop này chưa cài agent host.

- **Đã merge + phát hành (2026-12-18, Claude): kích hoạt agent bằng Discord + rà UX (PR #12, #13), `pc-agent-v0.5.0` + `pc-client-v0.3.0`, sau đó `pc-client-v0.3.1` (sửa lỗi 1406 khi cài thẳng MSI, PR #15).** Production Nest đã autodeploy: `/download/agent-setup`, `/download/client` trỏ đúng release, server tự đọc GitHub Releases. Không còn `AGENT_TOKEN`: agent ≤ v0.4.0 không kết nối được, phải cài lại bằng `PCCloudAgentSetup.cmd`. **Người dùng cần xoá `AGENT_TOKEN` khỏi `.env` EC2** (server không đọc nữa, chỉ dọn). Chưa thử trên Windows thật: `docs/unverified-on-windows.md`.
- **Đăng ký tự do cho người thuê (`PC_CLOUD_OPEN_SIGNUP`, mặc định tắt), đã merge PR #11.** Ai đăng nhập Discord cũng thuê được, 1 lượt thử/tài khoản. `npm test` 32 pass trong Docker `node:24`. EC2: đã thêm `PC_CLOUD_OPEN_SIGNUP=1` vào `~/pc-cloud-deploy/current/.env` (backup `.env.bak-20261217171808`), có hiệu lực khi code này lên `main` và autodeploy chạy. Cloudscape đã merge (PR #10) + deploy 17:14 UTC. Xem `decisions-log.md` 2026-12-18.
- **Pipeline Sunshine bản vá pilot (đã merge PR #5):** release `sunshine-pilot-v2026.1216.54335-pc1` đã có, SHA MSI ghim trong agent. `.github/workflows/sunshine-pilot-build.yml` build từ commit upstream ghim (`pc-agent/sunshine/upstream.env`, `v2026.1216.54335`) + `apply-pilot.py`, phát hành MSI ở Release repo này; agent cài đè Sunshine thiếu `PcCloudLeaseGate`; job CI `sunshine-patch`. Tag ghim cũ đã bị upstream xoá. Xem `decisions-log.md`.

## Điểm chặn

- **Sunshine bản vá pilot: đã build + release, SHA đã ghim.** Còn: thử cài đè trên host thật (`/serverinfo` có gate). Chặn V04.
- **Đổi domain `pc-cloud.vsharp.net` → `pc-gaming.cloud` (2026-12-22, Claude; repo trên nhánh `feat/fee-rates` chưa push, EC2 đã áp dụng):** repo đổi ở agent default, client `app.pro`/`main.cpp`/`Info.plist`, Headscale/Caddy/derper, `deploy/ec2/common.sh`, terraform, tài liệu. EC2: stack Headscale recreate với domain mới + Caddy giữ hostname cũ, cert đủ 3 host, Nest `TS_LOGIN_SERVER` mới (`apply-env.sh` pass). **Còn thiếu (người dùng):** redirect Discord mới rồi đổi `DISCORD_WEB_REDIRECT_URI` trong `.env`, biến GitHub `PC_CLOUD_SERVER_URL`, webhook SePay, phát hành agent/client bản mới. **DNS cũ đã bị xoá nên agent/client đã phát hành và node Tailscale cũ đang mất kết nối** — chi tiết `docs/unverified-on-windows.md`.
- **Discord app thật:** đã đổi sang app mới `1584864878177296493` trên production (2026-12-22, người dùng + Claude): `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` mới và `DISCORD_WEB_REDIRECT_URI=https://server.pc-gaming.cloud:8443/pilot/callback` trong `~/pc-cloud-deploy/current/.env` (file đang chạy; `nest-main/.env` là bản cũ không dùng nữa), đã `apply-env.sh` lúc 09:41 UTC, `/pilot/login` gửi đúng client_id + redirect mới. Redirect trên Developer Portal người dùng nói đã khai domain mới; chưa thử đăng nhập thật end-to-end (web lẫn tray).
- Agent Windows thật chưa xác nhận trỏ `wss://server.pc-gaming.cloud:8443/ws` (không có WSS thì không relay PIN).

## Tiếp theo

1. **Bỏ `:8443` — (a) và (b) đã code xong trên `feat/fee-rates` (2026-12-22, Claude), còn (c) áp dụng EC2:** Caddy nghe 443 cho 4 hostname (trang giới thiệu ở domain gốc `pc-gaming.cloud`, web `/app/`+API+WS ở `server.`, `headscale.`, `derp.`), 8443 giữ cho bản cũ; derper plain HTTP `:3340` sau Caddy, STUN 3478/udp trực tiếp; default agent/client, `deploy.sh` (`PC_DEPLOY_TLS_PORT`, mặc định 443), docs, terraform đã bỏ cổng. Chi tiết `decisions-log.md`. **Trước khi áp dụng EC2:** người dùng trỏ A record `pc-gaming.cloud` → 52.76.171.207 (chưa có, kiểm 2026-12-22). Thứ tự áp dụng: chép 5 file stack mới lên `~/PC-cloud/pc-server/headscale/` (+ `PC_LANDING_DOMAIN` vào `.env`), `docker compose up -d derper` trước (nhả 443) rồi `up -d caddy`, rồi `restart headscale` (bind mount, `up -d` không thấy `server_url` đổi), kiểm 443 cả 4 host + 8443 + `tailscale netcheck`; **chỉ sau khi 443 chạy** mới cài lại bộ `deploy/ec2` (install.sh; `deploy.sh` mới kiểm qua 443, cài sớm là báo PRODUCTION DOWN oan); đổi `TS_LOGIN_SERVER` trong Nest `.env` + `apply-env.sh`. Sau đó người dùng đổi redirect Discord + `DISCORD_WEB_REDIRECT_URI`, biến GitHub `PC_CLOUD_SERVER_URL` **và `PC_CLOUD_HEADSCALE_URL` mới (workflow release giờ bắt buộc, phải khớp `TS_LOGIN_SERVER` cả cổng)**, webhook SePay sang URL không cổng, rồi mới phát hành agent/client bản mới (client bake `:8443` sẽ báo "khóa kết nối Headscale không hợp lệ" vì so cả cổng). Bước chuyển đổi đầy đủ: `pc-server/headscale/README.md`. Không dùng Cloudflare Proxy hay EIP thứ hai.
2. Cài `pc-agent-v0.5.1` lên host thật, phát hành client mới; sau đó chạy thử một phiên thuê thật trên Windows.
3. Đăng nhập `/app/login` bằng `admin`, đổi mật khẩu; test agent/tray/client thật với Nest `main` trên production (đăng nhập Discord, liên kết PC, relay PIN).
4. Cài agent bản mới lên host bằng `PCCloudAgentSetup.cmd` (agent ≤ v0.4.0 phải cài lại: không còn token chung), kích hoạt bằng Discord trên tray.
5. Nghiệm thu pilot V02–V05 (`docs/pilot-windows-run.md`).
6. Rà UI `pc-client` dưới FluentWinUI3 (Settings, PcView, dialog).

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
