# Tự deploy pc-server-nest lên EC2 (CD kiểu kéo)

Merge `main` có đổi `pc-server-nest/` → workflow `pc-server-image.yml` test + đẩy `ghcr.io/khanhphv/pc-server-nest:main` → trong ≤ 5 phút, timer trên EC2 thấy image mới và deploy. GitHub không SSH hay gọi gì vào EC2 (Security Group chỉ mở cổng 22 cho IP operator). Lý do chọn cách này: `docs/design-decisions.md` § "CD server". Cùng timer đó cũng đồng bộ `Caddyfile` của stack `pc-server/headscale/` từ `main` (mục dưới).

## Một lần deploy (`deploy.sh <image>`)

1. Kéo image (lỗi thì dừng, production chưa bị đụng).
2. Gắn tag cục bộ `pc-server-nest-local:previous` vào image đang chạy (để quay lại kể cả khi `:main` đã dời). Chạy lại đúng image đang chạy (vd `apply-env.sh`) thì giữ nguyên tag này.
3. Dừng container `pc-server-nest` → backup SQLite (`backup.py`, qua `sudo`, vào `~/pc-cloud-deploy/backups/before-deploy-*.db`) → chạy image mới.
4. `smoke.cjs` trong container (chờ tối đa 60s cho Nest khởi động/migrate) + 4 URL HTTPS qua Caddy (cổng 443, đổi bằng `PC_DEPLOY_TLS_PORT`).
5. Lỗi trước khi xoá container cũ (dừng/backup lỗi): `docker start` lại container cũ, DB chưa bị đụng. Lỗi sau đó: khôi phục DB từ backup vừa tạo (bản mới có thể đã migrate DB), chạy lại image cũ. Cả hai trường hợp đều kiểm tra lại bản cũ; vẫn hỏng mà `.env` khác lần chạy tốt gần nhất thì dùng lại `state/env.good` (bản đang sửa chuyển sang `.env.failed`). Hỏng nữa tức là lỗi không do `.env`: trả lại bản đang sửa và log `PRODUCTION DOWN`. Rồi ghi image ID vào `state/failed-image`. `autodeploy.sh` thử lại image lỗi đúng 1 lần (lỗi có thể tạm thời), lỗi lần 2 thì chờ bản mới hơn trên `:main`.
6. Thành công: ghi `state/current-image` và `state/env.good` (bản sao `.env` đã dùng cho lần deploy đó), xoá image `pc-server-nest` khác bản đang chạy + bản trước, giữ 10 backup mới nhất.

Agent mất WebSocket ~10–20s trong lúc deploy rồi tự kết nối lại.

## `Caddyfile` của stack Headscale/Caddy (`sync-caddyfile.sh`)

Mỗi lượt `autodeploy.sh` (trước khi kiểm image) tải `pc-server/headscale/Caddyfile` của nhánh `main` qua API GitHub (`api.github.com/repos/.../contents/...`, `Accept: application/vnd.github.raw`; repo public, không cần token; không dùng `raw.githubusercontent.com` vì CDN cache ~5 phút theo edge, hai lượt liền nhau có thể thấy bản mới rồi bản cũ và Caddy lật qua lật lại) rồi so với **nội dung container `headscale-caddy` đang thấy** (`docker exec cat`), không so với file trên máy — bind mount một file trỏ theo inode, `git checkout`/`mv` thay file là container vẫn thấy bản cũ. Giống nhau thì thôi. Khác thì:

1. `caddy validate` nội dung mới **ngay trong container đang chạy** (qua stdin, `--adapter caddyfile`) — đúng biến `HEADSCALE_DOMAIN`/`DERP_DOMAIN`... mà reload sẽ dùng. Lỗi → giữ bản cũ, lưu bản lỗi ở `state/Caddyfile.rejected`, log lỗi Caddy; các lượt sau chỉ nhắc một dòng tới khi `main` có bản khác (hoặc xoá file đó để thử lại). Container đang dừng/restart thì để lượt sau, không coi là bản lỗi.
2. HTTPS qua cả 4 hostname phải đang tốt: 4 URL Nest (như bước 4 ở trên) + `headscale.*/health` 200 + `derp.*/derp/probe` 200 + domain gốc `/` 200 (domain lấy từ env của container). Đang lỗi sẵn thì hoãn, không đổi. `PC_DEPLOY_TLS_HOST` rỗng thì không tự nạp (không kiểm được thì một file chỉ còn comment vẫn "hợp lệ").
3. Sao lưu bản container đang thấy vào `~/pc-cloud-deploy/backups/Caddyfile.before-*` (giữ 10), ghi marker `state/Caddyfile.pending`, ghi đè **tại chỗ** (`cp`, giữ inode), rồi đọc lại trong container: không thấy nội dung mới là bind mount đã lệch inode → trả file cũ, log "cần `docker compose up -d --force-recreate caddy`" (làm lúc không có phiên thuê; lượt sau tự nạp).
4. `docker exec headscale-caddy caddy reload --config /etc/caddy/Caddyfile`. **Reload cắt ngay mọi kết nối đã HTTP Upgrade** (WebSocket agent, DERP đang relay; `stream_close_delay` mặc định 0): agent/node tự nối lại sau vài giây, khách đang stream qua relay bị khựng — nên merge đổi `Caddyfile` lúc ít phiên thuê. Reload lỗi thì Caddy vẫn chạy config cũ, script trả lại file cũ và thử lại lượt sau.
5. Kiểm lại HTTPS như bước 2, thử 3 lần cách 3 giây; vẫn hỏng → trả bản cũ, reload lại, đánh dấu bản mới là lỗi. Xong thì xoá marker.

Bị ngắt giữa chừng (reboot, `systemctl stop`) sau khi đã ghi đè: lượt sau thấy marker `pending` thì trả bản cũ + reload trước rồi mới làm lại từ đầu. Lỗi ở bước này (GitHub không với tới, file lỗi, không thấy container) chỉ ghi log; Nest vẫn được kiểm image và deploy như thường. Tắt bước này bằng `PC_DEPLOY_CADDYFILE_URL=` rỗng (đặt trong unit hoặc môi trường); đổi container/nhánh/repo bằng `PC_DEPLOY_CADDY_CONTAINER`, `PC_DEPLOY_CADDY_BRANCH`, `PC_DEPLOY_CADDY_REPO`. `Caddyfile` trên EC2 nằm trong checkout `~/PC-cloud/pc-server/headscale/` (file tracked): script ghi đè thẳng file đó; **`git pull`/`git checkout -- .` ở đó thay file bằng inode mới** nên sau đó phải `docker compose up -d --force-recreate caddy` (script sẽ nhắc). Chạy tay: `~/pc-cloud-deploy/current/sync-caddyfile.sh check` (tải, kiểm cú pháp, in `diff` với bản container đang thấy, cảnh báo khi file trên máy khác bản container thấy; không ghi gì, không lấy lock nên chạy đúng lúc timer đang apply có thể báo nhầm) rồi không có `check` để nạp ngay không chờ timer. Giới hạn: script chỉ biết container *thấy* file nào, không biết Caddy đã nạp chưa — ai `cp` tay vào mà quên reload thì phải tự `caddy reload`. API GitHub không token giới hạn 60 request/giờ/IP: bước này 12/giờ cộng Nest đọc release (`release-catalog.ts`) 6–30/giờ; chạm trần thì chỉ hoãn tới lượt sau.

## Cài (lần đầu)

```bash
# Từ máy dev. Xóa thư mục tạm trước: còn thư mục cũ thì scp chép lồng vào trong và bản cũ được cài lại.
ssh -i ~/.ssh/pc-cloud-sgp ubuntu@52.76.171.207 rm -rf /tmp/pc-server-deploy
scp -i ~/.ssh/pc-cloud-sgp -r pc-server-nest/deploy/ec2 ubuntu@52.76.171.207:/tmp/pc-server-deploy
# Trên EC2:
bash /tmp/pc-server-deploy/install.sh --env ~/pc-cloud-deploy/nest-main/.env   # chép vào ~/pc-cloud-deploy/current, cài unit, chưa bật
# Trước lần chạy đầu, so tay: 2 dòng giống nhau thì autodeploy.sh sẽ không làm gì; khác là nó DEPLOY THẬT.
docker pull -q ghcr.io/khanhphv/pc-server-nest:main
docker image inspect -f '{{.Id}}' ghcr.io/khanhphv/pc-server-nest:main; docker inspect -f '{{.Image}}' pc-server-nest
~/pc-cloud-deploy/current/autodeploy.sh                                    # mong đợi "Không có bản mới"
~/pc-cloud-deploy/current/install.sh --enable                              # bật timer
```

`deploy.sh` chỉ chạy khi đã có container `pc-server-nest` (để còn bản quay lại). Container cũ thuộc compose project khác (vd `pc-cloud-nest-main`) vẫn được thay — script dừng/xoá theo tên container. Cập nhật script về sau: chạy lại 2 lệnh đầu (xóa thư mục tạm, scp) rồi chạy `/tmp/pc-server-deploy/install.sh` (không cần `--env` nữa); tự deploy chỉ thay image và `Caddyfile`, **không** cập nhật các script này.

**Bộ script từ 2026-12-23 thêm `sync-caddyfile.sh`** (đồng bộ `Caddyfile`, mục trên). Cài lại theo 2 lệnh scp + `install.sh` ở trên, rồi **trước lượt timer kế tiếp** kiểm xem `Caddyfile` trên EC2 có đang khác `main` không — khác là lượt đầu sẽ nạp bản `main` thật:

```bash
~/pc-cloud-deploy/current/sync-caddyfile.sh check   # "đúng bản trên nhánh" hoặc in diff; không đụng gì
# 3 URL mới mà bước 2 đòi phải 200 (kiểm một lần vì production chưa từng chạy bước này):
for u in headscale.pc-gaming.cloud/health derp.pc-gaming.cloud/derp/probe pc-gaming.cloud/; do curl -s --resolve "${u%%/*}:443:127.0.0.1" -o /dev/null -w "$u %{http_code}\n" "https://$u"; done
```

Nếu `main` có thay đổi `Caddyfile` chưa muốn lên (vd nhánh vừa merge), dừng timer trước khi cài. Nếu EC2 có sửa tay chưa đưa vào repo, đưa vào `main` trước, không thì lượt đầu ghi đè mất (bản cũ vẫn còn ở `backups/Caddyfile.before-*`). URL nào không 200 thì bước đồng bộ sẽ hoãn mãi với log "HTTPS đang lỗi sẵn" — sửa dịch vụ đó, hoặc sửa `caddy_healthy` trong `sync-caddyfile.sh`. Bản `smoke.cjs` từ 2026-12-22 kiểm `/app/` và `/api/web/me` thay cho `/admin/updates.js`; server đã bỏ hẳn URL cũ (2026-12-23), nên **phải cài bộ script này trước khi bản server đó lên `main`**, không thì smoke cũ fail và tự deploy quay về bản cũ mãi. Bản `smoke.cjs` từ 2026-12-25 khai phiên bản app tối thiểu khi gọi `/api/public/hosts`: smoke cũ hơn fail (`426 !== 200`, log `PRODUCTION DOWN` dù server vẫn chạy) từ lúc quản trị đặt phiên bản app tối thiểu, phải cài lại bộ script này. Image đã lỗi 2 lần thì tự deploy bỏ qua: cài script xong, xóa `~/pc-cloud-deploy/current/state/failed-image` để lượt sau thử lại. Bộ script từ 2026-12-22 kiểm HTTPS qua cổng 443: chỉ cài khi Caddy đã phục vụ `server.*` ở 443 (xem `pc-server/headscale/README.md` § Chuyển từ sơ đồ cũ), nếu không lần deploy kế tiếp fail và rollback cũng fail dù Nest vẫn chạy.

## Vận hành

| Việc | Lệnh (trên EC2) |
|---|---|
| Xem log deploy | `journalctl -u pc-server-autodeploy -n 100` |
| Lần chạy tới | `systemctl list-timers pc-server-autodeploy.timer` |
| Tạm dừng tự deploy (vd đang sửa tay) | `sudo systemctl stop pc-server-autodeploy.timer` (bật lại: `start`) |
| Deploy tay 1 bản cụ thể | dừng timer, rồi `~/pc-cloud-deploy/current/deploy.sh ghcr.io/khanhphv/pc-server-nest:sha-abc1234` |
| Quay về bản trước | dừng timer, `~/pc-cloud-deploy/current/deploy.sh pc-server-nest-local:previous` |
| Áp dụng `.env` vừa sửa | `~/pc-cloud-deploy/current/apply-env.sh check`, hợp lệ thì chạy lại không có `check` |
| `Caddyfile` trên EC2 so với `main` | `~/pc-cloud-deploy/current/sync-caddyfile.sh check`; nạp ngay: bỏ `check` |
| `Caddyfile` mới trên `main` bị từ chối | `journalctl -u pc-server-autodeploy | grep -i caddyfile`; bản lỗi ở `state/Caddyfile.rejected`, sửa trên `main` rồi merge lại; muốn thử lại đúng bản đó (vd lỗi do dịch vụ khác): `rm state/Caddyfile.rejected` |
| Quay `Caddyfile` về bản trước | `cp ~/pc-cloud-deploy/backups/Caddyfile.before-<giờ> <đường dẫn Caddyfile>` (xem `docker inspect headscale-caddy`; **`cp`, không `mv`**), rồi `docker exec headscale-caddy caddy reload --config /etc/caddy/Caddyfile`; dừng timer hoặc revert trên `main` trước, không thì lượt sau nạp lại bản `main` |
| Caddy đang hỏng HTTPS do chính `Caddyfile` trên `main` | Bước đồng bộ tự hoãn ("đang lỗi sẵn"), sửa `main` không tự cứu được: quay về bản trước như dòng trên, rồi mới merge bản sửa |
| Bản đang chạy | `cat ~/pc-cloud-deploy/current/state/current-image`; `docker ps --filter name=pc-server-nest` |

**Không quay về bản trước `feat/server-driven-client` khi đã phát hành app lấy gói giá từ server** (app sau `pc-client-v0.4.4`): server cũ không gửi `packages` nên app đó không thuê trả tiền được, chỉ còn lượt miễn phí. Kết thúc phiên, ghép nối và chơi tiếp vẫn chạy.

Không `systemctl stop pc-server-autodeploy.service` khi đang deploy: service nhận SIGTERM sẽ quay lại bản cũ (cho tối đa 5 phút), nhưng reboot hay `kill -9` giữa chừng có thể để container dừng — khi đó chạy lại `deploy.sh` hoặc `docker start pc-server-nest`. Deploy tay khi timer đang chạy thì `deploy.sh` thoát mã 1 ("đang chạy"), chạy lại sau.

Đang bật timer mà deploy tay một bản khác `:main` thì lần chạy sau timer sẽ đưa về `:main` — luôn dừng timer trước. Muốn chặn hẳn một commit đã merge lên production: revert trên `main`.

## Backup hằng ngày

`pc-server-backup.timer` gọi `backup.sh` lúc 19:30 UTC: chép DB bằng SQLite backup API trong khi server vẫn chạy, nén vào `~/pc-cloud-deploy/backups/daily-*.db.gz` (giữ 7 bản), rồi `rclone copy` lên `PC_BACKUP_REMOTE` trong `backup.env`. Chép lỗi thì service báo đỏ và lần sau chép bù. Ổ đĩa sắp đầy thì bỏ lượt backup, không làm đầy thêm. Cài đặt, kiểm tra và khôi phục: [`docs/payments.md`](../../../docs/payments.md) § Backup.

## Test

`bash pc-server-nest/deploy/ec2/test/run.sh` (Linux, cần `flock` và `timeout`; có `python3` thì test luôn `backup.py` và `backup.sh`). Docker/curl/sudo được thay bằng stub. CI chạy trong job `pc-server-nest` của `pc-cloud-ci.yml`. Trên Windows: `docker run --rm -v "<repo>/pc-server-nest/deploy/ec2:/src:ro" python:3.12-slim bash /src/test/run.sh`.
