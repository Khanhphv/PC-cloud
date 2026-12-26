# Kế hoạch pilot PC Cloud

Theo dõi task đang làm và các mục đã xong trong [checklist triển khai](pc-cloud-pilot-tasks.md).

Pilot hoàn thành khi quản trị mời được một người cho thuê và một người thuê, chủ máy đăng ký được một PC Windows thật, và người thuê mở được desktop qua PC Cloud với lượt thử tự kết thúc đúng hạn. Trải nghiệm người thuê trên client là ưu tiên thiết kế đầu tiên. Luồng đăng ký PC và cơ chế ngắt phiên trên agent được kiểm chứng song song để nghiệm thu trọn luồng.

| Thành phần | Vai trò trong pilot | Giao diện và công nghệ |
| --- | --- | --- |
| `pc-client` | Người thuê tìm PC, chạy thử và kết nối lại | Qt Quick Controls/QML cho giao diện, Moonlight/SDL cho stream. Bản pilot chỉ hiển thị PC Cloud. |
| `pc-agent` | Chủ máy đăng ký PC, xem tình trạng và thực thi hạn trên host | Tray Windows nhỏ bằng Go/Win32, đăng nhập Discord qua trình duyệt mặc định. Agent Go tiếp tục chạy nền. |
| Web | Chủ máy quản lý PC. Quản trị mời người dùng và cấp lượt thử. | Đăng nhập Discord và kiểm tra quyền theo vai trò. |
| `pc-server` | Xác thực, quản lý quyền, danh sách PC và vòng đời lượt thử | Xác nhận quyền và tình trạng PC khi bắt đầu, giữ máy và chốt hạn phiên. |

Qt/QML dùng lại giao diện và đường vào stream hiện có của client. Tray agent chỉ cần trạng thái và vài thao tác nên có thể dùng Go/Win32. Wails là phương án xem lại nếu agent cần wizard hoặc chẩn đoán nhiều màn hình. Một launcher Tauri cho client cần thêm giao tiếp với Moonlight để theo dõi kết nối, khung hình đầu và kết thúc phiên.

## 1. Đăng nhập Discord và phân quyền

- Hỗ trợ đăng nhập Discord trên agent, client và web, gồm cả khu vực quản trị. Quản trị cấp lời mời theo vai trò người cho thuê hoặc người thuê. Chủ máy dùng cùng tài khoản Discord trên agent và web.
- Nút **Đăng nhập Discord** trên tray mở trình duyệt mặc định. Tray cho biết đang chờ đăng nhập, đăng nhập bị hủy, tài khoản thiếu quyền hay có thể thử lại. Server xác nhận tài khoản có quyền người cho thuê trước khi liên kết PC.
- Server kiểm tra quyền khi người dùng thực hiện thao tác. Kiểm tra tài khoản thiếu quyền bị từ chối khi vào chức năng quản trị hoặc sửa máy của người khác.

## 2. Đăng ký PC, trạng thái agent và quản lý trên web

1. Sau khi chủ máy đăng nhập, agent tự đăng ký PC vào tài khoản và gửi tên máy, CPU, GPU và RAM. Lưu định danh cài đặt bền vững trước khi báo thành công. Kết nối lại, khởi động lại hoặc nâng cấp cập nhật cùng bản ghi và giữ tên hiển thị cùng cấu hình đã lưu trên web.
2. Tray hiển thị tài khoản đã liên kết, tên PC và trạng thái **Đang kiểm tra**, **Sẵn sàng**, **Đang thuê**, **Chờ dọn**, **Offline** hoặc **Cần xử lý**. Khi cần xử lý, hiển thị lý do và bước tiếp theo theo tình trạng server, Sunshine, mục Desktop hoặc mạng. Nút **Mở quản lý PC** dẫn đến web. Thông tin chẩn đoán có thể sao chép sau khi lọc token, mật khẩu và thông tin đăng nhập.
3. Tray chạy bằng quyền người dùng thông thường và đọc trạng thái có cấu trúc qua kênh cục bộ giới hạn quyền. Tiến trình Go chạy nền qua Task Scheduler, cấu hình host, cập nhật và thực thi hạn phiên. Thoát tray vẫn để agent chạy.
4. Trên web, chủ máy xem cấu hình và trạng thái PC, đặt tên hiển thị, bật hoặc tắt cho thuê, đặt giá theo giờ và chỉnh thời lượng thử riêng cho từng PC. Máy mới mặc định có lượt thử 10 phút.

## 3. Tìm PC và mở desktop trên client

- Sau khi đăng nhập Discord, người thuê thấy tất cả PC đang mở cho thuê, online, có thể kết nối và chưa có lượt đang kết nối hoặc chạy. Máy sẵn sàng vẫn xuất hiện khi người thuê chưa có lượt thử. Client lấy danh sách từ server và có trạng thái riêng cho đang tải, danh sách trống và lỗi tải có nút **Thử lại**.
- Bản pilot cho người thuê chỉ hiển thị luồng PC Cloud. Khám phá LAN và thêm máy bằng IP nằm ngoài giao diện pilot. Quyền truy cập và hạn phiên do server và host thực thi.
- Nút **Thử ngay** khả dụng khi người thuê có lượt hợp lệ do quản trị cấp đúng tài khoản và PC. Khi nút chưa khả dụng, giải thích lý do. Nếu PC vừa được người khác giữ, báo máy đã bận và làm mới danh sách.
- Sau khi server giữ được máy, **Thử ngay** mở thẳng desktop Windows. Kiểm chứng trên từng host rằng Sunshine cung cấp mục Desktop dành cho pilot và client nhận diện đúng ID. Nếu mở desktop thất bại trước khi có hình, báo lý do, giữ lượt để thử lại và chuyển PC sang chờ dọn theo mục 5.
- Mục **Phiên của bạn** tiếp tục hiển thị lượt hiện tại khi PC đã rời danh sách máy trống. Đây là nơi người thuê xem tiến trình kết nối, thời gian còn lại, nút kết nối lại và thông báo phiên đã kết thúc.

## 4. Quy tắc cấp lượt và bàn giao máy

Các quy tắc sau là đề xuất triển khai cho pilot. Chốt với quản trị và chủ máy ở mốc 1, trước khi đóng giao tiếp giữa các module.

- Quản trị gắn lời mời với Discord user ID và vai trò. Chỉ tài khoản đích được nhận. Nhận lại cùng lời mời trả về kết quả cũ. Chuẩn bị trước một tài khoản quản trị để cấp lời mời đầu tiên.
- Chỉ nhận PC Windows chuyên dụng cho pilot. Chủ máy chuẩn bị một desktop thử nghiệm sạch và xác nhận đã khôi phục desktop sau mỗi người thuê. PC đang chờ xác nhận tiếp tục ẩn khỏi danh sách. Nếu không xác định được phiên Windows hoặc mục Desktop, tray báo **Cần xử lý**.
- Chủ máy tắt cho thuê thì server ngừng nhận yêu cầu mới ngay. Người đang chạy được kết nối lại đến hạn cũ. Nếu tắt đồng thời với yêu cầu giữ máy, thứ tự giao dịch trên server quyết định yêu cầu nào có hiệu lực trước.
- Quản trị thu hồi quyền thuê thì server từ chối bắt đầu và kết nối lại, đồng thời yêu cầu agent kết thúc phiên. Khi host mất liên lạc, server giữ PC ngoài danh sách đến khi đối soát. Hạn đã cài trên host là giới hạn cuối cho stream còn chạy.
- Web và server kiểm tra thời lượng là số phút nguyên dương trong giới hạn cấu hình, giá là số hữu hạn không âm. Trả lỗi và giữ giá trị cũ nếu dữ liệu không hợp lệ. Giá hiển thị kèm đơn vị tiền và đơn vị giờ.

## 5. Giao tiếp giữa server, agent và client

Phân biệt mã lượt do quản trị cấp với mã lần kết nối do server tạo mỗi lần giữ PC. Mọi sự kiện từ client và agent mang mã lần kết nối. Server lưu trạng thái và hạn bền vững để xử lý được yêu cầu gửi lại sau mất mạng hoặc khởi động lại.

| Bước | Bên thực hiện và kết quả cần lưu |
| --- | --- |
| Cấp lượt | Server gắn lượt với người thuê, PC và thời lượng tại lúc cấp. Đổi từ 10 lên 15 phút chỉ áp dụng cho lượt cấp sau. |
| Giữ PC | Trong một giao dịch, server kiểm tra quyền, lượt, trạng thái host còn mới, điều kiện cho thuê và PC còn trống. Hai lần bấm hoặc gửi lại cùng yêu cầu nhận cùng kết quả. Hai người tranh một PC chỉ một người giữ được. |
| Chờ hình | Agent xác nhận đã cài hạn chờ trên host trước khi cho phép ghép nối. Client mở đúng Desktop và báo khi hiển thị khung hình đầu. Lỗi, hủy hoặc quá hạn trước mốc này chuyển PC sang chờ dọn và giữ nguyên lượt. |
| Chốt hạn | Ở tín hiệu đầu tiên hợp lệ, server lưu một hạn tuyệt đối bằng thời điểm server nhận tín hiệu cộng thời lượng đã cấp. Agent lưu và áp dụng hạn rồi xác nhận. Server mới chuyển sang đang chạy và đánh dấu đã dùng lượt. Tín hiệu lặp trả về cùng hạn, tín hiệu của lần cũ bị bỏ qua. |
| Mất xác nhận | Server giữ PC và lượt ở trạng thái chờ đối soát. Agent gửi lại trạng thái đã lưu khi liên lạc được. Nếu chưa cài hạn, host ngắt theo hạn chờ rồi server trả lượt sau khi xác nhận. Nếu đã cài hạn, server ghi nhận đúng một lần với hạn cũ kể cả khi phiên đã kết thúc. |
| Kết nối lại | Client truy vấn phiên của tài khoản khi khởi động. Trước hạn, người thuê trở lại đúng phiên qua **Phiên của bạn**. Yêu cầu đến đúng hoặc sau hạn bị từ chối, kể cả khi danh sách trên client còn cũ. |
| Kết thúc và bàn giao | Host ngắt stream, thu hồi ghép nối của lần kết nối và xác nhận kết quả với server. Server chỉ đưa PC về sẵn sàng sau khi host đã dọn, desktop sạch, trạng thái còn mới và chủ máy vẫn mở cho thuê. Lỗi dọn hoặc mất xác nhận giữ PC ngoài danh sách. Chưa thiết bị nào từng ghép nối trong lần giữ máy đó thì host dọn xong là PC tự về sẵn sàng (đổi 2026-12-25). Từ 2026-12-26 agent tự dọn desktop thay cho bước xác nhận của chủ máy; dọn lỗi hoặc chủ máy tắt tự dọn thì vẫn phải xác nhận. |

## 6. Các mốc triển khai và điều kiện chuyển bước

1. **Server, agent và client — kiểm chứng trên Windows thật.** Dùng [phiếu kiểm chứng Windows](pilot-windows-run.md) để ghi kết quả từng lần chạy. Ghi lại phiên bản Windows, Sunshine, client và cấu hình mạng đã chạy được. Dùng host và client ở hai mạng khác nhau. Xác nhận đúng Desktop, nhận tín hiệu có hình, ngắt đúng hạn và từ chối ghép nối cũ. Dừng riêng tiến trình agent trước hạn trong khi Sunshine đang stream để kiểm chứng cơ chế ngắt độc lập trên host. Nếu stream vượt hạn, xử lý cơ chế thực thi trước khi mời người dùng. Chốt giá trị timeout chờ hình, ngưỡng heartbeat quá cũ và sai số đo thời điểm ngắt trong biên bản thử.
2. **Client — hoàn thiện trải nghiệm thuê.** Dùng dữ liệu giả lập để duyệt màn hình đăng nhập, danh sách, Thử ngay và Phiên của bạn trong lúc kiểm chứng host. Chuyển bước khi Qt Test xác nhận được trạng thái tải, lỗi, bận, mất quyền, kết nối lại và hết hạn qua đường vào stream hiện có.
3. **Server, agent và web — hoàn thiện luồng quản lý.** Triển khai lời mời, đăng ký bền vững, cấu hình PC, cấp lượt và giao dịch giữ máy. Đóng gói tray cùng bộ cài. Chuyển bước khi cài mới và nâng cấp trên Windows giữ đúng chủ máy, còn hai yêu cầu giữ PC đồng thời cho đúng một người thắng.
4. **Tích hợp và nghiệm thu.** Dùng một quản trị, một chủ máy, hai người thuê và một PC chuyên dụng. Chạy toàn bộ bảng dưới. Với từng ca, ghi phiên bản build, điều kiện mạng, mã lần kết nối, kết quả mong đợi/thực tế và thời điểm sự kiện ở host, server, client. Công nhận pilot khi CI liên quan pass và các ca Windows thật đạt.

## 7. Kiểm thử và nghiệm thu

| Luồng | Ca cần xác nhận |
| --- | --- |
| Quyền và đăng ký PC | Đăng nhập Discord trên cả ba bề mặt, mời được hai vai trò, từ chối tài khoản thiếu quyền, PC xuất hiện đúng chủ máy và đúng cấu hình. Kết nối lại hoặc nâng cấp giữ cùng bản ghi, tên hiển thị và thiết lập. Ghi định danh thất bại có thông báo phù hợp. |
| Tray và cài đặt Windows | Cài mới, nâng cấp, UAC từ tài khoản chuẩn và task chạy trong đúng phiên Windows. Kiểm tra đăng nhập bị hủy, mất mạng, trạng thái đã cũ và agent vẫn chạy khi thoát tray. |
| Web và danh sách PC | Lưu giá và thời lượng riêng. Máy sẵn sàng xuất hiện dù chưa có lượt. Máy offline, đang bận hoặc đã đóng cho thuê rời danh sách. Server từ chối bắt đầu nếu thiếu lượt hợp lệ. |
| Giữ máy và mở Desktop | Hai yêu cầu đồng thời chỉ một yêu cầu giữ được PC, lượt còn lại vẫn dùng được. Kiểm tra mở đúng Desktop, mục Desktop thiếu hoặc không xác định được, và lỗi hoặc timeout trước khung hình đầu vẫn giữ nguyên lượt cùng thời lượng đã cấp. |
| Thời hạn và kết nối lại | Thử đủ thời lượng để xác nhận đồng hồ bắt đầu khi có hình và host tự ngắt. Mất mạng giữa phiên rồi kết nối lại giữ hạn cũ. Khi host mất liên lạc với server, host vẫn ngắt đúng hạn và ghép nối cũ bị từ chối. |
| Lời mời và quyền sở hữu | B mở lời mời gửi A bị từ chối. A vẫn nhận đúng vai trò, nhận lần hai không cấp thêm quyền. Đăng nhập tray bằng tài khoản khác sau nâng cấp không tự chuyển quyền sở hữu PC. |
| Yêu cầu lặp và sự kiện đến trễ | Bấm hai lần, làm mất phản hồi giữ máy và gửi lại. Chỉ có một lần giữ. Sau khi lần A timeout, gửi tín hiệu có hình của A trong lúc B chờ. B vẫn chưa bị tính giờ. Gửi hai tín hiệu hợp lệ của B chỉ tạo một hạn. |
| Phục hồi sau khởi động lại | Khởi động lại server ngay trước và sau xác nhận cài hạn. Đối soát với agent cho đúng một kết quả, không cấp trùng PC. Đóng hẳn client rồi đăng nhập lại cùng tài khoản thấy phiên đang chạy với hạn cũ. |
| Host lỗi hoặc ngủ | Dừng agent khi Sunshine đang stream, đo lúc stream thực sự ngắt. Cho Windows ngủ qua hạn rồi đánh thức hoặc khởi động lại host. Trước khi nhận kết nối, host phải xử lý hạn đã qua và từ chối ghép nối cũ. |
| Bàn giao giữa hai người thuê | A đã ghép nối nhưng lỗi trước khi có hình. Khi host chưa xác nhận dọn, B chưa thể giữ máy. Với phiên A chạy thành công, để lại tệp thử trên desktop. Sau bàn giao, B không thấy tệp và A không kết nối lại được. |
| Thay đổi khi đang thuê | Tắt cho thuê đồng thời với giữ máy, rồi thử tắt giữa phiên. Kiểm tra thứ tự và quyền kết nối lại theo mục 4. Thu hồi vai trò giữa phiên khi host online và khi mất liên lạc, đo lúc host ngắt và thời điểm PC đủ điều kiện xuất hiện lại. |
| Thời lượng, dữ liệu cũ và mạng ngoài | Cấp lượt 10 phút rồi đổi PC thành 15, kiểm tra cả lượt cũ và lượt mới. Gửi thời lượng 0 và giá âm qua API, cấu hình cũ còn nguyên. Ngắt heartbeat đến quá ngưỡng rồi bấm Thử ngay từ catalog cũ. Server từ chối. Chặn riêng đường stream giữa hai mạng trong khi agent vẫn online, kiểm tra thông báo lỗi và lượt còn nguyên. |

Mỗi thay đổi hành vi cần unit test theo [AGENTS.md](../AGENTS.md). Thêm Qt Test vào cấu hình qmake cho hành vi client và Go UT cho các module đổi hành vi. Chạy toàn bộ suite của các module liên quan, dùng CI Windows cho phần phụ thuộc nền tảng và nghiệm thu cuối trên host Windows thật.

## Để sau pilot

Đặt lịch trước, ví, thanh toán và wizard thiết lập nâng cao cho agent. Trong pilot, giá theo giờ là dữ liệu quản lý của từng PC và lượt thử do quản trị cấp thủ công.
