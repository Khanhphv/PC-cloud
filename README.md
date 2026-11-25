# PC Cloud

| Project | Vai trò |
|---|---|
| `pc-server/` | Server điều phối, chạy bằng Docker trên máy của bạn |
| `pc-agent/` | Agent trên máy host Windows: thu thập số liệu, tự cài/cấu hình Sunshine |
| `pc-simulator/` | Giả lập nhiều máy để test (không bắt buộc) |

Thứ tự chạy: `pc-server` (xem README trong đó) → tự port-forward/cấu hình truy cập từ xa cho cổng server → cài `pc-agent` lên PC Windows với `ws://<dia-chi-server>/ws`.
