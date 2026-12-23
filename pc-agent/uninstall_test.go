package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestUninstallValues(t *testing.T) {
	v := uninstallValues(`C:\Program Files\PC Cloud Agent`, `C:\Windows`, "1.2.3")
	want := `"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "C:\Program Files\PC Cloud Agent\uninstall.ps1"`
	if v["UninstallString"] != want || v["QuietUninstallString"] != want+" -Quiet" {
		t.Fatalf("lệnh gỡ sai: %q / %q", v["UninstallString"], v["QuietUninstallString"])
	}
	if v["DisplayName"] != "PC Cloud Agent" || v["DisplayVersion"] != "1.2.3" {
		t.Fatalf("thiếu tên hoặc phiên bản thì Settings > Apps không hiện mục này: %v", v)
	}
}

func TestWriteUninstaller(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "uninstall.ps1")
	if err := os.WriteFile(path, []byte("bản cũ"), 0o600); err != nil {
		t.Fatal(err)
	}
	for range 2 { // lần hai: nội dung đã đúng
		if err := writeUninstaller(dir); err != nil {
			t.Fatal(err)
		}
		if got, _ := os.ReadFile(path); !bytes.Equal(got, uninstallScript) {
			t.Fatal("uninstall.ps1 không đúng bản nhúng trong agent")
		}
	}
	if files, _ := os.ReadDir(dir); len(files) != 1 {
		t.Fatalf("còn file tạm: %v", files)
	}
}

// Những thứ agent tạo trên máy nằm rải ở nhiều file; đổi tên một bên mà quên bộ gỡ là để lại rác,
// nặng nhất là rule chặn Sunshine.
func TestUninstallScriptMatchesAgent(t *testing.T) {
	script := string(uninstallScript)
	if !strings.HasPrefix(script, "\ufeff") {
		t.Fatal("PowerShell 5.1 cần BOM để đọc đúng tiếng Việt")
	}
	read := func(name string) string {
		b, err := os.ReadFile(filepath.FromSlash(name))
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	for _, c := range []struct{ file, inAgent, inScript string }{
		{"uninstall.go", `Uninstall\PCCloudAgent`, `'PCCloudAgent'`},
		{"internal/hostsetup/platform_windows.go", "'PCCloud-Pilot-Recovery'", "'PCCloud-Pilot-Recovery'"},
		{"internal/hostsetup/firewall_windows.go", "-Group 'pc-agent'", "-Group 'pc-agent'"},
		{"pilot_guard_windows.go", "'pc-agent-pilot-'", "'pc-agent-pilot-*'"},
		{"scripts/apply-update.ps1", "'pc-agent-update'", "'pc-agent-update'"},
		{"scripts/install-release.ps1", "'pc-cloud-tray'", "'pc-cloud-tray'"},
		{"pilot_guard.go", `"pilot-guard.json"`, "'pilot-guard.json'"},
	} {
		if !strings.Contains(read(c.file), c.inAgent) {
			t.Errorf("%s không còn %s: sửa bộ gỡ rồi sửa test", c.file, c.inAgent)
		}
		if !strings.Contains(script, c.inScript) {
			t.Errorf("uninstall.ps1 thiếu %s", c.inScript)
		}
	}
}
