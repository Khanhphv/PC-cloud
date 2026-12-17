// pc-cloud-tray: icon khay hệ thống cho chủ máy, chạy quyền user thường trong phiên desktop.
//
// Chỉ ĐỌC trạng thái agent ghi ra `pilot-status/state.json` (cùng thư mục với exe, định dạng ở
// internal/traystate) — không nói chuyện trực tiếp với agent hay server. Thoát tray không ảnh
// hưởng agent. Là binary riêng (không gộp vào pc-agent.exe) vì phải build subsystem GUI
// (-H windowsgui) và chạy khác quyền: agent chạy quyền cao nhất, tray chạy quyền user.
//
// File:
//   - main.go, paths.go:          khởi động, đường dẫn, đọc state.json/agent.log.
//   - icon.go:                    vẽ icon trạng thái (Go thuần, test được).
//   - content.go:                 nội dung cửa sổ chi tiết (Go thuần, test được).
//   - tray_windows.go:            icon khay + menu + thông báo (Win32).
//   - dialog_windows.go:          cửa sổ "Chi tiết" (TaskDialogIndirect).
//   - win32_windows.go:           khai báo API Win32, activation context, clipboard.
//   - main_other.go:              hệ điều hành khác: báo không hỗ trợ.
package main

import (
	"flag"
	"fmt"
	"os"
)

var version = "dev"

func main() {
	v := flag.Bool("version", false, "in phiên bản")
	flag.Parse()
	if *v {
		fmt.Println(version)
		return
	}
	if err := runTray(); err != nil {
		fmt.Fprintln(os.Stderr, "pc-cloud-tray:", err)
		os.Exit(1)
	}
}
