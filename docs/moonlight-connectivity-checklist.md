# Checklist: nguy cơ chặn kết nối Moonlight ↔ Sunshine

Danh sách các điểm có thể khiến client không nối được tới host qua Tailscale (hoặc public IP),
xếp theo lớp từ client tới host. Dùng để tra khi debug 1 ca cụ thể, và để biết `pc-agent`
hiện đã tự kiểm tra được gì / còn lỗ hổng gì. **Cập nhật file này mỗi khi tìm ra nguyên nhân
chặn mới** (dù đã sửa code hay chưa) — thêm dòng vào bảng đúng lớp, và ghi vào "Lịch sử" cuối file.

Trạng thái mỗi dòng:
- ✅ **Agent tự check** — có trong `host.status`/dashboard, tự phát hiện được.
- ⚠️ **Biết nhưng chưa tự check** — từng gặp hoặc nghĩ tới, agent chưa có cách phát hiện.
- ❌ **Lỗ hổng đã xác nhận** — đã thực sự gặp ca thật bị chặn mà agent báo "ổn".

## 1. Máy khách (client chạy Moonlight)

| Nguy cơ | Trạng thái |
|---|---|
| Tailscale client tắt/chưa join tailnet | ⚠️ client tự lo, server không biết |
| "Block incoming connections" (shields-up) phía client — chỉ ảnh hưởng chiều host→client, chưa cần cho luồng hiện tại | ⚠️ |
| Antivirus/firewall bên thứ 3 chặn outbound | ⚠️ |
| VPN khác chạy song song, giành routing table với Tailscale | ⚠️ |
| **App chỉ dò PC một lần (5 giây) ngay sau khi vào mạng**, và lần thuê nào cũng đăng ký laptop thành máy mới trong Headscale. Log: "Đang yêu cầu khóa kết nối Headscale" rồi đúng một dòng `serverinfo` timeout | ✅ đã sửa 2026-12-25 trong app (nhánh `fix/client-host-discovery`), chưa phát hành, chưa thử trên Windows |
| **App không tải được bộ cài Tailscale** trên máy chưa có Tailscale: trần tải 150 MiB nhỏ hơn bộ cài đang ghim (165 MiB). Log: "Đang tải bộ cài Tailscale." rồi "Không tải được bộ cài Tailscale." trong cùng một giây | ✅ đã sửa 2026-12-26 trong app (nhánh `fix/renter-connect`), chưa phát hành. App ≤ v0.4.3: khách tự cài Tailscale rồi mở lại app |

## 2. Tailscale / Headscale (control-plane + relay tự host)

| Nguy cơ | Trạng thái |
|---|---|
| Node chưa đăng ký / preauth key hết hạn | ✅ thấy qua `headscale nodes list` (online/offline) |
| ACL policy chặn giữa 2 Headscale user (`pccloud` agent vs `pccloud-client`) | ✅ đã kiểm tra 2026-12-11: không có file policy → mặc định cho phép hết |
| **Headscale dưới 0.29.8 + hai máy khác bản Tailscale (một bên ≥ 1.106, một bên cũ hơn)** → mọi kết nối timeout cả hai chiều dù cả hai "online". `tailscale ping` thường vẫn có trả lời, phải dùng `tailscale ping --tsmp` mới thấy lỗi | ✅ đã sửa 2026-12-25: Headscale 0.29.9 trên production. So phiên bản từng máy: cột `host_info` (`IPNVersion`) trong `db.sqlite` của Headscale |
| P2P hole-punch thất bại + `derper` relay cũng không dùng được | ✅ `tailscale ping` xác nhận thông |
| Đồng hồ Headscale/derper lệch (ảnh hưởng TLS/DERP handshake) | ✅ đã kiểm tra 2026-12-11: đồng hồ VPS đúng (chronyd sync chính xác, chỉ là lệch múi giờ UTC/VN gây hiểu lầm lúc đọc log) |
| **"Use subnet routers" ở client đang bật — nếu có node khác lỡ advertise subnet route đè lên `100.64.0.0/10`, traffic đi lạc** | ✅ **đã làm 2026-12-11, đã vá false positive sau review Opus cùng ngày**: `tailscaleStatus()` gọi `tailscale status --json` trên host, so khớp `AllowedIPs` mọi peer với dải CGNAT (`suspiciousRoutes()` trong `tailscale.go`) → `TailscaleStatus.SuspiciousRoutes`, log cảnh báo. **Bỏ qua route `0.0.0.0/0`/`::/0` của exit node** (không phải subnet route lạ). Chỉ thấy được góc nhìn từ host (đúng tailnet mà host tham gia), không thay cho kiểm tra toàn tailnet hay phía client cụ thể. Chưa chạy trên Windows thật. |
| Route IPv6 ULA (`fd7a:115c:a1e0::/48`) có vấn đề nếu client ưu tiên IPv6 nhưng chỉ test IPv4 | ⚠️ |
| "Block incoming connections" (shields-up) bật trên chính HOST (khác dòng ở mục 1, đó là phía client) — chặn thẳng Moonlight nối vào qua Tailscale | ✅ **đã làm 2026-12-11**: `tsReadPrefs()` (trước là `tsShieldsUp()`) đọc qua `tailscale debug prefs` → `TailscaleStatus.ShieldsUp`, log cảnh báo khi bật. **CHƯA KIỂM CHỨNG**: tên subcommand `debug prefs` + field JSON `ShieldsUp` có đúng với bản Tailscale ghim (`1.106.3`) không — lỗi đọc thì coi là "không đọc được", không phải lỗi agent. |

## 3. Windows Firewall trên host

| Nguy cơ | Trạng thái |
|---|---|
| Rule nhóm `pc-agent` thiếu/sai (port, program, enabled, action, dir) | ✅ `firewall.go: rulesMatch()` |
| Rule Block gắn trực tiếp vào `sunshine.exe` | ✅ `firewall.go: firewall()` tự tắt |
| Rule Block TỔNG QUÁT theo port/protocol, không gắn chương trình nào (rule mặc định hệ thống, rule GPO/công ty đẩy xuống) | ✅ **đã sửa 2026-12-11, đã vá false positive sau review Opus cùng ngày**: `firewall.go`/`firewall_windows.go` quét thêm rule Block Inbound đang bật, CHỈ tính rule áp dụng cho **mọi chương trình** (`Program=Any` — rule gắn riêng 1 app khác không chặn được Sunshine dù trùng port), protocol **TCP/UDP/Any** (loại ICMP), và đang áp dụng cho **profile hiện tại** (`-PolicyStore ActiveStore` để không bỏ sót rule GPO) → `proto.FirewallStatus.PortBlock`. **Chỉ phát hiện + log, không tự tắt**. Chưa chạy trên Windows thật — xem `docs/unverified-on-windows.md`. |
| Windows Firewall service (`MpsSvc`) bị tắt hẳn → `Get-NetFirewallRule` có thể trả rỗng/lỗi, code hiểu nhầm "không chặn gì" | ✅ **đã sửa 2026-12-11**: `firewall_windows.go` kiểm tra riêng `Get-Service MpsSvc` trước, chỉ gọi `Get-NetFirewallRule`/`-Profile` khi service đang `Running`; MpsSvc tắt thì agent trả về `fs.Error` rõ ràng ("không xác định được có chặn Moonlight hay không") thay vì `Open=true` sai. Chưa chạy trên Windows thật. |
| Group Policy (máy domain-joined) ép chính sách riêng, admin cũng không sửa được | ⚠️ |
| **Có profile Windows Firewall bị tắt trên host pilot** → `PilotNetworkGate` từ chối cài hạn thuê, app khách kẹt ở bước chờ PC chuẩn bị. Dấu hiệu trong `agent.log`: `profiles=[]` ở dòng `host:` và `pilot lease: exit status 1: #< CLIXML` lặp lại (agent ≤ 0.5.5) | ✅ **đã sửa 2026-12-25 (agent 0.5.6), chưa kiểm chứng trên host thật**: agent báo `Windows Firewall đang tắt (...)` ở `host.status` + tray, và `host.health` gửi `desktop=false` để server không cho giữ máy. Từ cùng ngày agent **tự bật** cả ba profile trên máy đã liên kết chủ máy; chỉ báo và ẩn máy khi bật không được (GPO, phần mềm khác tắt lại, MpsSvc dừng) |
| **Agent không tạo được task hết hạn phiên** → host đã bật rule chặn `PCCloud-Pilot-Recovery` nhưng không mở lại, khách timeout cổng 47989 dù máy báo sẵn sàng. Dấu hiệu trong `agent.log`: `pilot lease: ... Register-ScheduledTask : Cannot bind argument to parameter 'Trigger'` lặp mỗi 8 giây | ⚠️ **đã sửa 2026-12-25 (agent 0.5.8), test pass trên CI Windows, chưa kiểm chứng trên host thật**: mọi agent từ 2026-12-16 tới 0.5.7 đều có lỗi này |

## 4. Phần mềm bảo mật bên thứ 3 trên host

| Nguy cơ | Trạng thái |
|---|---|
| Antivirus có firewall riêng (Kaspersky, Norton, Bitdefender, ESET...), độc lập Windows Firewall | ✅ **đã làm 2026-12-11**: agent dò tiến trình đang chạy, so khớp danh sách tên tiến trình ~15 hãng phổ biến (`internal/hostsetup/antivirus.go`), đưa vào `host.status` (`SecuritySoftware`) + log. **Chỉ cảnh báo để người dùng tự kiểm tra, không chặn/sửa được** — danh sách hãng không đầy đủ, bỏ sót thì agent im lặng (không coi là lỗi). |
| Windows Defender "Network Protection"/"Attack Surface Reduction" chặn ngầm | ⚠️ |
| Phần mềm điều khiển từ xa khác tranh chấp port | ⚠️ |

## 5. Chính Sunshine

| Nguy cơ | Trạng thái |
|---|---|
| Không bind đúng interface (`0.0.0.0`) | ✅ xác nhận bằng `netstat -ano` phải thấy `0.0.0.0:<port> LISTENING` |
| Sunshine crash/không chạy | ✅ `health.APIOK` qua loopback (`internal/hostsetup/health.go`) — lưu ý: **chỉ test loopback, không chứng minh được port mở từ ngoài** |
| Sunshine tự giới hạn theo whitelist IP trong config | ✅ đã xác minh 2026-12-11: bản Sunshine ghim hiện tại không có key config nào giới hạn IP cho đường stream (`origin_web_ui_allowed` chỉ áp dụng cho web UI port P+1, agent không mở port đó) — mục này không áp dụng |
| Lỗi cert pairing (bug cũ bản v2026.914) | ✅ đã ghim version mới hơn, có fix |

## 6. Mạng LAN / router tại nhà

| Nguy cơ | Trạng thái |
|---|---|
| Router chặn traffic giữa các dải mạng/band ("AP isolation") | ⚠️ ít liên quan khi đi qua Tailscale (tunnel riêng), nhưng vẫn note lại |
| ISP chặn port cụ thể | ⚠️ hiếm nhưng có |

## Việc nên làm (ưu tiên theo mức độ chắc chắn là lỗ hổng thật)

1. ~~`firewall.go`: mở rộng kiểm tra sang rule Block theo port, không chỉ theo `sunshine.exe`~~ — **đã làm 2026-12-11**, xem bảng mục 3.
2. ~~Cảnh báo khi phát hiện tiến trình antivirus bên thứ 3 phổ biến đang chạy~~ — **đã làm 2026-12-11**, xem bảng mục 4.
3. ~~Kiểm tra subnet routes đang active trong tailnet~~ — **đã làm 2026-12-11**, xem bảng mục 2 (cả subnet route lạ và shields-up trên host).
4. ~~Phát hiện rõ khi Windows Firewall service (`MpsSvc`) bị tắt~~ — **đã làm 2026-12-11**, xem bảng mục 3.

- **2026-12-11**: Sửa lỗ hổng mục 3 "Windows Firewall service (`MpsSvc`) bị tắt → hiểu nhầm không chặn gì". `firewall_windows.go`: thêm `Get-Service MpsSvc`, chỉ chạy các lệnh `Get-NetFirewallRule`/`-ApplicationFilter`/`-Profile` (vốn trả rỗng/lỗi mơ hồ khi service tắt) khi `$svcRunning=$true`; luôn trả field `service_running` ra JSON. Go: `fwState.ServiceRunning` + hàm thuần Go `firewallReadOK()` (test được không cần PowerShell) — MpsSvc tắt thì `firewall()` trả `fs.Error` giống nhánh lỗi đọc firewall (không set `Open=true`, không thử tạo/tắt rule vì cũng sẽ thất bại). `firewall_test.go` thêm `TestFirewallReadOK`. `gofmt`/`go vet` (cả `GOOS=windows`)/`go test` pc-agent qua Docker: sạch. Chưa chạy trên Windows thật (chưa có máy nào tắt `MpsSvc` để test).

- **2026-12-11**: Sửa lỗ hổng mục 4 "antivirus bên thứ 3 có firewall riêng — agent hoàn toàn không phát hiện được". File mới `antivirus.go` (logic chung, bảng `avSignatures` ~15 hãng phổ biến + `detectSecuritySoftware()` thuần Go, test được) và `antivirus_windows.go` (`runningProcessNames()` qua `Get-Process`, dùng lại `runPS` có sẵn trong `firewall_windows.go`), stub `unsupported` trong `platform_other.go`. Gắn vào `Ensure()` (`hostsetup.go`) → `proto.HostStatus.SecuritySoftware` (sửa cả 3 bản `proto.go`), log cảnh báo trong `hostloop.go` khi phát hiện. Agent **chỉ cảnh báo, không chặn/sửa/kiểm tra được** phần mềm này — đúng tinh thần "để người dùng tự kiểm tra" trong checklist. UT mới `antivirus_test.go` (`TestDetectSecuritySoftware`, 4 case: không khớp, khớp có `.exe`/không phân biệt hoa thường, nhiều tiến trình cùng hãng chỉ báo 1 lần, giữ thứ tự nhiều hãng). `gofmt`/`go vet` (cả `GOOS=windows`)/`go test` cả 3 project qua Docker: sạch. Chưa chạy trên Windows thật — danh sách tên tiến trình trong `avSignatures` lấy từ hiểu biết chung, chưa đối chiếu với bản cài thật của từng hãng.

- **2026-12-11**: Sửa 2 mục còn lại trong "Việc nên làm" (mục 2+4 bảng "Tailscale/Headscale"). Tách `tailscaleStatus()`/`SetupTailscale()` từ `hostsetup.go` (812 dòng, quá ngưỡng trong `AGENTS.md`) sang file mới `tailscale.go`, thêm: (1) `tsSubnetRouteWarnings()` gọi `tailscale status --json`, hàm thuần `suspiciousRoutes()` so khớp `AllowedIPs` mọi peer với dải CGNAT `100.64.0.0/10` (`net/netip.Prefix.Overlaps`) → `TailscaleStatus.SuspiciousRoutes`; (2) `tsShieldsUp()` gọi `tailscale debug prefs` đọc `ShieldsUp` → `TailscaleStatus.ShieldsUp`. Cả 2 chỉ cảnh báo/log, không chặn/sửa gì, lỗi đọc thì bỏ qua lặng lẽ (không tính vào `t.Error`). Sửa `proto.go` cả 3 project. UT mới `tailscale_test.go` (`TestSuspiciousRoutes`, 5 case thuần Go). `gofmt`/`go vet` (cả `GOOS=windows`)/`go test` cả 3 project qua Docker: sạch. **CHƯA KIỂM CHỨNG**: subcommand `tailscale debug prefs` + field `ShieldsUp` có đúng với bản ghim `1.106.3` không (đã ghi vào `docs/unverified-on-windows.md`) — đây là phần kém chắc nhất trong đợt 4 task.

- **2026-12-11**: Subagent Opus review toàn bộ 4 task trên (theo quy trình "việc lớn" trong `AGENTS.md`), phát hiện 1 lỗi nghiêm trọng + 2 vấn đề trung bình, đã sửa ngay cả 3:
  - **(Nghiêm trọng, đã sửa)** Rule Block theo port (mục 3, "Việc nên làm" ưu tiên 1) có false positive: coi cả rule Block gắn riêng 1 chương trình KHÁC sunshine.exe, rule ICMP, và rule chỉ áp dụng profile không đang bật là "đang chặn" → `Open=false` sai → chặn luôn việc `pc-server` tự gửi lệnh cài Tailscale (`connect.go` chỉ gửi khi `!fwBlocked`). Sửa: chỉ tính rule `Program=Any`, protocol `TCP/UDP/Any`, profile đang bật (xem bảng mục 3 ở trên).
  - **(Trung bình, đã sửa)** Mặc định `Get-NetFirewallRule` chỉ đọc `PersistentStore`, bỏ sót đúng rule GPO mà `PortBlock` nhắm tới làm ví dụ. Sửa: thêm `-PolicyStore ActiveStore` cho các lệnh đọc rule Block/Profile.
  - **(Trung bình, đã sửa)** `suspiciousRoutes()` (mục 2 bảng trên) báo nhầm peer là exit node (advertise `0.0.0.0/0`/`::/0`, bình thường) thành "subnet route lạ". Sửa: bỏ qua route có `Bits()==0`.
  - **(Đã ghi nhận, chưa sửa — việc trung bình, để sau)**: `Ensure()` giữ khóa `m.mu` lâu hơn trước (thêm tối đa ~35s cho `tailscale status --json` + `debug prefs` + `Get-Process`), có thể làm `Pair()` (ghép PIN Moonlight) bị trễ khi đúng lúc agent đang refresh host status. Chưa sửa vì cần đổi kiến trúc khóa (tách khóa riêng cho phần chỉ đọc/cảnh báo) — rủi ro lớn hơn lợi ích trong đợt này, để riêng nếu cần.
  - Nit đã sửa: hiển thị `program` rỗng/`"Any"` (giá trị thật PowerShell trả, không phải `"*"`) đều hiện "không gắn chương trình" — cập nhật cả `firewall_test.go`.
  - `gofmt`/`go vet` (cả `GOOS=windows`)/`go test` pc-agent qua Docker sau fix: sạch.

## Lịch sử cập nhật

- **2026-12-25**: Khách (Tailscale 1.106.3) timeout cổng 47989 của DESKTOP-EEKK86E (1.104.7) dù host đã `armed`, firewall mở, Sunshine chạy. Nguyên nhân: Headscale 0.29.7 báo sai phiên bản của máy bên kia, máy 1.106 gửi bắt tay kiểu mới mà bản cũ không hiểu (sửa ở 0.29.8, `juanfont/headscale#3724`). Dấu hiệu trên derper (`/debug/varz`, cổng 3340): cứ khoảng 5 giây một gói 1348 byte, không có gói trả lời. Dựng lại bằng Docker: 0.29.7 cặp khác bản tắt cả hai chiều, nâng 0.29.9 tại chỗ thì thông, không phải đăng ký lại máy.
- **2026-12-25**: Ca F-20 (agent 0.5.5) không kết nối được: khách giữ máy 12:17:12, `pilot lease` lỗi từ 12:17:14, host không gửi `pilot.lease-ack` nên lượt không qua `arming`, khách hủy lúc 12:18:36; lệnh dọn máy sau đó cũng lỗi liên tục. Nguyên nhân suy ra từ `profiles=[]` + điều kiện trong `PilotNetworkGate`: **mọi profile Windows Firewall đang tắt** (chưa thấy câu lỗi gốc, chưa thử bật lại trên máy). `LAPTOP-24T7PE48` lỗi giống hệt; `PC-41` cũng `profiles=[]` nhưng chưa có lượt thuê. Đã sửa agent cùng ngày: `pilot_firewall.go` (phát hiện), `hideBlockedHost` (ẩn máy khi không có phiên còn hạn), `psoutput.go` (`PSError` lọc CLIXML, log giữ đúng câu lỗi PowerShell).
- **2026-12-25**: Khách timeout `serverinfo` tới `100.64.0.3` và `100.64.0.4`; `agent.log` của một host lặp lỗi `MismatchedPSTypeName` ở `Register-ScheduledTask -Trigger`. Nguyên nhân: `schedulePilotExpiry` tạo trigger thức dậy bằng `New-CimInstance -ClassName`, object thiếu kiểu cha `MSFT_TaskTrigger`. Lỗi này nằm sau bước kiểm firewall nên chỉ lộ ra khi firewall đã bật. Sửa: tạo từ `Get-CimClass`. Lưu ý khi đọc log app: ngoài giờ thuê host cố ý chặn Sunshine, nên `serverinfo` timeout khi chưa giữ máy là bình thường.
- **2026-12-11**: Tạo checklist này sau khi debug thật 1 ca Moonlight timeout cổng 47989 qua Tailscale (`DESKTOP-BKVHGV2`, `100.64.0.2`). Đã loại trừ: đồng hồ VPS, ACL Headscale, Windows Firewall rule nội dung/profile, Tailscale shields-up trên host, bind address Sunshine. Còn mở: rule Block theo port không gắn chương trình, antivirus bên thứ 3, subnet route xung đột — **chưa xác định được nguyên nhân cuối cùng của ca này**, đang chờ test tắt hẳn Windows Firewall để nhị phân tiếp.
- **2026-12-11**: Xác minh mục "Sunshine whitelist IP trong config" (mục 5) — đọc code `ensureConf`/`readConf` (`pc-agent/internal/hostsetup/hostsetup.go`) và key `sunshine.conf` đang quản lý: không có key nào giới hạn IP cho đường stream ở bản Sunshine ghim hiện tại, chỉ `origin_web_ui_allowed` cho web UI (port không mở). Đánh dấu ✅ không áp dụng, không cần code thêm.
- **2026-12-11**: Sửa lỗ hổng mục 3 "rule Block tổng quát theo port" (ưu tiên 1 trong "Việc nên làm"). `firewall.go`/`firewall_windows.go`: thêm bước quét toàn bộ rule Block Inbound đang bật (loại trừ group `pc-agent` và rule đã bắt được qua `sunshine.exe`), so khớp port/protocol với bộ port Sunshine cần (`PortsOverlap` trong script PowerShell, xử lý cả dạng port đơn/dải "a-b"/"Any") → `proto.FirewallStatus.PortBlock` (sửa `proto.go` cả 3 project). Agent chỉ log + báo qua `host.status`/API `/connect` (đã thêm `port_block` vào `detail["firewall"]` ở `pc-server/connect.go`), **không tự tắt** rule loại này (khác rule Block gắn `sunshine.exe` — vẫn tự tắt như trước). Tách phần tổng hợp kết quả ra hàm `summarizeFirewall` để viết UT thuần Go được (không cần PowerShell) — `firewall_test.go` mới, 2 test case (không có rule chặn → open; có `PortBlock` → không open, format đúng tên rule+program). `gofmt`/`go vet` (cả `GOOS=windows`)/`go test` cả 3 project qua Docker: sạch. Script PowerShell quét thêm `Get-NetFirewallRule -Direction Inbound -Action Block` **chưa chạy trên Windows thật** — xem `docs/unverified-on-windows.md` (lo ngại hiệu năng khi quét toàn bộ rule, như đã note trước đó cho `Get-NetFirewallApplicationFilter`).
- **2026-12-24**: App "PC Cloud" ghép nối xong báo ngay "Không mở được màn hình của PC" dù mạng tốt: lỗi app (tới `pc-client-v0.4.1`), mở desktop trước lần hỏi PC kế tiếp nên chưa thấy trạng thái đã ghép nối. Đã sửa ở nhánh `feat/one-device-session` (chờ tối đa 15 giây); chưa thử với Sunshine thật.
- **2026-12-25**: Thuê DESKTOP-EEKK86E, app dừng ở bước tìm PC dù laptop đã gỡ agent. Log app: vào mạng xong dò `100.64.0.9:47989` đúng một lần, hết 5 giây thì thôi. Hai lỗi app: khoảng chờ dò lại (15 giây) bằng đúng thời gian tìm tối đa; `tailscale up --timeout=15s` thiếu `--login-server` nên Tailscale 1.106.3 từ chối (`checkForAccidentalSettingReverts`), app phải xin khóa ở mỗi lần thuê. Hai lỗi này có thật nhưng không phải nguyên nhân chính của ca này: đó là Headscale 0.29.7, xem PR 47.
- **2026-12-25**: Bản sửa trên vẫn xin khóa mới ở laptop từng cài agent: `tailscale up` có cờ mà thiếu `--hostname` do agent đặt cũng bị từ chối. Bỏ hết cờ thì lại lỗi "can't change --login-server" khi Tailscale đang bật. Giờ app đọc `WantRunning` trong `tailscale debug prefs`: đang bật thì chỉ chờ Headscale xác nhận online, đã tắt thì mới gọi `tailscale up` không cờ.
| # | Confirmed policy | OMS today | Gap | Action |
|---|---|---|---|---|
| 1 | F01 + F02 only, no automatic F03+ | F03+ needs an exception flag, an admin and a reason | None | – |
| 2 | F01 rule per SKU (≥100: >50%; <100: 100%) | One minimum % for the whole PO | Yes | Change the rule in OMS and LS |
| 3 | Re-check at shipping-instruction creation | Stock is re-checked by OMS at release and again by LS | None (the new F01 rule must apply here too) | Covered by #2 |
| 4 | Short SKUs reserved for B2B, Shopify free = 0 | PO stock is deducted before Shopify stock is published | To confirm: SKUs held for online (code 55555) | Please confirm: may Shopify keep selling stock held for online? |
| 5a | F02 = full remaining qty only | Same | None | – |
| 5b | Consolidate same-Distributor POs | Not available | Yes | New feature, separate release |
| 6 | Distributor default + PO override, managed per PO | Each distributor is a channel account in OMS. Each PO keeps its own copy of the delivery rule, but the default is one setting for all distributors and a PO's rule cannot be edited | Partial | Default per distributor account + edit per PO |
- **2026-12-26**: Khách mới DESKTOP-ARQ2TBF bấm thuê 3 lần đều dừng ở bước cài Tailscale; LAPTOP-24T7PE48 gặp y hệt sau khi máy mất Tailscale. Nguyên nhân: `pccloudclient.cpp` tự hủy lượt tải khi server báo dung lượng quá 150 MiB, còn bộ cài 1.106.3 nặng 172.763.648 byte. Lỗi có trong mọi bản app ghim 1.106.3, không lộ ra vì các máy thử đều đã có Tailscale. Sửa: trần 400 MiB, log thêm mã lỗi và dung lượng; IT mạng tải bộ cài thật.
