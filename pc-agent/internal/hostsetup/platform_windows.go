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

// PilotNetworkGate keeps the recovery block outside the regular firewall rule
// group. Manual service startup prevents Sunshine from starting before recovery.
func PilotNetworkGate(ctx context.Context, openUntil int64) error {
	exe, _ := sunshinePaths()
	svc, _, found := sunshineService()
	if !found {
		return errors.New("không tìm thấy service Sunshine cho pilot")
	}
	_, err := runPS(ctx, 20*time.Second, `
$ErrorActionPreference = 'Stop'
if ((Get-Service MpsSvc).Status -ne 'Running') { throw 'Windows Firewall is unavailable' }
if (@(Get-NetFirewallProfile -PolicyStore ActiveStore | Where-Object { $_.Enabled -ne 'True' }).Count -gt 0) {
    throw 'Every Windows Firewall profile must be enabled for pilot'
}
Set-Service -Name $env:PC_PILOT_SERVICE -StartupType Manual
$name = 'PCCloud-Pilot-Recovery'
$rule = Get-NetFirewallRule -Name $name -PolicyStore PersistentStore -ErrorAction SilentlyContinue
if (!$rule) {
    New-NetFirewallRule -Name $name -DisplayName $name -Direction Inbound -Action Block -Profile Any -Program $env:PC_PILOT_SUNSHINE | Out-Null
}
if ([long]$env:PC_PILOT_OPEN_UNTIL -gt 0) {
    if ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge [long]$env:PC_PILOT_OPEN_UNTIL) { throw 'Pilot lease expired before opening the network gate' }
    Disable-NetFirewallRule -Name $name -PolicyStore PersistentStore
} else {
    Enable-NetFirewallRule -Name $name -PolicyStore PersistentStore
    $effective = Get-NetFirewallRule -Name $name -PolicyStore ActiveStore
    if ($effective.Enabled -ne 'True' -or $effective.Action -ne 'Block') { throw 'Pilot recovery block is ineffective' }
}
`, "PC_PILOT_SUNSHINE="+exe, "PC_PILOT_SERVICE="+svc, "PC_PILOT_OPEN_UNTIL="+fmt.Sprint(openUntil))
	return err
}

func StartPilotRecoveryService(ctx context.Context) error {
	svc, running, found := sunshineService()
	if !found {
		return errors.New("không tìm thấy service Sunshine cho pilot")
	}
	if running {
		return nil
	}
	_, err := runPS(ctx, 45*time.Second, `$ErrorActionPreference='Stop'; Start-Service -Name $env:PC_PILOT_SERVICE`, "PC_PILOT_SERVICE="+svc)
	return err
}
