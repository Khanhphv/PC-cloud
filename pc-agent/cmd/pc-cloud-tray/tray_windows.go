package main

import (
	"log"
	"runtime"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"pc-agent/internal/traystate"
)

// ID mục menu.
const (
	cmdDetails = 10 + iota
	cmdLogin
	cmdManage
	cmdCopy
	cmdOpenFolder
	cmdExit
)

const (
	refreshTimerID = 1
	refreshEvery   = 2 * time.Second
	trayIconID     = 1
)

type trayApp struct {
	dir            string
	hwnd           windows.HWND
	taskbarCreated uint32
	tracker        traystate.Tracker
	state          *traystate.State
	view           traystate.View
	icons          map[string]windows.Handle
	iconSize       int
	added          bool
	dialogOpen     bool
	dialogHWND     windows.HWND
}

var app *trayApp // wndProc là callback C, không nhận context → dùng biến toàn cục (1 tray/process)

func runTray() error {
	runtime.LockOSThread() // mọi lệnh Win32 UI phải ở cùng 1 thread
	if err := singleInstance(); err != nil {
		if err == errAlreadyRunning {
			return nil
		}
		return err
	}
	enableDPIAwareness()
	if err := activateCommonControlsV6(); err != nil {
		log.Printf("không bật được Common Controls v6: %v", err)
	}

	app = &trayApp{dir: exeDir(), icons: map[string]windows.Handle{}}
	return app.run()
}

func (a *trayApp) run() error {
	inst, _, err := procGetModuleHandleW.Call(0)
	if inst == 0 {
		return err
	}
	instance := windows.Handle(inst)
	className := utf16Ptr("PCCloudTrayWindow")
	arrow, _, _ := procLoadCursorW.Call(0, 32512)
	wc := wndClassEx{wndProc: windows.NewCallback(wndProc), instance: instance, className: className, cursor: windows.Handle(arrow)}
	wc.size = uint32(unsafe.Sizeof(wc))
	if r, _, err := procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc))); r == 0 {
		return err
	}
	// Cửa sổ ẩn bình thường (không phải message-only) để nhận broadcast "TaskbarCreated" khi
	// Explorer khởi động lại → thêm lại icon.
	h, _, err := procCreateWindowExW.Call(0, uintptr(unsafe.Pointer(className)), uintptr(unsafe.Pointer(utf16Ptr("PC Cloud"))),
		0, 0, 0, 0, 0, 0, 0, uintptr(instance), 0)
	if h == 0 {
		return err
	}
	a.hwnd = windows.HWND(h)
	tc, _, _ := procRegisterWindowMessageW.Call(uintptr(unsafe.Pointer(utf16Ptr("TaskbarCreated"))))
	a.taskbarCreated = uint32(tc)

	a.refresh()
	procSetTimer.Call(uintptr(a.hwnd), refreshTimerID, uintptr(refreshEvery/time.Millisecond), 0)

	var m msg
	for {
		r, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(r) <= 0 {
			break
		}
		procTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}
	return nil
}

func wndProc(hwnd windows.HWND, message uint32, wParam, lParam uintptr) uintptr {
	a := app
	switch {
	case message == wmTimer && wParam == refreshTimerID:
		a.refresh()
		return 0
	case message == wmTrayIcon:
		// NOTIFYICON_VERSION_4: LOWORD(lParam) = sự kiện, wParam = tọa độ neo (x thấp, y cao).
		switch uint32(lParam & 0xffff) {
		case wmContextMenu:
			a.showMenu(int32(int16(wParam&0xffff)), int32(int16((wParam>>16)&0xffff)))
		case ninSelect, ninKeySelect, ninBalloonUserClick:
			a.showDetails()
		}
		return 0
	case a != nil && message == a.taskbarCreated && message != 0:
		a.added = false
		a.refresh()
		return 0
	case message == wmClose:
		procDestroyWindow.Call(uintptr(hwnd))
		return 0
	case message == wmDestroy:
		a.removeIcon() // hwnd còn sống ở đây; sau vòng message thì đã bị hủy
		procPostQuitMessage.Call(0)
		return 0
	}
	r, _, _ := procDefWindowProcW.Call(uintptr(hwnd), uintptr(message), wParam, lParam)
	return r
}

func (a *trayApp) icon(level string) windows.Handle {
	size := systemMetric(smCxSmIcon)
	if size <= 0 {
		size = 16
	}
	if size != a.iconSize { // DPI đổi → vẽ lại
		for _, h := range a.icons {
			procDestroyIcon.Call(uintptr(h))
		}
		a.icons, a.iconSize = map[string]windows.Handle{}, size
	}
	if h, ok := a.icons[level]; ok {
		return h
	}
	h, err := makeIcon(level, size)
	if err != nil {
		log.Printf("tạo icon: %v", err)
		return 0
	}
	a.icons[level] = h
	return h
}

func (a *trayApp) baseData() notifyIconData {
	var nid notifyIconData
	nid.cbSize = uint32(unsafe.Sizeof(nid))
	nid.hWnd = a.hwnd
	nid.uID = trayIconID
	return nid
}

// refresh đọc lại state.json, cập nhật icon/tooltip và bật thông báo nếu level đổi.
func (a *trayApp) refresh() {
	a.state = readState(statePath(a.dir))
	a.view = a.tracker.Present(a.state, time.Now())

	nid := a.baseData()
	nid.uFlags = nifMessage | nifIcon | nifTip | nifShowTip
	nid.uCallbackMessage = wmTrayIcon
	nid.hIcon = a.icon(a.view.Level)
	copyUTF16(nid.szTip[:], a.view.Tooltip)
	if !a.added {
		if r, _, _ := procShellNotifyIconW.Call(nimAdd, uintptr(unsafe.Pointer(&nid))); r == 0 {
			return // Explorer chưa sẵn sàng (vừa đăng nhập) — thử lại ở lần timer sau
		}
		nid.uVersion = notifyIconVersion4
		procShellNotifyIconW.Call(nimSetVersion, uintptr(unsafe.Pointer(&nid)))
		a.added = true
	} else {
		procShellNotifyIconW.Call(nimModify, uintptr(unsafe.Pointer(&nid)))
	}

	if n := a.tracker.Notify(a.view); n.Title != "" {
		a.balloon(n)
	}
	if a.tracker.AutoLogin(a.state, time.Now()) {
		shellOpen(a.hwnd, a.state.Login, "")
	}
}

func (a *trayApp) balloon(n traystate.Notification) {
	nid := a.baseData()
	nid.uFlags = nifInfo
	copyUTF16(nid.szInfoTitle[:], n.Title)
	copyUTF16(nid.szInfo[:], n.Text)
	nid.dwInfoFlags = niifInfo | niifQuiet
	if n.Warning {
		nid.dwInfoFlags = niifWarning | niifQuiet
	}
	procShellNotifyIconW.Call(nimModify, uintptr(unsafe.Pointer(&nid)))
}

func (a *trayApp) removeIcon() {
	if a.added {
		nid := a.baseData()
		procShellNotifyIconW.Call(nimDelete, uintptr(unsafe.Pointer(&nid)))
		a.added = false
	}
}

func appendMenu(menu uintptr, flags uintptr, id uintptr, text string) {
	var p uintptr
	if text != "" {
		p = uintptr(unsafe.Pointer(utf16Ptr(text)))
	}
	procAppendMenuW.Call(menu, flags, id, p)
}

// menuText: '&' trong tên máy/tài khoản sẽ thành phím tắt gạch chân trong menu Win32.
func menuText(s string) string { return strings.ReplaceAll(s, "&", "&&") }

func (a *trayApp) showMenu(x, y int32) {
	a.refresh()
	menu, _, _ := procCreatePopupMenu.Call()
	if menu == 0 {
		return
	}
	defer procDestroyMenu.Call(menu)
	appendMenu(menu, mfString|mfGrayed, 1, menuText(a.view.Title))
	appendMenu(menu, mfString|mfGrayed, 2, menuText(a.view.Detail))
	appendMenu(menu, mfSeparator, 0, "")
	appendMenu(menu, mfString, cmdDetails, "Xem chi tiết…")
	if a.state != nil && traystate.SafeLink(a.state.Login) {
		label := "Đăng nhập Discord"
		if a.state.NeedsLogin {
			label = "Kích hoạt PC (đăng nhập Discord)"
		} else if a.state.Account != "" {
			label = "Đăng nhập lại Discord"
		}
		appendMenu(menu, mfString, cmdLogin, label)
	}
	if a.state != nil && traystate.SafeLink(a.state.Manage) {
		appendMenu(menu, mfString, cmdManage, "Mở quản lý PC")
	}
	appendMenu(menu, mfString, cmdCopy, "Sao chép chẩn đoán")
	appendMenu(menu, mfString, cmdOpenFolder, "Mở thư mục agent")
	appendMenu(menu, mfSeparator, 0, "")
	appendMenu(menu, mfString, cmdExit, "Thoát tray (agent vẫn chạy)")
	procSetMenuDefaultItem.Call(menu, cmdDetails, 0)

	pt := struct{ x, y int32 }{x, y}
	if x == 0 && y == 0 {
		procGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
	}
	procSetForegroundWindow.Call(uintptr(a.hwnd)) // bắt buộc để menu tự đóng khi click ra ngoài
	cmd, _, _ := procTrackPopupMenuEx.Call(menu, tpmReturnCmd|tpmRightButton|tpmBottomAlign,
		uintptr(pt.x), uintptr(pt.y), uintptr(a.hwnd), 0)
	procPostMessageW.Call(uintptr(a.hwnd), wmNull, 0, 0)
	a.command(int(cmd))
}

func (a *trayApp) command(cmd int) {
	switch cmd {
	case cmdDetails:
		a.showDetails()
	case cmdLogin:
		if a.state != nil && traystate.SafeLink(a.state.Login) {
			a.tracker.StartLogin(a.state, time.Now())
			shellOpen(a.hwnd, a.state.Login, "")
			a.refresh()
		}
	case cmdManage:
		if a.state != nil && traystate.SafeLink(a.state.Manage) {
			shellOpen(a.hwnd, a.state.Manage, "")
		}
	case cmdCopy:
		a.copyDiagnostics()
	case cmdOpenFolder:
		a.openFolder()
	case cmdExit:
		procDestroyWindow.Call(uintptr(a.hwnd))
	}
}

func (a *trayApp) diagnostics() string {
	return traystate.Diagnostics(stateOrEmpty(a.state), a.view, readLogTail(logPath(a.dir)), time.Now())
}

func stateOrEmpty(st *traystate.State) traystate.State {
	if st == nil {
		return traystate.State{Name: "(chưa có dữ liệu từ agent)"}
	}
	return *st
}

// copyDiagnostics: báo kết quả bằng balloon (gọi từ menu, không có cửa sổ để hiện chữ).
func (a *trayApp) copyDiagnostics() {
	if err := setClipboardText(a.hwnd, a.diagnostics()); err != nil {
		a.balloon(traystate.Notification{Title: "PC Cloud", Text: "Không sao chép được: " + err.Error(), Warning: true})
		return
	}
	a.balloon(traystate.Notification{Title: "PC Cloud", Text: "Đã sao chép chẩn đoán (đã ẩn token và mật khẩu). Dán vào tin nhắn gửi hỗ trợ."})
}

func (a *trayApp) openFolder() {
	shellOpen(a.hwnd, "explorer.exe", `/select,"`+logPath(a.dir)+`"`)
}
