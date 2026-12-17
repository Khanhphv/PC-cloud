# PC Cloud

Nền tảng cho thuê máy tính chơi game từ xa. Chủ máy cài **PC Cloud Agent** lên PC Windows có GPU NVIDIA; người thuê dùng app **PC Cloud** để stream máy đó về.

| Project | Vai trò |
|---|---|
| `pc-server-nest/` | Server chính (NestJS): WebSocket agent, API client/admin, web `/app/`, pilot |
| `pc-server/` | Server Go cũ (đã thay bằng `pc-server-nest`), chứa cấu hình `headscale/` |
| `pc-agent/` | Agent trên máy host Windows: thu thập số liệu, tự cài/cấu hình Sunshine, tray cho chủ máy |
| `pc-client/` | App PC Cloud cho người thuê (Qt/C++, fork moonlight-qt) |
| `pc-simulator/` | Giả lập nhiều máy để test (không bắt buộc) |
| `terraform/` | Hạ tầng AWS Singapore (EC2) |

## Tải và cài đặt

Mọi bản phát hành nằm ở [GitHub Releases](https://github.com/Khanhphv/PC-cloud/releases). Bản chính thức có tag `pc-agent-vX.Y.Z` và `pc-client-vX.Y.Z`. Các bản `main-build-*` chỉ để thử nghiệm.

| Thành phần | Bản mới nhất | Dành cho |
|---|---|---|
| PC Cloud (app người thuê) | [`pc-client-v0.2.0`](https://github.com/Khanhphv/PC-cloud/releases/tag/pc-client-v0.2.0) | Máy của người thuê, Windows 10/11 x64 |
| PC Cloud Agent | [`pc-agent-v0.4.0`](https://github.com/Khanhphv/PC-cloud/releases/tag/pc-agent-v0.4.0) | PC Windows 10/11 x64 có GPU NVIDIA cho thuê |

Các file chưa ký Authenticode. Windows SmartScreen có thể cảnh báo khi chạy: chọn **More info → Run anyway**.

### App PC Cloud (người thuê)

1. Tải `pc-client-windows-x64.msi` từ release `pc-client-v…`.
2. Chạy file `.msi` và làm theo trình cài đặt. Bản mới cài đè lên bản cũ, không cần gỡ trước.
3. Mở **PC Cloud** từ Start Menu, đăng nhập Discord rồi chọn máy để thuê.

Log khi cần gửi cho quản trị: `%TEMP%\PCCloud-*.log`.

### PC Cloud Agent (chủ máy)

Cần quyền Administrator. Bạn cần nhận `AGENT_TOKEN` từ quản trị viên.

1. Tải 3 file từ release `pc-agent-v…` vào cùng một thư mục, ví dụ `C:\Users\<bạn>\Downloads\pc-agent`:
   `pc-agent-windows-x64.exe`, `pc-cloud-tray.exe`, `install-release.ps1`.
2. Mở **PowerShell bằng quyền Administrator** (chuột phải Start → Terminal (Admin)), chuyển vào thư mục đó rồi chạy:

   ```powershell
   cd "$env:USERPROFILE\Downloads\pc-agent"
   Unblock-File .\*
   powershell -ExecutionPolicy Bypass -File .\install-release.ps1 -Server wss://server.pc-cloud.vsharp.net:8443/ws
   ```

3. Nhập `AGENT_TOKEN` khi được hỏi (ký tự không hiện ra khi gõ).

Script làm các việc sau:
- Cài agent vào `C:\Program Files\PC Cloud Agent\`.
- Tạo scheduled task `pc-agent` (quyền cao nhất) và `pc-cloud-tray` (quyền user), chạy khi đăng nhập Windows.
- Khởi động ngay cả hai.

Sau đó agent tự cài Sunshine bản vá pilot. Icon PC Cloud sẽ hiện ở khay hệ thống.

- **Nâng cấp hoặc cài lại:** tải bản mới rồi chạy lại script. Có thể bỏ `-Server` nếu muốn giữ cấu hình server và token cũ. Agent cũng tự cập nhật khi server phát bản mới, nhưng chỉ thay `pc-agent.exe`. Vì vậy muốn cập nhật tray thì phải chạy lại script.
- **Log:** `C:\Program Files\PC Cloud Agent\agent.log`.
- **Gỡ cài đặt** (PowerShell Admin):

  ```powershell
  Unregister-ScheduledTask pc-agent, pc-cloud-tray -Confirm:$false; Remove-Item "$env:ProgramFiles\PC Cloud Agent" -Recurse -Force
  ```

  Sunshine được cài riêng; gỡ trong Settings → Apps nếu không dùng nữa.

## Dành cho người phát triển

- Phát hành bản mới: đẩy tag `pc-agent-vX.Y.Z` hoặc `pc-client-vX.Y.Z` lên `main`. Workflow [`pc-cloud-release.yml`](.github/workflows/pc-cloud-release.yml) sẽ build, ký descriptor Ed25519 rồi tạo GitHub Release. Workflow cần biến repo `PC_CLOUD_UPDATE_KEY`, `PC_CLOUD_SERVER_URL` và secret `PC_CLOUD_SIGNING_KEY` (environment `pc-cloud-release`). Số phiên bản phải tăng so với bản đang chạy thì cập nhật tự động mới nhận.
- Chạy server: xem [`pc-server-nest/README.md`](pc-server-nest/README.md). Cách phân phối cập nhật qua server: xem [`pc-server/README.md`](pc-server/README.md#phát-hành-và-cập-nhật-pc-cloud-windows-x64).
- Khi sửa code, làm theo [quy trình unit test](AGENTS.md) trước khi đánh dấu hoàn tất.
