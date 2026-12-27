# Active Context

> Ảnh chụp **đang làm gì ngay bây giờ** — ghi đè khi trọng tâm đổi, giữ dưới ~50 dòng (`AGENTS.md` § Memory bank, quy tắc 5). Lịch sử: `decisions-log.md`; bản cũ của file này: `decisions-log-archive.md` § "Bản lưu `activeContext.md` cũ".

Cập nhật lần cuối: 2026-12-27 (Claude: PR 54, 55 đã merge và phát hành; app mới nhất `pc-client-v0.4.5`, agent mới nhất `pc-agent-v0.5.9`).

## Trọng tâm hiện tại

**Chờ người dùng quyết: nhánh `feat/one-device-session`** (mỗi phiên một thiết bị, ẩn PC khi có người ngồi tại máy, 18 lỗi đã sửa; báo cáo `docs/bug-report-2026-12.md`). Chưa push nên chưa có CI Windows. Thứ tự: push + CI → gắn tag phát hành agent, rồi client, ngay trên nhánh → mới merge `main` (server tự lên production; app cũ không có nút chuyển thiết bị nên có thể bị khóa khỏi phiên). Nghiệm thu thêm: bước 6–7 của `docs/pilot-windows-run.md`.

**Mọi thứ đã code và đã lên production, nhưng chưa có gì chạy thật đầu-cuối trên Windows.** Server Nest tự deploy từ `main`. Thanh toán đã **bật** trên production từ 2026-12-22 11:04 UTC theo quyết định của người dùng, bỏ qua 4 điều kiện trong `docs/payments.md` (chưa có phiên thật, chưa đổi mật khẩu admin, chưa kiểm `enc_sessions`, chưa hỏi pháp lý) — 4 điều này giờ là nợ phải trả. **Backup ngoài EC2: người dùng quyết bỏ hẳn (2026-12-23), không đề xuất lại.** Trọng tâm kế tiếp: **một lượt nghiệm thu đầu-cuối trên host thật.**

Đã merge và đang chạy production: pilot (T1–T10), thanh toán P1–P7 (PR #23), phí `fee_rates` + đổi domain `pc-gaming.cloud` + bỏ `:8443` (PR #25), Công cụ server trong SPA (PR #26). Đã phát hành `pc-agent-v0.5.2` + `pc-client-v0.4.0` (tag trên `main` 4043adf, cả 2 workflow xanh, `/download/*` đã trỏ). **1 nhánh chờ merge:** `chore/small-fixes` (mục 3 dưới, Go test pass trong Docker; mở PR, merge khi CI Windows xanh). `chore/drop-updates-js-compat` đã merge 2026-12-23 (`5f1b93d`) và production đã deploy 05:02 UTC, `/admin/updates.js` trả 404, smoke mới pass.

**Vòng đời app: đã merge `main` 869c01e (PR 30) và production đã chạy 2026-12-24 05:45 UTC** (`/healthz` 200). Gồm agent tự chạy lại sau crash, bộ gỡ trong Settings > Apps, báo cáo crash (`/app/admin/crashes`), PDB theo release, `uptime.yml`, điều khoản 1.1 (ghi áp dụng từ 2026-12-31). CI Windows xanh. **Đã phát hành `pc-agent-v0.5.3` + `pc-client-v0.4.1`**, `/download/*` đã trỏ. Còn: báo điều khoản 1.1 trên Discord; xem `uptime.yml` chạy theo lịch lần đầu; secret `UPTIME_DISCORD_WEBHOOK` nếu muốn; nghiệm thu máy thật (`docs/unverified-on-windows.md`).

## Production EC2 (kiểm 2026-12-22)

- Nest `:main` tự deploy mỗi 5 phút (`pc-server-autodeploy.timer`), code ở `~/pc-cloud-deploy/current/`, DB `~/PC-cloud/pc-server/data/pcdata.db`. Vận hành: `pc-server-nest/deploy/ec2/README.md`, `docs/payments.md`. SSH: `ssh -i ~/.ssh/pc-cloud-sgp ubuntu@52.76.171.207` (chỉ mở cho IP máy dev, IP động — không vào được thì sửa `terraform.tfvars`).
- Caddy giữ 443 cho 4 hostname; 8443 còn chạy song song cho bản cũ. Cổng 8080 đã đóng. Discord app mới `1584864878177296493`, redirect không cổng; chưa thử đăng nhập thật.
- Thanh toán bật: SePay mã `PCC`+8 ký tự, webhook `https://server.pc-gaming.cloud/api/v1/payments/sepay`, phí 1% đã seed vào `fee_rates`. Chưa có giao dịch thật.
- **Chưa làm trên EC2:** đổi mật khẩu `admin`; restart sau cập nhật kernel (`/var/run/reboot-required`); xoá `AGENT_TOKEN` khỏi `.env`. Đĩa `/` còn 51% sau khi dọn 2026-12-23 (build cache 2,4 GB + image/container `pc-server` Go cũ + `pc-server-nest:d6db80c`); image còn lại chỉ 5 cái đang dùng + `pc-server-nest-local:previous`. Bộ `deploy/ec2` đã cài lại 2026-12-23. **Backup hằng ngày không dùng** (người dùng quyết 2026-12-23): timer `pc-server-backup.timer` disabled, đã xoá `backup.env` và bản `daily-*`; chỉ còn `before-deploy-*.db` do `deploy.sh` tạo để quay lại khi deploy lỗi.

## Điểm chặn

- **Host Windows thật chưa cài bản nào mới:** agent ≤ v0.5.1 và client ≤ v0.3.1 bake domain cũ đã xoá DNS nên đang mất kết nối; 6 node Tailscale join bằng URL cũ phải join lại. Host `desktop-bkvhgv2` (RTX 5070) phải cài lại bằng `PCCloudAgentSetup.cmd`, kích hoạt Discord trên tray.
- **Sunshine bản vá pilot** (`sunshine-pilot-v2026.1216.54335-pc1`, SHA ghim trong agent) chưa cài đè trên host thật. Chặn V04.
- **`enc_sessions`** (tự kết thúc phiên trả tiền) chưa kiểm trên GPU thật; sai thì tắt phần tự kết thúc. Chi tiết: `docs/unverified-on-windows.md`.

## Tiếp theo (theo thứ tự)

1. Đổi mật khẩu `admin` (`/app/login`), restart EC2 sau cập nhật kernel.
2. Webhook SePay bấm Gửi thử phải 200; nạp thử 10.000 đ vào ví trong 1 phút.
3. ~~PR việc nhỏ~~ đã code ở nhánh `chore/small-fixes` (`-show-creds` mặc định `false`, bỏ zip khỏi git, `CanUpdate` ở simulator; Go test pass trong Docker): mở PR, chờ CI, merge.
4. **Nghiệm thu đầu-cuối trên host RTX 5070**, ghi vào `docs/pilot-windows-run.md`: cài `pc-agent-v0.5.4` → kích hoạt Discord trên tray → Sunshine bản vá cài đè (`/serverinfo` có `PcCloudLeaseGate`) → cài `pc-client-v0.4.1` trên máy khách → lượt thử miễn phí theo V04 → phiên trả tiền số nhỏ (kết thúc sớm, hết giờ, tắt app đột ngột), đồng thời kiểm `enc_sessions`. Xong thì tích V02–V05 trong `docs/pc-cloud-pilot-tasks.md`, xoá các điểm đã xác nhận khỏi `docs/unverified-on-windows.md`.
5. ~~Cài lại bộ `deploy/ec2` trên EC2, merge `chore/drop-updates-js-compat`~~ xong 2026-12-23. Còn: node Tailscale cũ join lại; hết node/agent cũ thì bỏ cổng 8443 (`pc-server/headscale/README.md`). Lưu ý SSH: Security Group chỉ mở cho IP FPT nhà `118.70.67.109`; bật VPN hoặc đổi mạng là timeout, kiểm `curl ifconfig.me` trước khi nghi SG.
6. **Điều khoản sử dụng (đã merge `main` c76ace5, PR 29):** nội dung bản 1.0 ở `pc-server-nest/web/public/terms.md` (chuyển từ `docs/terms.md`, giờ chỉ là file trỏ); server `/terms` + `GET /api/public/terms` (`src/web/terms*.ts`, dep mới `marked`), link ở landing/login/nạp tiền/trang kích hoạt PC; app client `PilotTerms.qml` bắt đồng ý khi `version` đổi; tray mục "Điều khoản sử dụng"; Caddy allowlist `/terms` (tự nạp khi merge, xem mục 7). Review Opus xong, đã sửa hết lỗi code (N2 status 0 = đang tải, N3 dialog đè phiên, T1 tải lại sau offline, T2 closeDialogs, form-action, cuộn bằng phím, lọc scheme link) và 7 chỗ nội dung lệch; test Node 156, Qt 75+37, Go pass. 4 chỗ `[ngoặc vuông]` (pháp nhân, email hỗ trợ, link Discord, kỳ trả chủ máy) đã **tạm bỏ** khỏi `terms.md` vì chưa có thông tin (danh sách ở comment đầu file), không còn chặn merge; link mã nguồn đã điền repo GitHub công khai; có thông tin thì bổ sung và tăng phiên bản. Tiếp: kiểm `/terms` 200 trên production. Chốt pháp lý ví trả trước (Nghị định 52/2024) và license GPL-3.0 của `pc-client` trước khi bật `PC_CLOUD_OPEN_SIGNUP` cho người lạ — mục 5.7 và 7 của terms viết theo giả định chưa hỏi luật sư.
7. **`Caddyfile` tự deploy (nhánh `chore/autodeploy-caddyfile`, **đã merge `main` `edda028` và cài lại bộ `deploy/ec2` trên EC2 2026-12-23 16:22 UTC**; 2 lượt review Opus, đã sửa hết):** `sync-caddyfile.sh` + gọi từ `autodeploy.sh` + CI job validate, test deploy 166 pass; chi tiết `decisions-log.md`. Trên EC2: `check` báo đúng bản `main`, inode host = container, 3 URL `/health`, `/derp/probe`, `/` đều 200, timer vẫn bật. **Chưa thấy một lần nạp thật** (Caddyfile EC2 đang trùng `main`); lần đầu sẽ là khi merge `feat/terms`: xem `journalctl -u pc-server-autodeploy` có "Đã nạp Caddyfile mới". Từ đó `feat/terms` (allowlist `/terms`) merge là Caddy tự nạp, không cần `caddy reload` tay — nhưng mỗi lần nạp cắt WebSocket agent/DERP relay, merge lúc ít phiên.
8. Rà UI `pc-client` dưới FluentWinUI3 (Settings, dialog).

## Đang làm: đa ngôn ngữ (Anh, Việt, Trung giản thể)

Kế hoạch 7 task ở `docs/i18n-plan.md`, nhánh `feat/i18n` (tách từ `feat/api-docs`). **Task 1–3 xong 2026-12-24 (đã merge, PR 32):** toàn bộ web trừ khu quản trị, lỗi từ server (`src/error-texts.ts`), trang kích hoạt, `advice_code`, điều khoản en/zh; test Node 190 pass, đã review Opus và sửa hết lỗi, đã xem ba ngôn ngữ trên trình duyệt. Tiếp theo: Task 4 (app client).

## Việc nhỏ còn treo (ngoài mục 3)

- **App cài Tailscale lỗi 1619, tải sẵn ở nền (2026-12-27, Claude), PR 55:** đã merge, CI Windows xanh, đã phát hành trong `pc-client-v0.4.5`. Còn: thử trên máy Windows chưa có Tailscale (`docs/unverified-on-windows.md`).
- **App lấy dữ liệu từ server và cache (2026-12-27, Claude), PR 54:** đã merge, production đã chạy, app đã phát hành trong `pc-client-v0.4.5`. Còn: phát hành agent (chờ điều khoản 1.2), thử trên Windows (`docs/unverified-on-windows.md`). **Từ giờ không quay server về trước bản này** (`pc-server-nest/deploy/ec2/README.md`).
- **Điều khoản 1.2 (2026-12-27, Claude), PR 53:** đã merge 2026-12-27, sớm hơn ngày áp dụng 2027-01-03, nên production đang phát bản 1.2 và app bắt đồng ý ngay. Còn: báo trên Discord (báo muộn hơn 7 ngày thì lùi ngày áp dụng); tới ngày áp dụng mới gắn tag `pc-agent-v0.5.10`.
- **Máy chưa có Tailscale không thuê được, PC không tự dọn khi Edge chạy, PC kẹt sau phiên vì dọn lỗi (2026-12-27, Claude), nhánh `fix/renter-connect`, PR 51:** xong code. PR có đổi server: merge là lên production. Đã merge, phần app đã phát hành trong `pc-client-v0.4.4`. Còn: phát hành agent, thử trên Windows (`docs/unverified-on-windows.md`). Trước khi phát hành agent: điều khoản 1.2 chưa áp dụng, mà bản này làm việc xóa dữ liệu trình duyệt thật sự chạy trên máy có trình duyệt mở sẵn.
- **Trang Cập nhật hiện tình trạng phiên bản (2026-12-26, Claude), PR 52:** đã merge. Bảng app chỉ đầy dần khi từng máy mở lại app; xem bảng này trước khi đặt bản app tối thiểu.
- **PC tự dọn sau phiên (2026-12-26, Claude), nhánh `feat/auto-clean`:** xong code agent, server, web, tray; review Opus 2 lượt, đã sửa hết lỗi (lượt 2 chưa được soát lại). Chưa commit. Chờ người dùng quyết: lượt giữ máy đã ghép nối mà chưa lên hình có tự dọn không (hiện là có). Còn: push để có CI Windows, merge (server tự lên production), nghiệm thu bước 8 `docs/pilot-windows-run.md`, chốt ngày áp dụng điều khoản 1.2 (`docs/terms-1.2-draft.md`). **Không gắn tag phát hành agent trước khi điều khoản 1.2 áp dụng.**
- **Headscale production đã lên 0.29.9 (2026-12-25, Claude), nhánh `chore/headscale-0.29.9`:** sửa lỗi máy khác bản Tailscale không nối được nhau. Còn: thuê lại DESKTOP-EEKK86E từ LAPTOP-24T7PE48 để xác nhận.
- **App không tìm thấy PC vừa thuê (2026-12-25, Claude), nhánh `fix/client-host-discovery`:** PR 45 đã merge, Qt Test và IT mạng (PR 46) pass. Đã phát hành trong `pc-client-v0.4.4`. Còn: thuê lại DESKTOP-EEKK86E bằng bản này.
- **IT (2026-12-25, Claude), PR 46:** bài mạng xong, đã merge. Tiếp theo: agent với Sunshine thật trên Windows, rồi cả luồng thuê (`AGENTS.md` § "Quy trình integration test").
- **Host không tạo được task hết hạn phiên (2026-12-25, PR 43):** đã merge, đã phát hành trong `pc-agent-v0.5.8`. Còn: cập nhật agent trên các host rồi giữ máy thử, `agent.log` không còn `pilot lease:` lỗi (`docs/unverified-on-windows.md`).
- **Gỡ các lượt thuê bị kẹt (2026-12-25, Claude), nhánh `fix/trial-cleanup-timeout`, PR 40:** job trả lượt sau 2 phút, máy chưa ai vào tự mở lại, agent báo lý do từ chối, kết thúc phiên host không xác nhận, ẩn PC ở mạng Tailscale khác, app cài Tailscale trước khi giữ máy. Đã merge, đã phát hành (`pc-agent-v0.5.7`, `pc-client-v0.4.3`). Còn: thử trên Windows (`docs/unverified-on-windows.md`).
- **Hiện phiên bản trên tray và app (2026-12-25, Claude): xong code, nhánh `feat/show-version`.** Tray: dòng "Phiên bản" trong menu và chân cửa sổ Chi tiết. App: màn chào và Cài đặt trước đây hiện nhầm bản Moonlight `6.2.0`, giờ hiện bản PC Cloud, thêm ở màn chọn máy. Đã merge, đã phát hành (`pc-agent-v0.5.7`, `pc-client-v0.4.3`). Còn: xem trên máy thật.
- **App bỏ dòng "đang được dọn" (2026-12-25), nhánh `fix/client-hide-cleanup-notice`:** đã merge, đã phát hành trong `pc-client-v0.4.3`.
- **App tự cập nhật lỗi 1619 (2026-12-25), nhánh `fix/client-update-1619`:** đã merge, đã phát hành trong `pc-client-v0.4.3`. Còn: khách bản ≤ 0.4.2 cài tay một lần, thử cập nhật thật từ 0.4.3 lên bản kế tiếp (`docs/unverified-on-windows.md`). **Chưa đặt bản app tối thiểu `0.4.2`** tới khi xong: khách bản cũ sẽ bị bắt cập nhật bằng trình cập nhật đang lỗi.
- **Ẩn PC 1 phút thay vì 5 phút (2026-12-25), nhánh `fix/in-use-one-minute`:** xong code, Node 204 test pass. Còn: push, mở PR, merge (tự lên production).
- **Agent báo firewall tắt (2026-12-25, ca F-20), phát hành trong `pc-agent-v0.5.6`.** Còn: bật firewall trên F-20, PC-41, LAPTOP-24T7PE48, cập nhật agent rồi thuê thử (`docs/unverified-on-windows.md`).
- **Tray báo nhầm "Cần xử lý" rồi "Sẵn sàng" (2026-12-24): xong code.** Đã merge `main` 605d0a9, server production đã chạy bản sửa, đã phát hành `pc-agent-v0.5.4`; CI Windows xanh. Còn: cài 0.5.4 lên host thật, theo dõi tray 10–15 phút (2–3 lượt `Ensure`).
- `pc-server/dashboard.go` lệch `gofmt` (Go cũ, không CI). Vài chỗ `pccloudclient.cpp` chỉ check `reply->error()`. `Ensure()` (pc-agent) giữ `m.mu` lâu có thể làm `Pair()` trễ.
- Headscale: `HEADSCALE_CLIENT_API_KEY` hết hạn ~2027-03-10; chưa có ACL cho user `pccloud-client`.
- Lộ trình mục 4 (đo UDP) ghi "tạm hoãn" nhưng có số liệu lag thật từ 2026-12-01 (`progress.md`); cần chốt khi nào làm.
- Timeout chờ hình 120s của pilot chưa chốt (V04). Đề xuất tự phát hành khi tăng số phiên bản: người dùng chưa duyệt.
