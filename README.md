# PC Cloud

| Project | Vai trò |
|---|---|
| `pc-server/` | Server điều phối, chạy bằng Docker + ngrok trên máy của bạn |
| `pc-agent/` | Agent trên máy host Windows: thu thập số liệu, tự cài/cấu hình Sunshine |
| `pc-simulator/` | Giả lập nhiều máy để test (không bắt buộc) |

Thứ tự chạy: `pc-server` (xem README trong đó) → lấy URL ngrok → cài `pc-agent` lên PC Windows với `wss://<url-ngrok>/ws`.
