# PC Cloud Server trên NestJS

Server NestJS phục vụ agent, Moonlight client và trang quản trị. Chạy cục bộ cạnh server Go trên cổng 8081. Dùng `GET /api/agents` để xem máy và trạng thái kết nối.

## Chạy cục bộ

Dùng Node.js 24 và chạy từ thư mục `pc-server-nest`.

```sh
npm ci
npm run build
AGENT_TOKEN=local-agent API_TOKEN=local-api npm start
```

Server mặc định lắng nghe ở `127.0.0.1:8081` và tạo `data/pc-server-nest.db`. Có thể chỉnh qua `HOST`, `PORT` và `PC_SERVER_DB`. Dùng database riêng cho bản thử nghiệm. Hai biến token bắt buộc phải có giá trị. Các token trong ví dụ chỉ dùng cho kiểm tra cục bộ.

Từ thư mục gốc repo, gửi dữ liệu giả lập và kiểm tra danh sách máy:

```sh
(cd pc-simulator && go run . -server ws://127.0.0.1:8081/ws -token local-agent \
  -venues 1 -machines 1 -backfill 10s -backfill-step 5s -interval 0)
curl -H 'Authorization: Bearer local-api' http://127.0.0.1:8081/api/agents
```

## Kiểm tra

`npm test` chạy unit test SQLite và test tích hợp trên loopback với database tạm. Để kiểm tra thêm bằng simulator Go nguyên bản, chạy từ thư mục gốc repo:

```sh
sim_dir=$(mktemp -d)
(cd pc-simulator && go build -o "$sim_dir/pc-simulator" .) &&
  PC_SIMULATOR_BIN="$sim_dir/pc-simulator" npm --prefix pc-server-nest test
```

## Headscale trên staging

Headscale và DERP chạy như các dịch vụ riêng. Cấu hình Caddy của staging chuyển tiếp HTTPS và WSS đến cổng NestJS. Caddy ghi đè `X-PC-Cloud-Proxy` và `X-PC-Cloud-Peer` như trong [Caddyfile của server Go](../pc-server/headscale/Caddyfile).

| Biến | Công dụng |
|---|---|
| `PC_CLOUD_PROXY_SECRET` | Cùng giá trị với Caddy để xác nhận kết nối từ virtual host TLS. |
| `TS_LOGIN_SERVER` | HTTPS origin của Headscale, ví dụ `https://headscale.example.test:8443`. |
| `TS_AUTHKEY` | Key để agent Windows gia nhập Headscale. Server chỉ gửi cho agent kết nối qua WSS khi Sunshine đang chạy và host cần thiết lập Tailscale. |
| `HEADSCALE_CLIENT_API_KEY` | Key của API Headscale để tạo preauth key dùng một lần cho client. |
| `HEADSCALE_CLIENT_USER_ID` | ID người dùng Headscale dành cho client. |
| `PC_CLOUD_AUTO_GRANT_HOSTS` | Mặc định tắt. Đặt `1` cho thử nghiệm kín để thiết bị đã đăng ký tự có quyền với mọi host. |

`POST /api/v1/clients/enroll` đăng ký thiết bị. `POST /api/v1/hosts/:id/headscale-key` cấp key dùng một lần, hết hạn sau 5 phút. Endpoint kiểm tra quyền thiết bị, chế độ kết nối của host và chính sách phiên bản client trong SQLite. Cấp và thu hồi quyền thủ công qua `/admin/clients`. Giao diện cũng hiển thị lịch sử relay PIN và kết quả Moonlight.

Khi tìm đường public, NestJS ưu tiên IP public quan sát được ở server hoặc Caddy đáng tin cậy. Nếu không có IP public quan sát được, NestJS dùng IP public do STUN ghi nhận gần nhất cho chính host đó. Server thử TCP tới cổng Sunshine trước khi chọn đường public. Nếu không có địa chỉ public hợp lệ hoặc phép thử thất bại, server xét địa chỉ Tailscale hoặc yêu cầu agent thiết lập Tailscale khi đủ điều kiện.

## Tổ chức mã

`UpdateHostStatus`, `EnrollClientDevice` và `IssueHeadscaleKey` nằm trong `src/hosts`. Các use case nhận đầu vào từ WebSocket hoặc HTTP và gọi các interface để lưu trạng thái, kiểm tra quyền hoặc xin key. `ListClientHosts` chuẩn bị danh sách và trạng thái host. `PairHost` xác nhận định danh, giữ lượt relay và ghi kết quả. `ManageUpdates` áp dụng chính sách cập nhật, hàng đợi và xác nhận từ agent. `HostsSqlite`, `HeadscaleHttp` và phép thử TCP triển khai các interface đó. NestJS nối các thành phần trong `src/app.ts`.

## API và cập nhật

- API client v1 có đăng ký thiết bị, danh sách host, tìm theo IP và cổng, sự kiện SSE, key Headscale, relay PIN, báo kết quả Moonlight và gửi log. Các route này yêu cầu HTTPS. PIN chỉ được relay tới agent kết nối qua WSS.
- API quản trị có danh sách, trạng thái, metrics, thông tin mạng, báo cáo, lệnh kiểm tra mạng và làm mới Sunshine. Dashboard ở `/admin/devices`, `/admin/clients`, `/admin/logs`, `/admin/logs/devices` và `/admin/updates`.
- Đặt `RELEASE_CATALOG` tới file danh mục đã ký và `PC_CLOUD_UPDATE_KEY` thành khóa công khai Ed25519 base64 đang dùng cho bản Go. Đặt `TZ_OFFSET` để đổi múi giờ báo cáo mặc định UTC+7.
- Route `/api/public/hosts*` của client thử nghiệm cũ mặc định tắt. Đặt `PC_CLOUD_LEGACY_PUBLIC=1` trong môi trường thử nghiệm cần hỗ trợ route cũ. API tải thông tin phát hành `/api/public/updates/:component` dùng riêng và luôn khả dụng.

## Chạy container và chuẩn bị chuyển lưu lượng

Từ thư mục gốc repo, tạo image staging và chạy với một volume riêng:

```sh
docker build -t pc-server-nest:staging pc-server-nest
docker run --rm --name pc-server-nest -p 127.0.0.1:8081:8080   --env-file /path/to/staging.env -v pc-server-nest-staging:/data pc-server-nest:staging
```

1. Tạo bản sao SQLite nhất quán từ Go bằng lệnh `.backup` của SQLite. Đặt bản sao vào volume staging với tên `pcdata.db` và cấp quyền ghi cho UID 1000. Dùng cùng cấu hình Caddy, Headscale và khóa xác minh bản phát hành dành cho staging. Caddy cần kết nối được upstream NestJS, ví dụ qua mạng Docker nội bộ dùng chung.
2. Chạy client và agent Windows với staging. Xác minh hai đường kết nối public và Headscale, theo thứ tự **đăng ký → thấy host → vào mạng → relay PIN → stream → kết nối lại**. Kiểm tra thêm một lượt cập nhật agent có ký và lịch sử ghép nối từ dashboard.
3. Khi staging đã đạt, dừng tiến trình ghi Go trước khi chuyển database đang dùng sang NestJS. Sao lưu lại và chỉ cho một server ghi vào database. Đổi upstream Caddy, xác nhận agent kết nối lại và chạy smoke test. Nếu cần quay lại, dừng tiến trình ghi NestJS rồi đưa upstream về Go. Dùng bản sao trước cutover nếu cần phục hồi trạng thái tại thời điểm đó.

Bộ test tự động kiểm tra simulator Go và giao thức với agent giả lập. Cần kết quả kiểm thử Windows và Headscale thật trước khi cắt lưu lượng.
