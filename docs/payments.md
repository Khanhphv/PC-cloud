# Vận hành thanh toán

> Dành cho người vận hành: bật thanh toán, việc hằng ngày, backup và xử lý sự cố. Thiết kế và lý do: [`payments-plan.md`](payments-plan.md). Mọi lệnh chạy trên EC2 nếu không ghi khác.

## Trước khi bật trên production

Bật khi đủ cả 5 điều:

- [ ] Một phiên thuê thật chạy trọn trên Windows: vào chơi, thoát, kết thúc sớm và hết giờ.
- [ ] Tín hiệu `enc_sessions` đã xác nhận trên host thật ([`unverified-on-windows.md`](unverified-on-windows.md)).
- [ ] Backup đã chép ra ngoài EC2 và `backup.sh verify` báo đọc được (mục Backup).
- [ ] Đã đổi mật khẩu `admin` của web.
- [ ] Đã hỏi luật sư hoặc kế toán về ví trả trước (Nghị định 52/2024) và thuế khi trả tiền cho chủ máy.

## Bật

1. **SePay** (<https://my.sepay.vn>): nối tài khoản ngân hàng nhận tiền, rồi tạo:
   - Mã thanh toán: tiền tố `PCC`, theo sau 8 ký tự chữ và số.
   - Webhook: địa chỉ `https://server.pc-cloud.vsharp.net:8443/api/v1/payments/sepay`, kiểu `application/json`, xác thực HMAC-SHA256, khóa ngẫu nhiên từ 16 ký tự.
   - API token có quyền đọc giao dịch.
2. **Điền `~/pc-cloud-deploy/current/.env`.** Tự điền trên máy chủ, không gửi khóa qua chat và không commit.

   | Biến | Ý nghĩa |
   |---|---|
   | `PC_CLOUD_PAYMENTS=1` | Bật. Thiếu biến nào dưới đây thì server không khởi động và báo tên biến thiếu |
   | `PC_CLOUD_PLATFORM_FEE_PERCENT` | Phí nền tảng, ví dụ `20`. Chụp lại lúc khách thuê, đổi sau không ảnh hưởng phiên cũ |
   | `PC_CLOUD_BANK`, `PC_CLOUD_BANK_ACCOUNT`, `PC_CLOUD_BANK_ACCOUNT_NAME` | Tài khoản nhận tiền, hiện cho khách chuyển khoản |
   | `SEPAY_WEBHOOK_SECRET`, `SEPAY_API_TOKEN` | Khóa tạo ở bước 1 |
   | `SEPAY_POLL_SECONDS` | Chu kỳ đối soát, mặc định `600`. SePay không gọi được cổng 8443 thì đặt `30` |

3. **Kiểm tra `.env` trước.** `.env` sai thì cả bản đang chạy lẫn bản cũ đều không khởi động được, và `deploy.sh` không tự cứu được:

   ```bash
   docker run --rm --env-file ~/pc-cloud-deploy/current/.env "$(cat ~/pc-cloud-deploy/current/state/current-image)" node dist/src/check-config.js
   ```

   Phải thấy "Cấu hình hợp lệ", đúng số tài khoản và đúng phần trăm phí.

4. **Chạy lại container để nhận `.env` mới.** Lệnh này dùng lại đúng bản đang chạy và sao lưu DB trước:

   ```bash
   ~/pc-cloud-deploy/current/deploy.sh "$(cat ~/pc-cloud-deploy/current/state/current-image)"
   ```

5. **Thử bằng tiền thật, số nhỏ:** nạp 10.000 đ từ web `/app/me`. Tiền phải vào ví trong khoảng 1 phút. Vào chậm hơn, đúng lúc đối soát, nghĩa là webhook không tới: xem mục Sự cố.

**Tắt:** đặt `PC_CLOUD_PAYMENTS=0` rồi chạy lại bước 3 và 4. Số dư và sổ tiền giữ nguyên, bật lại là dùng tiếp. Nên tắt khi không còn phiên trả tiền nào đang chạy.

## Việc thường làm

Tất cả ở web `/app/admin/finance`, trừ hoàn tiền ở khung chi tiết phiên.

| Việc | Khi nào |
|---|---|
| Gán giao dịch chưa khớp | Khách ghi sai hoặc thiếu mã nạp. Đối chiếu số tiền và giờ chuyển với ảnh khách gửi rồi gán đúng Discord ID |
| Xử lý giao dịch cần xem lại | Trùng mã tham chiếu nhưng khác số tiền. Kiểm tra trong app ngân hàng trước khi gán |
| Xem phiên bị đánh dấu | Hai tín hiệu mâu thuẫn, ví dụ PC vẫn phát hình mà app của khách không báo gì |
| Hoàn tiền phiên | PC lỗi giữa chừng. Phần của chủ máy tự trừ theo đúng tỷ lệ |
| Trả chủ máy | Chuyển khoản tay **trước**, rồi ghi nhận đúng số đã chuyển. Hệ thống không tự chuyển tiền |

Sổ tiền chỉ ghi thêm, không sửa hay xóa được. Ghi nhầm thì ghi thêm một dòng điều chỉnh ngược lại, kèm lý do.

## Backup

Timer `pc-server-backup.timer` chạy lúc 2:30 sáng giờ Việt Nam: sao lưu DB trong khi server vẫn chạy, giữ 7 bản trên EC2, rồi chép ra ngoài bằng `rclone`. Không chép ra ngoài thì hỏng ổ đĩa EC2 là mất toàn bộ số dư của khách.

**Cài lần đầu** (sau khi chép `deploy/ec2` lên EC2 và chạy `install.sh`, xem [`pc-server-nest/deploy/ec2/README.md`](../pc-server-nest/deploy/ec2/README.md)):

1. Cài rclone: `sudo apt-get install -y rclone`.
2. Chạy `rclone config` để tạo nơi chứa: S3, Backblaze B2, Google Drive... Bản backup có Discord ID và toàn bộ lịch sử tiền, nên nơi chứa phải để riêng tư. Nên bọc thêm một remote kiểu `crypt` để file được mã hóa, và **giữ mật khẩu `crypt` ở chỗ khác EC2**: mất mật khẩu là backup vô dụng.
3. Điền nơi chứa:

   ```bash
   cp ~/pc-cloud-deploy/current/backup.env.example ~/pc-cloud-deploy/current/backup.env && nano ~/pc-cloud-deploy/current/backup.env
   ```

4. Chạy thử:

   ```bash
   ~/pc-cloud-deploy/current/backup.sh
   ```

5. Kiểm tra bản ở ngoài đọc được:

   ```bash
   ~/pc-cloud-deploy/current/backup.sh verify
   ```

6. Bật chạy hằng ngày:

   ```bash
   ~/pc-cloud-deploy/current/install.sh --enable-backup
   ```

**Kiểm tra mỗi tuần:** chạy `backup.sh verify` và xem tên file có ngày hôm nay. Chưa có cảnh báo tự động khi backup lỗi; log ở `journalctl -u pc-server-backup -n 50`. Script không xóa bản cũ ở nơi chứa ngoài; muốn tự xóa thì đặt lifecycle rule ở nơi đó.

### Khôi phục

Làm khi DB hỏng hoặc phải dựng máy mới. Mọi thứ ghi sau thời điểm backup sẽ mất: phiên thuê, lần hoàn tiền, lần ghi nhận đã trả chủ máy.

1. Dừng tự deploy và server:

   ```bash
   sudo systemctl stop pc-server-autodeploy.timer && docker stop pc-server-nest
   ```

2. Giữ lại DB hiện tại, kể cả khi hỏng:

   ```bash
   sudo cp -a ~/PC-cloud/pc-server/data ~/pc-cloud-deploy/data-truoc-khoi-phuc
   ```

3. Lấy bản backup về (thay tên file), giải nén và kiểm tra:

   ```bash
   gunzip -c ~/pc-cloud-deploy/backups/daily-TÊN.db.gz > ~/khoi-phuc.db && python3 ~/pc-cloud-deploy/current/backup.py check ~/khoi-phuc.db
   ```

4. Ghi đè DB rồi bật lại server:

   ```bash
   sudo python3 ~/pc-cloud-deploy/current/backup.py restore ~/khoi-phuc.db ~/PC-cloud/pc-server/data/pcdata.db && docker start pc-server-nest
   ```

5. **Bù phần tiền bị mất:** tiền khách nạp trong 3 ngày gần nhất tự cộng lại khi server khởi động, nhờ đối soát SePay. Bản backup cũ hơn 3 ngày thì phần trước đó phải cộng tay theo sao kê. Lần trả chủ máy sau thời điểm backup phải ghi lại tay, nếu không sẽ trả hai lần.
6. Bật lại tự deploy: `sudo systemctl start pc-server-autodeploy.timer`. Xong thì xóa `~/khoi-phuc.db`.

Trên máy mới chưa có file DB thì bước 4 báo thiếu DB đích: chạy server một lần cho nó tạo DB, dừng lại rồi làm bước 4.

## Sự cố

| Hiện tượng | Kiểm tra |
|---|---|
| Khách chuyển rồi mà ví chưa có tiền | Xem mục giao dịch chưa khớp ở web. Không có ở đó thì chờ hết một chu kỳ đối soát. Vẫn không có thì xem log server, tìm "SePay" |
| Tiền luôn vào chậm đúng chu kỳ đối soát | Webhook không tới. Xem lịch sử webhook trên SePay: lỗi kết nối nghĩa là không gọi được cổng 8443, đặt `SEPAY_POLL_SECONDS=30`; lỗi 401 là khóa ký hai bên khác nhau |
| Server không khởi động sau khi bật | `docker logs pc-server-nest`, dòng cuối ghi biến còn thiếu hoặc sai |
| Server tắt quá 3 ngày | Đối soát không quét tới phần cũ hơn, cộng tay theo sao kê ngân hàng |
| Khách nói bị trừ quá số phút đã chơi | Mở khung chi tiết phiên, xem các mốc giờ rồi hoàn phần chênh |
| Log có `BACKUP LỖI: ổ đĩa còn...` | Ổ EC2 sắp đầy. Xử lý ngay: đầy hẳn thì server không ghi được cả tiền nạp |
