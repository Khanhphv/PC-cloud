# Headscale tự host (thay Tailscale cloud)

Control-plane tự host cho Tailscale client đã cài trên máy host (`pc-agent`), thay `login.tailscale.com`,
cộng 1 DERP relay tự host gần Việt Nam/Singapore để không phải phụ thuộc hạ tầng DERP công khai của
Tailscale Inc. Xem lý do ở `docs/design-decisions.md`.

**Chạy trên 1 VPS riêng** (không phải máy chạy `pc-server` ở nhà — nhà thường không có IP tĩnh,
khó xin TLS tự động). Hiện đã chuyển cả `pc-server` lên cùng VPS Singapore này (xem `../../terraform/`
để dựng VPS bằng Terraform — AWS `ap-southeast-1`), 1 instance chạy chung cả `pc-server` và stack
Headscale/derper/Caddy ở đây (3 stack không đụng cổng nhau).

Domain thật đang dùng: `headscale.pc-gaming.cloud` (Headscale), `derp.pc-gaming.cloud` (derper),
`server.pc-gaming.cloud` (pc-server-nest: web `/app/`, API, WebSocket agent) và domain gốc
`pc-gaming.cloud` (trang giới thiệu) — đã điền sẵn trong `.env.example`/`config/`.

## Sơ đồ cổng: Caddy là điểm vào HTTPS duy nhất

- **Caddy nghe 443** cho cả 4 hostname và định tuyến theo tên (`Caddyfile`): `headscale.*` → container
  `headscale:8080`; `server.*` và domain gốc → `pc-server-nest` ở `host.docker.internal:8080`;
  `derp.*` → `derper` ở `host.docker.internal:3340`. Caddy tự xin cert Let's Encrypt cho mọi hostname
  qua cổng 80 (HTTP-01), nên **mọi domain phải trỏ A record về VPS trước khi lên**.
- **`derper` chạy plain HTTP sau Caddy** (`-a=:3340`, không `-certmode`): derper chỉ bật TLS khi nghe
  đúng `:443` hoặc `certmode=manual`, còn lại phục vụ HTTP thường; Caddy chuyển tiếp cả HTTP Upgrade
  `DERP`. **STUN `3478/udp` vẫn đi thẳng vào derper** (vì vậy derper vẫn `network_mode: host`). Cổng
  3340 không mở trên security group.
- **Caddy nghe thêm 8443** cho `server.*` và `headscale.*` (kèm hostname domain cũ) để agent/client đã
  phát hành với URL `:8443` và node Tailscale đã join bằng `server_url` cũ không đứt. Bỏ cổng này (và
  mục tương ứng trong `terraform/network.tf`) khi mọi bản đã lên URL không cổng.
- Trang giới thiệu ở domain gốc; `/app/...` tại đó được Caddy chuyển hướng sang `server.*` để cookie
  đăng nhập chỉ nằm ở một host (riêng `/app/assets/*` phục vụ tại chỗ vì trang giới thiệu dùng chung
  bundle vite base `/app/`).

Sơ đồ cũ (tới 2026-12-22: derper tự giữ 443 + tự xin cert, Headscale và pc-server ở `:8443`) đã chạy thật
từ 2026-12-05, xem `../../memory-bank/decisions-log-archive.md`. Sơ đồ mới **chưa kiểm chứng trên VPS**
khi mới sửa — xem `docs/unverified-on-windows.md`.

### Chuyển từ sơ đồ cũ (derper giữ 443) sang sơ đồ mới trên VPS đang chạy

Làm lúc không có phiên thuê: recreate Caddy ngắt cả kết nối DERP đang relay. Thứ tự bắt buộc:

1. Trỏ A record domain gốc (`PC_LANDING_DOMAIN`) về VPS trước; backup `Caddyfile`, `docker-compose.yml`,
   `.env`, `config/`, `derper-certs/` (để quay lại).
2. Chép file mới, thêm `PC_LANDING_DOMAIN=` vào `.env`, `docker compose config -q`.
3. `docker compose up -d derper` (derper nhả 443, nghe 3340) → `docker compose up -d caddy` (bind 443;
   `depends_on` đã có derper nhưng vẫn nên làm tay 2 bước để thấy lỗi ngay) → `docker compose restart headscale`
   (`config.yaml` là bind mount, `up -d` không thấy `server_url` đổi).
4. Kiểm từ ngoài theo mục dưới; cert cho `derp.*` phải xin mới nên relay gián đoạn tới khi Caddy có cert.
5. Chỉ **sau khi** `https://server.*/app/login` trả 200 ở cổng 443 mới cài lại bộ `pc-server-nest/deploy/ec2`
   (`deploy.sh` mới kiểm HTTPS qua 443; cài sớm thì lần deploy kế tiếp fail và báo `PRODUCTION DOWN` oan).
6. Đổi `TS_LOGIN_SERVER` trong `.env` của Nest sang URL không cổng và `apply-env.sh` **trước khi phát hành
   client mới**: client so sánh URL Headscale bake sẵn với `login_server` server trả về **cả cổng**, lệch là
   báo "khóa kết nối Headscale không hợp lệ". Không phát hành client nào bake `:8443`.

### Sửa `Caddyfile` về sau

`Caddyfile` **tự deploy từ `main`** cùng timer của Nest (từ 2026-12-23): mỗi 5 phút `autodeploy.sh` trên EC2 tải
file này của nhánh `main` qua API GitHub, khác bản container đang thấy thì `caddy validate` trong container, ghi
đè tại chỗ và `caddy reload`, kiểm HTTPS cả 4 hostname trước/sau, hỏng thì tự trả bản cũ. **`caddy reload` cắt
ngay mọi kết nối đã HTTP Upgrade** (WebSocket agent, DERP đang relay — `stream_close_delay` của `reverse_proxy`
mặc định 0; đã đo thật khi review 2026-12-23): client tự nối lại sau vài giây, khách đang stream qua relay bị
khựng, nên **merge đổi `Caddyfile` lúc ít phiên thuê**. Chi tiết, cách tắt và cách quay lại:
`pc-server-nest/deploy/ec2/README.md` § `Caddyfile`. Quy trình thường: sửa file trong repo → CI job "Caddyfile
validate" (và lệnh dưới ở máy dev) → merge `main` → trong ~5 phút xem `journalctl -u pc-server-autodeploy` có dòng
"Đã nạp Caddyfile mới". Merge `main` là lên production, **hỏi người dùng trước khi merge**.

Kiểm cú pháp ở máy dev bằng Docker, **phải đặt 2 biến domain**: để trống thì `{$HEADSCALE_DOMAIN}` thành chuỗi
rỗng, site block biến thành `{` và Caddy báo nhầm `unrecognized global option: reverse_proxy`:

```bash
docker run --rm -e HEADSCALE_DOMAIN=headscale.pc-gaming.cloud -e DERP_DOMAIN=derp.pc-gaming.cloud -v "$PWD/pc-server/headscale/Caddyfile:/etc/caddy/Caddyfile:ro" caddy:2 caddy validate --config /etc/caddy/Caddyfile
```

**Chỉ khi cần gấp** (không chờ được timer, hoặc timer đang dừng): SSH vào EC2 rồi
`~/pc-cloud-deploy/current/sync-caddyfile.sh` (nạp bản `main` hiện tại, có kiểm tra như timer). Chép tay một bản
chưa có trên `main` thì phải ghi đè **tại chỗ** (`scp`/`cp` vào đúng file, không `mv` — bind mount một file theo
inode, `mv` xong container vẫn thấy bản cũ) rồi `docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile`;
và đưa lên `main` ngay, không thì lượt timer kế tiếp nạp lại bản `main`. Trong checkout `~/PC-cloud` trên EC2,
`git pull`/`git checkout -- .` đụng `Caddyfile` cũng thay inode: sau đó phải `docker compose up -d --force-recreate caddy`
(ngắt mọi kết nối qua Caddy, làm lúc không có phiên thuê) — `sync-caddyfile.sh` sẽ báo "lệch inode" nếu quên.

## Cài lần đầu

0. Dựng VPS bằng Terraform (`../../terraform/`, xem `README.md` ở đó) — tạo xong sẽ có 1 Elastic IP.
   Cổng cần mở (TCP 80, TCP 443, TCP 8443, UDP 3478) đã khai báo sẵn trong security group Terraform,
   không cần mở tay.
1. Trỏ DNS tay (Terraform không làm việc này): `HEADSCALE_DOMAIN`, `DERP_DOMAIN`, `PC_SERVER_DOMAIN`
   và `PC_LANDING_DOMAIN` (domain gốc) — A record về Elastic IP ở bước 0.
2. SSH vào VPS (`terraform output ssh_command`), copy thư mục `pc-server/headscale/` lên đó.
3. ```bash
   cp .env.example .env     # domain thật đã điền sẵn; điền PC_CLOUD_PROXY_SECRET
   ```
   `config/config.yaml` và `config/derp.yaml` cũng đã điền sẵn 2 domain thật — chỉ cần đổi nếu dùng
   domain khác (Headscale/derp map đọc trực tiếp từ file, chưa template qua biến môi trường).
4. ```bash
   docker compose up -d --build
   docker compose logs -f headscale derper caddy    # kiểm tra không lỗi, caddy xin cert LE xong cho mọi hostname
   ```
5. Tạo user + pre-auth key (key tĩnh, tái sử dụng được — đủ cho quy mô 1 operator hiện tại):
   ```bash
   docker exec headscale headscale users create pcagent-host
   docker exec headscale headscale preauthkeys create --user pcagent-host --reusable --expiration 999d
   ```
   Lệnh thứ 2 in ra 1 chuỗi key — copy lại.
6. Trên cùng VPS (nay `pc-server` cũng chạy ở đây, không còn ở nhà), điền vào `pc-server/.env`:
   ```
   TS_AUTHKEY=<key vừa tạo ở bước 5>
   TS_LOGIN_SERVER=https://headscale.pc-gaming.cloud
   ```
   rồi `docker compose up -d --build` cho `pc-server` (xem `../README.md`).

## Kiểm tra đã chạy chưa (test từ bên ngoài)

Luôn test từ máy khác, không SSH vào VPS rồi `curl localhost` — dễ bị firewall/NAT loopback của VPS che
mất lỗi thật mà client ở ngoài sẽ gặp (nhất là DNS chưa trỏ đúng hoặc security group chưa mở cổng).

```bash
# Trong VPS: container đang Up, không restart loop; caddy phải xin cert LE xong (không retry liên tục)
docker compose ps
docker compose logs -f headscale derper caddy

# Từ máy khác, ngoài VPS:
curl -v https://headscale.pc-gaming.cloud/health        # Headscale qua Caddy
curl -v https://derp.pc-gaming.cloud/                    # derper (qua Caddy) trả trang debug nếu sống
curl -sI https://server.pc-gaming.cloud/app/login        # 200: web qua Caddy
curl -sI https://pc-gaming.cloud/app/host                # 302 sang server.pc-gaming.cloud
curl -sI https://server.pc-gaming.cloud:8443/app/login   # 200: cổng cũ còn chạy
# Có Tailscale trên máy: relay dùng được chưa (region 900 phải có latency, không "unreachable")
tailscale netcheck
```
- Tất cả phải trả response hợp lệ, không timeout, không lỗi TLS — lỗi cert ở bước này nghĩa là Caddy
  chưa xin được Let's Encrypt cho hostname đó (xem `docker compose logs caddy`; thường do DNS chưa trỏ).
- Timeout/connection refused từ ngoài nhưng VPS tự `curl localhost` lại OK → kiểm tra DNS đã trỏ đúng
  Elastic IP chưa (và phải để "DNS only", **không Proxied** qua Cloudflare — agent cần IP thật, STUN
  cần IP gốc), và security group (`terraform/`) đã mở đúng cổng 80/443/8443/3478 UDP chưa.

## Kiểm tra đã join đúng Headscale (không phải Tailscale cloud)

Trên máy host Windows sau khi agent tự join:
```powershell
"C:\Program Files\Tailscale\tailscale.exe" status
```
Agent sẽ hiện trong `docker exec headscale headscale nodes list` trên VPS.

## Tự đăng ký pc-client Windows khi chọn host

1. Tạo user riêng cho client bằng `docker exec headscale headscale users create pccloud-client`.
   Lấy ID bằng `docker exec headscale headscale users list` và điền vào `HEADSCALE_CLIENT_USER_ID`
   trong `pc-server/.env`.
2. Cấu hình chính sách Headscale để user này chỉ truy cập các host và cổng cần thiết.
   Quyền ghép nối trong PC Cloud kiểm soát việc cấp key. Chính sách Headscale kiểm soát
   truy cập mạng sau khi node đã join. Khi cần gỡ một thiết bị khỏi mạng, thu hồi node đó trong Headscale.
3. Chạy `docker exec headscale headscale apikeys create` và lưu API key vào
   `HEADSCALE_CLIENT_API_KEY` trong cùng file trên server. Đặt `TS_LOGIN_SERVER` là URL HTTPS của
   Headscale và khởi động lại `pc-server` bằng `docker compose up -d --build` trong thư mục `pc-server`.
   Xoay API key trước khi hết hạn. Key quản trị chỉ nằm trên server.
4. Trên bản Windows đã build với `PC_CLOUD_HEADSCALE_URL` trỏ đến cùng Headscale, chọn host đã được cấp quyền.
   Khi host dùng Tailscale, app lấy pre-auth key dùng một lần, hạn 5 phút, rồi đăng ký và tiếp tục
   kết nối. Nếu đang dùng mạng Tailscale cá nhân, app chuyển sang mạng PC Cloud. Có thể chọn lại
   mạng cá nhân từ biểu tượng Tailscale ở khay hệ thống.

## Khi cần đổi/mint key theo từng agent (chưa làm ở giai đoạn này)

Hiện dùng 1 key tĩnh cho tất cả agent — đủ cho quy mô hiện tại (1 operator, vài máy). Khi mở rộng ra
nhiều operator/tiệm net (roadmap mục 7 ở `AGENTS.md`), cần đổi sang mint key riêng theo từng agent qua
API/gRPC của Headscale — việc này chưa làm, không phải quên.
