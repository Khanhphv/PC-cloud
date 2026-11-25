//go:build windows

package collect

import (
	"os/exec"
	"pc-agent/internal/proto"
	"syscall"
	"unsafe"
)

var (
	user32               = syscall.NewLazyDLL("user32.dll")
	kernel32             = syscall.NewLazyDLL("kernel32.dll")
	procGetLastInputInfo = user32.NewProc("GetLastInputInfo")
	procGetTickCount     = kernel32.NewProc("GetTickCount")
)

type lastInputInfo struct {
	cbSize uint32
	dwTime uint32
}

// IdleSeconds: số giây từ lần cuối có thao tác chuột/bàn phím.
// Chỉ đúng khi agent chạy trong phiên đăng nhập của người dùng
// (KHÔNG đúng nếu chạy dạng Windows Service ở session 0).
func IdleSeconds() int64 {
	var lii lastInputInfo
	lii.cbSize = uint32(unsafe.Sizeof(lii))
	r, _, _ := procGetLastInputInfo.Call(uintptr(unsafe.Pointer(&lii)))
	if r == 0 {
		return -1
	}
	tick, _, _ := procGetTickCount.Call()
	return int64(uint32(tick)-lii.dwTime) / 1000
}

func hideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000} // CREATE_NO_WINDOW
}

// Trên Windows, GPU lấy qua nvidia-smi + WMI trong gpu.go.
func platformGPUs() ([]proto.GPUInfo, []proto.DisplayInfo) { return nil, nil }
