# Checklist triển khai pilot PC Cloud

Theo [kế hoạch pilot](pc-cloud-pilot-plan.md). Ô đã tích ở phần triển khai nghĩa là thay đổi đã có trong cây làm việc hiện tại. Phần nghiệm thu ở cuối có trạng thái riêng. Khi bắt đầu một task, cập nhật dòng **Đang làm**. Khi đạt kết quả ghi trên dòng đó, tích ô và cập nhật task tiếp theo trong cùng thay đổi. Với thay đổi hành vi, viết hoặc cập nhật UT theo [AGENTS.md](../AGENTS.md).

**Đang làm:** không còn task code (giới hạn một thiết bị mỗi phiên xong 2026-12-24 ở nhánh `feat/one-device-session`, chờ merge). Sunshine bản vá đã build, phát hành (`sunshine-pilot-v2026.1216.54335-pc1`) và ghim SHA trong `pc-agent-v0.5.2`; còn thử cài đè trên host thật (`/serverinfo` có `PcCloudLeaseGate`), chặn V04. Mọi luồng server đã chuyển sang `pc-server-nest` (link bên dưới trỏ sang Nest; server Go cũ chỉ để đối chiếu).

**Tiếp theo:** nghiệm thu V02–V05 trong một lượt chạy thật trên host RTX 5070, theo `memory-bank/activeContext.md` § Tiếp theo mục 4.

## Luồng người thuê hiện có

- [x] C01 · Client mở trình duyệt đăng nhập Discord; server nhận diện người thuê bằng Discord user ID. [OAuth server](../pc-server-nest/src/pilot/discord-oauth.ts)
- [x] C02 · Quản trị mời người thuê qua web và liên kết được hồ sơ cũ. [Trang quản trị](../pc-server-nest/web/src/pages/AdminUsers.tsx)
- [x] C03 · Quản trị cấp số phút thử cho từng cặp người thuê và PC. [Xử lý cấp lượt](../pc-server-nest/src/pilot/pilot-accounts.ts)
- [x] C04 · Client hiển thị PC pilot sẵn sàng, cho chọn máy và giải thích khi chưa có lượt. [Giao diện](../pc-client/app/gui/PilotView.qml)
- [x] C05 · Server kiểm tra lại quyền, heartbeat và tình trạng bận khi giữ máy. [API phiên](../pc-server-nest/src/pilot/pilot-client.controller.ts)
- [x] C06 · Trên host đã ghép nối, client chọn đúng mục Desktop và mở bằng Moonlight. [Đường vào stream](../pc-client/app/gui/PilotStreamView.qml)
- [x] C07 · Client báo sự kiện trình bày hình đầu; server lưu hạn theo mã lần kết nối. [Client](../pc-client/app/backend/pilotapi.cpp) · [Server](../pc-server-nest/src/pilot/pilot-sessions.ts)
- [x] C08 · Đăng nhập lại cùng tài khoản khôi phục phiên trước hạn cũ; tài khoản khác bị từ chối. [Test tích hợp](../pc-server-nest/test/pilot.test.ts)
- [x] C09 · Khi chưa ghép nối, nút Thử ngay chạy luồng ghép nối PC Cloud sau xác nhận ở P03. Client dùng luồng thiết lập Tailscale hiện có với mã lần kết nối, rồi kiểm tra lại phiên trước khi ghép nối.
- [x] C10 · Bản pilot mở thẳng giao diện người thuê và ẩn thao tác thêm máy LAN/IP, kể cả phím tắt.

## Giữ máy, chốt hạn và bàn giao

- [x] P01 · Server lưu trạng thái chờ agent cài hạn chờ hình cùng mã lần kết nối. Gửi lại yêu cầu giữ máy trả cùng bản ghi.
- [x] P02 · Agent lưu hạn chờ hình trên Windows và trả xác nhận kèm đúng mã lần kết nối.
- [x] P03 · Server chỉ cho phép ghép nối hoặc mở Desktop khi đã nhận xác nhận P02.
- [x] P04 · Khi có hình đầu, server gửi hạn tuyệt đối đã lưu cho agent. Sự kiện lặp giữ nguyên hạn.
- [x] P05 · Agent cài hạn ngắt trên host bằng cơ chế vẫn chạy khi tiến trình agent dừng.
- [x] P06 · Server chỉ đánh dấu lượt đã dùng sau khi agent xác nhận đã cài hạn.
- [x] P07 · Sau khi mất kết nối hoặc khởi động lại, server và agent đối soát theo mã lần kết nối; xác nhận cũ không đổi phiên mới.
- [x] P08 · Bản Sunshine dành cho pilot kiểm tra hạn UTC đã lưu ngay khi xác thực kết nối và khi nhận yêu cầu mở lại stream hoặc RTSP. Agent và server yêu cầu host quảng bá hỗ trợ trước khi nhận lượt pilot. [Mã Sunshine pilot](../pc-agent/sunshine/)
- [x] P09 · Lỗi trước hình đầu đưa máy sang chờ dọn và giữ lượt cho người thuê.
- [x] P10 · Host ngắt stream, thu hồi ghép nối của lần kết nối và báo kết quả dọn.
- [x] P11 · Chủ máy xác nhận desktop sạch trên web. Chỉ máy đã dọn, còn online và đang mở cho thuê mới xuất hiện lại.
- [x] P12 · Agent tự dọn desktop sau phiên rồi PC tự mở lại; dọn chưa sạch vẫn mở lại và nhắc chủ máy, chủ máy tắt tự dọn thì theo P11. Đã có test, chưa nghiệm thu trên Windows thật (bước 8 của [phiếu kiểm chứng](pilot-windows-run.md)).

## Tài khoản, PC của chủ máy và tray Windows

- [x] A01 · Cho tài khoản quản trị đã chỉ định đăng nhập web bằng Discord.
- [x] A02 · Quản trị mời vai trò chủ máy theo Discord user ID; nhận lại cùng lời mời không cấp quyền trùng.
- [x] A03 · Chủ máy đăng nhập Discord trên web và chỉ được xem, sửa PC thuộc tài khoản mình.
- [x] A04 · Tray mở trình duyệt đăng nhập Discord; hiển thị chờ, hủy, thiếu quyền và thử lại. Kết quả Discord được chuyển về qua trạng thái có cấu trúc.
- [x] A05 · Agent ghi định danh cài đặt bền vững trước khi báo đăng ký thành công.
- [x] A06 · Server gắn PC với chủ máy, cập nhật tên máy, CPU, GPU và RAM; đăng ký lại giữ chủ cũ và thiết lập web.
- [x] A07 · Tray quyền người dùng đọc trạng thái agent qua kênh cục bộ giới hạn quyền; thoát tray vẫn giữ agent chạy.
- [x] A08 · Tray hiển thị lý do PC chưa sẵn sàng, mở trang quản lý và sao chép chẩn đoán đã lọc bí mật.
- [x] A09 · Bộ cài Windows đóng gói tray và agent, giữ định danh cùng cấu hình khi nâng cấp.
- [x] A10 · Quản trị thu hồi quyền thuê; server chặn bắt đầu, kết nối lại và yêu cầu host ngắt phiên.

## Cấu hình và danh sách cho thuê

- [x] W01 · Chủ máy đặt tên hiển thị và bật/tắt cho thuê từng PC. Tắt cho thuê chặn lượt mới và giữ quyền nối lại phiên hiện tại.
- [x] W02 · Chủ máy lưu giá theo giờ và đơn vị tiền; từ chối giá âm hoặc không hữu hạn.
- [x] W03 · Chủ máy đặt thời lượng thử mặc định cho từng PC. PC mới mặc định 10 phút, đổi cấu hình chỉ ảnh hưởng lượt cấp sau.
- [x] W04 · Catalog lấy PC đang mở cho thuê theo cấu hình của chủ máy. Máy chưa từng được cấp lượt vẫn có thể xuất hiện.
- [x] W05 · Client hiển thị tên do chủ máy đặt và giá theo giờ của từng PC.

## Kiểm thử và nghiệm thu — để sau theo yêu cầu

- [x] V01 · Chuẩn bị [phiếu kiểm chứng Windows](pilot-windows-run.md).
- [ ] V02 · Chạy UT mới và toàn suite cho từng module trên bản code cuối; ghi lệnh và kết quả.
- [ ] V03 · Xác nhận kết quả CI Linux và Windows trên cùng bản build.
- [ ] V04 · Đo trên hai mạng thật: đúng Desktop, hình đầu, ngắt khi dừng agent và từ chối ghép nối cũ. Ghi timeout, ngưỡng heartbeat và sai số đã thống nhất.
- [ ] V04b · Chuyển phiên giữa hai thiết bị và ẩn PC khi chủ máy đang dùng, theo bước 6 và 7 của [phiếu đo](pilot-windows-run.md). Code xong 2026-12-24, cần bản agent và app mới.
- [ ] V05 · Chạy các ca còn lại trong mục 7 của kế hoạch với một quản trị, một chủ máy, hai người thuê; ghi kết quả bàn giao và phục hồi sau lỗi.
