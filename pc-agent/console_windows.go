// Console khi agent build subsystem GUI (-H windowsgui): chạy nền qua Task Scheduler thì không
// bật cửa sổ console (Windows 11 còn mở hẳn 1 tab Windows Terminal); chạy tay từ cmd/PowerShell
// (vd -once, -version) thì gắn vào console của terminal cha để vẫn thấy output.
package main

import (
	"io"
	"os"
	"os/exec"
	"syscall"

	"golang.org/x/sys/windows"
)

const attachParentProcess = ^uint32(0) // ATTACH_PARENT_PROCESS = (DWORD)-1

var procAttachConsole = windows.NewLazySystemDLL("kernel32.dll").NewProc("AttachConsole")

func usableHandle(f *os.File) bool {
	if f == nil {
		return false
	}
	t, err := windows.GetFileType(windows.Handle(f.Fd()))
	return err == nil && t != windows.FILE_TYPE_UNKNOWN
}

// setupConsole trả writer cho output console: stdout có sẵn (build console, hoặc bị redirect
// vào file/pipe) → dùng luôn; không có → thử gắn console của tiến trình cha; vẫn không có
// (chạy từ Task Scheduler) → io.Discard. Không bao giờ trả writer lỗi — io.MultiWriter dừng
// ở writer lỗi đầu tiên, sẽ làm mất luôn agent.log phía sau.
func setupConsole() io.Writer {
	if usableHandle(os.Stdout) {
		if !usableHandle(os.Stderr) {
			os.Stderr = os.Stdout
		}
		return os.Stdout
	}
	if r, _, _ := procAttachConsole.Call(uintptr(attachParentProcess)); r != 0 {
		if f, err := os.OpenFile("CONOUT$", os.O_WRONLY, 0); err == nil {
			os.Stdout, os.Stderr = f, f
			return f
		}
	}
	return io.Discard
}

// hideChild: lệnh con không bật cửa sổ console (agent GUI không có console để lệnh con dùng chung).
func hideChild(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
}
