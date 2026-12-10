# Headscale tự host (thay Tailscale cloud)

Control-plane tự host cho Tailscale client đã cài trên máy host (`pc-agent`), thay `login.tailscale.com`,
cộng 1 DERP relay tự host gần Việt Nam/Singapore để không phải phụ thuộc hạ tầng DERP công khai của
Tailscale Inc. Xem lý do ở `CLAUDE.md` § Quyết định thiết kế.

**Chạy trên 1 VPS riêng** (không phải máy chạy `pc-server` ở nhà — nhà thường không có IP tĩnh,
khó xin TLS tự động). Hiện đã chuyển cả `pc-server` lên cùng VPS Singapore này (xem `../../terraform/`
để dựng VPS bằng Terraform — AWS `ap-southeast-1`), 1 instance chạy chung cả `pc-server` và stack
Headscale/derper/Caddy ở đây (3 stack không đụng cổng nhau).

Domain thật đang dùng: `headscale.pc-cloud.vsharp.net` (Headscale) và `derp.pc-cloud.vsharp.net`
(derper) — đã điền sẵn trong `.env.example`/`config/`.

## Vì sao 2 domain, cổng 8443 cho Headscale?

- `derper` (DERP relay) cần tự xin chứng chỉ Let's Encrypt trên **đúng cổng 443** của domain riêng
  (`DERP_DOMAIN`) — đây là cách vận hành chuẩn/được hỗ trợ tốt nhất của `derper`, không nên đổi cổng.
- `headscale` (qua Caddy) vì vậy dùng domain khác (`HEADSCALE_DOMAIN`) ở **cổng 8443**, để không đụng
  cổng 443 của `derper` trên cùng 1 IP VPS. Tailscale client chấp nhận `server_url` ở cổng bất kỳ, nên
  không ảnh hưởng gì tới việc join.
- Caddy tự xin cert cho `HEADSCALE_DOMAIN` qua cổng 80 (không đụng cổng 443/`derper`).

**Đã kiểm chứng trên VPS thật (2026-12-05):** sơ đồ cổng trên đã deploy thật lên EC2 Singapore, `curl`
từ máy ngoài VPS xác nhận cả `headscale.pc-cloud.vsharp.net:8443` và `derp.pc-cloud.vsharp.net` trả
response hợp lệ, cert Let's Encrypt hợp lệ — không xung đột cổng, không vấn đề gia hạn cert ban đầu.
Chi tiết các lỗi thật gặp phải và cách sửa: xem `../../memory-bank/decisions-log.md` mục 2026-12-05.

## Cài lần đầu

0. Dựng VPS bằng Terraform (`../../terraform/`, xem `README.md` ở đó) — tạo xong sẽ có 1 Elastic IP.
   Cổng cần mở (TCP 80, TCP 8443, TCP 443, UDP 3478) đã khai báo sẵn trong security group Terraform,
   không cần mở tay.
1. Trỏ DNS tay (Terraform không làm việc này): `HEADSCALE_DOMAIN` (`headscale.pc-cloud.vsharp.net`)
   và `DERP_DOMAIN` (`derp.pc-cloud.vsharp.net`) — A record về Elastic IP ở bước 0.
2. SSH vào VPS (`terraform output ssh_command`), copy thư mục `pc-server/headscale/` lên đó.
3. ```bash
   cp .env.example .env     # domain thật đã điền sẵn (headscale.pc-cloud.vsharp.net / derp.pc-cloud.vsharp.net)
   ```
   `config/config.yaml` và `config/derp.yaml` cũng đã điền sẵn 2 domain thật — chỉ cần đổi nếu dùng
   domain khác (Headscale/derp map đọc trực tiếp từ file, chưa template qua biến môi trường).
4. ```bash
   docker compose up -d --build
   docker compose logs -f headscale derper caddy    # kiểm tra không lỗi, derper xin cert LE thành công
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
   TS_LOGIN_SERVER=https://headscale.pc-cloud.vsharp.net:8443
   ```
   rồi `docker compose up -d --build` cho `pc-server` (xem `../README.md`).

## Kiểm tra đã chạy chưa (test từ bên ngoài)

Luôn test từ máy khác, không SSH vào VPS rồi `curl localhost` — dễ bị firewall/NAT loopback của VPS che
mất lỗi thật mà client ở ngoài sẽ gặp (nhất là DNS chưa trỏ đúng hoặc security group chưa mở cổng).

```bash
# Trong VPS: container đang Up, không restart loop; derper phải xin cert LE xong (không retry liên tục)
docker compose ps
docker compose logs -f headscale derper caddy

# Từ máy khác, ngoài VPS:
curl -v https://headscale.pc-cloud.vsharp.net:8443/health   # Headscale qua Caddy
curl -v https://derp.pc-cloud.vsharp.net/                    # derper tự trả trang debug nếu sống
```
- Cả 2 phải trả response hợp lệ, không timeout, không lỗi TLS — lỗi cert ở bước này nghĩa là derper/Caddy
  chưa xin được Let's Encrypt (xem lại log ở trên).
- Timeout/connection refused từ ngoài nhưng VPS tự `curl localhost` lại OK → kiểm tra DNS đã trỏ đúng
  Elastic IP chưa (và phải để "DNS only", **không Proxied** qua Cloudflare — `derper` cần IP gốc để xin
  cert + làm STUN), và security group (`terraform/`) đã mở đúng cổng 80/8443/443/3478 UDP chưa.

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
nhiều operator/tiệm net (roadmap mục 7 ở `CLAUDE.md`), cần đổi sang mint key riêng theo từng agent qua
API/gRPC của Headscale — việc này chưa làm, không phải quên.
