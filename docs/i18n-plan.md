# Đa ngôn ngữ PC Cloud: Anh, Việt, Trung giản thể

> Kế hoạch người dùng duyệt 2026-12-24, làm **từng task một** (xong một task thì dừng chờ người dùng bảo làm tiếp). Nhánh `feat/i18n`, tách từ `feat/api-docs`.
>
> **Trạng thái:** Task 1–3 xong, đã review độc lập (Opus) và sửa hết lỗi, đủ nội dung PR 1. Task 4–7 chưa làm.

## Context

Hiện mọi thứ người dùng nhìn thấy là tiếng Việt viết thẳng trong code. App client có sẵn cơ chế dịch của Moonlight, nhưng 275 chuỗi do PC Cloud thêm chưa có bản dịch nào, nên chọn English hay 简体中文 thì các màn thuê máy vẫn là tiếng Việt. Mục tiêu: người thuê và chủ máy dùng trọn vẹn bằng một trong ba ngôn ngữ, đổi được dễ dàng.

**Người dùng đã chốt (2026-12-24):**
- Phạm vi: web khách và chủ máy, app client, tray. Trang quản trị `/app/admin` giữ tiếng Việt.
- Chưa chọn ngôn ngữ thì hiện **tiếng Anh**. Thay quyết định 2026-12-18 "Tự động = tiếng Việt".
- Tiếng Trung chỉ giản thể.
- Dịch điều khoản, bản tiếng Việt là bản gốc.

**Hệ quả:** người Việt đang dùng sẽ thấy tiếng Anh một lần và phải tự đổi lại. Nút đổi ngôn ngữ vì vậy phải nằm ngay màn đầu của web, app và menu tray.

## Quy tắc chung

- Mã ngôn ngữ: `en`, `vi`, `zh`.
- **Không đổi chuỗi hay field nào đang chạy trên API, WebSocket, `state.json`**, chỉ thêm. App và agent cũ so khớp chuỗi (`LevelOf("Sẵn sàng")`, `"price changed"`...), đổi là hỏng.
- Request không kèm ngôn ngữ: API trả tiếng Việt như cũ; trang HTML hiện tiếng Anh.
- Log, lịch sử phiên trong DB, nội dung "Sao chép chẩn đoán" giữ tiếng Việt vì người vận hành đọc.
- Tiền luôn là VND: `500.000 đ` (vi), `500,000 VND` (en, zh). Giờ giữ múi giờ Việt Nam; bản en/zh ghi thêm `GMT+7` ở giờ đầy đủ.
- Thiếu bản dịch hoặc lệch tham số thì test phải fail.

## Task

### PR 1: web và server (merge là lên production)

**Task 1. Nền i18n, trang giới thiệu, đăng nhập, khung menu**
- `web/src/lib/i18n.ts` tự viết, không thêm thư viện: `t(key, params)`, mỗi câu là một dòng `[vi, en, zh]` trong `web/src/lib/text/*.ts`, thiếu một bản là `tsc` báo lỗi. Câu có link ở giữa dùng `rich()` (`web/src/i18n.tsx`). Đặt trong `lib/` vì test Node chỉ biên dịch thư mục này. Mặc định trong test là `vi` để giữ các assert hiện có.
- Lựa chọn lưu ở cookie `pc_lang`, chỉ ghi khi người dùng chọn hoặc link có `?lang=`. Chưa chọn thì không ghi và không gắn `?lang=` vào link: tiếng Anh mặc định ở trang giới thiệu từng đè lựa chọn đã lưu ở web quản lý (review bắt được). Đổi ngôn ngữ thì ghi cookie rồi tải lại trang.
- `pc-gaming.cloud` và `server.pc-gaming.cloud` khác host nên không chung cookie: link từ trang giới thiệu kèm `?lang=`, SPA lưu lại rồi xóa khỏi URL **trước** khi `returnPath` (`lib/format.ts`) đọc.
- Khu `/app/admin` ép `vi`. Vì vậy không gọi `t()` trong hằng số cấp module: `areas`, `hostNav` (`shell.tsx`), `groups` (`lib/pcs.ts`), `phaseLabels`, `entryLabels` chuyển sang tra lúc gọi.
- Dịch `Landing`, `Login`, `Password`, `shell`, `ui`, `paged`; đặt `<html lang>`; thêm font hệ thống chữ Hán vào `theme.ts` và `styles.css` (font đang nhúng không có chữ Hán).

**Task 2. Khu người thuê, chủ máy và lỗi từ server**
- Dịch `Renter`, `RenterTopup`, `Host`, `HostClean`, `HostRevenue`, `PcPanel`, `Chart` và các hàm `lib/{format,pcs,money,sessions}.ts`.
- `PilotError` (`src/pilot/transaction.ts`) nhận thêm `code` và tham số tùy chọn. Hàm `failure` ở `pilot-client.controller.ts` dịch theo cookie; không có cookie hoặc là API quản trị thì trả nguyên văn như cũ. Chỉ gắn `code` cho lỗi người thuê và chủ máy gặp.
- `pcStatus` (`src/pilot/pilot-hosts.ts`) trả thêm `advice_code`, có trong API web và lệnh `pilot.status`. Mã: `link_account`, `clean_desktop`, `install_patched_sunshine`, `agent_offline`, `check_sunshine`, rỗng khi không có gì cần làm. Task 6 dịch theo các mã này.
- Khi làm: SPA gửi thêm header `X-PC-Lang` theo khu đang mở (thắng cookie), vì form đổi mật khẩu nằm trong khu quản trị. Bản dịch lỗi ở `src/error-texts.ts`, chọn ngôn ngữ ở `src/request-lang.ts`. Trang kích hoạt nhận `?lang=` và có link đổi ngôn ngữ, Task 6 chỉ cần gắn `?lang=` trước dấu `#`.
- Dịch trang kích hoạt `src/web/connect-page.ts` và chữ lỗi ở `web-login.controller.ts`.

**Task 3. Điều khoản**
- Thêm `web/public/terms.en.md`, `terms.zh.md`, đầu trang ghi "nếu khác nhau, áp dụng bản tiếng Việt". Không sửa `terms.md` nên không ai phải đồng ý lại.
- `src/web/terms.ts` đọc theo ngôn ngữ, cache theo cả thư mục và ngôn ngữ. Bản dịch thiếu hoặc khác phiên bản thì dùng bản Việt và ghi cảnh báo.
- `/terms` và `GET /api/public/terms` nhận `?lang=`; cập nhật Swagger ở `src/docs/`. Không phải sửa `Caddyfile`.
- Khi làm: `/terms` không kèm `lang` thì theo cookie, rồi tiếng Anh; API không kèm `lang` luôn trả tiếng Việt (app đã phát hành). API trả thêm `lang` là bản thật sự được phát. Test so bản dịch với bản gốc từng dòng (con số, chỗ in đậm).
- Điều khoản nhắc tên nút trong app, Task 4 phải dịch đúng: Gửi báo cáo = Send report = 发送报告; Kết thúc = End = 结束; Giữ máy = Keep the PC = 保留主机.

Dịch xong trang nào thì xóa tên trang đó khỏi `pending` trong `test/web-i18n.test.ts`.

### PR 2: app client (phát hành sau khi PR 1 đã chạy)

**Task 4. Bản dịch và chỗ chọn ngôn ngữ**
- Giữ chuỗi gốc tiếng Việt trong code. Tạo `qml_en.ts` chỉ cho các chuỗi đó (chuỗi gốc Moonlight vốn là tiếng Anh), bổ sung vào `qml_zh_CN.ts`, đăng ký trong `app.pro` và `resources.qrc`. `scripts/build-arch.bat` biên dịch cả ba.
- `StreamingPreferences`: `LANG_AUTO` và các ngôn ngữ đã bỏ trả về `en`. Giữ nguyên số thứ tự enum. Cài đặt chỉ còn English, Tiếng Việt, 简体中文; file dịch khác để lại cho dễ đối chiếu upstream.
- Thêm ô chọn ngôn ngữ ở `PilotWelcome.qml`, dùng `retranslate()` có sẵn.
- `moneyText` và giá theo giờ (`PilotView.qml`) định dạng theo ngôn ngữ. Trang "Đã đăng nhập" trong `pilotapi.cpp` cũng dịch.
- `scripts/check_translations.py`: mọi chuỗi tiếng Việt trong `qsTr`/`tr` có bản en và zh, khớp `%1`. Gọi từ `scripts/check.py` và CI.

**Task 5. Chữ trong lúc stream và điều khoản trong app**
- `streaming/pilotclock.h` và 3 chuỗi trong `session.cpp` đang không qua hàm dịch: chuyển sang `QCoreApplication::translate`.
- Be Vietnam Pro không có chữ Hán: nhúng bản rút gọn Noto Sans SC (giấy phép OFL) chỉ gồm chữ overlay cần, `overlaymanager.cpp` chọn font theo ngôn ngữ. Test kiểm font đủ mọi chữ của overlay tiếng Trung.
- Tải điều khoản kèm `?lang=`, tải lại khi đổi ngôn ngữ.

### PR 3: agent và tray (phát hành sau PR 1)

**Task 6. Tray, bộ cài, bộ gỡ**
- `traystate.Compose` nhận ngôn ngữ. Agent ghi các field cũ bằng tiếng Việt và thêm khối `i18n.en`, `i18n.zh` (trạng thái, lời khuyên, mục kiểm tra) vào `state.json`; tray chọn khối cần hiện. Lời khuyên từ server dịch theo `advice_code`.
- Lỗi kỹ thuật từ `hostsetup` giữ nguyên văn trong log; bản en/zh hiện câu chung theo loại lỗi.
- Dịch `view.go`, `cmd/pc-cloud-tray/content.go`, `dialog_windows.go`. Menu thêm "Language / Ngôn ngữ / 语言", lưu trong registry của user, mặc định tiếng Anh. Link kích hoạt và điều khoản kèm `?lang=` (đặt trước dấu `#`).
- `uninstall.ps1` dùng lựa chọn của tray. `PCCloudAgentSetup.cmd` chạy trước khi có lựa chọn: Windows tiếng Việt thì giữ chữ không dấu như cũ, còn lại tiếng Anh (console không chắc hiện được chữ Hán).

### Task 7. Tài liệu và review
- `docs/design-decisions.md`: cơ chế i18n và mặc định tiếng Anh. `AGENTS.md`: thêm chữ mới thì phải có đủ ba ngôn ngữ. `docs/unverified-on-windows.md`: các điểm cần xem trên máy thật. Cập nhật memory bank.
- Subagent Opus review toàn bộ, sửa rồi báo kết quả.

## Thứ tự và điều kiện

- `feat/api-docs` chưa merge mà Task 3 sửa cùng thư mục `src/docs/`. Nên merge nhánh đó trước; nếu chưa, nhánh i18n tách từ nó.
- Hỏi người dùng trước mỗi lần merge PR 1 và trước mỗi lần phát hành app, agent.

## Thuật ngữ đã dùng

| Việt | Anh | Trung |
|---|---|---|
| chủ máy | PC owner | 机主 |
| người thuê | renter | 租用者 |
| PC cho thuê / PC của tôi | PC / My PCs | 主机 / 我的主机 |
| phiên (một lần dùng máy) / lịch sử thuê | session / rental history | 会话 / 租用记录 |
| Sẵn sàng / Đang thuê / Chờ dọn | Ready / In use / Needs cleanup | 可出租 / 租用中 / 待清理 |
| lượt thử miễn phí | free trial | 免费试玩 |
| Cần xử lý / Tắt cho thuê | Needs attention / Renting off | 需处理 / 已关闭出租 |
| Kích hoạt PC (mục menu tray, Task 6 dùng đúng chữ này) | Activate PC | 激活主机 |
| quản trị | an admin | 管理员 |
| nội dung chuyển khoản | transfer note | 转账附言 |
| ví, nạp tiền | wallet, top up | 钱包, 充值 |
| Điều khoản sử dụng | Terms of Use | 使用条款 |

## Kiểm tra

- `python scripts/check.py pc-server-nest`, `pc-client`, `pc-agent`; thêm `GOOS=windows go vet ./...` cho agent. Phần Windows xác nhận bằng CI.
- UT mới: đủ key và khớp tham số ở ba ngôn ngữ; lỗi server có và không có cookie; `/terms` ba ngôn ngữ, cùng phiên bản, lùi về bản Việt; `?lang=` không làm hỏng link tray; `state.json` giữ nguyên field cũ; tray đọc được `state.json` cũ không có `i18n`.
- Chạy web tại chỗ, xem từng trang ở ba ngôn ngữ, khổ máy tính và điện thoại: tràn chữ, còn sót tiếng Việt, khu quản trị vẫn tiếng Việt.
- Trên Windows thật: chữ Hán trong app, overlay và menu tray.

## Điều cần biết trước

- Bản dịch do AI viết. Nên có người đọc thạo tiếng Trung xem lại, nhất là phần tiền; điều khoản dịch chưa qua luật sư.
- Nạp ví chỉ bằng chuyển khoản VietQR, nên khách không có tài khoản ngân hàng Việt Nam đọc được giao diện nhưng chưa tự nạp tiền được. Kế hoạch này không xử lý việc đó.
