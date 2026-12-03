//go:build windows

package hostsetup

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func platSupported() bool { return true }

func isElevated() bool { return windows.GetCurrentProcessToken().IsElevated() }

func programFiles() string {
	if p := os.Getenv("ProgramFiles"); p != "" {
		return p
	}
	return `C:\Program Files`
}

func sunshinePaths() (exe, confDir string) {
	base := filepath.Join(programFiles(), "Sunshine")
	return filepath.Join(base, "sunshine.exe"), filepath.Join(base, "config")
}

func tailscaleExe() string { return filepath.Join(programFiles(), "Tailscale", "tailscale.exe") }

// Tên service của Sunshine thay đổi theo phiên bản.
var sunshineServiceNames = []string{"SunshineService", "sunshinesvc", "Sunshine"}

func sunshineService() (name string, running, found bool) {
	for _, n := range sunshineServiceNames {
		cmd := exec.Command("sc.exe", "query", n)
		hideWindow(cmd)
		out, err := cmd.CombinedOutput()
		if err != nil {
			continue
		}
		return n, strings.Contains(string(out), "RUNNING"), true
	}
	return "", false, false
}

func restartService(ctx context.Context, name string) error {
	cctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, "powershell", "-NoProfile", "-NonInteractive", "-Command",
		"Restart-Service -Name '"+name+"' -Force")
	hideWindow(cmd)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("%v: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func fileVersion(path string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "powershell", "-NoProfile", "-NonInteractive", "-Command",
		"(Get-Item -LiteralPath '"+strings.ReplaceAll(path, "'", "''")+"').VersionInfo.ProductVersion")
	hideWindow(cmd)
	out, err := cmd.Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// runMSI cài MSI ở chế độ im lặng. Mã 3010/1641 = thành công nhưng cần khởi động lại.
func runMSI(ctx context.Context, msi, logPath string, props ...string) error {
	cctx, cancel := context.WithTimeout(ctx, 20*time.Minute)
	defer cancel()
	args := append([]string{"/i", msi, "/quiet", "/norestart", "/l*v", logPath}, props...)
	cmd := exec.CommandContext(cctx, "msiexec.exe", args...)
	hideWindow(cmd)
	err := cmd.Run()
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		switch ee.ExitCode() {
		case 3010, 1641:
			return nil
		case 1618:
			return errors.New("đang có một trình cài đặt khác chạy (msiexec 1618), sẽ thử lại sau")
		case 1638:
			return fmt.Errorf("msiexec 1638: đã có bản khác của sản phẩm này, cần gỡ Sunshine cũ thủ công rồi để agent cài lại (xem %s)", logPath)
		}
		return fmt.Errorf("msiexec thoát mã %d, xem %s", ee.ExitCode(), logPath)
	}
	return err
}

func hideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
}

// DPAPI: mã hóa gắn với tài khoản Windows đang chạy agent.
func protect(b []byte) ([]byte, error) {
	if len(b) == 0 {
		return nil, errors.New("rỗng")
	}
	in := windows.DataBlob{Size: uint32(len(b)), Data: &b[0]}
	var out windows.DataBlob
	if err := windows.CryptProtectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out); err != nil {
		return nil, err
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	return append([]byte(nil), unsafe.Slice(out.Data, out.Size)...), nil
}

func unprotect(b []byte) ([]byte, error) {
	if len(b) == 0 {
		return nil, errors.New("rỗng")
	}
	in := windows.DataBlob{Size: uint32(len(b)), Data: &b[0]}
	var out windows.DataBlob
	if err := windows.CryptUnprotectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out); err != nil {
		return nil, err
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	return append([]byte(nil), unsafe.Slice(out.Data, out.Size)...), nil
}
