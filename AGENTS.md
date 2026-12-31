# AGENTS.md — PC Cloud

> Quy tắc làm việc cho mọi AI agent (Claude Code, Codex...) và người làm trong repo này. Phần dài tra khi cần: [Quyết định thiết kế](docs/design-decisions.md), [Chưa kiểm chứng trên Windows](docs/unverified-on-windows.md).

Nền tảng cho thuê máy tính chơi game từ xa ("tiệm net online"). Giai đoạn hiện tại: **máy tính cá nhân Windows + GPU NVIDIA làm host**. Mục tiêu sau này là mở rộng ra tiệm net.

Trả lời và viết comment bằng **tiếng Việt**, giữ nguyên thuật ngữ kỹ thuật tiếng Anh.

Debug ca Moonlight/Sunshine không kết nối được (timeout, refused...): tra `docs/moonlight-connectivity-checklist.md` trước — liệt kê các lớp có thể chặn (client, Tailscale/Headscale, Windows Firewall, antivirus, Sunshine, router) và agent đã tự kiểm tra được gì/chưa. Tìm ra nguyên nhân mới thì cập nhật luôn file đó (bảng đúng lớp + mục "Lịch sử cập nhật"), không chỉ sửa code.

Trước khi sửa phần liên quan, đọc [`docs/design-decisions.md`](docs/design-decisions.md) (các quyết định phải giữ nguyên trừ khi được yêu cầu đổi). Làm việc liên quan máy Windows thật thì đọc [`docs/unverified-on-windows.md`](docs/unverified-on-windows.md).

## Ghi chú theo công cụ AI

Cùng một bộ quy tắc trong file này áp dụng cho mọi agent. `AGENTS.md` là nguồn chính; `CLAUDE.md` chỉ import file này (`@AGENTS.md`) và thêm phần riêng của Claude Code — **không viết quy tắc dùng chung vào `CLAUDE.md`** (Codex không đọc file đó).

| | Claude Code | Codex |
|---|---|---|
| File tự đọc | `CLAUDE.md` (→ `@AGENTS.md`) | `AGENTS.md` (giới hạn mặc định 32 KiB — giữ file này dưới mức đó, nội dung dài đưa sang `docs/`) |
| Review độc lập (bước 7 việc lớn) | Subagent dùng model Opus | `/review` của Codex hoặc một phiên riêng với model mạnh nhất có; không làm được thì nói rõ trong bàn giao là chưa có review độc lập |
| Lập kế hoạch | Chế độ Plan | Kế hoạch trong câu trả lời, chờ người dùng xác nhận |

Hai agent có thể làm trên cùng repo: luôn đọc `memory-bank/activeContext.md` đầu phiên và cập nhật memory bank sau thay đổi đáng kể, để agent kia (hoặc phiên sau) biết trạng thái thật. Ghi ngắn agent nào làm nếu có ích khi tra lại.

## Memory bank (bắt buộc)

Thư mục `memory-bank/` lưu trạng thái làm việc mà `AGENTS.md` không theo kịp (vì phần này ổn định, ít đổi):

| File | Nội dung |
|---|---|
| `memory-bank/activeContext.md` | Đang làm gì ngay bây giờ, vừa làm gì, bước tiếp theo |
| `memory-bank/progress.md` | Trạng thái từng phần của lộ trình, vấn đề đang theo dõi |
| `memory-bank/decisions-log.md` | Nhật ký quyết định/thay đổi theo thời gian, mới nhất lên đầu |

`memory-bank/decisions-log-archive.md` chứa mục cũ của `decisions-log.md` — chỉ đọc khi phải tra lịch sử.

**Quy tắc:**
1. **Đầu phiên làm việc:** đọc `activeContext.md` trước (file đổi thường xuyên nhất, cho biết trọng tâm hiện tại). Chỉ đọc thêm `progress.md`/`decisions-log.md` khi việc đang làm cần tra lại trạng thái lộ trình hoặc quyết định cũ — không đọc "phòng hờ" cả 3 file cho câu hỏi đơn thuần hoặc việc không liên quan tới lịch sử dự án.
2. **Sau khi có thay đổi đáng kể** (xong một phần việc, đổi trọng tâm, phát hiện/sửa một điểm trong danh sách "chưa kiểm chứng", chốt một quyết định mới): cập nhật `activeContext.md` và/hoặc `progress.md` ngay, không để cuối phiên mới làm. Quyết định đáng ghi nhớ thì thêm một dòng vào `decisions-log.md` (ngày + nội dung ngắn). Không ghi các bước trung gian không ai cần tra lại sau này (log debug, thử rồi bỏ...).
3. Quyết định **thiết kế dài hạn** (giữ nguyên trừ khi được yêu cầu đổi) thì viết vào `docs/design-decisions.md`, không chỉ để trong memory bank.
4. **`decisions-log.md` giữ gọn:** khi file vượt khoảng 60-80 dòng, chuyển các mục cũ (không còn ai cần tra nhanh) sang `memory-bank/decisions-log-archive.md`, chỉ giữ lại các mục gần đây/còn liên quan ở file chính. File chính luôn được đọc đầu phiên (khi cần), file archive chỉ đọc khi phải tra lịch sử cũ.
5. **`activeContext.md` là ảnh chụp, không phải nhật ký:** ghi đè khi trọng tâm đổi, giữ dưới ~50 dòng. "Vừa làm" chỉ giữ vài mục gần nhất, mỗi mục 1-3 dòng, trỏ sang `decisions-log.md` cho chi tiết — không chép lại nội dung dài.

## Quy trình làm việc với AI (bắt buộc)

Áp dụng cho yêu cầu có thay đổi code (tính năng mới, sửa lỗi không phải 1 dòng, refactor...). Không áp dụng cho câu hỏi đơn thuần, đọc/giải thích code, hay sửa lỗi nhỏ hiển nhiên.

**Việc nhỏ/vừa** (ước lượng xong trong ~1 task, đổi ≤ 2 file, không cần quyết định kiến trúc) thì làm gọn: kiểm tra code liên quan → giải thích ngắn gọn cách làm → sửa code → tự rà lại diff trước khi báo hoàn tất. Không cần Plan nhiều bước, không cần hỏi "từng task hay toàn bộ" (chỉ có 1 task) không cần review độc lập.

Việc **lớn** (nhiều phần độc lập, đổi nhiều file/module, hoặc có đánh đổi kiến trúc cần cân nhắc) thì theo đủ các bước sau:

1. **Kiểm tra code hiện tại** liên quan đến yêu cầu trước khi đề xuất cách làm.
2. **Lên kế hoạch** cho toàn bộ yêu cầu (dùng chế độ Plan/lập kế hoạch của công cụ nếu có).
3. **Chia kế hoạch thành các task nhỏ**, mỗi task là một đơn vị việc làm và kiểm tra được độc lập.
4. **Hỏi người dùng** trước khi bắt đầu: làm **từng task một** (chờ xác nhận giữa các task) hay làm **toàn bộ** luôn.
5. Nếu người dùng chọn làm **từng task**: sau khi xong 1 task, **dừng lại và chờ người dùng bảo "làm tiếp"** mới sang task kế tiếp — không tự ý làm tiếp khi chưa được xác nhận.
6. Khi triển khai mỗi task: **giải thích ngắn gọn cách làm** (hướng tiếp cận, đánh đổi nếu có) trước, sau đó nêu rõ **các thay đổi code** đã thực hiện.
7. **Sau khi xong toàn bộ** các task (hoặc toàn bộ yêu cầu nếu người dùng chọn làm 1 lần): **review độc lập** toàn bộ thay đổi bằng model mạnh hơn hoặc một phiên review riêng, rồi báo kết quả cho người dùng. Cách làm theo công cụ ở § "Ghi chú theo công cụ AI".

Nếu không chắc việc là nhỏ/vừa hay lớn, hỏi người dùng trước khi chọn quy trình.

## Cảnh báo khi đụng phần kết nối giữa 2 máy (bắt buộc)

Phần lõi của sản phẩm là máy khách nối được tới PC host và có hình. Thay đổi nào **có thể ảnh hưởng** tới việc đó, kể cả sửa một dòng, refactor, nâng phiên bản hay đổi cấu hình, thì phải cảnh báo người dùng.

| Phần | Chỗ cần để ý |
|---|---|
| App khách | `pc-client/`: `moonlight-common-c/`, `app/streaming/`, trong `app/backend/` là `computer*`, `nv*`, `identitymanager*`, `pccloudtailscale.h`, `pccloudclient*`, `pilot*`; `app/gui/Pilot*.qml` (luồng giữ máy → ghép nối → mở hình) |
| Agent | `pc-agent/`: `conn.go`, `enroll.go`, `hostloop.go`, `pilot_guard*`, `internal/hostsetup/` (Sunshine, Tailscale, firewall, pair), `sunshine/` |
| Server | `pc-server-nest/src/`: `agent-socket.ts`, `hosts/`, `pilot/` (giữ máy, lease) |
| Hạ tầng | `pc-server/headscale/` (Headscale, derper, Caddy), cổng trong `terraform/`, DNS |
| Dùng chung | `proto.go` và tên message, phiên bản Sunshine/Tailscale/Headscale, phiên bản app tối thiểu |

Danh sách này không đầy đủ: file khác mà ảnh hưởng tới kết nối thì vẫn phải cảnh báo; không chắc thì coi là có.

1. **Trước khi sửa** và **khi bàn giao** (cả trong mô tả PR), ghi một đoạn mở đầu bằng `⚠️ Ảnh hưởng kết nối 2 máy`: đổi gì, có thể hỏng ở bước nào (vào mạng, tìm PC, ghép nối, mở hình, giữ phiên), app/agent bản cũ còn nối được không, cách quay lại.
2. Nêu rõ đã kiểm gì (`python scripts/check.py it-network`, UT) và **chưa** kiểm gì trên Windows thật.
3. **Trước khi merge hoặc phát hành**, nhắc lại cảnh báo và mốc quay lại gần nhất (`git tag -l 'stable-*'`).

## Quy trình unit test (bắt buộc)

Áp dụng cho mọi thay đổi hành vi của code, kể cả bản sửa lỗi một dòng.

Mỗi thay đổi hành vi của code phải có unit test (UT) mới hoặc cập nhật UT hiện có trong cùng thay đổi.

1. Xác định hành vi cần kiểm chứng. Khi sửa lỗi, viết test tái hiện lỗi và xác nhận test fail vì đúng lỗi đó trước khi sửa. Khi thêm tính năng, kiểm tra luồng chính và các trường hợp biên hoặc lỗi có liên quan.
2. Đặt test Go trong file `*_test.go` cùng package với code cần kiểm tra. Với `pc-client`, thêm test Qt Test trong `pc-client/tests/` và đưa test vào cấu hình qmake để CI chạy.
3. Chạy test vừa viết, rồi chạy toàn bộ suite của từng module bị ảnh hưởng. Giữ UT độc lập với dịch vụ thật, mạng và thông tin đăng nhập.
4. Khi bàn giao, nêu hành vi đã được test, lệnh đã chạy và kết quả. Chỉ đánh dấu hoàn tất khi suite liên quan đã pass. Với test phụ thuộc nền tảng, dùng kết quả CI trên nền tảng đó để xác nhận. Nếu chưa chạy được, ghi rõ lệnh hoặc job còn thiếu và lý do.

Thay đổi tài liệu hoặc định dạng thuần túy không cần thêm UT. Ghi rõ lý do khi bàn giao.

## Quy trình integration test (bắt buộc)

UT dùng đồ giả nên không thấy lỗi ở chỗ hai phần nối với nhau. Thay đổi chạm tới chỗ nối (app ↔ server ↔ agent, hoặc gọi Tailscale, Headscale, Sunshine, Windows Firewall, Scheduled Task, bộ cài) phải có IT mới hoặc cập nhật IT, **ngoài** UT.

1. IT chạy phần thật ở cả hai đầu chỗ nối, đúng phiên bản đang phát hành. Phần nào buộc phải giả thì ghi rõ trong README của bài IT.
2. Khi sửa lỗi ở chỗ nối: chạy IT trên code còn lỗi và xác nhận fail đúng lỗi đó trước khi coi là xong.
3. IT phải chạy trong CI ở mỗi PR có liên quan. Chưa dựng được (cần GPU, máy Windows thật) thì nói rõ khi bàn giao và ghi vào `docs/unverified-on-windows.md`.

| Bài IT | Kiểm | Chạy |
|---|---|---|
| Mạng (`pc-client/tests/network/`) | App vào mạng, nối lại, tìm PC; agent chuyển mạng, qua Tailscale và Headscale thật | `python scripts/check.py it-network` (cần Docker), CI job "IT mạng" |
| Agent trên Windows (`.github/scripts/test-agent-*.ps1`) | Bộ cài, tự chạy lại, bộ gỡ | CI job `pc-agent` |
| Cài Tailscale (`pc-client/tests/install/`) | App tải và cài bằng Windows Installer thật | CI job `pc-client` |
| Server với simulator (`pc-server-nest/test`) | WebSocket agent, API | `python scripts/check.py pc-server-nest` |

Còn thiếu: agent với Sunshine thật trên Windows (cổng đóng, mở, hết hạn), và cả luồng thuê từ giữ máy tới ghép nối.

### Lệnh kiểm tra

Chạy từ thư mục gốc repo, trên mọi hệ điều hành (cần Python 3.10+):

```sh
python scripts/check.py                  # các module có file đổi so với origin/main
python scripts/check.py pc-server-nest   # một module: pc-agent, pc-simulator, pc-server-nest, pc-client; hoặc it-network (cần Docker)
python scripts/check.py all
```

Script chọn module giống CI, tự tìm Node ≥ 24, Qt và MSVC, rồi chạy gofmt/vet/test. Tự dò không ra thì đặt `PC_CLOUD_NODE` hoặc `PC_CLOUD_QMAKE`. Không kiểm patch Sunshine và không build app `pc-client` đầy đủ (chỉ Qt Test) — hai phần đó xem CI. Lệnh gốc khi cần chạy tay:

| Module | Lệnh | Nền tảng CI |
| --- | --- | --- |
| `pc-server-nest` (server chính) | `sim=$(mktemp -d) && (cd pc-simulator && go build -o "$sim/pc-simulator" .) && PC_SIMULATOR_BIN="$sim/pc-simulator" npm --prefix pc-server-nest test` (cần Node ≥ 24, sau `npm ci`) | Linux |
| `pc-server` (Go cũ, không còn chạy CI) | `(cd pc-server && go test ./...)` | — |
| `pc-agent` | `(cd pc-agent && go test ./...)` | Windows |
| `pc-simulator` | `(cd pc-simulator && go test ./...)` | Linux |
| `pc-client` | Build và chạy Qt Test theo lệnh bên dưới | Windows |

Trên macOS hoặc Linux có Qt 6 và toolchain C++, chạy:

```sh
(
  test_project="$PWD/pc-client/tests/pc-client-tests.pro"
  build_dir=$(mktemp -d) &&
    cd "$build_dir" &&
    qmake6 "$test_project" &&
    make check
)
```

Trên Windows, dùng `qmake` và `nmake /NOLOGO check` trong môi trường MSVC x64 như trong [PC Cloud CI](.github/workflows/pc-cloud-ci.yml). Workflow chạy khi mở hoặc cập nhật pull request và khi push lên `main`.

## Cấu trúc

3 Go module độc lập (không có module dùng chung), 1 server NestJS/TypeScript, 1 module Qt/C++ (`pc-client/`), cộng hạ tầng:

```
pc-cloud/
├── pc-server-nest/  SERVER CHÍNH (NestJS, Node ≥ 24): WebSocket agent, SQLite, API client/admin, cập nhật, pilot, web SPA `/app/`. Có CI. **Đang chạy production** (EC2 tự deploy từ `main`)
├── pc-server/       Server Go cũ, đã dừng, không còn CI. Thư mục con `headscale/` (Headscale+derper+Caddy) VẪN ĐANG DÙNG
├── pc-agent/        Agent trên host (`pc-agent.exe`) + tray chủ máy (`cmd/pc-cloud-tray`): số liệu, Sunshine/Tailscale, hạn pilot, tự cập nhật
├── pc-simulator/    Giả lập nhiều máy gửi số liệu (dùng trong test pc-server-nest)
├── pc-client/       App client "PC Cloud" (fork moonlight-qt, Qt/C++) — xem dưới
├── terraform/       Hạ tầng AWS Singapore (EC2 + EIP + SG)
├── docs/            Báo cáo crash + cảnh báo sập (`crash-reports.md`), kế hoạch pilot + checklist, kế hoạch web (`web-plan.md`), checklist debug Moonlight, phiếu kiểm chứng Windows
└── .github/         CI `pc-cloud-ci.yml` (chọn job theo file đổi qua `scripts/select_ci.py`), release, build client Windows
```

**`pc-server-nest` đã thay `pc-server` (Go) trên production** (từ 2026-12-15, tự deploy từ 2026-12-17): mọi tính năng và bản vá server làm ở Nest. **Merge vào `main` có đổi `pc-server-nest/` hoặc `pc-server/headscale/Caddyfile` là lên production trong vài phút, không có bước duyệt** (Caddyfile tự nạp lại từ 2026-12-23, mỗi lần nạp cắt WebSocket agent và DERP đang relay) — hỏi người dùng trước khi merge. Vận hành, tạm dừng, quay lại bản trước: `pc-server-nest/deploy/ec2/README.md`. Không sửa code Go trong `pc-server/` trừ khi người dùng yêu cầu; nó chỉ còn để đối chiếu, riêng `pc-server/headscale/` vẫn là hạ tầng đang chạy.

**`internal/proto/proto.go` được chép ở cả 3 project Go.** Sửa định dạng message thì phải sửa cả 3 bản, rồi `go vet ./...` ở từng project — **và** cập nhật phía `pc-server-nest` (TypeScript, không dùng chung file Go: xử lý message ở `src/agent-socket.ts`). Bản `pc-simulator` đang lệch field `CanUpdate` so với 2 bản còn lại (lỗi đã biết).

**`pc-client/` là fork `moonlight-qt`** (gốc `https://github.com/moonlight-stream/moonlight-qt`, nhánh `master`, commit `141ac1a289c8d42d009eac23a48ae877c3d3ed34` lúc gộp vào — xem `decisions-log-archive.md` 2026-12-06). Track trực tiếp trong repo này (đã bỏ `.git` con + 3 submodule gốc `moonlight-common-c`/`qmdnsengine`/`SDL_GameControllerDB`, giờ là file thường), **không phải git submodule** — đơn giản hơn cho 1 operator, đổi lại không `git pull` cập nhật từ upstream được (nếu cần bản mới hơn thì clone lại rồi áp lại patch tay). License gốc **GPL-3.0** (`pc-client/LICENSE`) — chưa phát hành cho khách thật nên chưa cần xử lý, nhưng phải xem lại trước bước 6/7. Build Windows cần MSVC thật (Visual Studio + Qt kit MSVC) trên Windows hoặc qua GitHub Actions (`.github/workflows/pc-client-windows-build.yml`, trigger khi đổi file trong `pc-client/`) — không build được bằng Docker/MinGW. **Tên hiển thị với khách là "PC Cloud", không dùng "Moonlight"** (đổi 2026-12-17): file chạy `PCCloud.exe`, QSettings org/app `"PC Cloud"`, log `%TEMP%\PCCloud-*.log`. Tên nội bộ không ai nhìn thấy (`moonlight-common-c`, `moonlight-qt.pro`, `wix/Moonlight`, Id WiX) giữ nguyên để dễ đối chiếu upstream. `UpgradeCode` của `wix/Moonlight/Product.wxs` không được đổi (đổi là bản cũ không tự nâng cấp được). **Giao diện dùng style Qt Quick Controls `FluentWinUI3`, luôn ở chế độ tối** (`app/appstyle.cpp`), không dùng Material. Không `import QtQuick.Controls.Material` trong QML. `scripts/build-arch.bat` phải deploy cả `FluentWinUI3` lẫn `Fusion` (style dự phòng của nó).

## Tổ chức code trong từng module (không dồn vào 1 file)

Mỗi module vẫn là 1 `package main` duy nhất (không tách thêm `internal/` package chỉ để chia nhỏ logic nghiệp vụ), nhưng **chia nhiều file theo từng concern** — không dồn hết vào `main.go`:

- `main.go` **chỉ** làm: đọc flag, khởi tạo (mở DB, tạo manager...), đăng ký route/khởi động goroutine, rồi chạy. Không chứa handler, không chứa logic nghiệp vụ.
- Mỗi file còn lại gom hàm/kiểu của **đúng 1 concern**. Ví dụ hiện tại:
  - `pc-server` (Go cũ): `ws.go` (WebSocket + lưu message vào SQLite), `connect.go` (xác định đường Moonlight: public IP/Tailscale), `api.go` (handler HTTP `/api`), `clients.go`/`client_hosts.go`/`client_headscale.go`/`pair_attempts.go` (API client v1), `device_logs.go`, `updates.go`, `discord_login.go` + `pilot_*.go` (pilot).
  - `pc-agent`: `conn.go` (kết nối WebSocket tới server + xử lý lệnh server gửi xuống), `hostloop.go` (vòng kiểm tra/cài Sunshine), `collectloop.go` (các vòng thu thập + chế độ `-once`), `logship.go` (gửi `agent.log`), `update.go` (tự cập nhật), `restarttrigger*.go`/`crashreport.go` (tự chạy lại, báo cáo crash), `uninstall*.go` + `scripts/uninstall.ps1` (bộ gỡ), `pilot_guard*.go` (hạn pilot), `pilot_clean.go` (tự dọn sau phiên, phần xóa ở `internal/cleanup`), `pilot_tray.go`/`traypub.go` (ghi trạng thái cho tray), `outbox.go`/`pingstats.go` (kiểu dữ liệu riêng), `util.go` (tiện ích nhỏ). `sunshine/` là patch Sunshine bản pilot (`apply-pilot.py`, `pc_cloud_lease.h`).
  - `pc-simulator`: `model.go` (dữ liệu mẫu + type `venue`/`machine`), `sim.go` (vòng đời 1 máy giả lập).
- Biến dùng chung giữa các file trong cùng module (db, token, map kết nối online...) vẫn khai báo `var` ở package level — không cần bọc vào struct nếu chỉ dùng trong 1 binary, 1 tiến trình.
- Chỉ tách thành package riêng dưới `internal/` khi logic **dùng lại được giữa nhiều nơi** hoặc **cần build khác theo OS** (như `internal/collect`, `internal/hostsetup`, `internal/proto`, `internal/traystate` ở `pc-agent`) — không tách package chỉ vì file dài.
- **Ngoại lệ binary thứ 2 trong `pc-agent`: `cmd/pc-cloud-tray/`** (icon khay hệ thống, thêm 2026-12-17). Tách binary vì tray phải chạy quyền user thường còn agent chạy quyền cao nhất, và tray luôn build `-H windowsgui`. Tray chỉ đọc `pilot-status/state.json`; logic dùng chung với agent (định dạng, tính trạng thái, lọc chẩn đoán) nằm ở `internal/traystate`. Không thêm binary khác nếu không có lý do tương tự.
- `pc-server-nest` (TypeScript, không theo quy ước `package main` ở trên): chia theo domain `src/hosts`, `src/operations`, `src/updates`, `src/pilot`, `src/billing` (sổ cái, ví — `docs/payments-plan.md`), `src/web`. Use case (`*.use-case.ts`) nhận đầu vào từ WebSocket/HTTP và gọi interface; phần triển khai (`*-sqlite.ts`, `headscale-http.ts`, `sunshine-tcp.ts`) tách riêng; NestJS nối trong `src/app.ts`. Thêm/đổi route thì cập nhật Swagger ở `src/docs/` (test `docs.test.ts` bắt route bị quên). SPA React+Vite ở `web/`. Test `node --test` ở `test/`.
- Ngưỡng tham khảo: khi 1 file vượt ~300-400 dòng hoặc gộp rõ nhiều concern (vd vừa DB vừa HTTP vừa WebSocket trong cùng file) thì tách ngay, không chờ đến khi khó đọc mới tách.

## Kiến trúc

```
[pc-agent trên PC Windows] --WebSocket (agent tự kết nối RA)--> [pc-server] <-- API JSON (curl / UI sau này)
        │                                                         │
        └─ quản lý Sunshine (localhost:47990)                     └─ SQLite (./data/pcdata.db)

[Moonlight của khách] ===stream trực tiếp (UPnP/IP public hoặc Tailscale)===> [Sunshine trên PC]
```

- **Server chỉ điều phối, không nằm trên đường đi của stream.**
- Agent luôn tự kết nối ra ngoài (NAT-friendly), server không gọi ngược vào agent.
- Message: `proto.Envelope{type, agent_id, ts, data}` từ agent lên; `proto.Command{type, data}` từ server xuống.

### Mô hình kết nối khi dùng Tailscale (qua Headscale tự host)

```
                     ┌─ Headscale (control-plane, tự host) ──┐
                     │  "IP ảo của máy B là gì, key của nó?" │
[Tailscale client    │                                       │  [Tailscale client
 trên PC host]  ──── đăng ký 1 lần khi join, không ở đường stream ──── trên máy khách, nếu có]
       │                                                              │
       └──────────────── thử nối P2P trực tiếp trước ─────────────────┘
                              │
                     thất bại (CGNAT khó xuyên)
                              ▼
                   ┌─ derper (relay, tự host gần VN/SG) ─┐
                   │  chỉ dùng khi không P2P được        │
                   └──────────────────────────────────────┘
```

- **Headscale**: chỉ điều phối (trao đổi địa chỉ/key giữa các node), không chuyển tiếp dữ liệu stream.
- **derper**: lưới an toàn khi 2 máy không hole-punch P2P trực tiếp được; đặt gần VN/SG để nếu phải relay thì ping vẫn chấp nhận được.
- Mục tiêu thiết kế là P2P trực tiếp thành công trong đa số trường hợp — Headscale và derper không nằm trên đường stream khi đó. Chi tiết hạ tầng/cổng: `pc-server/headscale/README.md`.

| Agent → Server | Khi nào |
|---|---|
| `hello` | Mỗi lần kết nối: phần cứng, GPU, màn hình |
| `metrics` | 15s một lần: CPU/RAM/GPU, `idle_sec`, mạng, RTT tới server |
| `network` | Khởi động, 2h một lần, hoặc khi server yêu cầu: STUN (kiểu NAT), speedtest |
| `host.status` | 5 phút một lần, hoặc khi có lệnh: trạng thái Sunshine/Tailscale |
| `sunshine.pair.result` | Trả kết quả lệnh pair |
| `agent.log` | 2s một lần (có dòng mới): lô dòng log agent, xem `docs/design-decisions.md` "log tập trung" |
| `host.health` | 8s một lần: Sunshine API sống không, uuid/port, `PilotLeaseGate` (dùng để relay PIN, cập nhật `last_seen`, đồng bộ lease) |
| `agent.update-status` | Tiến trình tự cập nhật agent |
| `pilot.lease-ack` | Xác nhận đã cài hạn chờ hình / hạn phiên pilot trên host |
| `pilot.clean-result` | Kết quả tự dọn desktop: kết quả nào PC cũng mở lại, lỗi thì web nhắc chủ máy phần còn sót |
| `tailscale.switch-result` | Kết quả lệnh `tailscale.switch`: `switched`, `unchanged`, `busy` (có người ngồi máy, server gửi lại sau) hoặc `failed` (đã về mạng cũ) |
| `pilot.lease-error` | Không thực hiện được lệnh `pilot.lease`, kèm lý do; hai lần liên tiếp thì server dừng giữ máy và tạm ẩn PC |

| Server → Agent | |
|---|---|
| `network.test` | Test mạng ngay |
| `host.refresh` | Kiểm tra/cài/cấu hình lại Sunshine ngay |
| `sunshine.pair` | `{req_id, pin, name}`: nhập PIN Moonlight |
| `tailscale.setup` | `{auth_key, login_server}`: cài và join Tailscale |
| `tailscale.switch` | Như trên, khi PC đang cho thuê ở mạng Tailscale khác; mỗi PC một lần, chỉ gửi khi agent báo `can_switch_tailnet` |
| `agent.update` / `-approved` / `-confirmed` | Hàng đợi cập nhật agent (bản phát hành ký Ed25519) |
| `pilot.lease` | Hạn pilot (`arming` khi giữ máy, `committing` khi có hình đầu); gửi ngay khi đổi phase + đồng bộ theo `host.health` |
| `pilot.clean` | `{attempt}`: tự dọn desktop sau phiên; chỉ gửi khi agent báo `can_clean` và chủ máy bật |
| `pilot.status` | Trạng thái tài khoản/PC/phiên đang thuê cho tray (agent ghi vào `pilot-status/state.json`) |

Trước khi mở WebSocket, agent xin token riêng của máy qua `POST /api/v1/agents/enroll {agent_id, install, claim}` (`pc-agent/enroll.go` ↔ `src/hosts/agent-enroll.controller.ts`): `pending` tới khi chủ máy đăng nhập Discord trên tray, rồi `active` + token 24h (gia hạn khi còn dưới 12h, WS trả 401 thì xin lại). Không còn `AGENT_TOKEN` dùng chung.

Chỉ 6 type agent→server đầu và 4 lệnh đầu có hằng số trong `proto.go`; các type còn lại là chuỗi literal ở server (Go + Nest) và agent — đổi tên phải sửa đủ các nơi.

### Pilot (luồng thuê thử)

Kế hoạch `docs/pc-cloud-pilot-plan.md`, checklist `docs/pc-cloud-pilot-tasks.md` (C/P/A/W xong, nghiệm thu V02–V05 chưa làm), phiếu đo `docs/pilot-windows-run.md`, phần web `docs/web-plan.md`. Luồng: Discord login (agent tray/client/web) → quản trị mời vai trò → server giữ máy → agent cài hạn chờ hình → client báo hình đầu → server chốt hạn tuyệt đối → host tự ngắt (Sunshine bản vá kiểm hạn, chạy cả khi agent chết) → agent tự dọn desktop; dọn chưa sạch vẫn mở lại, chỉ khi tắt tự dọn mới chờ chủ máy xác nhận. Khi làm task pilot: cập nhật dòng **Đang làm**/ô tích trong `pc-cloud-pilot-tasks.md` cùng thay đổi.

## Lệnh thường dùng

```bash
# Server chính NestJS (Node ≥ 24)
cd pc-server-nest && cp .env.example .env   # API_TOKEN, PC_CLOUD_PROXY_SECRET, DISCORD_*... (mật khẩu admin web đầu in ở log)
docker compose up -d --build                # cổng 8080, SQLite ./data/pcdata.db
npm ci && npm run build && API_TOKEN=b npm start   # chạy tay: 127.0.0.1:8081 (không còn AGENT_TOKEN: agent tự kích hoạt)
# Test: python scripts/check.py pc-server-nest

# Agent
cd pc-agent && ./build.sh                # dist/pc-agent.exe + pc-cloud-tray.exe (đều -H windowsgui) + bản Mac
go run . -once                           # in số liệu + trạng thái Sunshine, không cài/sửa gì
go run . -server wss://<server>/ws        # không có token: agent tự xin qua POST /api/v1/agents/enroll, chủ máy kích hoạt bằng Discord trên tray (server đòi HTTPS)

# Simulator
cd pc-simulator && go run . -tokens sim-tokens.json -venues 3 -machines 10   # token từng máy cấp bằng pc-server-nest issue-agent-token.js (xem pc-server-nest/README.md)

# Kiểm tra trước khi xong việc (chạy ở từng project)
gofmt -l . && go vet ./...
GOOS=windows go vet ./...                # bắt buộc với pc-agent (có code chỉ dành cho Windows)
```

File log để debug: `C:\pc-agent\agent.log`, `sunshine-install.log`, `tailscale-install.log`.

## Code theo hệ điều hành (pc-agent)

- `internal/collect/idle_{windows,darwin,other}.go`: idle, GPU/màn hình trên macOS (`ioreg`, `system_profiler`).
- `internal/collect/gpu.go`: NVIDIA qua `nvidia-smi`; Windows qua WMI (PowerShell `Get-CimInstance`).
- `internal/hostsetup/platform_{windows,other}.go`: cài MSI, service, DPAPI. Ngoài Windows trả `unsupported`.
- `internal/hostsetup/firewall.go` (logic chung) + `firewall_windows.go` (PowerShell `NetSecurity`): rule Windows Firewall cho port stream Sunshine.
- Lệnh con trên Windows phải gọi `hideWindow(cmd)` (package `main`: `hideChild(cmd)`) để không bật cửa sổ console — agent build GUI nên lệnh con không có console chung.
- `console_{windows,other}.go`: gắn console của terminal cha khi chạy tay bản GUI.
- `cmd/pc-cloud-tray/*_windows.go`: tray Win32 (Shell_NotifyIcon, menu, TaskDialog). `icon.go`/`content.go`/`internal/traystate` là Go thuần, có UT chạy mọi OS.

## Lưu ý khi chạy server ở nhà

- Không còn dùng ngrok để lộ server ra Internet. Muốn agent ở xa kết nối vào thì tự port-forward cổng `8080` trên router, hoặc đặt sau reverse proxy/VPN riêng.
- Nếu đặt sau reverse proxy, IP thật của agent lấy từ header `X-Forwarded-For` do proxy gắn vào.
- Phép thử "vào được Sunshine từ Internet" (TCP tới `IP_public:47989`) chạy từ máy chạy server. Nếu PC host cùng mạng LAN với máy đó, kết quả phụ thuộc router có hỗ trợ NAT loopback không. Muốn biết chính xác thì test bằng Moonlight qua 4G.
- Server mở ra Internet nên **luôn đặt `API_TOKEN`**. Không commit `.env` lên git.

## Lộ trình

1. ✅ Agent thu thập số liệu + server + báo cáo
2. ✅ Agent tự cài/cấu hình Sunshine, xác định đường kết nối, pair PIN qua API
3. ⏳ Chạy thật trên PC Windows, sửa các điểm trong `docs/unverified-on-windows.md`
4. Đo đường truyền trực tiếp khách ↔ host bằng UDP (RTT, jitter, bitrate tối đa). Đã bàn, tạm hoãn
5. ⏳ Phiên thuê: khóa/mở máy, giới hạn thời gian, reset sau phiên — **pilot** (thuê thử có hạn, bàn giao máy) đã code xong, chờ nghiệm thu V02–V05 (`docs/pc-cloud-pilot-tasks.md`)
6. ⏳ Backend NestJS (`pc-server-nest`) + web quản trị: tài khoản, ví, thanh toán VietQR, tính tiền theo phút — xem `docs/web-plan.md`, `docs/payments-plan.md`; vận hành `docs/payments.md`
7. Mở rộng ra tiệm net: boot không ổ cứng (diskless), nhiều máy một IP, chia sẻ băng thông upload
