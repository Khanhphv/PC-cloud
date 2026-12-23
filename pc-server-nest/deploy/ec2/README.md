# Tự deploy pc-server-nest lên EC2 (CD kiểu kéo)

Merge `main` có đổi `pc-server-nest/` → workflow `pc-server-image.yml` test + đẩy `ghcr.io/khanhphv/pc-server-nest:main` → trong ≤ 5 phút, timer trên EC2 thấy image mới và deploy. GitHub không SSH hay gọi gì vào EC2 (Security Group chỉ mở cổng 22 cho IP operator). Lý do chọn cách này: `docs/design-decisions.md` § "CD server".

## Một lần deploy (`deploy.sh <image>`)

1. Kéo image (lỗi thì dừng, production chưa bị đụng).
2. Gắn tag cục bộ `pc-server-nest-local:previous` vào image đang chạy (để quay lại kể cả khi `:main` đã dời). Chạy lại đúng image đang chạy (vd `apply-env.sh`) thì giữ nguyên tag này.
3. Dừng container `pc-server-nest` → backup SQLite (`backup.py`, qua `sudo`, vào `~/pc-cloud-deploy/backups/before-deploy-*.db`) → chạy image mới.
4. `smoke.cjs` trong container (chờ tối đa 60s cho Nest khởi động/migrate) + 4 URL HTTPS qua Caddy (cổng 443, đổi bằng `PC_DEPLOY_TLS_PORT`).
5. Lỗi trước khi xoá container cũ (dừng/backup lỗi): `docker start` lại container cũ, DB chưa bị đụng. Lỗi sau đó: khôi phục DB từ backup vừa tạo (bản mới có thể đã migrate DB), chạy lại image cũ. Cả hai trường hợp đều kiểm tra lại bản cũ; vẫn hỏng mà `.env` khác lần chạy tốt gần nhất thì dùng lại `state/env.good` (bản đang sửa chuyển sang `.env.failed`). Hỏng nữa tức là lỗi không do `.env`: trả lại bản đang sửa và log `PRODUCTION DOWN`. Rồi ghi image ID vào `state/failed-image`. `autodeploy.sh` thử lại image lỗi đúng 1 lần (lỗi có thể tạm thời), lỗi lần 2 thì chờ bản mới hơn trên `:main`.
6. Thành công: ghi `state/current-image` và `state/env.good` (bản sao `.env` đã dùng cho lần deploy đó), xoá image `pc-server-nest` khác bản đang chạy + bản trước, giữ 10 backup mới nhất.

Agent mất WebSocket ~10–20s trong lúc deploy rồi tự kết nối lại.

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

`deploy.sh` chỉ chạy khi đã có container `pc-server-nest` (để còn bản quay lại). Container cũ thuộc compose project khác (vd `pc-cloud-nest-main`) vẫn được thay — script dừng/xoá theo tên container. Cập nhật script về sau: chạy lại 2 lệnh đầu (xóa thư mục tạm, scp) rồi chạy `/tmp/pc-server-deploy/install.sh` (không cần `--env` nữa); tự deploy chỉ thay image, **không** cập nhật các script này. Bản `smoke.cjs` từ 2026-12-22 kiểm `/app/` và `/api/web/me` thay cho `/admin/updates.js`; server đã bỏ hẳn URL cũ (2026-12-23), nên **phải cài bộ script này trước khi bản server đó lên `main`**, không thì smoke cũ fail và tự deploy quay về bản cũ mãi. Bộ script từ 2026-12-22 kiểm HTTPS qua cổng 443: chỉ cài khi Caddy đã phục vụ `server.*` ở 443 (xem `pc-server/headscale/README.md` § Chuyển từ sơ đồ cũ), nếu không lần deploy kế tiếp fail và rollback cũng fail dù Nest vẫn chạy.

## Vận hành

| Việc | Lệnh (trên EC2) |
|---|---|
| Xem log deploy | `journalctl -u pc-server-autodeploy -n 100` |
| Lần chạy tới | `systemctl list-timers pc-server-autodeploy.timer` |
| Tạm dừng tự deploy (vd đang sửa tay) | `sudo systemctl stop pc-server-autodeploy.timer` (bật lại: `start`) |
| Deploy tay 1 bản cụ thể | dừng timer, rồi `~/pc-cloud-deploy/current/deploy.sh ghcr.io/khanhphv/pc-server-nest:sha-abc1234` |
| Quay về bản trước | dừng timer, `~/pc-cloud-deploy/current/deploy.sh pc-server-nest-local:previous` |
| Áp dụng `.env` vừa sửa | `~/pc-cloud-deploy/current/apply-env.sh check`, hợp lệ thì chạy lại không có `check` |
| Bản đang chạy | `cat ~/pc-cloud-deploy/current/state/current-image`; `docker ps --filter name=pc-server-nest` |

Không `systemctl stop pc-server-autodeploy.service` khi đang deploy: service nhận SIGTERM sẽ quay lại bản cũ (cho tối đa 5 phút), nhưng reboot hay `kill -9` giữa chừng có thể để container dừng — khi đó chạy lại `deploy.sh` hoặc `docker start pc-server-nest`. Deploy tay khi timer đang chạy thì `deploy.sh` thoát mã 1 ("đang chạy"), chạy lại sau.

Đang bật timer mà deploy tay một bản khác `:main` thì lần chạy sau timer sẽ đưa về `:main` — luôn dừng timer trước. Muốn chặn hẳn một commit đã merge lên production: revert trên `main`.

## Backup hằng ngày

`pc-server-backup.timer` gọi `backup.sh` lúc 19:30 UTC: chép DB bằng SQLite backup API trong khi server vẫn chạy, nén vào `~/pc-cloud-deploy/backups/daily-*.db.gz` (giữ 7 bản), rồi `rclone copy` lên `PC_BACKUP_REMOTE` trong `backup.env`. Chép lỗi thì service báo đỏ và lần sau chép bù. Ổ đĩa sắp đầy thì bỏ lượt backup, không làm đầy thêm. Cài đặt, kiểm tra và khôi phục: [`docs/payments.md`](../../../docs/payments.md) § Backup.

## Test

`bash pc-server-nest/deploy/ec2/test/run.sh` (Linux, cần `flock`; có `python3` thì test luôn `backup.py` và `backup.sh`). Docker/curl/sudo được thay bằng stub. CI chạy trong job `pc-server-nest` của `pc-cloud-ci.yml`. Trên Windows: `docker run --rm -v "<repo>/pc-server-nest/deploy/ec2:/src:ro" python:3.12-slim bash /src/test/run.sh`.
