# IT mạng: app, Tailscale và Headscale thật

UT của app dùng `ComputerManager` giả nên không thấy được lỗi giữa app với Tailscale và Headscale. Bài này chạy các phần thật với nhau trong một container:

| Phần | Bản dùng |
|---|---|
| App | `PcCloudClient`, `ComputerManager`, `NvHTTP` của `pc-client/app`, không sửa |
| Cấp khóa | Lớp `HeadscaleHttp` của `pc-server-nest` |
| Tailscale, Headscale | Đúng phiên bản đang phát hành (`run.py` đọc từ code), Headscale dùng `config.yaml` của production |
| Agent chuyển mạng | `hostsetup.switchTailnet` của `pc-agent`, từ một Headscale thứ hai sang mạng PC Cloud (`agent-switch.sh`) |
| PC cho thuê | Tailscale thật; Sunshine giả, chỉ trả `/serverinfo` (`sunshine.py`) |

```sh
python3 pc-client/tests/network/run.py        # cần Docker; hoặc: python scripts/check.py it-network
```

## Không kiểm được ở đây

- Giao diện: vòng dò lại trong `PilotStreamView.qml` do `tests/pilot/tst_pilot_stream.qml` kiểm. Ở đây chỉ gọi `loadPilotHost` theo cùng nhịp.
- Bước cài Tailscale (`msiexec`, hộp hỏi quyền) chỉ chạy trên Windows (`pc-client/tests/install/`, CI job `pc-client`). Test tải bộ cài Windows thật và kiểm SHA-256 bằng `fetchTailscaleInstaller`, rồi gọi thẳng `resumeOrJoinHeadscale` để vào mạng.
- Agent chuyển mạng trên Windows: cờ `--unattended`, hồ sơ Tailscale theo từng tài khoản Windows, app Tailscale ở khay hệ thống.
- Quyền xin khóa của lần thuê: test ở `pc-server-nest/test`.
- Sunshine thật, Windows Firewall, ghép nối, hình ảnh, NAT và relay qua Internet.
