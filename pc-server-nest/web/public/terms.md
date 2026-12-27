<!--
  Nguồn duy nhất của Điều khoản sử dụng PC Cloud. Vite chép file này vào dist/web-app/terms.md; server
  (src/web/terms.ts) đọc, phục vụ trang /terms và GET /api/public/terms cho app client + tray.
  Không chép tay sang chỗ khác. Đổi nội dung thì tăng `Phiên bản` và `Áp dụng từ` ở dòng đầu (server
  parse đúng định dạng đó; app client bắt người thuê đồng ý lại khi phiên bản đổi), rồi ghi một dòng vào
  "Lịch sử thay đổi" cuối file. Sửa cả hai bản dịch terms.en.md, terms.zh.md trong cùng thay đổi: phiên bản lệch thì
  server bỏ bản dịch, phát bản này cho mọi ngôn ngữ. Giữ Markdown đơn giản (heading, list, bảng) để Qt `Text.MarkdownText` render được.
  App chỉ so `Phiên bản` (không xem `Áp dụng từ`): bản mới lên server là app bắt đồng ý ngay, nên chỉ merge
  bản mới ĐÚNG ngày áp dụng và báo trước ít nhất 7 ngày qua Discord/web (mục 10 hứa vậy).
  Comment HTML này bị server cắt bỏ trước khi phát.
  Tạm bỏ khỏi văn bản vì chưa có thông tin (người dùng quyết 2026-12-23), có thì bổ sung rồi tăng phiên bản:
  tên đơn vị vận hành, email hỗ trợ, link mời Discord (đoạn mở đầu); kỳ trả tiền chủ máy (mục 4.3).
  Link mã nguồn ở mục 7 là nghĩa vụ GPL-3.0: repo chuyển sang riêng tư hoặc đổi chỗ thì phải sửa link.
-->

# Điều khoản sử dụng PC Cloud

**Phiên bản:** 1.2 · **Áp dụng từ:** 2027-01-03 · **Giai đoạn:** thử nghiệm (pilot)

PC Cloud là nền tảng cho thuê máy tính chơi game từ xa: **người thuê** điều khiển một PC Windows có GPU NVIDIA của **chủ máy** qua Internet, hình ảnh được stream thẳng từ PC đó về thiết bị của người thuê. PC Cloud chỉ đứng giữa để kết nối, giữ chỗ, tính giờ và thu hộ tiền; không sở hữu PC cho thuê và không nằm trên đường truyền hình ảnh.

Bạn chấp nhận toàn bộ Điều khoản này khi đăng nhập hoặc tiếp tục dùng web `pc-gaming.cloud`, app PC Cloud, agent và biểu tượng khay hệ thống PC Cloud trên PC cho thuê (gọi chung là **Dịch vụ**). Không đồng ý thì xin đừng dùng Dịch vụ.

Trong văn bản này, **PC Cloud** hoặc **chúng tôi** là đơn vị vận hành Dịch vụ.

---

## 1. Điều kiện dùng Dịch vụ

1. Bạn phải **đủ 18 tuổi**, hoặc từ 13 tuổi và được cha mẹ/người giám hộ đồng ý và chịu trách nhiệm về việc dùng Dịch vụ, gồm cả tiền trong ví.
2. Tài khoản PC Cloud gắn với **tài khoản Discord** của bạn. Bạn chịu trách nhiệm bảo mật tài khoản Discord đó và mọi việc thực hiện từ tài khoản PC Cloud của mình. Mất quyền kiểm soát tài khoản Discord thì báo chúng tôi ngay.
3. Giai đoạn thử nghiệm: một số chức năng chỉ mở cho người được quản trị mời. Chúng tôi có quyền từ chối, giới hạn hoặc thu hồi quyền dùng mà không cần nêu lý do, có hoàn tiền theo mục 5.
4. Mỗi người chỉ dùng một tài khoản. Chủ máy không được thuê chính PC của mình.

## 2. Ba vai trò

| Vai trò | Là ai | Làm gì |
|---|---|---|
| **Người thuê** | Đăng nhập Discord trên app PC Cloud hoặc web | Nạp ví, chọn PC, thuê theo thời lượng, chơi qua app |
| **Chủ máy** | Đăng nhập Discord từ biểu tượng PC Cloud ở khay hệ thống của PC | Cho thuê PC của mình, đặt giá, nhận doanh thu |
| **Quản trị** | Người vận hành PC Cloud | Mời/thu hồi vai trò, xử lý khiếu nại, hoàn tiền, trả tiền chủ máy |

Một tài khoản có thể vừa là người thuê vừa là chủ máy, nhưng không thuê máy của chính mình.

## 3. Dành cho người thuê

### 3.1 Lượt thử miễn phí
- Khi được mở, mỗi tài khoản Discord có **một** lượt thử miễn phí, dùng ở một PC bất kỳ, thời lượng do chủ PC đó đặt (mặc định 10 phút).
- Lượt chỉ bị tính **khi app nhận được hình đầu tiên**. Giữ máy rồi không lên hình thì lượt vẫn còn.

### 3.2 Thuê trả tiền
- Bạn chọn thời lượng **từ 30 đến 480 phút, bội số của 30**. App giữ trước trong ví số tiền bằng `giá/giờ × thời lượng`, làm tròn lên đến đồng.
- **Đồng hồ chỉ chạy từ lúc lên hình đầu tiên.** Từ mốc đó, hạn phiên là cố định: thoát ra rồi vào lại không được cộng thêm giờ. Hết hạn, PC tự ngắt kể cả khi bạn đang chơi; hãy lưu game trước.
- Kết thúc sớm thì chỉ trừ **số phút đã dùng, làm tròn lên từng phút, tối thiểu 1 phút**; phần còn lại trả về ví ngay khi phiên chốt.
- Giá và tỷ lệ phí được **chụp tại lúc giữ máy**; chủ máy đổi giá giữa chừng không ảnh hưởng tới phiên đang chạy.
- Không lên hình được (lỗi PC, lỗi mạng của chủ máy) thì **không mất tiền**: toàn bộ tiền giữ trả về ví khi chủ máy báo đã dọn máy hoặc chậm nhất 10 phút sau khi phiên dừng.

### 3.3 Khi mất kết nối
- Tắt app, sập máy hoặc rớt mạng mà **không bấm Kết thúc**: phiên vẫn giữ cho bạn **10 phút** để quay lại. Mở lại app trong khoảng đó thì chơi tiếp. Quá 10 phút không có dấu hiệu bạn đang dùng máy, phiên tự kết thúc và **10 phút chờ không tính tiền**.
- Nếu khi thoát bạn chọn **Giữ máy**, phiên không tự kết thúc và **vẫn tính tiền** cho tới khi bạn bấm Kết thúc hoặc hết hạn.
- Thời gian tính tiền là một mốc liên tục từ lúc lên hình tới lần cuối hệ thống thấy bạn đang dùng máy: rớt mạng 5 phút rồi vào chơi tiếp thì 5 phút đó vẫn tính.
- PC của chủ máy mất mạng hoặc hỏng giữa phiên: chỉ tính tiền tới lần cuối hệ thống thấy bạn đang dùng máy; phần còn lại **tự trả về ví** khi bạn bấm Kết thúc hoặc khi hết hạn thuê, không cần khiếu nại. Phiên được đánh dấu để quản trị xem lại.

### 3.4 Quy tắc dùng máy
Trong phiên bạn điều khiển **màn hình Windows thật** của một người khác. Bạn không được:
- Truy cập, sao chép, xóa hay thay đổi dữ liệu, tài khoản, cài đặt hệ thống của chủ máy ngoài phạm vi chơi game thông thường.
- Cài phần mềm độc hại, đào tiền ảo, dùng PC để tấn công mạng, phát tán nội dung vi phạm pháp luật Việt Nam, vi phạm bản quyền hoặc điều khoản của nhà phát hành game.
- Can thiệp vào agent, Sunshine, Tailscale, app PC Cloud hay tín hiệu nhịp của app để kéo dài phiên hoặc tránh bị tính tiền. Hệ thống phát hiện được và đánh dấu phiên; lặp lại sẽ bị thu hồi quyền thuê và không hoàn tiền phiên đó.
- Chia sẻ phiên cho người khác điều khiển.

Bạn tự chịu trách nhiệm với tài khoản game, dữ liệu, giao dịch bạn thực hiện trên PC thuê. **Đăng xuất mọi tài khoản và không để lại dữ liệu cá nhân trước khi kết thúc**: chủ máy và người thuê sau có thể nhìn thấy những gì bạn để lại. Khi phiên kết thúc, PC có thể tự đóng ứng dụng, xóa file mới trong các thư mục thường dùng và xóa dữ liệu launcher, trình duyệt; những gì bị xóa không lấy lại được. Việc dọn này không bảo đảm xóa hết mọi thứ bạn để lại, và người thuê sau có thể thấy phần còn sót; hãy tự đăng xuất trước khi kết thúc.

## 4. Dành cho chủ máy

### 4.1 PC đủ điều kiện
- PC Windows 10/11 x64, GPU NVIDIA, mạng ổn định, **dành riêng cho việc cho thuê** trong lúc bật cho thuê. Bạn cho phép agent cài và cấu hình Sunshine (bản PC Cloud), Tailscale và rule Windows Firewall cần thiết, chạy nền với quyền cao và tự cập nhật bản ký số do PC Cloud phát hành.
- Dùng **tài khoản Windows riêng**, không để file, mật khẩu đã lưu, ví điện tử hay tài khoản cá nhân trên đó. Người thuê điều khiển trọn màn hình Windows đang mở và xem được mọi thứ tài khoản đó mở được.
- Sau mỗi phiên, PC **tự dọn rồi mở lại cho thuê**; mục này bật sẵn và bạn tắt được cho từng PC trên web. Khi dọn, agent đóng ứng dụng đang mở; xóa file xuất hiện trong phiên ở Desktop, Downloads, Documents, Pictures, Videos, Music và Thùng rác; gỡ mục tự khởi động mới; và **xóa toàn bộ dữ liệu của launcher, trình duyệt có thay đổi trong phiên, kể cả tài khoản, bookmark và mật khẩu đã lưu của chính bạn**. File do ứng dụng của bạn tải về trong phiên cũng bị xóa. Dữ liệu đã xóa không lấy lại được. Việc dọn không gỡ được phần mềm độc hại, file ở thư mục hoặc ổ khác, và tài khoản thêm vào Windows. **PC vẫn được mở lại khi chưa dọn sạch**; web cho bạn biết phần còn sót. Nếu bạn đã tắt tự dọn thì bạn phải **xác nhận đã dọn desktop sạch** trước khi PC được cho thuê tiếp.

### 4.2 Cho thuê, giá, tắt cho thuê
- Bạn tự đặt giá theo giờ (số nguyên đồng) và thời lượng lượt thử của từng PC. PC mới mặc định **tắt** cho thuê cho tới khi bạn bật.
- Tắt cho thuê thì PC ngừng nhận lượt mới ngay; người đang chơi được dùng hết hạn đã chốt. Bạn **không được** tự ngắt điện, ngắt mạng hay tắt máy khi đang có phiên; làm vậy phiên bị đánh dấu, tiền còn lại trả cho người thuê và bạn không nhận doanh thu phần đó.
- Bạn không được can thiệp vào phiên của người thuê (quan sát, điều khiển, quay màn hình) ngoài việc kiểm tra PC hoạt động bình thường. Quay màn hình trong lúc có khách làm hệ thống không phân biệt được khách còn chơi hay không; phiên bị đánh dấu và quản trị có thể hoàn tiền cho khách.
- Bạn tự chịu trách nhiệm về giấy phép phần mềm, game cài trên PC, hóa đơn điện/mạng và việc PC mình bị dùng sai mục đích bởi người thuê sau khi đã báo PC Cloud.

### 4.3 Doanh thu
- Mỗi phiên trả tiền ghi cho bạn `tiền đã trừ của khách − phí nền tảng`. **Phí nền tảng** là tỷ lệ phần trăm hiện trên trang Doanh thu tại lúc khách giữ máy (hiện mặc định 1%); phí mới chỉ áp cho phiên giữ máy từ lúc đổi.
- PC Cloud **chuyển khoản tay** cho bạn theo từng đợt vào tài khoản ngân hàng bạn cung cấp, rồi ghi nhận trên trang Doanh thu. Hệ thống không tự chuyển tiền.
- Phiên bị hoàn tiền cho khách (lỗi PC, gian lận, khiếu nại được chấp nhận) thì phần của bạn bị trừ theo đúng tỷ lệ; đã trả rồi thì trừ dần vào các phiên sau.
- Bạn tự kê khai và nộp thuế thu nhập (nếu có) theo pháp luật Việt Nam cho khoản tiền nhận được. Chúng tôi có thể yêu cầu thông tin định danh, mã số thuế trước khi trả tiền khi pháp luật đòi hỏi.

## 5. Ví và thanh toán

1. **Ví trả trước, đơn vị VND, số nguyên.** Nạp bằng chuyển khoản ngân hàng tới tài khoản của PC Cloud, nội dung kèm **mã nạp cố định** của bạn (dạng `PCC` + 8 ký tự). Tiền thường vào ví trong khoảng 1 phút, chậm nhất khoảng 10 phút khi hệ thống đối soát lại.
2. Mỗi mã QR từ **10.000 đ đến 20.000.000 đ**. Chuyển số khác hoặc sửa số tiền thì ví cộng **đúng số thực nhận**. Chuyển thiếu/sai mã nạp thì gửi ảnh chuyển khoản cho quản trị để gán tay; chúng tôi chỉ gán khi khớp số tiền, giờ chuyển và tài khoản nhận.
3. **Tiền trong ví chỉ dùng để thuê PC trên PC Cloud**: không rút, không chuyển cho tài khoản khác, không đổi ra tiền mặt, trừ trường hợp ở điểm 5 và 6. Ví không sinh lãi.
4. Mọi bút toán (nạp, trừ, hoàn, điều chỉnh) và các lần thuê đều có lịch sử bạn xem được trên web (`/app/me`); app hiện số dư và biên nhận từng phiên. Sổ chỉ ghi thêm, sửa sai bằng bút toán ngược có lý do.
5. **Hoàn tiền phiên**: tự động theo mục 3.2–3.3; ngoài ra quản trị hoàn tay khi PC lỗi giữa chừng hoặc khiếu nại hợp lý gửi trong **7 ngày** kể từ phiên. Tổng hoàn không vượt số đã trừ của phiên đó.
6. **Hoàn số dư ví**: khi PC Cloud ngừng Dịch vụ, thu hồi tài khoản không do bạn vi phạm, hoặc bạn yêu cầu đóng tài khoản, chúng tôi hoàn số dư khả dụng bằng chuyển khoản về tài khoản ngân hàng **đứng tên bạn** trong **30 ngày** kể từ yêu cầu hợp lệ, có thể trừ phí chuyển khoản thực tế. Tài khoản bị khóa vì vi phạm mục 3.4 hoặc gian lận thanh toán thì số dư được giữ lại để bù thiệt hại cho chủ máy và PC Cloud.
7. Chúng tôi không phải ngân hàng hay tổ chức trung gian thanh toán; tiền nạp là **khoản trả trước cho dịch vụ thuê máy**. Khi quy định pháp luật về ví trả trước yêu cầu, chúng tôi có thể đổi mô hình nạp/hoàn và sẽ báo trước theo mục 10.

## 6. Dữ liệu chúng tôi xử lý

Chúng tôi chỉ thu thập dữ liệu cần để Dịch vụ chạy và để xử lý sự cố. Đây là toàn bộ:

| Dữ liệu | Của ai | Dùng để | Giữ bao lâu |
|---|---|---|---|
| Discord ID | Mọi người dùng | Định danh tài khoản, phân quyền | Đến khi xóa tài khoản |
| Cấu hình phần cứng, số liệu CPU/RAM/GPU, thời gian máy rảnh, kết quả đo mạng (kiểu NAT, tốc độ, IP public, nhà mạng), trạng thái Sunshine/Tailscale | PC của chủ máy | Hiện trạng thái PC, chọn đường kết nối, kiểm tra khách còn dùng máy | Số liệu CPU/RAM/GPU định kỳ **30 ngày**; cấu hình và kết quả đo mạng đến khi gỡ máy |
| Log kỹ thuật của agent và app PC Cloud | Chủ máy và người thuê | Chẩn đoán lỗi trong giai đoạn thử nghiệm | Tối đa 5.000 dòng mới nhất mỗi thiết bị |
| Báo cáo lỗi khi app hoặc agent bị tắt đột ngột: phiên bản, vị trí lỗi trong chương trình, với app có thêm các dòng log cuối. App người thuê **chỉ gửi khi bạn bấm Gửi báo cáo**; agent trên PC của chủ máy tự gửi | Người thuê và chủ máy | Sửa lỗi | **90 ngày** |
| Phiên thuê: PC, thời điểm, phút, tiền, lý do dừng, mã lần kết nối | Người thuê và chủ máy | Tính tiền, đối soát, khiếu nại | Vĩnh viễn (sổ cái) |
| Giao dịch ngân hàng nhận được: số tiền, giờ, mã tham chiếu, nội dung chuyển khoản, tên người chuyển do ngân hàng gửi | Người thuê | Cộng ví, đối soát | Vĩnh viễn (sổ cái) |
| Địa chỉ trong mạng Tailscale, khóa thiết bị | Cả hai bên | Nối stream khi không đi thẳng được | Đến khi gỡ thiết bị |

Những điều chúng tôi **không** làm:
- Không nhìn, không ghi lại hình ảnh, âm thanh hay thao tác trong phiên: stream đi thẳng giữa app và PC, không qua máy chủ PC Cloud. Khi hai bên không nối thẳng được, gói tin đi qua máy relay của chúng tôi dưới dạng đã mã hóa bởi mạng riêng (WireGuard), chúng tôi không giải mã được.
- Không thu thập mật khẩu Windows, mật khẩu Sunshine (sinh và lưu mã hóa ngay trên PC), nội dung file trên PC.
- Không bán hay chia sẻ dữ liệu cho bên thứ ba. Dữ liệu đi qua: Discord (đăng nhập), nhà cung cấp dịch vụ nhận thông báo giao dịch ngân hàng (SePay), AWS (máy chủ đặt tại Singapore), nơi lưu bản sao lưu dự phòng (riêng tư, chỉ quản trị truy cập).
- Chủ máy không thấy danh tính người thuê; người thuê không thấy danh tính chủ máy. Quản trị thấy cả hai để xử lý khiếu nại.

Bạn có quyền xem, yêu cầu sửa hoặc xóa dữ liệu cá nhân bằng cách liên hệ quản trị PC Cloud. Dữ liệu sổ cái và giao dịch được giữ lại theo nghĩa vụ kế toán kể cả khi bạn xóa tài khoản.

## 7. Phần mềm

- App PC Cloud (client) được phát triển từ **Moonlight** (moonlight-qt, giấy phép GPL-3.0). Mã nguồn kèm các sửa đổi của chúng tôi có tại [github.com/Khanhphv/PC-cloud](https://github.com/Khanhphv/PC-cloud). Agent, tray và máy chủ là phần mềm của PC Cloud; Sunshine trên PC là bản có vá của PC Cloud.
- Agent trên PC cho thuê **tự cập nhật** bản đã ký số bởi PC Cloud; app PC Cloud tự kiểm tra và tải bản mới, cài khi bạn xác nhận. Bạn có thể gỡ bất cứ lúc nào; gỡ agent khi đang có phiên thuê bị xem như tắt máy giữa phiên (mục 4.2).
- Bạn không được sửa, dịch ngược phần máy chủ, giả mạo agent/app hay dùng API của Dịch vụ ngoài những gì app chính thức làm, trừ phần mã nguồn mở theo giấy phép của nó.

## 8. Giới hạn trách nhiệm

1. Dịch vụ đang ở giai đoạn **thử nghiệm**, cung cấp **"như hiện có"**. Chúng tôi không cam kết Dịch vụ không gián đoạn, không lỗi, độ trễ nhất định hay PC nào đó luôn sẵn sàng.
2. Chúng tôi không chịu trách nhiệm về: dữ liệu, tài khoản game, tiến trình chơi bị mất trên PC thuê; tài khoản game bị khóa do nhà phát hành không cho phép chơi qua stream hoặc do hành vi của bạn; thiệt hại cho PC của chủ máy do người thuê gây ra (chúng tôi hỗ trợ cung cấp thông tin phiên để chủ máy xử lý theo pháp luật); nội dung do người dùng đưa lên PC.
3. Trách nhiệm tối đa của PC Cloud với một người thuê giới hạn ở **số tiền đã trừ của phiên liên quan**, và với một chủ máy ở **doanh thu chưa trả của họ**.
4. Chủ máy và người thuê giao dịch với nhau qua nền tảng; PC Cloud là bên trung gian kết nối, thu hộ và chi hộ.

## 9. Khóa tài khoản, chấm dứt

- Chúng tôi có thể cảnh báo, tạm khóa hoặc thu hồi vai trò khi bạn vi phạm Điều khoản, gian lận thanh toán, hoặc khi có yêu cầu của cơ quan có thẩm quyền. Phiên đang chạy bị ngắt; xử lý tiền theo mục 5.
- Bạn có thể ngừng dùng bất cứ lúc nào: gỡ app/agent, yêu cầu đóng tài khoản và hoàn số dư theo mục 5.6.
- Chủ máy gỡ PC khỏi tài khoản khi không có phiên thuê; token của PC đó bị thu hồi ngay.

## 10. Thay đổi Điều khoản

Chúng tôi có thể sửa Điều khoản này. Bản mới hiện trên web và trong app kèm phiên bản, ngày áp dụng; thay đổi bất lợi đáng kể cho bạn (giá, phí, hoàn tiền, dữ liệu) được báo trước **ít nhất 7 ngày** qua web, app hoặc Discord. Tiếp tục dùng Dịch vụ sau ngày áp dụng là chấp nhận bản mới; không đồng ý thì ngừng dùng và yêu cầu hoàn số dư theo mục 5.6.

## 11. Luật áp dụng và giải quyết tranh chấp

Điều khoản này theo **pháp luật Việt Nam**. Có vướng mắc, liên hệ quản trị PC Cloud trước; chúng tôi trả lời trong 7 ngày làm việc. Không thỏa thuận được thì đưa ra tòa án có thẩm quyền tại Việt Nam.

---

## Lịch sử thay đổi

| Phiên bản | Ngày | Nội dung |
|---|---|---|
| 1.2 | 2027-01-03 | Mục 3.4, 4.1: PC tự dọn sau phiên, bật sẵn, chủ máy tắt được |
| 1.1 | 2026-12-31 | Mục 6: thêm báo cáo lỗi khi app hoặc agent bị tắt đột ngột |
| 1.0 | 2026-12-23 | Bản đầu cho giai đoạn pilot có thanh toán |
