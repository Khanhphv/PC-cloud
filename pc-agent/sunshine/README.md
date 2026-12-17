# Sunshine bản vá pilot

Sunshine chính hãng cộng thêm cổng kiểm hạn PC Cloud. Sunshine đọc `%ProgramFiles%\PC Cloud Agent\pilot-guard.json` (agent ghi), và chỉ nhận kết nối hoặc stream của client `pc-cloud-<attempt>` khi hạn còn hiệu lực. Sunshine tự ngắt cả khi agent chết. Nó quảng bá `<PcCloudLeaseGate>1</PcCloudLeaseGate>` trong `/serverinfo`: agent báo `pilot_lease_gate` lên server, và server chỉ cấp lượt pilot cho máy có cổng này.

| File | Vai trò |
|---|---|
| `upstream.env` | Repo, tag và **commit** upstream được ghim. Build theo commit vì upstream hay xoá tag prerelease cũ |
| `apply-pilot.py` | Chèn cổng vào `src/nvhttp.cpp`, `src/rtsp.cpp`. Báo lỗi nếu anchor không khớp đúng 1 chỗ |
| `pc_cloud_lease.h` | Logic kiểm hạn (header-only) |
| `pc_cloud_lease_test.cpp`, `test_apply_pilot.py` | UT, chạy ở job CI `sunshine-patch` (`pc-cloud-ci.yml`) |

## Build và phát hành

Workflow `.github/workflows/sunshine-pilot-build.yml` chạy trên Windows. Các bước build chép từ `ci-windows.yml` của upstream: MSYS2 UCRT64, CMake/Ninja, `cpack -G WIX`, chạy `test_sunshine.exe`.

- **Thử build:** chạy Actions → *Sunshine pilot build* → *Run workflow* trên nhánh. Kết quả là artifact `sunshine-pilot-windows-x64`.
- **Phát hành:** push tag `sunshine-pilot-<SUNSHINE_TAG>-pc<N>`, ví dụ `sunshine-pilot-v2026.1216.54335-pc1`. Release gồm `Sunshine-pc-cloud-pilot-Windows-AMD64.msi`, file `.sha256` và `pilot.patch`. Sunshine theo giấy phép GPL-3.0: mã nguồn của bản build là commit upstream cộng `pilot.patch`.

MSI upstream có `MajorUpgrade AllowDowngrades="yes"` và `REINSTALLMODE=amus`, nên cài đè được lên bản chính hãng kể cả khi cùng phiên bản.

## Agent dùng bản nào

Hằng số nằm trong `pc-agent/internal/hostsetup/hostsetup.go`: `PinnedSunshineVersion`, `SunshineReleaseTag`, `DefaultSunshineSHA256`.

- **Host chưa có Sunshine:** agent cài bản vá. Nó dùng file `Sunshine-pc-cloud-pilot-Windows-AMD64.msi` cạnh `pc-agent.exe` nếu có, không thì tải theo URL ghim. Cả hai cách đều kiểm SHA256.
- **Host đang chạy Sunshine không có cổng** (bản chính hãng): agent chỉ cài đè khi PC **đã liên kết tài khoản chủ máy pilot**, tức server gửi `pilot.status` có `account`. Lý do: bản vá từ chối mọi client không có lease pilot, kể cả Moonlight riêng của chủ máy. Cài đè restart service nên stream đang chạy bị ngắt. Agent thử tối đa 1 lần mỗi giờ, tối đa 3 lần mỗi tiến trình. Hết lượt thì báo lỗi ổn định trên tray/server.
- **Khi `DefaultSunshineSHA256` còn trống** (trước release đầu tiên): agent từ chối cài MSI mặc định. `-download-sunshine` cũng fail, nên job CI `pc-agent` đỏ cho tới khi điền SHA.
- **Đóng gói bundle:** `go run . -download-sunshine <dir>` tải MSI đã ghim và kiểm SHA256. `build.sh` và CI dùng lệnh này.

## Nâng phiên bản upstream

1. Sửa `upstream.env` (tag + commit SHA đủ 40 ký tự).
2. Kiểm patch còn áp được, rồi build thử bằng `workflow_dispatch`. Nếu anchor lệch thì sửa `apply-pilot.py` và test của nó.
3. Push tag `sunshine-pilot-<tag>-pc1`.
4. Trong `hostsetup.go`, đổi `PinnedSunshineVersion` và `DefaultSunshineSHA256` (lấy từ file `.sha256` của release, không phải digest của zip artifact trong Actions). Đổi số `-pcN` trong `SunshineReleaseTag` nếu cần. Sửa `TestDefaultSunshineInstaller`.
5. Phát hành agent mới.

Lệnh kiểm patch (bước 2):

```sh
. pc-agent/sunshine/upstream.env
git init /tmp/s && git -C /tmp/s fetch --depth 1 https://github.com/$SUNSHINE_REPO.git $SUNSHINE_COMMIT && git -C /tmp/s checkout FETCH_HEAD
python3 pc-agent/sunshine/apply-pilot.py /tmp/s
```

Build lại cùng upstream (chỉ sửa patch) thì giữ `upstream.env` và push tag với `-pc<N+1>`.
