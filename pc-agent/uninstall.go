// Đăng ký bộ gỡ cài đặt: agent tự ghi uninstall.ps1 vào thư mục cài và mục "PC Cloud Agent" trong
// Settings > Apps mỗi lần khởi động. Làm ở agent thay vì ở bộ cài để máy chỉ tự cập nhật (không chạy
// lại PCCloudAgentSetup.cmd) cũng có, và số phiên bản hiện trong Settings luôn đúng bản đang chạy.
package main

import (
	"bytes"
	_ "embed"
	"os"
	"path/filepath"
)

//go:embed scripts/uninstall.ps1
var uninstallScript []byte

// uninstallKey: uninstall.ps1 xóa đúng khóa này (có test giữ hai bên khớp nhau).
const uninstallKey = `SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\PCCloudAgent`

// uninstallValues: giá trị chuỗi của mục trong Settings > Apps.
func uninstallValues(dir, systemRoot, version string) map[string]string {
	command := `"` + systemRoot + `\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "` + dir + `\uninstall.ps1"`
	return map[string]string{
		"DisplayName":          "PC Cloud Agent",
		"DisplayVersion":       version,
		"Publisher":            "PC Cloud",
		"InstallLocation":      dir,
		"UninstallString":      command,
		"QuietUninstallString": command + " -Quiet",
	}
}

// writeUninstaller chỉ ghi khi nội dung khác, qua file tạm để không bao giờ để lại script dở dang.
func writeUninstaller(dir string) error {
	path := filepath.Join(dir, "uninstall.ps1")
	if current, err := os.ReadFile(path); err == nil && bytes.Equal(current, uninstallScript) {
		return nil
	}
	tmp := path + ".new"
	if err := os.WriteFile(tmp, uninstallScript, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
