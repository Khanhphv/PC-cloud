# pc-server

Server điều phối: nhận dữ liệu từ agent qua WebSocket, lưu SQLite, có API JSON để xem thông tin kết nối và ghép nối Moonlight.

## Chạy bằng Docker

```bash
cp .env.example .env      # rồi điền AGENT_TOKEN, API_TOKEN
docker compose up -d --build
docker compose logs -f server
```

Server lắng nghe ở `:8080` (map ra `localhost:8080`). Đang chạy trên VPS Singapore (xem `../terraform/`
để dựng VPS + `headscale/README.md` cho stack cùng instance), domain thật `server.pc-cloud.vsharp.net`
(trỏ DNS tay về Elastic IP của VPS). Agent kết nối:
```
pc-agent.exe -server ws://server.pc-cloud.vsharp.net:8080/ws -token <AGENT_TOKEN>
```
Chạy ở nhà (cách cũ, không khuyến nghị — không có IP tĩnh): tự port-forward cổng `8080` trên router
hoặc đặt sau reverse proxy/VPN riêng, rồi dùng IP/domain đó thay cho `server.pc-cloud.vsharp.net` ở trên.

Gọi API:
```bash
curl -H "Authorization: Bearer <API_TOKEN>" http://localhost:8080/api/agents
```

Dừng: `docker compose down`. Dữ liệu vẫn giữ trong `./data`.

## Chạy không cần Docker
```bash
go run . -token <AGENT_TOKEN> -api-token <API_TOKEN>
```

## Flag
| Flag | |
|---|---|
| `-addr` | Địa chỉ lắng nghe, mặc định `:8080` |
| `-db` | File SQLite |
| `-token` | Token agent (bắt buộc) |
| `-api-token` | Token cho `/api` |
| `-ts-authkey`, `-ts-login-server` | Tự cài Tailscale cho agent khi không vào được trực tiếp. Khuyến nghị tự host Headscale (xem `headscale/README.md`) và điền domain Headscale vào `-ts-login-server`, thay vì dùng tài khoản Tailscale cloud |
| `-tz` | Múi giờ cho báo cáo, mặc định 7 |

## API
| Endpoint | |
|---|---|
| `GET /api/agents` | Danh sách máy, trạng thái, chế độ kết nối |
| `GET /api/agents/{id}` | Thông tin phần cứng đầy đủ |
| `GET /api/agents/{id}/connect` | Địa chỉ để nhập vào Moonlight |
| `POST /api/agents/{id}/pair` | `{"pin":"1234","name":"..."}`: ghép nối Moonlight |
| `POST /api/agents/{id}/refresh` | Yêu cầu agent kiểm tra lại Sunshine |
| `GET /api/agents/{id}/metrics?hours=24` | Chỉ số theo thời gian |
| `GET /api/agents/{id}/network` | Lịch sử test mạng |
| `POST /api/agents/{id}/network-test` | Test mạng ngay |
| `GET /api/report/idle-by-hour` | % máy rảnh theo giờ |
| `GET /api/report/network` | Tổng hợp mạng theo IP public |

## Tự host Headscale (thay Tailscale cloud)

Thư mục `headscale/` có sẵn docker-compose + hướng dẫn để tự host Headscale (control-plane) + 1 DERP
relay gần VN/SG, chạy trên 1 VPS riêng. Xem `headscale/README.md`. Sau khi có domain Headscale, điền
`TS_AUTHKEY`/`TS_LOGIN_SERVER` ở `.env` của `pc-server` (file này) như trên.

## Lưu ý khi chạy server trên VPS (Singapore)
- Nếu đặt server sau reverse proxy/load balancer, server lấy IP thật của agent từ header `X-Forwarded-For` do proxy gắn vào.
- Phép thử "khách có vào thẳng được Sunshine không" chạy từ chính VPS tới IP public của PC host — vì server ở mạng khác (không cùng mạng nhà với PC host) nên không bị ảnh hưởng bởi NAT loopback như khi chạy server ở nhà.
- Server mở ra Internet nên luôn đặt `API_TOKEN`. Không commit `.env` lên git.
