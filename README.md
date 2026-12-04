# PC Cloud

| Project | Vai trò |
|---|---|
| `terraform/` | Dựng hạ tầng VPS Singapore (AWS) chạy `pc-server` + `pc-server/headscale/` |
| `pc-server/` | Server điều phối, chạy bằng Docker trên VPS Singapore |
| `pc-agent/` | Agent trên máy host Windows: thu thập số liệu, tự cài/cấu hình Sunshine |
| `pc-simulator/` | Giả lập nhiều máy để test (không bắt buộc) |

Thứ tự chạy: `terraform` (dựng VPS, xem README trong đó) → `pc-server` (xem README trong đó, chạy trên VPS vừa dựng) → cài `pc-agent` lên PC Windows với `ws://server.pc-cloud.vsharp.net/ws`.
