# Phiếu kiểm chứng mốc 1 trên Windows

Sao chép phiếu cho mỗi lần chạy. Ghi giờ UTC và độ lệch đồng hồ của host, client, server trước khi đo. Dùng một PC Windows chuyên dụng với desktop sạch. Bố trí người thao tác tại host để kết thúc stream và thu hồi ghép nối nếu phép thử thất bại.

| Điều kiện đầu vào | Giá trị thực tế |
| --- | --- |
| Ngày chạy, người phụ trách host và client | |
| Windows build, phiên Windows đang tương tác | |
| Sunshine, agent, server, client (phiên bản hoặc commit) | |
| Hai mạng truy cập, đường stream trực tiếp hoặc qua relay | |
| Timeout chờ hình, ngưỡng heartbeat cũ, sai số ngắt đã thống nhất trước khi đo | |
| Mã lượt, thời lượng cấp, mã lần kết nối | |

## Trình tự chạy

1. **Nhận diện Desktop.** Sau khi ghép nối, lấy tên và ID từ danh sách ứng dụng Sunshine mà client nhận. Ghi ID client yêu cầu mở và kiểm tra bằng mắt rằng hình trên client đúng với desktop đang hiển thị tại host.
2. **Đo khung hình đầu.** Hiển thị đồng hồ có giây trên desktop để phân biệt hình đang cập nhật với khung hình cuối bị giữ lại. Ghi giờ client hiển thị hình đầu, giờ server nhận sự kiện, hạn server trả về và hạn agent xác nhận. So sánh hạn với giờ server nhận cộng thời lượng cấp.
3. **Đo ngắt bình thường.** Để stream chạy qua hạn. Ghi giờ hình ngừng cập nhật, giờ host kết thúc stream và xác nhận dọn. So sánh giờ host ngắt với hạn đã lưu và sai số đã thống nhất.
4. **Đo ngắt độc lập.** Sau khi chủ máy xác nhận desktop sạch, dùng lượt mới và ghi mã lần kết nối mới. Khi hình đang cập nhật và host đã xác nhận hạn, dừng riêng tiến trình agent trên Windows. Ghi giờ dừng, xác nhận Sunshine vẫn stream và theo dõi việc agent có tự khởi động lại trước hạn. Nếu agent đã chạy lại, đánh dấu phép thử chưa chứng minh được khả năng ngắt độc lập. Nếu stream vượt hạn ngoài sai số, ghi kết quả thất bại trước khi người tại host ngắt thủ công.
5. **Kiểm tra ghép nối cũ.** Khi Sunshine vẫn hoạt động và đường mạng đã xác nhận thông, thử mở lại Desktop bằng client đã ghép nối ở lần vừa hết hạn. Ghi phản hồi của host và kiểm tra rằng client không nhận được hình mới. Khôi phục agent, kiểm tra PC vẫn chờ bàn giao cho đến khi host dọn xong và chủ máy xác nhận desktop sạch, hoặc agent tự dọn xong.

6. **Hai thiết bị, một tài khoản.** Đang chơi trên máy khách 1, đăng nhập cùng Discord trên máy khách 2 rồi bấm **Chuyển sang thiết bị này**. Ghi giờ bấm, giờ hình trên máy 1 dừng, giờ máy 2 có hình. Game đang mở phải còn nguyên. Trên máy 1 thử vào lại: app phải báo phiên đang ở thiết bị khác. Kết thúc phiên từ máy 2 và kiểm tra ví chỉ bị trừ một lần.
7. **Chủ máy đang dùng PC.** Khi không có phiên, chạm chuột tại host: trong khoảng 15 giây PC phải biến khỏi danh sách của khách và trang PC của tôi ghi lý do. Để yên khoảng 1 phút thì PC hiện lại. Trong lúc khách đang chơi, chạm chuột tại host không được làm phiên bị ảnh hưởng.
8. **PC tự dọn sau phiên.** Chỉ chạy trên PC không có dữ liệu cần giữ, sao lưu trước: bước này xóa dữ liệu trình duyệt và launcher.
   - Trước phiên: để sẵn vài file trên Desktop và Documents, cài sẵn một game, mở sẵn Chrome có bookmark.
   - Trong phiên: đăng nhập từng launcher và trình duyệt trong `pc-agent/internal/cleanup/targets.go`, tạo file và thư mục mới, bỏ một file vào Thùng rác, thêm một mục tự khởi động, tạo junction trên Desktop trỏ tới thư mục có dữ liệu.
   - Kết thúc phiên, không chạm vào PC. PC phải tự mở lại trong khoảng 30 giây; ghi lại thời gian thật, và cho tài khoản khác thuê ngay. Mọi tài khoản đã đăng xuất, file mới và mục tự khởi động đã mất; file có sẵn, game và thư mục đích của junction còn nguyên; Sunshine, Tailscale và tray vẫn chạy.
   - Trong một phiên khác, lần lượt: xóa một file có sẵn trên Desktop vào Thùng rác (phải còn và khôi phục được); kéo một file có sẵn từ Desktop sang Downloads (phải còn); kéo một thư mục cũ từ ổ khác vào Desktop (phải còn, web báo còn sót); chuyển vị trí Desktop trong Properties (web báo còn sót). Cả hai ca PC vẫn mở lại.
   - Bật sao lưu Desktop của OneDrive rồi thuê: PC vẫn mở lại, Desktop để nguyên, các thư mục khác được dọn, web nói rõ thư mục đang đồng bộ.
   - Khởi động lại service Sunshine giữa phiên rồi kết thúc: PC vẫn phải tự dọn được. Lỗi "không đóng được (PID …)" thì tra PID đó trong Task Manager và ghi lại tên.
   - Mở lại Tailscale từ menu Start giữa phiên rồi kết thúc: dọn xong `tailscale status` vẫn online và lượt thuê sau kết nối được.
   - Để ổ HDD phụ ngủ rồi giữ máy: ghi thời gian chụp trong `agent.log`.
   - Kết thúc phiên rồi chạm chuột tại host ngay sau 20 giây trong lúc rút mạng, cắm mạng lại: agent không được dọn, PC ẩn vì đang có người dùng rồi hiện lại sau 1 phút không chạm.
   - Lặp lại ba ca: giữ một file mới bị khóa bằng ứng dụng chạy quyền admin (PC vẫn mở lại, web ghi phần còn sót); kết thúc `pc-agent.exe` giữa lúc dọn; chủ máy xác nhận tay giữa lúc dọn rồi khách mới giữ máy ngay.
   - Ghi thời gian giữ máy trước và sau khi có tự dọn: bước chụp trạng thái không được làm khách chờ thêm đáng kể.

| Ca | Mã lần kết nối | Giờ client | Giờ server | Giờ host | Kết quả thực tế và bằng chứng |
| --- | --- | --- | --- | --- | --- |
| Mở đúng Desktop và chốt hạn | | | | | |
| Ngắt bình thường | | | | | |
| Ngắt khi agent đã dừng | | | | | |
| Kết nối lại bằng ghép nối cũ | | | | | |
| Chuyển sang thiết bị thứ hai | | | | | |
| PC ẩn và hiện lại theo chuột tại host | | | | | |
| PC tự dọn, từng launcher và trình duyệt | | | | | |
| Tự dọn lỗi, PC vẫn mở lại | | | | | |

Nếu bản build còn thiếu sự kiện hoặc cơ chế cần đo, ghi rõ bước bị chặn. Chỉ ghi đạt sau khi có kết quả thực tế. Lưu log đã lọc thông tin đăng nhập.
