# Báo cáo lỗi, đợt 2026-12-24

Phạm vi: giới hạn một thiết bị mỗi phiên, ẩn PC khi có người ngồi tại máy, và soát lỗi phiên thuê cùng thanh toán. Nhánh `feat/one-device-session`, **chưa push, chưa merge, chưa phát hành**.

**Kết luận về thanh toán:** không có lỗi nào từng làm mất tiền hoặc trừ sai trên bản đang chạy. Có một lỗi tiền (mục 9) do chính nhánh này tạo ra, đã sửa trước khi merge.

## Lỗi có sẵn từ trước

| # | Mức | Triệu chứng | Nguyên nhân | Cách sửa | Test |
|---|---|---|---|---|---|
| 1 | Cao | Một tài khoản đăng nhập hai máy thì cả hai cùng vào một PC, chỉ trả tiền một phiên | Server nhận diện theo tài khoản, Sunshine không giới hạn số người xem | Phiên gắn với một lần đăng nhập; muốn đổi máy phải bấm **Chuyển sang thiết bị này**. Agent ngắt và xóa thiết bị cũ khi máy mới ghép nối | `devices.test.ts`, `hostsetup/pilot_test.go`, `tst_pilot_stream.qml` |
| 2 | Cao | Ghép nối xong app báo "Không mở được màn hình"; phiên chưa lên hình bị hủy luôn | App mở desktop ngay, trong khi trạng thái ghép nối chỉ cập nhật ở lần hỏi PC kế tiếp, khoảng 3 giây sau | Chờ tối đa 15 giây cho tới khi PC báo đã ghép nối | `test_desktopOpensOnceTheHostListsIt` |
| 3 | Vừa | Khách vào chung desktop với chủ máy đang dùng PC | Server có số đo chuột, bàn phím nhưng không dùng | Có thao tác trong 5 phút gần nhất thì PC tạm ẩn và không giữ máy mới được | `in-use.test.ts` |
| 4 | Vừa | PC hỏng giữa chừng thì kẹt mãi, không ai gỡ được; khách gặp hai PC như vậy không thuê được máy nào khác | Chỉ PC đó mới xác nhận được việc dọn | Quá hạn phiên, hoặc đang chờ chủ máy dọn, thì quản trị gỡ được | `stuck-lease.test.ts` |
| 5 | Thấp | Sunshine hỏng lúc còn phiên chưa dọn thì agent không khởi động được, nên không tự sửa được Sunshine | Dọn phiên cũ lỗi là agent thoát | Agent chạy tiếp, sửa Sunshine rồi dọn lại | `pilot_recovery_test.go` |
| 6 | Thấp | Hình đầu tới sát hạn chờ thì PC bận mà không ai chơi được | Lệnh cài hạn chơi tới PC sau hạn chờ nên bị bỏ qua | Từ chối hình đầu trong 5 giây cuối của hạn chờ | `stuck-lease.test.ts` |
| 7 | Thấp | Agent có thể tự cập nhật và khởi động lại khi khách vừa giữ máy | Chỉ hỏi Sunshine có rảnh không | Đang có phiên thuê thì chờ | `update_pilot_test.go` |
| 8 | Rất thấp | Người thuê bị thu hồi rồi mời lại thì yêu cầu Kết thúc cũ bị từ chối mãi | So theo mã nội bộ, mã này đổi khi mời lại | Phiên trả tiền so theo Discord ID | `stuck-lease.test.ts` |
| 16 | Cao | Phiên hết giờ lúc app đang kết nối, khách thuê máy khác ngay thì máy mới bị hủy | Việc dở của phiên cũ (Tailscale, tìm PC, ghép nối) vẫn chạy rồi báo lỗi nhầm cho phiên mới | Hết giờ thì bỏ hết việc kết nối đang dở | `test_lateWorkOfAnExpiredSession…`, `test_latePairingOfAnExpiredSession…` |
| 17 | Vừa | Hủy lúc app đang thiết lập Tailscale rồi thuê máy khác ngay thì máy mới bị hủy | App chỉ thiết lập được từng lượt; lượt cũ còn chạy thì lượt mới bị báo lỗi | Lượt mới đợi lượt cũ xong | `test_nextRentalWaitsForTheRunningNetworkSetup` |
| 18 | Thấp | Hộp hỏi cài Tailscale đang mở mà app tự kết nối tiếp, hoặc bỏ luôn lần kết nối đó | Kết quả của lượt cài đã hủy bị nhận nhầm là của lượt mới | Hộp còn mở thì bỏ qua kết quả của lượt cũ | `test_oldNetworkSetupDoesNotAnswerTheInstallDialog` |

## Lỗi do code mới, review bắt được trước khi merge

| # | Mức | Lỗi | Cách sửa |
|---|---|---|---|
| 9 | Thấp, có ảnh hưởng tiền | Gỡ PC khi phiên trả tiền chưa chốt xong, rồi cho thuê lại ngay, thì khách chơi được một lượt miễn phí | Gỡ PC thì xóa luôn lượt tạm của phiên đó |
| 10 | Vừa | Bản sửa đầu của mục 4 bỏ sót PC mất hẳn giữa phiên | Quá hạn phiên thì ở trạng thái nào cũng gỡ được |
| 11 | Thấp | Mất mạng đúng lúc chuyển thiết bị: app quên ghép nối lại, hoặc quên yêu cầu kết thúc | App nhớ ý định tới khi biết chắc kết quả |
| 12 | Thấp | App báo "Đã hủy" hoặc báo sai về tiền khi phiên đang ở thiết bị khác | Bỏ câu báo cũ, thêm câu đúng cho ca này |
| 13 | Thấp | Thiết bị cũ được báo ghép nối thành công dù phiên vừa chuyển đi | Kiểm lại quyền sau khi PC trả lời |
| 14 | Thấp | Đồng hồ PC nhảy lùi hoặc thiếu số đo thì đoán sai có người dùng máy hay không | Lấy số đo nhận sau cùng; thiếu thì coi là không biết |
| 15 | Thấp | Hết giờ đúng lúc app chờ mở desktop: app không dừng chờ, có thể mở stream cho phiên đã hết hạn hoặc hủy luôn lần giữ máy kế tiếp | Hết giờ hoặc đã sang phiên khác thì dừng chờ |

Ngoài ra đã sửa một test server chập chờn có từ trước (khoảng 7% số lần chạy).

## Đã kiểm

- Server: 204 test pass. Thử ngẫu nhiên các thao tác thuê, chuyển máy, hủy, mất mạng, khởi động lại, nạp và hoàn tiền: khoảng 1.500 kịch bản. 160 kịch bản cuối (64.000 bước) chạy trên bản đã sửa hết, không lỗi. Thêm 4.606 request dữ liệu rác với bốn loại quyền: không có lỗi 500, không lọt quyền.
- Agent: toàn bộ test Go trên Linux, `go vet` cho Windows.
- App: Qt Test trên macOS với PC giả.

## Chưa kiểm được

- **Chưa chạy trên Windows với Sunshine và GPU thật**, và chưa có CI Windows vì nhánh chưa push. Ca cần đo: bước 6 và 7 trong [phiếu đo](pilot-windows-run.md).
- **Giới hạn đã biết của mục 1:** app bị sửa đổi có thể chen vào đúng vài giây trước lúc bị ngắt. Muốn chặn hẳn phải sửa thêm bản vá Sunshine. App chính thức không rơi vào ca này.
- Chủ máy chơi bằng tay cầm hoặc xem phim quá 5 phút có thể bị coi là không ngồi máy.

## Thứ tự phát hành

App cũ không có nút chuyển thiết bị, nên khách đăng nhập lại khi đang có phiên có thể bị khóa khỏi phiên đó. Nếu bấm **Kết thúc** ở thiết bị thứ hai bằng app cũ thì app báo đã kết thúc, trong khi **phiên vẫn chạy và vẫn tính tiền**. Agent cũ không ngắt thiết bị cũ. Vì vậy: **agent, rồi app, rồi mới để server mới chạy**. Phát hành chạy theo tag nên gắn tag được ngay trên nhánh này, xong mới merge; merge `main` là server tự lên production trong vài phút. Agent và app mới chạy được với server đang có (mới đọc code, chưa chạy thử).

Khi server mới lên, đặt bản app tối thiểu trong Công cụ server để nhắc khách nâng cấp. Ô "Cập nhật bắt buộc" vẫn đóng được nên app cũ không bị chặn hẳn.
