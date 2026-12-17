# pc-simulator

Giả lập nhiều tiệm và nhiều máy gửi số liệu về `pc-server`, để test báo cáo khi chưa có máy thật. Simulator sinh sẵn 14 ngày dữ liệu lịch sử, sau đó tiếp tục gửi realtime.

```bash
./dist/pc-simulator-mac-arm64 -server ws://<dia-chi-server>/ws -tokens <file token> -venues 3 -machines 10   # file {agent_id: token} cấp bằng pc-server-nest/dist/src/issue-agent-token.js
# hoặc gửi thẳng vào server trên máy: -server ws://127.0.0.1:8080/ws
```

| Flag | Mặc định | |
|---|---|---|
| `-venues` / `-machines` | 3 / 10 | Số tiệm / số máy mỗi tiệm |
| `-backfill` | `336h` | Sinh bao nhiêu ngày dữ liệu lịch sử (0 = không) |
| `-backfill-step` | `5m` | Bước thời gian khi sinh lịch sử |
| `-interval` | `15s` | Chu kỳ gửi realtime (0 = sinh lịch sử xong thì thoát) |
| `-seed` | 42 | Cùng seed thì ra cùng bộ máy |

Máy giả có ID `sim-...`, IP giả trong dải `203.0.113.x`.

Mac chặn file tải về chưa ký: `xattr -c dist/* && chmod +x dist/*`. Build lại: `./build.sh`.
