# Headscale tự host (thay Tailscale cloud)

Control-plane tự host cho Tailscale client đã cài trên máy host (`pc-agent`), thay `login.tailscale.com`,
cộng 1 DERP relay tự host gần Việt Nam/Singapore để không phải phụ thuộc hạ tầng DERP công khai của
Tailscale Inc. Xem lý do ở `CLAUDE.md` § Quyết định thiết kế.

**Chạy trên 1 VPS riêng** (không phải máy chạy `pc-server` ở nhà — nhà thường không có IP tĩnh,
khó xin TLS tự động). `pc-server` ở nhà vẫn giữ nguyên, chỉ cần trỏ `-ts-login-server` sang domain
Headscale ở đây.

## Vì sao 2 domain, cổng 8443 cho Headscale?

- `derper` (DERP relay) cần tự xin chứng chỉ Let's Encrypt trên **đúng cổng 443** của domain riêng
  (`DERP_DOMAIN`) — đây là cách vận hành chuẩn/được hỗ trợ tốt nhất của `derper`, không nên đổi cổng.
- `headscale` (qua Caddy) vì vậy dùng domain khác (`HEADSCALE_DOMAIN`) ở **cổng 8443**, để không đụng
  cổng 443 của `derper` trên cùng 1 IP VPS. Tailscale client chấp nhận `server_url` ở cổng bất kỳ, nên
  không ảnh hưởng gì tới việc join.
- Caddy tự xin cert cho `HEADSCALE_DOMAIN` qua cổng 80 (không đụng cổng 443/`derper`).

**Chưa kiểm chứng trên VPS thật** (ghi theo đúng tinh thần mục "CHƯA kiểm chứng" của `CLAUDE.md`):
sơ đồ cổng trên là thiết kế trên giấy dựa theo tài liệu chính thức của `derper`/Caddy/Headscale, chưa
từng deploy thật để xác nhận không có xung đột cổng hay vấn đề gia hạn cert. Ưu tiên kiểm chứng khi có
VPS thật, trước khi coi đây là xong.

## Cài lần đầu

1. Trỏ DNS: cả `HEADSCALE_DOMAIN` và `DERP_DOMAIN` (A record) về IP VPS.
2. Mở cổng trên VPS/firewall: TCP 80, TCP 8443, TCP 443, UDP 3478.
3. ```bash
   cp .env.example .env     # điền HEADSCALE_DOMAIN, DERP_DOMAIN
   ```
   Sửa `headscale.example.com` trong `config/config.yaml` và `derp.example.com` trong `config/derp.yaml`
   thành đúng 2 domain ở `.env` (Headscale/derp map hiện đọc trực tiếp từ file, chưa template qua biến
   môi trường).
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
6. Ở máy chạy `pc-server` (tại nhà), điền vào `pc-server/.env`:
   ```
   TS_AUTHKEY=<key vừa tạo ở bước 5>
   TS_LOGIN_SERVER=https://headscale.example.com:8443
   ```
   rồi `docker compose up -d --build` lại `pc-server`.

## Kiểm tra đã join đúng Headscale (không phải Tailscale cloud)

Trên máy host Windows sau khi agent tự join:
```powershell
"C:\Program Files\Tailscale\tailscale.exe" status
```
Agent sẽ hiện trong `docker exec headscale headscale nodes list` trên VPS.

## Khi cần đổi/mint key theo từng agent (chưa làm ở giai đoạn này)

Hiện dùng 1 key tĩnh cho tất cả agent — đủ cho quy mô hiện tại (1 operator, vài máy). Khi mở rộng ra
nhiều operator/tiệm net (roadmap mục 7 ở `CLAUDE.md`), cần đổi sang mint key riêng theo từng agent qua
API/gRPC của Headscale — việc này chưa làm, không phải quên.
