# Báo cáo crash và cảnh báo sập

Xem ở `/app/admin/crashes`. Các lần crash cùng một chỗ gom thành một dòng; mỗi báo cáo có phiên bản, giờ, máy và link sang log thiết bị.

| | App người thuê (`pc-client`) | Agent (`pc-agent`) |
|---|---|---|
| Lúc crash | Ghi `%TEMP%\PCCloud-<giờ>.crash` (phiên bản, mã lỗi, stack dạng `module+0x…`) và `.dmp` | Runtime Go ghi stack trace vào `agent-crash.txt` trong thư mục cài |
| Lần chạy sau | Hỏi **Gửi báo cáo / Không gửi**; gửi kèm khoảng 8.000 ký tự cuối file log, đã bỏ tên người dùng Windows | Chép vào `agent.log` rồi tự gửi, không hỏi |
| Chưa gửi được | Giữ file `.crash-send`, 10 giây thử lại một lần, kể cả lần mở app sau | Giữ `agent-crash-pending.txt`, thử 5 lần, rồi thử tiếp ở lần khởi động sau |
| Code | `backend/crashwriter.cpp`, `backend/pccloudcrash.cpp`, `gui/CrashDialog.qml` | `crashreport.go` |
| API | `POST /api/v1/clients/crashes` | `POST /api/v1/agents/crashes` |

File `.dmp` có nội dung bộ nhớ (có thể chứa token đăng nhập) nên **không bao giờ tự gửi**; cần thì xin khách gửi riêng. Máy khách chỉ giữ 5 file mới nhất.

Server (`pc-server-nest/src/operations/crash-reports.ts`) giữ 90 ngày, tối đa 50 báo cáo mỗi máy, 2.500 báo cáo của app và 2.500 của agent.

## Đổi `PCCloud.exe+0x1234` ra tên hàm

1. Tải `pc-client-windows-x64.msi` và `pc-client-symbols-x64.zip` của **đúng phiên bản** trong báo cáo từ GitHub Release. Bản build thử không phát hành: PDB nằm ở artifact `pc-client-symbols-x64` của lần chạy workflow, giữ 90 ngày. Bản `v0.4.0` trở về trước không có PDB.
2. Giải nén PDB vào một thư mục, lấy `PCCloud.exe` của bản đó.
3. Mở WinDbg: `windbg -y <thư mục PDB> -z PCCloud.exe`, rồi gõ `ln PCCloud+0x1234`.

Dòng có dạng `0xE06D7363 KERNELBASE.dll · PCCloud.exe+0x1234` nghĩa là lỗi nổ ra trong DLL hệ thống (`0xE06D7363` là C++ exception không ai bắt); `PCCloud.exe+0x1234` là chỗ gần nhất trong app.

Mở file `.dmp` của khách thì cũng cần đúng PDB: `windbg -y <thư mục PDB> -z file.dmp`, gõ `!analyze -v`.

## Không bắt được

- App: `abort()`/`qFatal` và lỗi hỏng heap mà Windows tự kết thúc ngay, app bị tắt bằng Task Manager, mất điện.
- Agent: `log.Fatal` (không phải crash, xem `agent.log`), tiến trình bị kill, crash khi PC chưa kích hoạt (gửi sau khi kích hoạt).

## Cảnh báo production sập

`.github/workflows/uptime.yml` chạy trên GitHub khoảng 10 phút một lần (GitHub có thể trễ hoặc bỏ lượt lúc cao điểm), kiểm `https://server.pc-gaming.cloud/healthz`, API web, trang giới thiệu, Headscale và DERP. `/healthz` trả 503 kèm lý do khi DB không ghi được hoặc ổ còn dưới 500 MB. Không kiểm STUN (UDP 3478) và cổng 8443 cũ.

- Hỏng liên tục khoảng 1,5 phút: mở một issue nhãn `uptime` và giao cho chủ repo, để GitHub gửi thông báo. Hỏng thêm chỗ khác thì đổi tiêu đề và ghi thêm bình luận. Chạy lại: tự đóng issue.
- Nhận qua Discord: trong kênh Discord chọn Edit Channel → Integrations → Webhooks → New Webhook, rồi lưu URL vào repo ở Settings → Secrets and variables → Actions với tên `UPTIME_DISCORD_WEBHOOK`. Không có secret này thì chỉ có issue và thông báo của GitHub.
- Repo không có commit nào trong 60 ngày thì GitHub tự tắt lịch chạy: vào tab Actions → Uptime bật lại.
- Thử: tab Actions → Uptime → Run workflow.
