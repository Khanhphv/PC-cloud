# pc-server

Server điều phối: nhận dữ liệu từ agent qua WebSocket, lưu SQLite, có API JSON để xem thông tin kết nối và ghép nối Moonlight.

## Chạy bằng Docker

```bash
cp .env.example .env      # rồi điền AGENT_TOKEN, API_TOKEN
mkdir -p data && chown 10001:10001 data   # image chạy non-root (uid 10001) — tạo trước thư mục
                                           # đúng quyền, nếu không Docker tự tạo thuộc root, "app"
                                           # user không ghi được, lỗi permission denied khi tạo db
docker compose up -d --build
docker compose logs -f server
```

Server lắng nghe ở `:8080` (map ra `localhost:8080`). Đang chạy trên VPS Singapore (xem `../terraform/`
để dựng VPS + `headscale/README.md` cho stack cùng instance), domain thật `server.pc-cloud.vsharp.net`
(trỏ DNS tay về Elastic IP của VPS). Agent kết nối:
```
pc-agent.exe -server ws://server.pc-cloud.vsharp.net:8080/ws -token <AGENT_TOKEN>
```
Chạy ở nhà (cách cũ, không khuyến nghị — không có IP tĩnh): tự port-forward cổng `8080` trên router
hoặc đặt sau reverse proxy/VPN riêng, rồi dùng IP/domain đó thay cho `server.pc-cloud.vsharp.net` ở trên.

Gọi API:
```bash
curl -H "Authorization: Bearer <API_TOKEN>" http://localhost:8080/api/agents
```

Dừng: `docker compose down`. Dữ liệu vẫn giữ trong `./data`.

## Chạy không cần Docker
```bash
go run . -token <AGENT_TOKEN> -api-token <API_TOKEN>
```

## Flag
| Flag | |
|---|---|
| `-addr` | Địa chỉ lắng nghe, mặc định `:8080` |
| `-db` | File SQLite |
| `-token` | Token agent (bắt buộc) |
| `-api-token` | Token cho `/api` |
| `-ts-authkey`, `-ts-login-server` | Tự cài Tailscale cho agent khi không vào được trực tiếp. Khuyến nghị tự host Headscale (xem `headscale/README.md`) và điền domain Headscale vào `-ts-login-server`, thay vì dùng tài khoản Tailscale cloud |
| `-tz` | Múi giờ cho báo cáo, mặc định 7 |

## API
| Endpoint | |
|---|---|
| `GET /api/agents` | Danh sách máy, trạng thái, chế độ kết nối |
| `GET /api/agents/{id}` | Thông tin phần cứng đầy đủ |
| `GET /api/agents/{id}/connect` | Địa chỉ để nhập vào Moonlight |
| `POST /api/agents/{id}/pair` | `{"pin":"1234","name":"..."}`: ghép nối Moonlight |
| `POST /api/agents/{id}/refresh` | Yêu cầu agent kiểm tra lại Sunshine |
| `GET /api/agents/{id}/metrics?hours=24` | Chỉ số theo thời gian |
| `GET /api/agents/{id}/network` | Lịch sử test mạng |
| `POST /api/agents/{id}/network-test` | Test mạng ngay |
| `GET /api/report/idle-by-hour` | % máy rảnh theo giờ |
| `GET /api/report/network` | Tổng hợp mạng theo IP public |

## Kiểm tra server đã chạy chưa (test từ bên ngoài)

Luôn test từ máy khác, không SSH vào VPS rồi `curl localhost` — `curl` ngay trong VPS không phát hiện
được lỗi DNS/security group mà khách thật ở ngoài sẽ gặp.

```bash
# Trong VPS: container đang Up, không bị restart loop, log không lỗi
docker compose ps
docker compose logs -f server

# Từ máy khác (laptop, điện thoại 4G...), không phải từ trong VPS:
curl -o /dev/null -s -w "%{http_code}\n" http://server.pc-cloud.vsharp.net:8080/
curl -H "Authorization: Bearer <API_TOKEN>" http://server.pc-cloud.vsharp.net:8080/api/agents
```
- Trả JSON hợp lệ (mảng rỗng `[]` nếu chưa có agent nào connect) = server sống, cổng đã mở, DNS đã trỏ đúng.
- Timeout/connection refused từ ngoài nhưng `curl localhost` trong VPS lại OK → DNS chưa trỏ đúng Elastic
  IP, hoặc security group (`terraform/`) chưa mở cổng `8080`.
- Chưa có endpoint `/healthz` riêng — dùng luôn 1 route API thật (`/api/agents`) làm phép thử "còn sống".

## Tự host Headscale (thay Tailscale cloud)

Thư mục `headscale/` có sẵn docker-compose + hướng dẫn để tự host Headscale (control-plane) + 1 DERP
relay gần VN/SG, chạy trên 1 VPS riêng. Xem `headscale/README.md`. Sau khi có domain Headscale, điền
`TS_AUTHKEY`/`TS_LOGIN_SERVER` ở `.env` của `pc-server` (file này) như trên.

Để PC Cloud Windows tự vào mạng khi chọn host chạy qua Tailscale, cấu hình thêm
`HEADSCALE_CLIENT_API_KEY` và `HEADSCALE_CLIENT_USER_ID` theo [hướng dẫn Headscale](headscale/README.md).
Server chỉ cấp key cho thiết bị đã xác thực và có quyền với host đó. Nếu cần cài
Tailscale lần đầu, Windows vẫn có thể yêu cầu xác nhận cài đặt.

## Lưu ý khi chạy server trên VPS (Singapore)
- Nếu đặt server sau reverse proxy/load balancer, server lấy IP thật của agent từ header `X-Forwarded-For` do proxy gắn vào.
- Phép thử "khách có vào thẳng được Sunshine không" chạy từ chính VPS tới IP public của PC host — vì server ở mạng khác (không cùng mạng nhà với PC host) nên không bị ảnh hưởng bởi NAT loopback như khi chạy server ở nhà.
- Server mở ra Internet nên luôn đặt `API_TOKEN`. Không commit `.env` lên git.

## Phát hành và cập nhật PC Cloud (Windows x64)

### Thiết lập một lần

1. Tạo một cặp khóa Ed25519 và lưu khóa riêng ở nơi quản lý bí mật. Chạy lệnh dưới đây để lấy khóa công khai 32 byte dạng base64.

   ```sh
   openssl genpkey -algorithm ED25519 -out pc-cloud-release.pem
   openssl pkey -in pc-cloud-release.pem -pubout -outform DER | tail -c 32 | openssl base64 -A
   ```

2. Đặt khóa công khai vào GitHub Actions variable `PC_CLOUD_UPDATE_KEY` và cùng giá trị trong `pc-server/.env`. Đặt nội dung PEM của **khóa riêng**, mã hóa base64 một dòng, vào secret `PC_CLOUD_SIGNING_KEY` của GitHub environment `pc-cloud-release`. Giữ khóa riêng ngoài repo và máy chủ.
3. Triển khai cấu hình Caddy đã thêm reverse proxy cho `pc-server` trên cổng HTTPS 8443. Với domain hiện tại, đặt GitHub Actions variable `PC_CLOUD_SERVER_URL` thành `https://server.pc-cloud.vsharp.net:8443`. Agent cài lần đầu sẽ dùng `wss://server.pc-cloud.vsharp.net:8443/ws`. Nếu đổi domain, cấu hình `PC_SERVER_DOMAIN` của stack Caddy và các URL cho khớp.
4. Đặt `RELEASE_CATALOG=/data/releases.json` trong `pc-server/.env`. File phía host là `pc-server/data/releases.json`. Có thể bắt đầu với `{}`. Giữ `API_TOKEN` để đăng nhập màn hình quản trị cập nhật.

### Mỗi lần phát hành

- Tạo tag theo thành phần, ví dụ `pc-client-v0.1.0` hoặc `pc-agent-v0.3.0`, rồi push tag. Workflow build gói Windows và thêm vào GitHub Release cùng file mô tả gói đã ký. URL trong mô tả phải truy cập được từ các máy cần nâng cấp. Nếu repo GitHub giới hạn quyền tải, cần thiết lập nguồn tải nội bộ trước khi bật chính sách cập nhật.
- Tải `client-release.json` và `agent-release.json` của các phiên bản muốn phân phối. Gộp với danh mục hiện tại bằng `jq -s 'add'`, sau đó thay `data/releases.json` bằng cách ghi file tạm trong cùng thư mục rồi đổi tên. Gói và chữ ký đã phát hành cần được giữ lại khi còn agent có yêu cầu chờ.
- Pha đầu, cài MSI trực tiếp trên máy client. Nếu đang dùng bản portable, giữ bản cũ cho đến khi xác nhận cấu hình và pairing trong bản cài mới. Với agent, đặt `install-release.ps1` cạnh `pc-agent-windows-x64.exe` và chạy PowerShell với quyền Administrator. Bản cài mới dùng URL WSS và token đóng gói trong agent. Truyền `-Server` để chọn URL khác và nhập token. Trình cài giữ ID từ `C:\pc-agent` nếu có. Có thể kiểm tra phiên bản bằng `pc-agent.exe -version`.
- Mở `/admin/updates` qua HTTPS, nhập `API_TOKEN` và bấm **Tải trạng thái**. **Cập nhật agent** chờ Sunshine báo rảnh, **Cập nhật ngay** bỏ bước chờ sau khi xác nhận. Trạng thái agent offline được lưu vào SQLite. Agent chỉ báo đã cài sau khi chạy bản mới và kết nối lại, hoặc báo lỗi sau khi khôi phục bản cũ.
- Sau khi thử nâng cấp thật trên Windows, đặt **Phiên bản tối thiểu** theo từng thành phần. Để trống để tắt ngưỡng. Đổi ngưỡng sẽ tính lại yêu cầu cập nhật bắt buộc đang chờ. Các yêu cầu thủ công và bản đang cài vẫn được giữ. Nếu phát hành lỗi, hạ ngưỡng trước rồi phát hành bản sửa với số phiên bản cao hơn.

Giới hạn hiện tại: chính sách phiên bản áp dụng với API PC Cloud và client có bước kiểm tra trước `launch`/`resume`. Sunshine vẫn phục vụ GameStream trực tiếp, nên client cũ đã ghép nối sẵn hoặc Moonlight thêm host bằng địa chỉ vẫn có thể truy cập ngoài luồng PC Cloud. Để chặn các kết nối đó cần bổ sung kiểm soát `launch`/`resume` ở host.

## Dashboard thiết bị

Mở `/admin/devices` qua HTTPS, đăng nhập với tên `admin` và mật khẩu là giá trị `-api-token` của server. Khi token trống, server từ chối truy cập dashboard. Trang hiển thị host đã ghi nhận, trạng thái kết nối agent tại thời điểm tải trang và thông tin kết nối gần nhất do server lưu. Nhấn **Làm mới** để cập nhật.

### Đăng ký và cấp quyền cho client

Đặt cùng một giá trị bí mật ngẫu nhiên cho `PC_CLOUD_PROXY_SECRET` trong môi trường của Caddy và pc-server. Caddy ghi đè header nội bộ khi chuyển tiếp từ virtual host HTTPS. Bảo vệ kết nối nội bộ từ Caddy tới server. Khi biến này trống, server chỉ nhận đăng ký, phân quyền và API client v1 trên kết nối TLS trực tiếp.

Mở app để thiết bị đăng ký. Quản trị viên đăng nhập `/admin/clients` qua HTTPS bằng tài khoản `admin` và `API_TOKEN`, sau đó cấp quyền cho từng host. Bản agent có báo cáo `host.health` và kết nối WSS là điều kiện để dùng relay v1. Thu hồi quyền có hiệu lực với yêu cầu mới qua API v1. Route public cũ vẫn tồn tại trong thời gian chờ pilot.

Để tự động cấp quyền ghép nối cho mọi client đã đăng ký và chưa bị thu hồi, đặt `PC_CLOUD_AUTO_GRANT_HOSTS=1` trong `.env` của `pc-server` rồi chạy `docker compose up -d --build` từ thư mục `pc-server`. Nếu chạy trực tiếp, đặt biến này trong môi trường của tiến trình `pc-server` rồi khởi động lại. Chế độ này áp dụng cho cả client lẫn host hiện có và đăng ký sau này. Quyền thủ công theo từng cặp chỉ có hiệu lực trở lại khi đặt biến về `0` hoặc bỏ biến và khởi động lại. API đăng ký cho phép client tự đăng ký, nên khi bật chế độ này, bất kỳ thiết bị nào truy cập được API đăng ký đều có thể nhận quyền ghép nối.

### Đăng nhập Discord cho người thuê

Trong Discord Developer Portal, đăng ký redirect URI chính xác `http://127.0.0.1:47831/discord/callback`. Cấu hình `DISCORD_CLIENT_ID` và `DISCORD_CLIENT_SECRET` trong môi trường của pc-server, rồi khởi động lại. Client mở trình duyệt mặc định và yêu cầu scope `identify`. Client secret chỉ nằm trên server.

Mở `/admin/pilot` qua HTTPS, đăng nhập bằng tài khoản quản trị hiện có. Trong **Mời người thuê**, nhập Discord user ID dạng số. Với người thuê cũ, chọn khóa cũ khi liên kết để giữ phiên và hạn hiện tại. Trong **Cấp lượt thử**, chọn tài khoản đã mời, PC đã đăng ký và số phút. Mỗi cặp người thuê và PC có một lượt. Có thể cấp lại sau khi hết hạn. Khi người thuê đang sử dụng một PC, cấp lượt trên PC khác vẫn giữ nguyên phiên đang chạy.

Mở client, chọn **Đăng nhập Discord**, rồi quay lại client. Sau khi đóng hẳn và mở lại, đăng nhập cùng tài khoản để mở **Phiên của bạn** và kết nối lại trước hạn cũ. Mã đăng nhập pilot từ bản cũ đã ngừng hiệu lực.

Để bật đăng nhập Discord trên web, đăng ký thêm redirect URI HTTPS kết thúc bằng `/pilot/callback` và đặt URL đó trong `DISCORD_WEB_REDIRECT_URI`. Đặt `PC_CLOUD_ADMIN_DISCORD_ID` bằng Discord user ID của quản trị viên pilot. Chủ máy được mời bằng Discord user ID qua trang quản trị, sau đó dùng tray trên PC Windows để liên kết máy và quản lý tại `/owner`. Trang cấu hình lưu giá theo VND/giờ và thời lượng thử theo phút.

Gói Windows đặt `install-release.ps1`, `pc-cloud-tray.exe` và agent trong cùng thư mục tải về. Bộ cài đăng ký hai tác vụ Windows riêng cho agent và tray. PC mới cần chủ máy bật cho thuê sau khi liên kết.

Với host pilot qua Tailscale, giữ cấu hình Headscale dành cho client. Client yêu cầu khóa một lần sau khi agent xác nhận lượt giữ PC và kiểm tra lại phiên trước khi ghép nối.

Trên host Windows chuyên dụng, lượt pilot chuyển dịch vụ Sunshine sang khởi động thủ công. Sau lần khởi động lại mà phiên đã quá hạn, agent bật luật chặn inbound trước khi khởi động Sunshine để dọn. Luật này được mở khi agent cài lượt giữ PC tiếp theo. Các tác vụ phục hồi khi thức dậy và thứ tự mở lại mạng cần được kiểm chứng theo checklist pilot.

### Sunshine dành cho host pilot

Host Windows pilot cần bản Sunshine có kiểm tra hạn ngay tại điểm nhận kết nối. Dùng mã nguồn Sunshine tag `v2026.1210.14002` và áp dụng `python3 pc-agent/sunshine/apply-pilot.py /path/to/sunshine` từ repo PC Cloud trước khi build bộ cài Sunshine. Cài bản đó trên host chuyên dụng trước khi mở cho thuê. Agent cài bằng `install-release.ps1` lưu hạn tại `%ProgramFiles%\PC Cloud Agent\pilot-guard.json`. Bản Sunshine pilot đọc lại hạn ở mỗi lần xác thực GameStream và mỗi yêu cầu mở, nối lại hoặc thiết lập RTSP. Server chỉ đưa host quảng bá `PcCloudLeaseGate` vào luồng pilot.

Ca C++ `pc_cloud_lease_test.cpp` có thể build với C++20 và include path của nlohmann/json trong cây Sunshine. Chạy các ca hết hạn trong lúc ngủ và kết nối lại ngay khi mạng trở lại theo phiếu kiểm chứng Windows.
