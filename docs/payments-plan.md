# Kế hoạch: Thanh toán (ví nạp VietQR, thuê trả tiền, doanh thu chủ máy)

> Trạng thái: **P1–P7 code xong, đã merge vào `main` (PR #23; phí theo bảng `fee_rates` ở PR #25) và đã bật trên production 2026-12-22** theo quyết định của người dùng, khi chưa đủ điều kiện ở mục cuối (xem [`payments.md`](payments.md) § Trước khi bật). Chưa có giao dịch thật. App `pc-client-v0.4.0` đã build MSVC qua workflow release, chưa chạy trên Windows thật. Cập nhật dòng này khi trạng thái đổi.

## Context

Pilot hiện chỉ có lượt thử miễn phí; `pilot_pcs.price` chỉ để hiển thị. Phase này (lộ trình mục 6, P1 trong `docs/web-plan.md`) cho người thuê nạp tiền và thuê PC trả tiền thật.

**Đã chốt với người dùng (2026-12-21):**
- Giữ tiền trước theo thời lượng khách chọn; kết thúc sớm chỉ trừ số phút đã dùng.
- Ví nạp trước, không rút, không chuyển cho người khác.
- Nhận biết chuyển khoản qua SePay.
- Ghi doanh thu chủ máy + phí nền tảng theo tỷ lệ trong bảng `fee_rates` (trước 2026-12-22: theo cấu hình); quản trị chuyển khoản tay rồi đánh dấu đã trả.
- **Có khu web cho người thuê** (`/app/me`): số dư, nạp tiền, lịch sử nạp, lịch sử thuê. Thay một phần quyết định 2026-12-18 "người thuê chỉ dùng app": chọn máy và chơi vẫn chỉ ở app.
- Làm **từng task một**, dừng chờ người dùng bảo làm tiếp.

**Ngoài phạm vi:** gia hạn giữa phiên (agent từ chối đổi hạn, `pc-agent/pilot_guard.go`; app chốt hạn một lần, `pilotclock.h`), khuyến mãi, rút tiền tự động, hóa đơn/thuế, chọn máy/thuê máy trên web.

**Không sửa `pc-agent`, Sunshine, `proto.go`.** Lượt thử miễn phí và app cũ chạy như hiện tại.

## Thiết kế

### Công tắc
`PC_CLOUD_PAYMENTS=1`, mặc định tắt, vì merge vào `main` là lên production. Bật mà thiếu cấu hình SePay hoặc tài khoản nhận thì `Settings` báo lỗi lúc khởi động. Tỷ lệ phí bỏ trống = **1%** (chốt 2026-12-22, `DEFAULT_FEE_BPS`); điền sai dạng vẫn là lỗi. **Từ 2026-12-22 tỷ lệ phí nằm trong bảng `fee_rates`** (người dùng yêu cầu: phí lưu bảng, mọi phiên theo snapshot): biến env chỉ được chép khi bật mà bảng còn trống, sau đó quản trị đổi trên web và env bị bỏ qua.

### Dữ liệu (module mới `src/billing/`, bảng tạo bằng `CREATE TABLE IF NOT EXISTS`)
Tiền là **số nguyên VND**. Tài khoản khóa theo **Discord ID**, không theo mã `renter` (`revokeRenter` xóa mã này, mời lại sinh mã mới).

| Bảng | Vai trò |
|---|---|
| `ledger` | Sổ cái chỉ thêm: `book` (`renter`/`owner`), `account`, `kind` (`topup`, `charge`, `refund`, `adjust`, `earning`, `payout`), `amount` có dấu, `ref`, `by`, `note`, `created_ms`. `UNIQUE(book,kind,ref)` chống ghi trùng; trigger chặn UPDATE/DELETE |
| `rentals` | Mỗi lần thuê trả tiền, khóa `attempt`: người thuê, chủ máy, PC, **giá và tỷ lệ phí chụp lúc giữ máy** (`fee_bps` + `fee_id` trỏ dòng `fee_rates`), phút, tiền giữ, `started_ms`, trạng thái `held`/`settled`/`released`, tiền trừ, phí, phần chủ máy |
| `fee_rates` | Tỷ lệ phí theo loại (`kind`, hiện chỉ `platform`), phần vạn, chỉ thêm (trigger chặn sửa/xóa): dòng mới nhất là tỷ lệ hiện hành, mỗi lần đổi một dòng có người làm, lý do, mã `request` chống ghi hai lần. Dòng `created_by='env'` là seed lúc bật thanh toán. `Rentals.hold()` chụp vào `rentals`; `settle()`/`refund()` không đọc bảng này (`src/billing/fee-rates.ts`) |
| `wallet_codes` | Mã nạp cố định của mỗi người: `PCC` + 8 ký tự |
| `bank_transactions` | Giao dịch SePay: `credited`/`unmatched`/`review`/`ignored` |

- Số dư = tổng `ledger`. Khả dụng = số dư − tiền giữ của `rentals` đang `held`. Tiền giữ không ghi vào sổ cái.
- Mã nạp cố định nên không có đơn nạp, không hết hạn; khách sửa số tiền thì cộng đúng số thực nhận.
- `bank_transactions` tạo ở P2, `rentals` (và số dư khả dụng) ở P3, để mỗi task tự đủ schema của nó.

### Nạp tiền
- `POST /api/v1/payments/sepay`: qua TLS, kiểm HMAC-SHA256 trên `rawBody` (`{timestamp}.{body}`, lệch tối đa 5 phút, so bằng `matchingToken`). Chỉ nhận tiền vào đúng tài khoản. Tìm mã ở `code`, không có thì ở `content`. Không khớp thì lưu `unmatched` và vẫn trả `{"success": true}`.
- **Đối soát qua API** `userapi.sepay.vn/v2/transactions`: lúc khởi động và mỗi 10 phút, quét lại 3 ngày. Cần thiết vì SePay chỉ gửi lại webhook khoảng 33 phút, và `deploy.sh` khôi phục DB cũ khi deploy lỗi.
- **Chống cộng hai lần:** `id` webhook là số nguyên, `id` của API là UUID. Khử trùng theo tài khoản + mã tham chiếu ngân hàng (`referenceCode` ↔ `reference_number`), thêm `id` webhook. Trùng mã mà khác số tiền, cùng nguồn báo lại mã cũ với `id` khác, hoặc hai nguồn báo hai mã khác nhau cho giao dịch giống nhau (cùng số tiền, cùng nội dung hoặc cùng người nạp, lệch dưới 10 phút) → `review`, quản trị xử lý, không tự cộng. Mã tham chiếu trống thì chờ ở `review` tới khi nguồn kia có mã rồi mới cộng. Webhook và đối soát cùng đi qua `BankTransactions.record()`.
- **Ảnh QR:** server lấy ảnh từ `vietqr.app` (host cố định) rồi trả lại cùng origin, dùng chung cho app và web. Nhờ vậy CSP của SPA giữ nguyên `img-src 'self'`. Lỗi ảnh thì vẫn có số tài khoản, số tiền, mã nạp để chép tay.
- Webhook đi qua HTTPS 443 chuẩn (từ 2026-12-22). Nếu SePay vẫn không gọi được, đặt `SEPAY_POLL_SECONDS=30`; không cần code khác.
- **API cho app và web (đã có từ P2):** `GET /api/v1/payments/topup` (ngân hàng, số tài khoản, tên, mã nạp, mức tối thiểu/tối đa) và `GET /api/v1/payments/topup/qr?amount=` (PNG). Đăng nhập bằng token app hoặc cookie web, phải có vai trò người thuê. Mỗi mã QR từ 10.000 đến 20.000.000 đ; chuyển khoản ngoài khoảng này vẫn được cộng đúng số nhận.
- **Giới hạn đã biết:** server tắt quá 3 ngày thì đối soát không quét tới phần cũ hơn, phải xử lý tay.

### Khu người thuê trên web (`/app/me`)
- **Tổng quan:** số dư khả dụng, tiền đang giữ, nút Nạp tiền (QR + mã nạp, tự làm mới khi tiền về), link tải app.
- **Lịch sử nạp:** thời gian, số tiền, ngân hàng, mã tham chiếu; kèm hoàn tiền và điều chỉnh của quản trị có lý do.
- **Lịch sử thuê:** PC, bắt đầu, kết thúc, số phút đặt/đã dùng, giá, tiền trừ, trạng thái, mã lần kết nối. Lượt thử miễn phí ghi 0 đ.
- Mỗi người chỉ đọc được dữ liệu của chính mình: tài khoản lấy từ phiên đăng nhập, không nhận tham số. Không hiện tên chủ máy hay nội dung chuyển khoản gốc.
- Phân trang theo con trỏ `id`. Người vừa thuê vừa cho thuê chuyển khu bằng menu có sẵn trong `shell.tsx`.
- Tắt công tắc: vẫn có lịch sử thuê, ẩn phần tiền.

### API web (đã có từ P4, `src/web/billing-api.controller.ts`)
Danh sách trả `{items, next}`, 50 dòng một trang; trang sau gọi `?before=<next>`.

| Ai | Route (`/api/web/...`) |
|---|---|
| Người thuê | `renter/wallet`, `renter/entries` (nạp, hoàn, điều chỉnh), `renter/rentals` (trang đầu có thêm `free`: lượt miễn phí). Nạp tiền dùng chung `/api/v1/payments/topup` |
| Chủ máy | `host/revenue`: còn được trả, đã kiếm, tháng này, đã nhận, từng bút toán. Không có danh tính người thuê |
| Quản trị, xem | `admin/finance`, `admin/finance/bank?pending=1`, `admin/finance/rentals?flagged=1`, `admin/finance/rentals/:attempt`, `admin/finance/accounts/:book/:discord` |
| Quản trị, ghi | `bank/:id/credit` `{discord}`, `bank/:id/ignore` `{reason}`, `accounts/:book/:discord/adjust`, `accounts/owner/:discord/payout`, `rentals/:attempt/refund`, `rentals/:attempt/reviewed`, `fees/platform` `{request, percent, reason}` |
| Quản trị, phí | `admin/finance/fees`: tỷ lệ hiện hành + lịch sử (phân trang). `admin/finance` và `host/revenue` trả thêm `fee_bps` hiện hành (chủ máy không thấy lịch sử, lý do) |

- `adjust`, `payout`, `refund` nhận `{request, amount, reason}`; `fees/platform` nhận `{request, percent, reason}` (cùng mã mà khác tỷ lệ → 409). `request` là mã web sinh **một lần khi mở form** (16–80 ký tự), gửi lại không ghi thêm. Lý do của hoàn tiền và điều chỉnh ví **hiện cho người thuê**, lý do trả tiền và điều chỉnh công nợ hiện cho chủ máy: form phải ghi rõ.
- Hoàn tiền sau khi đã trả chủ máy thì công nợ âm, trừ dần vào các phiên sau.

### Thuê trả tiền
- `POST /api/v1/pilot/session/reserve?agent=&minutes=&price=`. Có `minutes` nghĩa là thuê trả tiền; không có thì là lượt thử như cũ. Thời lượng 30–480 phút, bội số 30.
- Từ chối: thiếu tiền 402; giá khác giá app đang hiện 409; PC chưa đặt giá 409; thuê PC của chính mình 409; đang có phiên hoặc còn lượt miễn phí ở PC đó 409.
- Trong cùng transaction: tạo dòng `pilot_grants` và `pilot_sessions` như hiện nay (kiểm tra pair/Headscale giữ nguyên) + dòng `rentals`.
- Phút tính tiền = làm tròn lên từ lúc lên hình tới `used_until`, tối thiểu 1, tối đa số phút đã giữ. Tiền = `ceil(giá × phút / 60)`.

**Chốt tiền ở một hàm idempotent duy nhất** `settleRentals(db, now)`: gọi trong các transaction đổi lease (`pending`, `confirm`, `stop`, `end`, `cancel`, `revokeRenter`) và bằng timer 30 giây (host offline thì `pending()` không chạy).

| Tình huống | Kết quả |
|---|---|
| Hủy, quá hạn chờ, chưa lên hình | Trả hết tiền giữ |
| Host xác nhận hạn, hết giờ | Trừ tới `used_until`; chơi hoặc Giữ máy tới cuối là đủ số phút |
| Kết thúc sớm, tự kết thúc do mất kết nối, quản trị ngắt, thu hồi quyền | Trừ số phút tới `used_until` |
| Báo hình nhưng host không xác nhận hạn | Trả hết khi host báo dọn xong, hoặc 10 phút sau khi phiên dừng. Host báo đã nhận hạn (`committed`) thì trừ phút đã dùng |

- `used_until`: lần cuối có bằng chứng khách đang dùng máy, xem mục dưới. Host mất mạng mà khách không chơi được thì phần còn lại tự trả về ví.
- Chốt xong thì **xóa dòng `pilot_grants` của lần thuê đó**, nếu không lượt đã hoàn tiền thành lượt miễn phí. Còn lượt thử chưa dùng ở PC nào thì PC đó không thuê trả tiền được, nên thuê trả tiền không bao giờ làm mất lượt thử.
- Hoàn tiền sau chốt: cộng ví người thuê, trừ phần chủ máy theo đúng tỷ lệ; tổng hoàn không vượt tiền đã trừ.

### Biết lúc nào người thuê đã thoát (2026-12-21, người dùng chốt hướng: ưu tiên quyền lợi người thuê)

**Hiện trạng (đã đọc code):** server chỉ biết phiên dừng khi khách bấm **Kết thúc phiên**, hết giờ, quản trị ngắt hoặc thu hồi quyền. Thoát stream (`Ctrl+Alt+Shift+Q`), tắt app, sập máy, rớt mạng đều **không báo về server**, giờ vẫn chạy tới hết hạn (`PilotSession.qml` đang nói đúng như vậy). `host.health` không có thông tin còn ai đang stream.

**Nguyên tắc:**
1. **Có thể đang chơi thì không ngắt.**
2. **Chỉ tính tiền tới lần cuối có bằng chứng đang dùng** (`used_until`): app báo `streaming`/`holding`, hoặc `enc_sessions` cao hơn mức nền. Khoảng chờ và khoảng không rõ không tính tiền.
3. Lỗi ở server hoặc ở host thì khách không phải trả, kể cả khi khách không bấm được Kết thúc.
4. Đã coi là thoát thì kết thúc hẳn phiên và ngắt host. Không có tạm dừng, vì hạn trên host chốt một lần.

**Hai tín hiệu:**

| Tín hiệu | Nguồn | Tin tới đâu |
|---|---|---|
| Nhịp báo của app | App gửi 30 giây một lần khi đang stream, kèm trạng thái `streaming` / `holding` | App biết chắc mình còn stream không, nhưng có thể mất đường tới server trong khi stream (đi thẳng tới host) vẫn chạy |
| `enc_sessions` của GPU | Agent đã gửi sẵn trong `metrics` mỗi 15 giây, không phải sửa agent | 0 nghĩa là không có gì đang mã hóa hình. Lớn hơn 0 chưa chắc là khách (chủ máy có thể đang quay màn hình), nên server ghi **mức nền** lúc giữ máy và chỉ tính phần cao hơn. Chỉ có ở NVIDIA, nên PC không có GPU NVIDIA chưa được cho thuê trả tiền |

**Xử lý theo tình huống:**

| Tình huống | Server làm gì | Tính tiền tới |
|---|---|---|
| Bấm Kết thúc phiên | Kết thúc ngay (đã có) | Lúc server nhận yêu cầu |
| Bấm Kết thúc nhưng app không gọi được server | App ngắt stream ngay, lưu yêu cầu xuống máy và gửi lại tới khi được, kể cả ở lần mở app sau | `used_until`, tức lúc stream ngắt, không phải lúc yêu cầu tới nơi |
| Thoát stream | App hỏi: **Kết thúc phiên** / **Giữ máy** / Chơi tiếp | Kết thúc: ngay. Giữ máy: tới khi bấm Kết thúc hoặc hết giờ |
| Tắt app, sập máy, rớt mạng, không trả lời câu hỏi | Mất nhịp 10 phút **và** `enc_sessions` bằng 0 suốt 10 phút đó → tự kết thúc. Mở lại app trước đó thì chơi tiếp | `used_until`; **10 phút chờ không tính tiền** |
| **App mất đường tới server nhưng vẫn đang chơi** | `enc_sessions` cao hơn mức nền → **không ngắt, không hiện lỗi chặn màn hình**. App chỉ báo nhỏ "mất kết nối tới PC Cloud, bạn vẫn chơi bình thường" và tự nối lại | Phần đã chơi thật; thoát trong lúc mất kết nối vẫn dừng tính đúng lúc stream ngắt |
| Host mất mạng hoặc hỏng, app cũng không stream được | Không ngắt được từ xa; host tự ngắt khi hết hạn hoặc khi nối lại | `used_until`, phần còn lại tự trả về ví, không cần khách khiếu nại. Đánh dấu cho quản trị xem |
| Host mất mạng nhưng app vẫn báo `streaming` | Không ngắt | Tiếp tục |
| Treo máy, không thao tác nhưng vẫn mở stream | Không coi là thoát | Tiếp tục |

- **Đánh đổi (người dùng chấp nhận 2026-12-21):** khách cố tình chặn nhịp app và tắt agent thì chơi được miễn phí tới hết hạn đã giữ. Mất tối đa tiền một phiên, và phiên đó luôn bị đánh dấu; lặp lại thì quản trị thu hồi quyền thuê. Chủ máy cũng không nhận tiền cho phần không tính.
- **Giữ máy** dành cho người để game tải hoặc nghỉ một lúc: không bị tự kết thúc, và app ghi rõ là vẫn tính tiền.
- Mốc thời gian luôn là giờ server, không nhận giờ do app gửi: yêu cầu Kết thúc tới trễ vẫn đúng tiền nhờ `used_until`.
- Khách xem được trên app và web: phút đã dùng, phút không tính, lý do dừng.
- Lịch sử thuê ghi lý do dừng: khách kết thúc, tự kết thúc do mất kết nối, hết giờ, quản trị ngắt.
- **Máy chủ (P3):** `POST /api/v1/pilot/session/alive?attempt=&state=`; `rentals` thêm `alive_ms`, `used_until`, `holding`, `enc_base`; timer 30 giây kết thúc phiên bằng đúng đường của `end` rồi gọi `settleRentals`. Tổng `enc_sessions` của mọi GPU được tính lúc nhận số liệu và lưu vào cột `metrics.encoding`; dữ liệu sai dạng thì để trống (không biết), không làm hỏng việc chốt tiền. Server vừa khởi động lại thì đếm lại đủ 10 phút, và khoảng server tắt không làm khách bị ngắt. Chỉ áp dụng cho phiên trả tiền, lượt thử và app cũ giữ nguyên.
- **API cho app (đã có từ P3):**
  - `GET /pilot/wallet` → `{balance, held, available}`; `GET /pilot/session?catalog=1` có thêm `wallet` và `offers[].paid` (thuê trả tiền được không).
  - `reserve` nhận `minutes` + `price`; gửi lại cùng yêu cầu thì trả đúng lần giữ máy cũ. Mã lỗi: 400 sai thời lượng, 402 thiếu tiền, 409 còn lại.
  - Mọi trả lời có `now` (giờ server). App đổi hạn sang giờ máy khách nếu lệch từ 5 giây (`PilotApi`), nên đồng hồ khách sai không làm mất màn phiên hay ngắt stream sớm.
  - Kết nối lại (`resume`) ghi `resumed_ms`: chỉ để đếm lại 10 phút mất nhịp, không tính là đang chơi. Chỉ nhịp `streaming` và GPU mới làm tăng số phút.
  - `end` của phiên thuộc tài khoản khác trả 403 `session of another account`: app giữ yêu cầu, chờ đúng người đăng nhập lại. Hủy mà server không nhận được cũng gửi lại bằng `end`.
  - Phiên trả tiền có thêm `rental` (tiền giữ, tiền trừ, số phút, lý do dừng). Đã chốt thì `GET session?attempt=` vẫn trả biên nhận, `end` gửi lại vẫn 200, `alive`/`resume` trả 410.
- **Cách tính `used_until` (`src/billing/rentals.ts`):** nhịp app trong 45 giây trước lúc dừng thì tính tới đúng lúc dừng, không thì tới bằng chứng cuối. Tự kết thúc cần đủ mẫu GPU suốt 10 phút (≥ 75% số mẫu, mẫu cuối trong 60 giây), và trong chính phiên đó GPU phải từng cao hơn mức nền: máy mà bộ đếm luôn báo 0 thì không ngắt ai. Phiên mà app mới báo stream dưới 60 giây thì không cần điều kiện này, vì GPU chưa kịp có mẫu. Số liệu của PC có đồng hồ nhanh trên 60 giây không dùng làm bằng chứng. Mức nền chỉ lấy mẫu sau phiên trước, nên PC vừa xong phiên có thể mất khoảng 30 giây mới thuê trả tiền lại được.
- **Giới hạn đã biết:** giữ máy, lên hình rồi Kết thúc ngay trên nhiều PC vẫn làm từng PC phải chờ chủ máy dọn, mỗi lần mất 1 phút tiền. Không chặn, vì chặn sẽ phạt cả khách thật gặp hai máy lỗi liên tiếp.
- **Giới hạn đã biết của P3:**
  - `used_until` là một mốc, không cộng từng đoạn: mất kết nối 5 phút rồi vào chơi tiếp thì 5 phút đó vẫn tính tiền.
  - Chủ máy bật quay màn hình **sau** khi khách đã giữ máy thì server tưởng khách còn chơi: không tự kết thúc, và tính tiền tiếp. Chủ máy **đang quay sẵn** lúc khách giữ máy thì server không phân biệt được: không tự kết thúc, phần mất nhịp không tính tiền, phiên bị đánh dấu. Số liệu GPU do máy của chủ máy gửi nên chủ máy gian lận được; quản trị hoàn tiền bằng tay (P4).
  - Mỗi người chỉ được có 2 máy đã giữ rồi bỏ khi chưa lên hình mà chủ máy chưa dọn; máy thứ 3 trả 409 `too many PCs awaiting cleanup`. Để một ví nhỏ không khóa được cả đội máy.
  - Lịch sử lượt miễn phí chỉ có lần gần nhất ở mỗi máy, và mất khi thuê trả tiền chính máy đó.
  - Đồng hồ host chậm quá 2 phút thì không đọc được tín hiệu GPU mới, PC đó không thuê trả tiền được.
- **App (P6, đã làm):**
  - Nhịp 30 giây chạy ở luồng nền (`backend/pilotheartbeat.h`), vì vòng lặp SDL chiếm luồng chính và Qt dừng xử lý trong lúc stream. Hỏng 2 lần liên tiếp thì báo nhỏ 10 giây trên hình, không ngắt. Lượt miễn phí (409) và server cũ (404) thì tự thôi gửi.
  - Thoát stream thì **màn phiên** chính là câu hỏi Kết thúc / Giữ máy / Chơi tiếp, không có hộp thoại riêng. Server không trả lời thì màn này vẫn còn và vẫn bấm Kết thúc được.
  - Kết thúc được lưu xuống máy (`pccloud/pilotPendingEnd`) trước khi gửi, chỉ xóa khi server đã trả lời; app luôn gửi yêu cầu này trước khi hỏi trạng thái phiên.
  - Phiên trả tiền dừng vì bất cứ lý do gì thì hiện biên nhận: phút đã dùng, tiền trừ, tiền về ví.
  - Đang Giữ máy mà mất mạng lúc bấm Kết thúc thì tiền vẫn tính tới khi gửi được; app nói rõ điều này.
- **Phải kiểm trên Windows thật trước khi bật:** Sunshine đang stream thì `enc_sessions` ≥ 1, thoát stream hoặc rút mạng khách thì về 0 sau bao lâu. Không đúng như vậy thì chỉ dựa vào nhịp của app để tính tiền, và tắt phần tự kết thúc.

## Các task

Nhánh `feat/payments` (đã merge). Mỗi task có UT và chạy được riêng. P1–P4 chỉ là server.

| Task | Nội dung | File chính |
|---|---|---|
| **P1** Sổ cái + ví | Schema, `Settings`, ghi sổ, số dư, mã nạp; `configure()` chỉ nhận giá nguyên | `src/billing/{ledger,wallet}.ts`, `src/schema.ts`, `src/settings.ts`, `src/main.ts`, `src/pilot/pilot-hosts.ts` |
| **P2** Nạp SePay | Webhook, đối soát, khử trùng | `src/billing/sepay*.ts`, `src/app.ts` |
| **P3** Thuê trả tiền | Giữ tiền, chốt tiền, timer, nhịp báo của app và tự kết thúc khi khách đã thoát; catalog thêm `wallet`; `GET /api/v1/pilot/wallet` | `src/billing/rentals.ts`, `src/pilot/pilot-{sessions,leases,accounts,client.controller}.ts` |
| **P4** API web 3 vai trò | Người thuê: ví, lịch sử nạp, lịch sử thuê. Quản trị/chủ máy: Gán giao dịch chưa khớp, điều chỉnh ví, hoàn tiền, công nợ, đánh dấu đã trả. Mọi thao tác có mã yêu cầu chống bấm trùng, lý do, người làm | `src/web/billing-api.controller.ts` (mới, vì `web-api.controller.ts` đã 358 dòng) |
| **P5** Web | Khu người thuê `/app/me` (thay trang chỉ dẫn tải app); `/app/admin/finance`; trang doanh thu chủ máy; hoàn tiền ở panel phiên; sửa câu "chưa thu tiền" theo công tắc | `web/src/pages/{Renter,AdminFinance,HostRevenue}.tsx`, `lib/format.ts`, `shell.tsx`, `main.tsx`, `Login.tsx`, `Landing.tsx` |
| **P6** App | Số dư, màn nạp (QR + thông tin chép tay, tự làm mới), chọn thời lượng + tổng tiền, tiền đã trừ khi xong; xử lý 402; nhịp báo khi stream, hỏi Kết thúc/Giữ máy khi thoát, gửi lại yêu cầu Kết thúc khi mất mạng | `PilotWallet.qml`, `PilotRent.qml` (mới), `PilotOffers/Session/View/StreamView.qml`, `pilotapi.*`, `qml.qrc` |
| **P7** Vận hành + tài liệu | Backup DB hằng ngày (dùng lại `deploy/ec2/backup.py`) và chép ra ngoài EC2; `.env.example`, `docs/`, memory bank | `deploy/ec2/`, `docs/payments.md` |

Dùng lại: `transaction()`/`PilotError`, `isSecure`/`matchingToken`, `replyAsync`, `WebAuth.require`, `AttemptEvents.record`, wrapper Mantine ở `web/src/ui.tsx`.

Xong hết thì review độc lập bằng subagent Opus, trọng tâm là cộng/trừ tiền trùng và nhánh chốt tiền.

## Việc của người dùng (làm song song)
1. Tạo tài khoản SePay, nối ngân hàng, đặt mã thanh toán tiền tố `PCC` + 8 ký tự chữ và số, webhook ký HMAC (khóa ≥ 16 ký tự), kiểu nội dung `application/json`, địa chỉ `https://<tên miền server>/api/v1/payments/sepay`. Tự điền khóa vào `.env` trên EC2.
2. ~~Chốt tỷ lệ phí nền tảng.~~ Đã chốt 2026-12-22: mặc định 1%.
3. ~~Chọn chỗ chứa backup ngoài EC2.~~ Bỏ hẳn 2026-12-23 (người dùng quyết).
4. Trước khi mở rộng: hỏi luật sư/kế toán về ví trả trước (Nghị định 52/2024) và thuế khi trả tiền cho chủ máy; quyết định license GPL-3.0 của app.

## Kiểm chứng

**UT** (`pc-server-nest/test/billing.test.ts`, dùng lại cách dựng server của `pilot.test.ts`, SePay giả bằng HTTP server cục bộ):
- Webhook sai chữ ký/quá giờ bị chặn; gửi trùng và webhook + đối soát cùng giao dịch chỉ cộng một lần; sai mã vào hàng chờ.
- Hai yêu cầu giữ máy đồng thời không tiêu quá số dư; giá đổi giữa chừng bị chặn.
- Đủ 4 dòng ở bảng chốt tiền, chốt lặp lại không đổi kết quả, khởi động lại server giữa phiên vẫn chốt đúng.
- Tự kết thúc chỉ khi mất nhịp đủ 10 phút và `enc_sessions` bằng 0; không ngắt khi `enc_sessions` lớn hơn 0, đang Giữ máy, host mất mạng, hoặc server vừa khởi động lại.
- App mất server mà vẫn chơi: không ngắt; Kết thúc tới trễ chỉ tính tới lúc stream ngắt; 10 phút chờ không tính tiền; chủ máy quay màn hình từ trước không bị tính là khách đang chơi; host mất mạng thì tiền thừa tự về ví.
- Hủy không để lại lượt miễn phí; thuê trả tiền không làm mất lượt thử; thu hồi rồi mời lại giữ nguyên số dư.
- Người thuê A không đọc được ví/lịch sử của B; tài khoản chỉ có vai trò chủ máy bị 403 ở API người thuê.
- Bất biến: tiền trừ = phí + phần chủ máy; số dư khả dụng không âm sau khi giữ máy.
- Tắt công tắc: toàn bộ `pilot.test.ts` pass không sửa.

**Qt Test** (`pc-client/tests/pilot/`): tính tiền theo thời lượng, thiếu tiền, màn nạp, server cũ không gửi `wallet`.

**Lệnh:** `python3 scripts/check.py pc-server-nest` và `pc-client`. Máy Mac này chưa có Go (test server cần để build simulator) nên chạy phần đó trong Docker; build app Windows xem CI.

**Đầu-cuối, theo thứ tự:** SePay chế độ thử (kiểm thêm: webhook tới được server, `referenceCode` của webhook giống `reference_number` của API, ngân hàng giữ nguyên mã nạp trong nội dung) → chuyển khoản thật số nhỏ → một phiên thuê trả tiền thật trên host RTX 5070 (kết thúc sớm, hết giờ, và tắt app đột ngột).

**Điều kiện bật công tắc trên production:** đã có một phiên thuê thử thật chạy trọn trên Windows, backup ngoài EC2 đã chạy và khôi phục thử được. Hỏi người dùng trước mỗi lần merge vào `main`.

**Thực tế (2026-12-22): người dùng quyết bật trước khi đủ điều kiện.** Các điều kiện này thành việc còn nợ, liệt kê ở `payments.md` § Trước khi bật và `memory-bank/activeContext.md` § Tiếp theo (backup ra ngoài EC2 làm trước khi nhận tiền thật).
