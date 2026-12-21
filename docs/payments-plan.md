# Kế hoạch: Thanh toán (ví nạp VietQR, thuê trả tiền, doanh thu chủ máy)

> Trạng thái: **P1 xong (2026-12-21)**, P2–P7 chưa làm. Nhánh `feat/payments`. Cập nhật dòng này sau mỗi task.

## Context

Pilot hiện chỉ có lượt thử miễn phí; `pilot_pcs.price` chỉ để hiển thị. Phase này (lộ trình mục 6, P1 trong `docs/web-plan.md`) cho người thuê nạp tiền và thuê PC trả tiền thật.

**Đã chốt với người dùng (2026-12-21):**
- Giữ tiền trước theo thời lượng khách chọn; kết thúc sớm chỉ trừ số phút đã dùng.
- Ví nạp trước, không rút, không chuyển cho người khác.
- Nhận biết chuyển khoản qua SePay.
- Ghi doanh thu chủ máy + phí nền tảng theo tỷ lệ cấu hình; quản trị chuyển khoản tay rồi đánh dấu đã trả.
- **Có khu web cho người thuê** (`/app/me`): số dư, nạp tiền, lịch sử nạp, lịch sử thuê. Thay một phần quyết định 2026-12-18 "người thuê chỉ dùng app": chọn máy và chơi vẫn chỉ ở app.
- Làm **từng task một**, dừng chờ người dùng bảo làm tiếp.

**Ngoài phạm vi:** gia hạn giữa phiên (agent từ chối đổi hạn, `pc-agent/pilot_guard.go`; app chốt hạn một lần, `pilotclock.h`), khuyến mãi, rút tiền tự động, hóa đơn/thuế, chọn máy/thuê máy trên web.

**Không sửa `pc-agent`, Sunshine, `proto.go`.** Lượt thử miễn phí và app cũ chạy như hiện tại.

## Thiết kế

### Công tắc
`PC_CLOUD_PAYMENTS=1`, mặc định tắt, vì merge vào `main` là lên production. Bật mà thiếu cấu hình SePay, tài khoản nhận hoặc tỷ lệ phí thì `Settings` báo lỗi lúc khởi động. Không đặt sẵn tỷ lệ phí: người dùng phải điền.

### Dữ liệu (module mới `src/billing/`, bảng tạo bằng `CREATE TABLE IF NOT EXISTS`)
Tiền là **số nguyên VND**. Tài khoản khóa theo **Discord ID**, không theo mã `renter` (`revokeRenter` xóa mã này, mời lại sinh mã mới).

| Bảng | Vai trò |
|---|---|
| `ledger` | Sổ cái chỉ thêm: `book` (`renter`/`owner`), `account`, `kind` (`topup`, `charge`, `refund`, `adjust`, `earning`, `payout`), `amount` có dấu, `ref`, `by`, `note`, `created_ms`. `UNIQUE(book,kind,ref)` chống ghi trùng; trigger chặn UPDATE/DELETE |
| `rentals` | Mỗi lần thuê trả tiền, khóa `attempt`: người thuê, chủ máy, PC, **giá và tỷ lệ phí chụp lúc giữ máy**, phút, tiền giữ, `started_ms`, trạng thái `held`/`settled`/`released`, tiền trừ, phí, phần chủ máy |
| `wallet_codes` | Mã nạp cố định của mỗi người: `PCC` + 8 ký tự |
| `bank_transactions` | Giao dịch SePay: `credited`/`unmatched`/`review`/`ignored` |

- Số dư = tổng `ledger`. Khả dụng = số dư − tiền giữ của `rentals` đang `held`. Tiền giữ không ghi vào sổ cái.
- Mã nạp cố định nên không có đơn nạp, không hết hạn; khách sửa số tiền thì cộng đúng số thực nhận.
- `bank_transactions` tạo ở P2, `rentals` (và số dư khả dụng) ở P3, để mỗi task tự đủ schema của nó.

### Nạp tiền
- `POST /api/v1/payments/sepay`: qua TLS, kiểm HMAC-SHA256 trên `rawBody` (`{timestamp}.{body}`, lệch tối đa 5 phút, so bằng `matchingToken`). Chỉ nhận tiền vào đúng tài khoản. Tìm mã ở `code`, không có thì ở `content`. Không khớp thì lưu `unmatched` và vẫn trả `{"success": true}`.
- **Đối soát qua API** `userapi.sepay.vn/v2/transactions`: lúc khởi động và mỗi 10 phút, quét lại 3 ngày. Cần thiết vì SePay chỉ gửi lại webhook khoảng 33 phút, và `deploy.sh` khôi phục DB cũ khi deploy lỗi.
- **Chống cộng hai lần:** `id` webhook là số nguyên, `id` của API là UUID. Khử trùng theo tài khoản + mã tham chiếu ngân hàng (`referenceCode` ↔ `reference_number`), thêm `id` webhook. Mã tham chiếu trống, hoặc trùng mã mà khác số tiền → `review`, quản trị xử lý, không tự cộng.
- **Ảnh QR:** server lấy ảnh từ `vietqr.app` (host cố định) rồi trả lại cùng origin, dùng chung cho app và web. Nhờ vậy CSP của SPA giữ nguyên `img-src 'self'`. Lỗi ảnh thì vẫn có số tài khoản, số tiền, mã nạp để chép tay.
- SePay không nói có gọi được cổng 8443 không. Nếu không, rút chu kỳ đối soát xuống 30 giây; không cần code khác.

### Khu người thuê trên web (`/app/me`)
- **Tổng quan:** số dư khả dụng, tiền đang giữ, nút Nạp tiền (QR + mã nạp, tự làm mới khi tiền về), link tải app.
- **Lịch sử nạp:** thời gian, số tiền, ngân hàng, mã tham chiếu; kèm hoàn tiền và điều chỉnh của quản trị có lý do.
- **Lịch sử thuê:** PC, bắt đầu, kết thúc, số phút đặt/đã dùng, giá, tiền trừ, trạng thái, mã lần kết nối. Lượt thử miễn phí ghi 0 đ.
- Mỗi người chỉ đọc được dữ liệu của chính mình: tài khoản lấy từ phiên đăng nhập, không nhận tham số. Không hiện tên chủ máy hay nội dung chuyển khoản gốc.
- Phân trang theo con trỏ `id`. Người vừa thuê vừa cho thuê chuyển khu bằng menu có sẵn trong `shell.tsx`.
- Tắt công tắc: vẫn có lịch sử thuê, ẩn phần tiền.

### Thuê trả tiền
- `POST /api/v1/pilot/session/reserve?agent=&minutes=&price=`. Có `minutes` nghĩa là thuê trả tiền; không có thì là lượt thử như cũ. Thời lượng 30–480 phút, bội số 30.
- Từ chối: thiếu tiền 402; giá khác giá app đang hiện 409; PC chưa đặt giá 409; thuê PC của chính mình 409; đang có phiên hoặc còn lượt miễn phí ở PC đó 409.
- Trong cùng transaction: tạo dòng `pilot_grants` và `pilot_sessions` như hiện nay (kiểm tra pair/Headscale giữ nguyên) + dòng `rentals`.
- Phút tính tiền = làm tròn lên từ lúc lên hình, tối thiểu 1, tối đa số phút đã giữ. Tiền = `ceil(giá × phút / 60)`.

**Chốt tiền ở một hàm idempotent duy nhất** `settleRentals(db, now)`: gọi trong các transaction đổi lease (`pending`, `confirm`, `stop`, `end`, `cancel`, `revokeRenter`) và bằng timer 30 giây (host offline thì `pending()` không chạy).

| Tình huống | Kết quả |
|---|---|
| Hủy, quá hạn chờ, chưa lên hình | Trả hết tiền giữ |
| Host xác nhận hạn, hết giờ | Trừ đủ số phút |
| Kết thúc sớm, quản trị ngắt, thu hồi quyền | Trừ số phút đã dùng |
| Báo hình nhưng host không xác nhận hạn | Trả hết khi host báo dọn xong, hoặc quá hạn 10 phút |

- Host mất mạng giữa phiên **không tự giảm tiền**: người thuê điều khiển desktop nên có thể tắt agent để trốn phí. Khách bấm Kết thúc là dừng tính; quản trị hoàn thêm bằng tay.
- Chốt xong thì **xóa dòng `pilot_grants` của lần thuê đó**, nếu không lượt đã hoàn tiền thành lượt miễn phí. `trial()`/`claimTrial()` phải bỏ qua phiên có trong `rentals`, nếu không thuê trả tiền làm mất lượt thử.
- Hoàn tiền sau chốt: cộng ví người thuê, trừ phần chủ máy theo đúng tỷ lệ; tổng hoàn không vượt tiền đã trừ.

## Các task

Nhánh `feat/payments`. Mỗi task có UT và chạy được riêng. P1–P4 chỉ là server.

| Task | Nội dung | File chính |
|---|---|---|
| **P1** Sổ cái + ví | Schema, `Settings`, ghi sổ, số dư, mã nạp; `configure()` chỉ nhận giá nguyên | `src/billing/{ledger,wallet}.ts`, `src/schema.ts`, `src/settings.ts`, `src/main.ts`, `src/pilot/pilot-hosts.ts` |
| **P2** Nạp SePay | Webhook, đối soát, khử trùng | `src/billing/sepay*.ts`, `src/app.ts` |
| **P3** Thuê trả tiền | Giữ tiền, chốt tiền, timer; catalog thêm `wallet`; `GET /api/v1/pilot/wallet` | `src/billing/rentals.ts`, `src/pilot/pilot-{sessions,leases,accounts,client.controller}.ts` |
| **P4** API web 3 vai trò | Người thuê: ví, lịch sử nạp, lịch sử thuê. Quản trị/chủ máy: Gán giao dịch chưa khớp, điều chỉnh ví, hoàn tiền, công nợ, đánh dấu đã trả. Mọi thao tác có mã yêu cầu chống bấm trùng, lý do, người làm | `src/web/billing-api.controller.ts` (mới, vì `web-api.controller.ts` đã 358 dòng) |
| **P5** Web | Khu người thuê `/app/me` (thay trang chỉ dẫn tải app); `/app/admin/finance`; trang doanh thu chủ máy; hoàn tiền ở panel phiên; sửa câu "chưa thu tiền" theo công tắc | `web/src/pages/{Renter,AdminFinance,HostRevenue}.tsx`, `lib/format.ts`, `shell.tsx`, `main.tsx`, `Login.tsx`, `Landing.tsx` |
| **P6** App | Số dư, màn nạp (QR + thông tin chép tay, tự làm mới), chọn thời lượng + tổng tiền, tiền đã trừ khi xong; xử lý 402 | `PilotWallet.qml`, `PilotRent.qml` (mới), `PilotOffers/Session/View/StreamView.qml`, `pilotapi.*`, `qml.qrc` |
| **P7** Vận hành + tài liệu | Backup DB hằng ngày (dùng lại `deploy/ec2/backup.py`) và chép ra ngoài EC2; `.env.example`, `docs/`, memory bank | `deploy/ec2/`, `docs/payments.md` |

Dùng lại: `transaction()`/`PilotError`, `isSecure`/`matchingToken`, `replyAsync`, `WebAuth.require`, `AttemptEvents.record`, wrapper Mantine ở `web/src/ui.tsx`.

Xong hết thì review độc lập bằng subagent Opus, trọng tâm là cộng/trừ tiền trùng và nhánh chốt tiền.

## Việc của người dùng (làm song song)
1. Tạo tài khoản SePay, nối ngân hàng, đặt mã thanh toán tiền tố `PCC` + 8 ký tự chữ và số, webhook ký HMAC. Tự điền khóa vào `.env` trên EC2.
2. Chốt tỷ lệ phí nền tảng.
3. Chọn chỗ chứa backup ngoài EC2.
4. Trước khi mở rộng: hỏi luật sư/kế toán về ví trả trước (Nghị định 52/2024) và thuế khi trả tiền cho chủ máy; quyết định license GPL-3.0 của app.

## Kiểm chứng

**UT** (`pc-server-nest/test/billing.test.ts`, dùng lại cách dựng server của `pilot.test.ts`, SePay giả bằng HTTP server cục bộ):
- Webhook sai chữ ký/quá giờ bị chặn; gửi trùng và webhook + đối soát cùng giao dịch chỉ cộng một lần; sai mã vào hàng chờ.
- Hai yêu cầu giữ máy đồng thời không tiêu quá số dư; giá đổi giữa chừng bị chặn.
- Đủ 4 dòng ở bảng chốt tiền, chốt lặp lại không đổi kết quả, khởi động lại server giữa phiên vẫn chốt đúng.
- Hủy không để lại lượt miễn phí; thuê trả tiền không làm mất lượt thử; thu hồi rồi mời lại giữ nguyên số dư.
- Người thuê A không đọc được ví/lịch sử của B; tài khoản chỉ có vai trò chủ máy bị 403 ở API người thuê.
- Bất biến: tiền trừ = phí + phần chủ máy; số dư khả dụng không âm sau khi giữ máy.
- Tắt công tắc: toàn bộ `pilot.test.ts` pass không sửa.

**Qt Test** (`pc-client/tests/pilot/`): tính tiền theo thời lượng, thiếu tiền, màn nạp, server cũ không gửi `wallet`.

**Lệnh:** `python3 scripts/check.py pc-server-nest` và `pc-client`. Máy Mac này chưa có Go (test server cần để build simulator) nên chạy phần đó trong Docker; build app Windows xem CI.

**Đầu-cuối, theo thứ tự:** SePay chế độ thử → chuyển khoản thật số nhỏ → một phiên thuê trả tiền thật trên host RTX 5070 (kết thúc sớm và hết giờ).

**Điều kiện bật công tắc trên production:** đã có một phiên thuê thử thật chạy trọn trên Windows (hiện chưa có), backup ngoài EC2 đã chạy và khôi phục thử được. Hỏi người dùng trước mỗi lần merge vào `main`.
