// Agent tự chạy lại sau crash dựa vào trigger lặp mỗi phút của task pc-agent. Bộ cài mới tạo sẵn;
// máy cài từ bản cũ chỉ tự cập nhật file exe nên agent tự thêm trigger lúc khởi động.
package main

import _ "embed"

//go:embed scripts/restart-trigger.ps1
var restartTriggerScript string
