# Active Context

> Ảnh chụp **đang làm gì ngay bây giờ** — ghi đè khi trọng tâm đổi, giữ dưới ~50 dòng (`AGENTS.md` § Memory bank, quy tắc 5). Lịch sử: `decisions-log.md`; bản cũ của file này: `decisions-log-archive.md` § "Bản lưu `activeContext.md` cũ".

Cập nhật lần cuối: 2026-12-23 (Claude: review kế hoạch, đồng bộ docs, mở 2 nhánh `chore/small-fixes` và `chore/drop-updates-js-compat`).

## Trọng tâm hiện tại

**Mọi thứ đã code và đã lên production, nhưng chưa có gì chạy thật đầu-cuối trên Windows.** Server Nest tự deploy từ `main`. Thanh toán đã **bật** trên production từ 2026-12-22 11:04 UTC theo quyết định của người dùng, bỏ qua 5 điều kiện trong `docs/payments.md` (chưa có phiên thật, chưa backup ngoài EC2, chưa đổi mật khẩu admin, chưa kiểm `enc_sessions`, chưa hỏi pháp lý) — 5 điều này giờ là nợ phải trả. Trọng tâm kế tiếp: **backup ra ngoài EC2, rồi một lượt nghiệm thu đầu-cuối trên host thật.**

Đã merge và đang chạy production: pilot (T1–T10), thanh toán P1–P7 (PR #23), phí `fee_rates` + đổi domain `pc-gaming.cloud` + bỏ `:8443` (PR #25), Công cụ server trong SPA (PR #26). Đã phát hành `pc-agent-v0.5.2` + `pc-client-v0.4.0` (tag trên `main` 4043adf, cả 2 workflow xanh, `/download/*` đã trỏ). **2 nhánh chờ merge (2026-12-23, test pass cục bộ):** `chore/small-fixes` (mục 3 dưới, merge được ngay khi CI Windows xanh) và `chore/drop-updates-js-compat` (bỏ route `/admin/updates.js`; **chỉ merge sau khi đã cài lại bộ `deploy/ec2` trên EC2**, không thì smoke cũ fail và tự deploy rollback mãi).

## Production EC2 (kiểm 2026-12-22)

- Nest `:main` tự deploy mỗi 5 phút (`pc-server-autodeploy.timer`), code ở `~/pc-cloud-deploy/current/`, DB `~/PC-cloud/pc-server/data/pcdata.db`. Vận hành: `pc-server-nest/deploy/ec2/README.md`, `docs/payments.md`. SSH: `ssh -i ~/.ssh/pc-cloud-sgp ubuntu@52.76.171.207` (chỉ mở cho IP máy dev, IP động — không vào được thì sửa `terraform.tfvars`).
- Caddy giữ 443 cho 4 hostname; 8443 còn chạy song song cho bản cũ. Cổng 8080 đã đóng. Discord app mới `1584864878177296493`, redirect không cổng; chưa thử đăng nhập thật.
- Thanh toán bật: SePay mã `PCC`+8 ký tự, webhook `https://server.pc-gaming.cloud/api/v1/payments/sepay`, phí 1% đã seed vào `fee_rates`. Chưa có giao dịch thật.
- **Chưa làm trên EC2:** `rclone config` + `backup.env` + `install.sh --enable-backup` (rclone đã cài, timer chưa bật); đổi mật khẩu `admin`; restart sau cập nhật kernel; đĩa `/` 83.8%; cài lại bộ `deploy/ec2` sau PR #26 (smoke cũ còn đòi `/admin/updates.js`, bản hiện tại giữ route trả JS rỗng); xoá `AGENT_TOKEN` khỏi `.env`.

## Điểm chặn

- **Host Windows thật chưa cài bản nào mới:** agent ≤ v0.5.1 và client ≤ v0.3.1 bake domain cũ đã xoá DNS nên đang mất kết nối; 6 node Tailscale join bằng URL cũ phải join lại. Host `desktop-bkvhgv2` (RTX 5070) phải cài lại bằng `PCCloudAgentSetup.cmd`, kích hoạt Discord trên tray.
- **Sunshine bản vá pilot** (`sunshine-pilot-v2026.1216.54335-pc1`, SHA ghim trong agent) chưa cài đè trên host thật. Chặn V04.
- **`enc_sessions`** (tự kết thúc phiên trả tiền) chưa kiểm trên GPU thật; sai thì tắt phần tự kết thúc. Chi tiết: `docs/unverified-on-windows.md`.

## Tiếp theo (theo thứ tự)

1. **Backup ra ngoài EC2** (`rclone config`, `backup.env`, `backup.sh verify`, `install.sh --enable-backup`), đổi mật khẩu `admin`, restart EC2. Làm trước khi nhận tiền thật.
2. Webhook SePay bấm Gửi thử phải 200; nạp thử 10.000 đ vào ví trong 1 phút.
3. ~~PR việc nhỏ~~ đã code ở nhánh `chore/small-fixes` (`-show-creds` mặc định `false`, bỏ zip khỏi git, `CanUpdate` ở simulator; Go test pass trong Docker): mở PR, chờ CI, merge.
4. **Nghiệm thu đầu-cuối trên host RTX 5070**, ghi vào `docs/pilot-windows-run.md`: cài `pc-agent-v0.5.2` → kích hoạt Discord trên tray → Sunshine bản vá cài đè (`/serverinfo` có `PcCloudLeaseGate`) → cài `pc-client-v0.4.0` trên máy khách → lượt thử miễn phí theo V04 → phiên trả tiền số nhỏ (kết thúc sớm, hết giờ, tắt app đột ngột), đồng thời kiểm `enc_sessions`. Xong thì tích V02–V05 trong `docs/pc-cloud-pilot-tasks.md`, xoá các điểm đã xác nhận khỏi `docs/unverified-on-windows.md`.
5. Cài lại bộ `deploy/ec2` trên EC2 (README deploy § Cài: xoá `/tmp/pc-server-deploy`, scp, `install.sh` không `--env`) rồi merge `chore/drop-updates-js-compat`. **Chặn:** SSH từ Mac dev bị Security Group chặn (tfvars `allowed_ssh_cidr` là IP máy Windows cũ, IP Mac hiện tại khác) — cần người dùng cho phép đổi `allowed_ssh_cidr` + `terraform plan`/`apply` (đã có `lifecycle ignore_changes ami,user_data`). Sau đó: node Tailscale cũ join lại; hết node/agent cũ thì bỏ cổng 8443 (`pc-server/headscale/README.md`).
6. Chốt pháp lý ví trả trước (Nghị định 52/2024) và license GPL-3.0 của `pc-client` trước khi bật `PC_CLOUD_OPEN_SIGNUP` cho người lạ.
7. Rà UI `pc-client` dưới FluentWinUI3 (Settings, PcView, dialog).

## Việc nhỏ còn treo (ngoài mục 3)

- `pc-server/dashboard.go` lệch `gofmt` (Go cũ, không CI). Vài chỗ `pccloudclient.cpp` chỉ check `reply->error()`. `Ensure()` (pc-agent) giữ `m.mu` lâu có thể làm `Pair()` trễ.
- Headscale: `HEADSCALE_CLIENT_API_KEY` hết hạn ~2027-03-10; chưa có ACL cho user `pccloud-client`.
- Lộ trình mục 4 (đo UDP) ghi "tạm hoãn" nhưng có số liệu lag thật từ 2026-12-01 (`progress.md`); cần chốt khi nào làm.
- Timeout chờ hình 120s của pilot chưa chốt (V04). Đề xuất tự phát hành khi tăng số phiên bản: người dùng chưa duyệt.
