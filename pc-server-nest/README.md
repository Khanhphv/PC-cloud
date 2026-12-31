# PC Cloud Server trên NestJS

Server NestJS phục vụ agent, Moonlight client và trang quản trị. Chạy cục bộ cạnh server Go trên cổng 8081. Dùng `GET /api/agents` để xem máy và trạng thái kết nối.

## Chạy cục bộ

Dùng Node.js 24 và chạy từ thư mục `pc-server-nest`.

```sh
npm ci
npm run build
API_TOKEN=local-api npm start
```

Server mặc định lắng nghe ở `127.0.0.1:8081` và tạo `data/pc-server-nest.db`. Có thể chỉnh qua `HOST`, `PORT` và `PC_SERVER_DB`. Dùng database riêng cho bản thử nghiệm. `API_TOKEN` bắt buộc; token trong ví dụ chỉ dùng cho kiểm tra cục bộ. Khi đã đặt `PC_CLOUD_PROXY_SECRET`, server chỉ nhận token này qua HTTPS hoặc từ địa chỉ loopback (chạy bằng Docker thì là bên trong container), và chỉ trong header `Authorization`.

Agent không có token dùng chung. Mỗi agent gọi `POST /api/v1/agents/enroll` (HTTPS) bằng khóa cài đặt của máy; khi chủ máy đăng nhập Discord trên tray (`/pilot/connect`), PC được gắn chủ và agent nhận token riêng 24h, tự gia hạn. Gỡ máy trên web (chủ máy hoặc quản trị) thu hồi token và ngắt agent.

Máy giả lập không đăng nhập Discord được, nên cấp token trực tiếp. Từ thư mục gốc repo, gửi dữ liệu giả lập và kiểm tra danh sách máy:

```sh
PC_SERVER_DB=pc-server-nest/data/pc-server-nest.db node pc-server-nest/dist/src/issue-agent-token.js sim-tiem1-pc01 > /tmp/sim-tokens.json
(cd pc-simulator && go run . -server ws://127.0.0.1:8081/ws -tokens /tmp/sim-tokens.json \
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

## Web quản trị 3 vai trò và pilot

Kế hoạch tính năng: [`docs/web-plan.md`](../docs/web-plan.md). Đăng nhập Discord, một web app phân quyền theo vai trò:

| Khu | Ai vào | Việc chính |
|---|---|---|
| `/` | Ai cũng vào được | Trang giới thiệu, link tải app người thuê và bộ cài chủ máy, hỏi đáp |
| `/app/me` | Người thuê | Ví, nạp tiền bằng QR, lịch sử nạp và lịch sử thuê; chọn máy và chơi vẫn ở app PC Cloud |
| `/app/host` | Chủ máy (tự nhận vai trò, PC kích hoạt từ tray) | Bảng nhiều PC: trạng thái + lý do, sửa giá/lượt thử/bật cho thuê tại chỗ, thao tác hàng loạt, xác nhận dọn máy, giám sát CPU/GPU/RTT, test mạng. `?pc=<agent>` mở đúng PC, thêm `&action=clean` mở màn dọn máy |
| `/app/admin` | Tài khoản quản trị username/password (mặc định `admin`) hoặc Discord ID trong bảng `pilot_admins` | Thêm/bỏ quản trị, mời/thu hồi, đội máy, cấp lượt thử, phiên đang chạy + ngắt, timeline từng lần kết nối; menu "Công cụ server": log server, log thiết bị, cập nhật agent/app |

- SPA React + Vite + Mantine 9 ở `web/` (theme `web/src/theme.ts`, wrapper `web/src/ui.tsx`), build vào `dist/web-app` (`npm run build` build cả server lẫn web), server phục vụ tại `/app/`. Công cụ server (log, cập nhật) là trang SPA `/app/admin/{logs,device-logs,updates}` dùng API `/api/web/admin/*` (`src/web/tools-api.controller.ts`); URL cũ `/admin/logs*`, `/admin/updates` chuyển hướng 302 sang đó. Chỉ `/admin/devices`, `/admin/clients` còn là trang render từ server (quản trị đã đăng nhập web vào được, không cần Basic auth).
- API JSON cho SPA ở `/api/web/*` (`src/web/web-api.controller.ts`): yêu cầu HTTPS (TLS trực tiếp hoặc qua Caddy với `PC_CLOUD_PROXY_SECRET`), cookie phiên `__Host-pc-web` (8 giờ), chặn request ghi khác origin, kiểm tra vai trò ở mỗi request.
- Luồng pilot chuyển từ server Go, **giữ nguyên đường dẫn và mã HTTP** để `pc-client`/`pc-agent` hiện tại không phải sửa: `/api/v1/pilot/discord|session|pair|hosts/:id/headscale-key`, `/pilot/login|callback|connect`, `/owner` (chuyển sang `/app/host`, giữ `pc` và `action=clean`), `pilot.status`, `pilot.lease`, `pilot.lease-ack`. Mã ở `src/pilot/`. Riêng xác thực agent đã đổi (2026-12-18): không còn `AGENT_TOKEN`/header `X-PC-Install`/`X-PC-Claim` trên WebSocket, agent xin token riêng qua `POST /api/v1/agents/enroll`.
- Bảng `attempt_events` ghi timeline mỗi lần kết nối (giữ máy, host xác nhận, ghép nối, hình đầu, hết hạn, ngắt, dọn), giữ 90 ngày.

Biến môi trường thêm (xem `.env.example`): `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_WEB_REDIRECT_URI` (https, path `/pilot/callback`).

### Bot nhắn chủ máy

Server nhắn Discord cho chủ máy khi PC đang cho thuê bị một lỗi họ tự sửa được kéo dài quá 15 phút (Tailscale ở mạng khác, chờ dọn desktop, firewall, Sunshine, host từ chối phiên), và sau khi tự chuyển Tailscale của họ. Mỗi đợt lỗi một tin, cùng một lỗi tối đa một tin mỗi ngày (`src/pilot/owner-alerts.ts`).

1. Discord Developer Portal → app đang dùng để đăng nhập → Bot → Reset Token, đặt vào `DISCORD_BOT_TOKEN`. Không cần bật Privileged Gateway Intents.
2. Mời bot vào server Discord của PC Cloud: `https://discord.com/oauth2/authorize?client_id=<DISCORD_CLIENT_ID>&scope=bot&permissions=3073` (tạo lời mời, xem kênh, gửi tin). Bot phải thuộc đúng app đang dùng để đăng nhập.
   Tắt Membership Screening của server, hoặc thử nhắn cho người vừa vào: chưa rõ bot có nhắn được người chưa bấm đồng ý nội quy không.
3. Tạo kênh riêng cho quản trị, cho bot vào, chép ID kênh vào `DISCORD_ADMIN_CHANNEL_ID`.

4. Đặt `DISCORD_GUILD_ID` (bật Developer Mode, bấm phải tên server → Copy Server ID) và `DISCORD_INVITE_URL` (link mời không hết hạn). Chỉ đặt sau khi điều khoản 1.3 áp dụng (`docs/terms-1.3-draft.md`).

Discord chỉ cho bot nhắn riêng người ở chung server và không chặn tin từ thành viên server. Có `DISCORD_GUILD_ID` thì (`src/pilot/discord-guild.ts`):

- Chủ máy kích hoạt PC từ tray được hỏi thêm quyền `guilds.join` và được thêm vào server. Người thuê không bị hỏi.
- Không thêm được (bị cấm, đủ số server, bot thiếu quyền Create Invite) thì chưa kích hoạt, trang web đưa link mời; log có `Không thêm được chủ máy vào server Discord` kèm mã lỗi. Bot thiếu quyền thì chủ máy mới nào cũng gặp trang này.
- Discord đang lỗi, hoặc sai `DISCORD_GUILD_ID`/token bot nên không hỏi được, thì vẫn cho kích hoạt; log có `Không kiểm tra được chủ máy trong server Discord`.
- PC đã kích hoạt từ trước không bị ảnh hưởng, kể cả khi chủ máy đăng nhập lại trên PC đó; họ thêm PC mới thì phải vào server. Trang PC của tôi nhắc vào server, hoặc mở tin nhắn riêng nếu lần nhắn gần nhất bị từ chối.

Không nhắn được thì tin vào kênh quản trị kèm Discord ID của chủ máy.

### Tài khoản quản trị (username/password)

- Lần đầu server chạy trên DB chưa có tài khoản nào, server tạo `admin` với mật khẩu ngẫu nhiên và in **một lần** vào log: `docker compose logs server | grep "quản trị mặc định"`. Đọc ngay sau lần `up` đầu — container tạo lại (đổi image) là mất log đó, khi ấy dùng script reset bên dưới. Đăng nhập ở `/app/login` → "Quản trị đăng nhập bằng mật khẩu", server bắt đổi mật khẩu (≥ 12 ký tự) trước khi dùng được API/trang quản trị nào khác.
- Mật khẩu lưu hash scrypt (bảng `web_admin_accounts`), phiên dùng chung cookie `__Host-pc-web` với Discord. Sai 5 lần từ một IP (IPv6: cả dải /64) thì IP đó bị khóa 15 phút. Đổi mật khẩu ở `/app/admin` → Người dùng; đổi xong các phiên khác của tài khoản bị đăng xuất.
- Quên mật khẩu (hoặc tạo thêm tài khoản): `docker compose exec server node dist/src/reset-admin-password.js [username]` in mật khẩu mới, bắt đổi ở lần đăng nhập sau.
- Quản trị Discord thêm/bỏ ở `/app/admin`. `PC_CLOUD_ADMIN_DISCORD_ID` của bản trước **không còn dùng** (bị bỏ qua); các ID đã seed trước đó vẫn là quản trị Discord thường, bỏ được trên web. Xóa tài khoản username/password chưa có giao diện: `DELETE FROM web_admin_accounts WHERE username=...` trong SQLite.

## Chuyển từ server Go

`docker-compose.yml` dùng cùng cổng `8080` với compose của server Go, nên Caddy không cần sửa.

1. Dừng hẳn server Go: `(cd pc-server && docker compose down)` (dừng sạch để SQLite gộp WAL vào file chính; script mở DB nguồn chỉ đọc). Sau khi bật server Nest, lấy mật khẩu admin mặc định trong log (mục Tài khoản quản trị ở trên).
2. Chuyển DB (bản sao nhất quán, kiểm tra số dòng các bảng pilot, không ghi đè DB đích đã có):

   ```sh
   cd pc-server-nest && mkdir -p data && cp ../pc-server/.env .env   # rồi bổ sung biến theo .env.example
   docker compose build
   docker compose run --rm -v "$PWD/../pc-server/data:/old:ro" server node dist/src/migrate-go-db.js /old/pcdata.db /data/pcdata.db
   ```
3. `docker compose up -d`, xác nhận agent kết nối lại (`/app/admin` → Đội máy) và chạy lại các ca nghiệm thu pilot.
4. Quay lại server Go nếu cần: `docker compose down` ở đây rồi `docker compose up -d` ở `pc-server/` (DB Go không bị đổi).

## Headscale trên staging

Headscale và DERP chạy như các dịch vụ riêng. Cấu hình Caddy của staging chuyển tiếp HTTPS và WSS đến cổng NestJS. Caddy ghi đè `X-PC-Cloud-Proxy` và `X-PC-Cloud-Peer` như trong [Caddyfile của server Go](../pc-server/headscale/Caddyfile).

| Biến | Công dụng |
|---|---|
| `PC_CLOUD_PROXY_SECRET` | Cùng giá trị với Caddy để xác nhận kết nối từ virtual host TLS. |
| `TS_LOGIN_SERVER` | HTTPS origin của Headscale, ví dụ `https://headscale.example.test`. |
| `TS_AUTHKEY` | Key để agent Windows gia nhập Headscale. Server chỉ gửi cho agent kết nối qua WSS khi Sunshine đang chạy và host cần thiết lập Tailscale. |
| `HEADSCALE_CLIENT_API_KEY` | Key của API Headscale để tạo preauth key dùng một lần cho client. |
| `HEADSCALE_CLIENT_USER_ID` | ID người dùng Headscale dành cho client. |
| `PC_CLOUD_AUTO_GRANT_HOSTS` | Mặc định tắt. Đặt `1` cho thử nghiệm kín để thiết bị đã đăng ký tự có quyền với mọi host. |
| `PC_CLOUD_AUTO_CLEAN` | Mặc định bật: agent tự dọn desktop sau phiên rồi mở lại PC, chủ máy tắt được cho từng PC trên web. Đặt `0` để tắt trên mọi PC khi phát hiện dọn nhầm. |
| `PC_CLOUD_TAILNET_SWITCH` | Mặc định bật: PC đang cho thuê mà Tailscale ở mạng khác thì agent tự chuyển sang mạng PC Cloud, mỗi PC một lần. Cần `DISCORD_BOT_TOKEN` để báo lại chủ máy. Đặt `0` để tắt, server chỉ nhắn chủ máy. |
| `PC_CLOUD_MAX_PCS_PER_OWNER` | Số PC tối đa mỗi tài khoản Discord được kích hoạt, mặc định 20. |
| `PC_CLOUD_PAYMENTS`, `SEPAY_*`, `PC_CLOUD_BANK*`, `PC_CLOUD_PLATFORM_FEE_PERCENT` | Thanh toán, mặc định tắt. Cách bật và vận hành: [`docs/payments.md`](../docs/payments.md). |
| `PC_CLOUD_OPEN_SIGNUP` | Mặc định tắt. Đặt `1` để ai đăng nhập Discord cũng thành người thuê, mỗi tài khoản 1 lượt thử tự động dùng ở PC nào cũng được. Người bị thu hồi không tự đăng ký lại được. |

`POST /api/v1/clients/enroll` đăng ký thiết bị. `POST /api/v1/hosts/:id/headscale-key` cấp key dùng một lần, hết hạn sau 5 phút. Endpoint kiểm tra quyền thiết bị, chế độ kết nối của host và chính sách phiên bản client trong SQLite. Cấp và thu hồi quyền thủ công qua `/admin/clients`. Giao diện cũng hiển thị lịch sử relay PIN và kết quả Moonlight.

Khi tìm đường public, NestJS ưu tiên IP public quan sát được ở server hoặc Caddy đáng tin cậy. Nếu không có IP public quan sát được, NestJS dùng IP public do STUN ghi nhận gần nhất cho chính host đó. Server thử TCP tới cổng Sunshine trước khi chọn đường public. Nếu không có địa chỉ public hợp lệ hoặc phép thử thất bại, server xét địa chỉ Tailscale hoặc yêu cầu agent thiết lập Tailscale khi đủ điều kiện.

## Tổ chức mã

`UpdateHostStatus`, `EnrollClientDevice` và `IssueHeadscaleKey` nằm trong `src/hosts`. Các use case nhận đầu vào từ WebSocket hoặc HTTP và gọi các interface để lưu trạng thái, kiểm tra quyền hoặc xin key. `ListClientHosts` chuẩn bị danh sách và trạng thái host. `PairHost` xác nhận định danh, giữ lượt relay và ghi kết quả. `ManageUpdates` áp dụng chính sách cập nhật, hàng đợi và xác nhận từ agent. `HostsSqlite`, `HeadscaleHttp` và phép thử TCP triển khai các interface đó. NestJS nối các thành phần trong `src/app.ts`.

## API và cập nhật

- API client v1 có đăng ký thiết bị, danh sách host, tìm theo IP và cổng, sự kiện SSE, key Headscale, relay PIN, báo kết quả Moonlight và gửi log. Các route này yêu cầu HTTPS. PIN chỉ được relay tới agent kết nối qua WSS.
- API quản trị có danh sách, trạng thái, metrics, thông tin mạng, báo cáo, lệnh kiểm tra mạng và làm mới Sunshine. Dashboard ở `/app/admin/*` (SPA); `/admin/devices`, `/admin/clients` là trang HTML cũ. `/api/admin/updates/*`, `/api/admin/agents/*` với `API_TOKEN` giữ cho script/CLI, không trang nào yêu cầu dán token vào trình duyệt.
- **Bản phát hành:** server tự đọc GitHub Releases của `PC_CLOUD_RELEASE_REPO` (mặc định `Khanhphv/PC-cloud`, rỗng = tắt) 10 phút/lần, lấy tag `pc-agent-v*`/`pc-client-v*` cao nhất và chỉ nhận descriptor `*-release.json` có chữ ký Ed25519 hợp lệ (khóa mặc định là khóa công khai của repo, đổi bằng `PC_CLOUD_UPDATE_KEY`) và đúng phiên bản của tag; bản lỗi bị bỏ qua, giữ bản đã biết. `RELEASE_CATALOG` (file danh mục đã ký) vẫn ghi đè từng component. Link tải cố định: `/download/agent-setup` (bộ cài 1 chạm của chủ máy) và `/download/client` (MSI app PC Cloud). Đặt `TZ_OFFSET` để đổi múi giờ báo cáo mặc định UTC+7.
- Route `/api/public/hosts*` của client thử nghiệm cũ mặc định tắt. Đặt `PC_CLOUD_LEGACY_PUBLIC=1` trong môi trường thử nghiệm cần hỗ trợ route cũ. API tải thông tin phát hành `/api/public/updates/:component` dùng riêng và luôn khả dụng.

### Swagger

Đăng nhập web bằng tài khoản quản trị rồi mở `/api/docs`. Trang mô tả toàn bộ API JSON và gọi thử được ngay; tài liệu OpenAPI 3.1 ở `/api/docs/openapi.json`. Người khác nhận 401/403, `API_TOKEN` cũng không mở được. **Nút Execute gọi API thật** bằng phiên quản trị của bạn, kể cả route tiền.

Nội dung viết tay ở `src/docs/paths-*.ts` và `src/docs/schemas.ts`, vì controller tự kiểm body và tự ghi response nên `@nestjs/swagger` không suy ra được gì ngoài đường dẫn. Thêm, đổi hoặc xóa route thì sửa ở đó; `test/docs.test.ts` đỏ khi có route chưa mô tả, khai sai kiểu xác thực hoặc response GET khác schema. Body và mã lỗi không được máy kiểm, phải tự đối chiếu với code. Trang HTML không cần mô tả thì thêm vào `undocumented` trong test.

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

## Image từ CI (CD)

Workflow [`.github/workflows/pc-server-image.yml`](../.github/workflows/pc-server-image.yml) chạy test rồi build image và đẩy lên `ghcr.io/khanhphv/pc-server-nest`. Workflow không gọi vào EC2; production tự kéo `:main` mỗi 5 phút và deploy (backup DB, smoke, tự quay lại khi lỗi) — xem [`deploy/ec2/README.md`](deploy/ec2/README.md). Merge `main` có đổi `pc-server-nest/` (trừ `deploy/` và `*.md`) là lên production.

| Kích hoạt | Tag image |
|---|---|
| Push `main` có đổi `pc-server-nest/` | `main`, `sha-<7 ký tự>` |
| Tag `pc-server-vX.Y.Z` | `X.Y.Z`, `latest`, `sha-<7 ký tự>` |
| Chạy tay (Actions → Run workflow) | `sha-<7 ký tự>` (thêm `main` nếu chạy trên `main`) |

Dùng trên máy chủ khác (ngoài EC2 production): package GHCR đang public nên kéo không cần đăng nhập. Đặt `PC_SERVER_IMAGE=ghcr.io/khanhphv/pc-server-nest:<tag>` trong `.env`, rồi chạy `docker compose pull && docker compose up -d --no-build`. Không đặt biến này thì compose vẫn build tại chỗ như cũ.
