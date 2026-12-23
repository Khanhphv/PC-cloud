# Kế hoạch web quản trị PC Cloud

Web dùng cho 3 vai trò: **người thuê**, **người cho thuê (chủ máy)** và **quản trị vận hành**. Chia theo giai đoạn:

| GĐ | Nghĩa | Liên hệ |
|---|---|---|
| **P0** | Đủ cho pilot | [Kế hoạch pilot](pc-cloud-pilot-plan.md), [checklist pilot](pc-cloud-pilot-tasks.md) |
| **P1** | MVP thương mại | Lộ trình mục 5–6 (`AGENTS.md`): phiên thuê, ví, VietQR, tính tiền theo phút |
| **P2** | Mở rộng | Lộ trình mục 7: tiệm net, đặt lịch |

## Hiện trạng (cập nhật 2026-12-23)

- **Toàn bộ P0 (T1–T10) đã chạy trên `pc-server-nest`** và đang ở production (autodeploy từ `main` từ 2026-12-17): Discord OAuth, vai trò, lời mời, PC chủ máy, lượt thử, phiên, lease, timeline, SPA `/app/` (Mantine). Server Go `pc-server/` đã dừng, chỉ còn để đối chiếu; riêng `pc-server/headscale/` vẫn là hạ tầng đang chạy.
- **P1 thanh toán đã làm và đã bật production 2026-12-22** (`docs/payments-plan.md`, vận hành `docs/payments.md`): ví, nạp SePay/VietQR, thuê trả tiền, doanh thu chủ máy, tài chính quản trị, phí `fee_rates`. Khu người thuê `/app/me` mở lại chỉ để quản lý tiền (quyết định 2026-12-21); chọn máy và chơi vẫn ở app.
- **Công cụ server** (log, log thiết bị, cập nhật) đã vào SPA `/app/admin/*` với phân quyền theo phiên web (2026-12-22, PR #26).
- **Chưa có gì chạy với agent/client Windows thật.** Danh sách: `docs/unverified-on-windows.md`. Lịch sử hiện trạng cũ (pilot chỉ có ở Go, 2026-12-17): `memory-bank/decisions-log-archive.md`.

## Quyết định (đã chốt 2026-12-17)

| # | Đề xuất | Lý do | Trạng thái |
|---|---|---|---|
| D1 | Làm web/backend trên **NestJS**, bỏ "Backend Laravel" ở lộ trình mục 6 | Không chạy 2 backend; tài khoản, ví, phiên dùng chung DB với điều phối agent | Đã chốt 2026-12-17 |
| D2 | Frontend **SPA React + Vite**, build tĩnh, NestJS serve tại cùng domain; UI dùng **Mantine 9** (đổi 2026-12-18, trước đó Cloudscape) | 3 khu vực có nhiều form + realtime; không thêm container, cookie phiên cùng origin; Cloudscape có sẵn bảng lọc/sắp xếp, form, layout Console | Đã chốt 2026-12-17 |
| D3 | P0 chỉ đúng phạm vi pilot; ví/doanh thu sang P1 | Pilot chưa thu tiền | Đã chốt 2026-12-17 |
| D4 | Dữ liệu pilot trên server Go: **viết script chuyển** bảng `pilot_*` sang DB NestJS (không làm lại từ đầu) | Giữ chủ máy, định danh PC, lời mời đã có | Đã chốt 2026-12-17 |

## Nguyên tắc chung

- Một web app, phân quyền theo vai trò: `/me` (người thuê), `/host` (chủ máy), `/admin` (quản trị). Một tài khoản Discord có thể có nhiều vai trò.
- Đăng nhập Discord, dùng chung tài khoản với tray và client. Mọi API web kiểm tra quyền phía server (chủ máy chỉ thấy PC của mình).
- Web chỉ quản lý; mở desktop vẫn trên app PC Cloud client (nút "Mở trong app").
- Realtime bằng SSE (giống `hosts/events`).

## Danh sách tính năng

✅ = đã có API/trang ở `pc-server-nest`; (Go) = làm lần đầu ở server Go, đã chuyển sang Nest trong T1–T4.

### 1. Người thuê

| Nhóm | Tính năng | GĐ |
|---|---|---|
| Tài khoản | Đăng nhập Discord (Go), nhận lời mời, hồ sơ | P0 |
| | Danh sách thiết bị client đã enroll, thu hồi thiết bị mất | P1 |
| | Trang tải app PC Cloud + hướng dẫn cài | P0 |
| Tìm máy | Danh sách PC sẵn sàng: tên, GPU, RAM, giá/giờ, trạng thái; lượt thử còn lại | P0 |
| | Lọc GPU/giá/khu vực/ping ước tính, chi tiết cấu hình, nút "Mở trong app" | P1 |
| Phiên | Phiên hiện tại (còn lại bao lâu), lịch sử phiên kèm mã lần kết nối | P0 |
| | Gia hạn, kết thúc sớm, chi phí từng phiên | P1 |
| Ví | ✅ Nạp VietQR, lịch sử giao dịch, số dư (`docs/payments-plan.md`, bật production 2026-12-22); mã khuyến mãi chưa làm | P1 |
| Hỗ trợ | Báo lỗi phiên (gắn mã lần kết nối + log client), đánh giá máy, yêu cầu hoàn tiền | P1 |
| | Đặt lịch giữ máy trước | P2 |

### 2. Người cho thuê (chủ máy)

| Nhóm | Tính năng | GĐ |
|---|---|---|
| PC của tôi | Danh sách PC: online / sẵn sàng / đang thuê / cần xử lý (cùng `checks[]` với tray), phần cứng, phiên bản agent/Sunshine | P0 |
| Cấu hình | Tên hiển thị, bật/tắt cho thuê, giá/giờ, thời lượng thử (Go: W01–W03) | P0 |
| | Khung giờ cho thuê, giới hạn giờ/ngày, giới hạn chất lượng stream | P1 |
| Bàn giao | Xác nhận desktop sạch sau mỗi người thuê (Go: P11) | P0 |
| | Ngắt phiên khẩn cấp kèm lý do | P1 |
| Giám sát | Biểu đồ CPU/GPU/RAM/idle/mạng (✅ API `metrics`, `network`) | P0 |
| | NAT, speedtest, đường kết nối; nút "Test mạng", "Kiểm tra lại Sunshine" (✅ `network-test`, `refresh`) | P0 |
| Chẩn đoán | Checklist lỗi + bước xử lý, log agent máy mình (đã lọc) | P1 |
| Doanh thu | Thu nhập theo PC/ngày, giờ thuê, tỷ lệ lấp đầy, phí nền tảng, rút tiền, sao kê | P1 |
| Thông báo | Discord DM/web khi PC offline, lỗi dọn, đánh giá thấp | P1 |
| Tiệm net | Nhóm máy theo địa điểm, nhân viên phụ, cấu hình hàng loạt | P2 |

### 3. Quản trị vận hành

| Nhóm | Tính năng | GĐ |
|---|---|---|
| Người dùng | Mời theo vai trò, thu hồi quyền (Go: A02, A10, C02) | P0 |
| | Danh sách, khóa/mở, đổi vai trò, lịch sử đăng nhập, duyệt chủ máy | P1 |
| Đội máy | Mọi PC mọi chủ, trạng thái realtime, lọc, ẩn/khóa PC, ép refresh/network-test/pair (✅ API) | P0 |
| Lượt & phiên | Cấp lượt thử thủ công (Go: C03) | P0 |
| | Phiên đang chạy, ngắt phiên, timeline sự kiện 1 lần kết nối (host/server/client) | P0 |
| Log | ✅ `/app/admin/logs` (lọc mức, lọc chữ), `/app/admin/device-logs` (tìm phía server, phân trang, tải `.txt`); thêm tìm theo mã lần kết nối | P0 |
| Cập nhật | ✅ `/app/admin/updates` (policy phiên bản, xếp lịch từng máy); thêm rollout theo nhóm, rollback | P1 |
| Hạ tầng | Node Headscale, hạn preauth/API key (key client hết hạn ~2027-03-10), health derper, tỷ lệ P2P/relay | P1 |
| Tài chính | Đối soát VietQR, hoàn tiền, chi trả chủ máy, phí nền tảng, khuyến mãi | P1 |
| Báo cáo | ✅ idle-by-hour, network; thêm doanh thu, tỷ lệ kết nối thành công, thời gian tới hình đầu, máy hay lỗi | P1 |
| Hỗ trợ | Ticket/tranh chấp gắn phiên + log | P1 |
| Bảo mật | Audit log thao tác admin, giới hạn admin theo Discord ID | P1 |

## Task P0

**Cập nhật 2026-12-18:** web thay giao diện theo bản thiết kế (Mantine), bỏ khu web người thuê (`/app/me` chỉ dẫn tải app), thêm trang giới thiệu ở `/`.

**Trạng thái (2026-12-17): T1–T10 đã làm trong `pc-server-nest/`** (code + test tự động, đã deploy production 2026-12-17, chưa chạy với agent/client Windows thật). Khác kế hoạch: SPA đặt dưới `/app/` (`/app/me`, `/app/host`, `/app/admin`) vì `/admin/*` vẫn là trang render từ server; T10 không đổi Caddy — `pc-server-nest/docker-compose.yml` dùng cùng cổng 8080 với server Go. Hướng dẫn chuyển: `pc-server-nest/README.md` § Chuyển từ server Go.

Mỗi task làm và kiểm tra được độc lập, có UT trong `pc-server-nest/test` (CI Linux). Thứ tự theo cột "Cần trước".

| Task | Nội dung | Cần trước | Xong khi |
|---|---|---|---|
| **T1** · Auth + vai trò (Nest) | Discord OAuth web (PKCE + state), phiên cookie, bảng tài khoản/vai trò (`admin`/`owner`/`renter`), guard theo vai trò. Admin chỉ định qua biến môi trường danh sách Discord ID | D1 | Đăng nhập/đăng xuất, sai vai trò bị 403, UT guard |
| **T2** · Lời mời + thu hồi (Nest) | API mời theo Discord ID + vai trò (idempotent), liên kết hồ sơ cũ, thu hồi quyền thuê → chặn phiên mới và yêu cầu host ngắt | T1 | Tương đương A02, A10, C02 của Go, có UT |
| **T3** · PC của chủ máy (Nest) | Tray login + gắn PC với chủ (định danh cài đặt bền vững), API cấu hình PC: tên, bật/tắt cho thuê, giá/giờ, thời lượng thử; catalog theo cấu hình | T1 | Tương đương A04–A06, W01–W04; đăng ký lại giữ chủ và thiết lập |
| **T4** · Lượt thử + phiên + lease (Nest) | Cấp lượt, `/api/v1/pilot/session`, `/api/v1/pilot/pair`, giữ máy (2 yêu cầu đồng thời chỉ 1 thắng), `pilot.lease` xuống agent, đối soát theo mã lần kết nối, chờ dọn + xác nhận dọn | T2, T3 | Tương đương C03, C05, C07, C08, P01–P11 phía server; `pc-client` hiện tại chạy không cần sửa |
| **T5** · Timeline lần kết nối (Nest) | Bảng sự kiện theo `attempt_id` gom từ server, agent (`host.status`/lease ack) và client (`attempts/:id/result`, log); API tra theo mã | T4 | Xem được trình tự sự kiện 1 lần kết nối, phục vụ nghiệm thu V04/V05 |
| **T6** · Khung SPA | Vite + React + TypeScript trong `pc-server-nest/web/`, NestJS serve bản build; layout, trang đăng nhập, điều hướng theo vai trò; thêm build vào CI | T1, D2 | Đăng nhập xong vào đúng khu theo vai trò; CI build + test frontend |
| **T7** · Khu chủ máy `/host` | Danh sách PC + trạng thái `checks[]`, form cấu hình, biểu đồ metrics/network, nút test mạng/refresh, xác nhận dọn | T3, T4, T6 | Chủ máy làm đủ việc pilot trên web, không thấy PC người khác |
| **T8** · Khu quản trị `/admin` | Lời mời, người dùng + vai trò, đội máy, cấp lượt, phiên đang chạy + ngắt, timeline (T5), link sang log/cập nhật hiện có | T2, T4, T5, T6 | Thay được `/admin/pilot` + `/admin/clients` của Go |
| **T9** · Khu người thuê `/me` | Hồ sơ, tải app, PC sẵn sàng + lượt thử còn lại, phiên hiện tại, lịch sử phiên | T4, T6 | Người thuê xem được lượt và phiên của mình |
| **T10** · Chuyển hẳn sang Nest | Script chuyển bảng `pilot_*`/`clients` từ DB Go sang Nest (D4), cấu hình Caddy trỏ domain về Nest, đổi agent/client nếu URL đổi, đánh dấu `pc-server/` ngừng dùng | T1–T9 | Staging chạy toàn bộ pilot trên Nest; bảng nghiệm thu mục 7 kế hoạch pilot chạy lại được |

**Thêm sau P0 (2026-12-18):** đăng ký tự do cho người thuê, tùy chọn `PC_CLOUD_OPEN_SIGNUP` (mặc định tắt). Bật thì không cần lời mời T2 và lượt cấp tay T4 cho người thuê mới: mỗi tài khoản Discord tự có 1 lượt thử. Quy tắc ở `docs/design-decisions.md` § Đăng ký tự do.

Có thể làm song song: T6 với T2–T5 (sau T1); T7, T8, T9 với nhau sau khi đủ phần backend tương ứng.

**Rủi ro:**
- T4 là phần lớn nhất và nhạy nhất (giao dịch giữ máy, hạn ngắt, đối soát). Chuyển theo UT của `pc-server/pilot_sessions_test.go`, `pilot_admin_test.go`, `pilot_web_test.go`, `discord_login_test.go`: viết lại các ca đó bằng test Nest trước khi viết code.
- Điểm chặn pilot vẫn là pipeline build Sunshine đã vá (`pc-agent/sunshine/apply-pilot.py`), độc lập với web.
