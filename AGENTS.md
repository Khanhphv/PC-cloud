# Quy trình unit test

Mỗi thay đổi hành vi của code phải có unit test (UT) mới hoặc cập nhật UT hiện có trong cùng thay đổi.

1. Xác định hành vi cần kiểm chứng. Khi sửa lỗi, viết test tái hiện lỗi và xác nhận test fail vì đúng lỗi đó trước khi sửa. Khi thêm tính năng, kiểm tra luồng chính và các trường hợp biên hoặc lỗi có liên quan.
2. Đặt test Go trong file `*_test.go` cùng package với code cần kiểm tra. Với `pc-client`, thêm test Qt Test trong `pc-client/tests/` và đưa test vào cấu hình qmake để CI chạy.
3. Chạy test vừa viết, rồi chạy toàn bộ suite của từng module bị ảnh hưởng. Giữ UT độc lập với dịch vụ thật, mạng và thông tin đăng nhập.
4. Khi bàn giao, nêu hành vi đã được test, lệnh đã chạy và kết quả. Chỉ đánh dấu hoàn tất khi suite liên quan đã pass. Với test phụ thuộc nền tảng, dùng kết quả CI trên nền tảng đó để xác nhận. Nếu chưa chạy được, ghi rõ lệnh hoặc job còn thiếu và lý do.

Thay đổi tài liệu hoặc định dạng thuần túy không cần thêm UT. Ghi rõ lý do khi bàn giao.

## Lệnh kiểm tra

Chạy từ thư mục gốc repo. Chọn các lệnh tương ứng với module đã sửa.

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
