# Vận hành thanh toán

> Dành cho người vận hành: bật thanh toán, việc hằng ngày, backup và xử lý sự cố. Thiết kế và lý do: [`payments-plan.md`](payments-plan.md). Mọi lệnh chạy trên EC2 nếu không ghi khác.

## Trước khi bật trên production

Bật khi đủ cả 4 điều. **Thực tế: đã bật 2026-12-22 khi chưa có điều nào** (người dùng quyết, xem `memory-bank/decisions-log.md`), nên 4 điều này là việc còn nợ, làm theo thứ tự ở `memory-bank/activeContext.md` § Tiếp theo:

- [ ] Một phiên thuê thật chạy trọn trên Windows: vào chơi, thoát, kết thúc sớm và hết giờ.
- [ ] Tín hiệu `enc_sessions` đã xác nhận trên host thật ([`unverified-on-windows.md`](unverified-on-windows.md)).
- [ ] Đã đổi mật khẩu `admin` của web.
- [ ] Đã hỏi luật sư hoặc kế toán về ví trả trước (Nghị định 52/2024) và thuế khi trả tiền cho chủ máy.

## Bật

1. **SePay** (<https://my.sepay.vn>): nối tài khoản ngân hàng nhận tiền, rồi tạo:
   - Mã thanh toán: tiền tố `PCC`, theo sau 8 ký tự chữ và số.
   - Webhook: địa chỉ `https://server.pc-gaming.cloud/api/v1/payments/sepay`, kiểu `application/json`, xác thực HMAC-SHA256, khóa ngẫu nhiên từ 16 ký tự.
   - API token có quyền đọc giao dịch.
2. **Điền `~/pc-cloud-deploy/current/.env`.** Trước khi sửa, cập nhật bộ script deploy trên EC2 nếu ở đó chưa có `apply-env.sh` ([cách chép](../pc-server-nest/deploy/ec2/README.md)): làm sau khi đã sửa thì script không còn bản `.env` tốt để tự quay lại. Tự điền trên máy chủ, không gửi khóa qua chat và không commit.

   | Biến | Ý nghĩa |
   |---|---|
   | `PC_CLOUD_PAYMENTS=1` | Bật. Thiếu biến nào dưới đây (trừ phí) thì server không khởi động và báo tên biến thiếu |
   | `PC_CLOUD_PLATFORM_FEE_PERCENT` | Phí nền tảng, **bỏ trống = `1`** (1%). **Chỉ được chép vào bảng `fee_rates` khi bật mà bảng còn trống**; đã có dòng (kể cả do quản trị đặt trên web trước khi bật) thì biến này bị bỏ qua. Đổi phí ở web (mục Việc thường làm) |
   | `PC_CLOUD_BANK`, `PC_CLOUD_BANK_ACCOUNT`, `PC_CLOUD_BANK_ACCOUNT_NAME` | Tài khoản nhận tiền, hiện cho khách chuyển khoản |
   | `SEPAY_WEBHOOK_SECRET`, `SEPAY_API_TOKEN` | Khóa tạo ở bước 1 |
   | `SEPAY_POLL_SECONDS` | Chu kỳ đối soát, mặc định `600`. SePay không gọi được webhook thì đặt `30` |

   Giá trị có ký tự `$`, `#` hoặc dấu cách phải đặt trong **nháy đơn**, ví dụ `SEPAY_WEBHOOK_SECRET='aB$9...'`. Không có nháy thì khóa bị cắt mất một đoạn.

3. **Kiểm tra `.env` trước.** `.env` sai thì cả bản đang chạy lẫn bản cũ đều không khởi động được, và `deploy.sh` không tự cứu được. Lệnh này không đụng tới server đang chạy:

   ```bash
   ~/pc-cloud-deploy/current/apply-env.sh check
   ```

   Phải thấy "Cấu hình hợp lệ" và đúng số tài khoản. Phần trăm phí in ra chỉ là giá trị chép vào bảng lần đầu bật. Báo `Cannot find module` nghĩa là bản đang chạy cũ hơn phần thanh toán: chờ tự deploy bản mới xong đã.

4. **Chạy lại container để nhận `.env` mới.** Lệnh này kiểm tra lại, sao lưu DB, rồi chạy lại đúng bản đang chạy:

   ```bash
   ~/pc-cloud-deploy/current/apply-env.sh
   ```

   Hỏng sau khi chạy lại (kể cả web qua HTTPS không vào được) thì script tự dùng lại `.env` của lần chạy tốt gần nhất. Bản bạn vừa sửa nằm ở `.env.failed` cạnh đó. Nếu log ghi "Lỗi không do .env" thì bản vừa sửa được trả lại chỗ cũ: sửa lỗi kia (thường là Caddy) rồi chạy lại lệnh trên.

5. **Thử bằng tiền thật, số nhỏ:** nạp 10.000 đ từ web `/app/me`. Tiền phải vào ví trong khoảng 1 phút. Vào chậm hơn, đúng lúc đối soát, nghĩa là webhook không tới: xem mục Sự cố.

**Quay về bản trước khi có bảng `fee_rates`** (`deploy.sh` rollback): bản cũ lấy phí từ `PC_CLOUD_PLATFORM_FEE_PERCENT`, không đọc bảng. Trước khi quay lại, đặt biến này bằng tỷ lệ đang áp dụng trên web; phiên giữ máy trong lúc chạy bản cũ sẽ có `fee_id` trống.

**Tắt:** đặt `PC_CLOUD_PAYMENTS=0` rồi chạy lại bước 3 và 4. Số dư và sổ tiền giữ nguyên, bật lại là dùng tiếp. Nên tắt khi không còn phiên trả tiền nào đang chạy.

## Việc thường làm

Tất cả ở web `/app/admin/finance`. Hoàn tiền còn làm được ở khung chi tiết phiên.

| Việc | Khi nào |
|---|---|
| Gán giao dịch chưa khớp | Khách ghi sai hoặc thiếu mã nạp. Đối chiếu số tiền và giờ chuyển với ảnh khách gửi rồi gán đúng Discord ID |
| Xử lý giao dịch cần xem lại | Thiếu mã tham chiếu, trùng mã mà khác số tiền, có thể là một giao dịch báo hai lần, hoặc nội dung có mã của nhiều người. Kiểm tra trong app ngân hàng trước khi gán |
| Xem phiên bị đánh dấu | Có khoảng trên 10 phút không nhận được tín hiệu nào (PC hoặc server mất mạng), hoặc PC chưa xác nhận hạn phiên. Số phút tính cho khách có thể thấp hơn thực tế |
| Hoàn tiền phiên | PC lỗi giữa chừng. Phần của chủ máy tự trừ theo đúng tỷ lệ |
| Trả chủ máy | Chuyển khoản tay **trước**, rồi ghi nhận đúng số đã chuyển. Hệ thống không tự chuyển tiền |
| Đổi phí nền tảng | Mục **Phí nền tảng** của trang Tài chính: nhập % mới và lý do (chỉ quản trị đọc). Chỉ áp dụng cho phiên giữ máy từ lúc đổi; phiên đang chạy và đã chốt giữ tỷ lệ đã chụp của chúng, kể cả khi hoàn tiền. Lịch sử đổi không xóa được; chủ máy chỉ thấy tỷ lệ hiện tại |

Sổ tiền chỉ ghi thêm, không sửa hay xóa được. Ghi nhầm thì ghi thêm một dòng điều chỉnh ngược lại, kèm lý do.

## Backup

> **Không dùng (người dùng quyết 2026-12-23).** Backup ngoài EC2 đã bỏ hẳn: timer không bật, không có `backup.env`, không `rclone config`. DB chỉ có trên ổ EC2 cùng các bản `before-deploy-*.db` mà `deploy.sh` tạo trước mỗi lần deploy (cùng ổ). Phần dưới giữ để tham khảo nếu sau này muốn bật lại.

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

**Kiểm tra mỗi tuần:** chạy `backup.sh verify`. Lệnh báo lỗi nếu bản mới nhất ở ngoài hỏng hoặc đã quá 36 giờ. Chưa có cảnh báo tự động khi backup lỗi; log ở `journalctl -u pc-server-backup -n 50`. Script không xóa bản cũ ở nơi chứa ngoài; muốn tự xóa thì đặt lifecycle rule ở nơi đó.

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

3. Bản backup nằm trong `~/pc-cloud-deploy/backups`. Máy mới hoặc hỏng ổ thì tải từ nơi chứa ngoài về trước (thay `NƠI-CHỨA` bằng giá trị `PC_BACKUP_REMOTE`; xem tên file bằng `rclone lsf NƠI-CHỨA`):

   ```bash
   rclone copyto NƠI-CHỨA/daily-TÊN.db.gz ~/pc-cloud-deploy/backups/daily-TÊN.db.gz
   ```

   Giải nén và kiểm tra (thay tên file):

   ```bash
   gunzip -c ~/pc-cloud-deploy/backups/daily-TÊN.db.gz > ~/khoi-phuc.db && python3 ~/pc-cloud-deploy/current/backup.py check ~/khoi-phuc.db
   ```

4. Thay DB rồi bật lại server. Chạy được cả khi DB cũ hỏng hoặc chưa có:

   ```bash
   sudo python3 ~/pc-cloud-deploy/current/backup.py restore ~/khoi-phuc.db ~/PC-cloud/pc-server/data/pcdata.db && docker start pc-server-nest
   ```

5. **Bù phần tiền bị mất:** tiền khách nạp trong 3 ngày gần nhất tự cộng lại khi server khởi động, nhờ đối soát SePay. Riêng khách lấy mã nạp lần đầu sau thời điểm backup thì mã đó không còn: tiền nằm ở mục giao dịch chưa khớp, phải gán tay. Bản backup cũ hơn 3 ngày thì phần trước đó phải cộng tay theo sao kê. Lần trả chủ máy sau thời điểm backup phải ghi lại tay, nếu không sẽ trả hai lần.
6. Bật lại tự deploy: `sudo systemctl start pc-server-autodeploy.timer`. Xong thì xóa `~/khoi-phuc.db`.

**Dựng máy mới:** cài bộ script với `.env` đã có ([`pc-server-nest/deploy/ec2/README.md`](../pc-server-nest/deploy/ec2/README.md) § Cài), làm bước 3, tạo thư mục dữ liệu như dưới đây, rồi bước 4 nhưng bỏ `&& docker start pc-server-nest` vì chưa có container. Máy mới chưa có thư mục `~/PC-cloud/pc-server/data` thì tạo trước bước 4 và giao cho đúng người dùng của container:

```bash
mkdir -p ~/PC-cloud/pc-server/data && sudo chown 10001:10001 ~/PC-cloud/pc-server/data
```

Khôi phục DB xong thì tạo container lần đầu. Các lần sau `deploy.sh` tự lo:

```bash
docker pull ghcr.io/khanhphv/pc-server-nest:main && PC_SERVER_IMAGE=ghcr.io/khanhphv/pc-server-nest:main docker compose -f ~/pc-cloud-deploy/current/compose.yaml up -d
```

## Sự cố

| Hiện tượng | Kiểm tra |
|---|---|
| Khách chuyển rồi mà ví chưa có tiền | Xem mục giao dịch chưa khớp ở web. Không có ở đó thì chờ hết một chu kỳ đối soát. Vẫn không có thì xem log server, tìm "SePay" |
| Tiền luôn vào chậm đúng chu kỳ đối soát | Webhook không tới. Xem lịch sử webhook trên SePay: lỗi kết nối nghĩa là SePay không tới được server, đặt `SEPAY_POLL_SECONDS=30`; lỗi 401 là khóa ký hai bên khác nhau |
| Server không khởi động sau khi bật | `docker logs pc-server-nest`, dòng cuối ghi biến còn thiếu hoặc sai |
| Server tắt quá 3 ngày | Đối soát không quét tới phần cũ hơn, cộng tay theo sao kê ngân hàng |
| PC đang bật mà app không cho thuê trả tiền | PC phải có GPU NVIDIA, đã đặt giá, và đồng hồ Windows đúng (lệch quá 1 phút là bị loại: bật đồng bộ giờ tự động). Vừa xong phiên trước thì chờ khoảng 30 giây |
| Khách nói bị trừ quá số phút đã chơi | Mở khung chi tiết phiên, xem các mốc giờ rồi hoàn phần chênh |
| Log có `BACKUP LỖI: ổ đĩa còn...` | Ổ EC2 sắp đầy. Xử lý ngay: đầy hẳn thì server không ghi được cả tiền nạp |
