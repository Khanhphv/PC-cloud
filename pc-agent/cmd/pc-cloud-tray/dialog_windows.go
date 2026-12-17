package main

import (
	"encoding/binary"
	"runtime"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"pc-agent/internal/traystate"
)

// Hằng số TaskDialog (commctrl.h).
const (
	tdfUseHiconMain          = 0x0002
	tdfAllowDialogCancel     = 0x0008
	tdfCallbackTimer         = 0x0800
	tdfSizeToContent         = 0x01000000
	tdcbfCloseButton         = 0x0020
	tdnCreated               = 0
	tdnButtonClicked         = 2
	tdnTimer                 = 4
	tdnDestroyed             = 5
	tdmSetElementText        = wmUser + 108
	tdeContent               = 0
	tdeFooter                = 2
	tdeMainInstruction       = 3
	tdmUpdateIcon            = wmUser + 116
	tdieIconMain             = 0
	sFalse                   = 1
	btnCopy                  = 101
	btnFolder                = 102
	btnManage                = 103
	taskDialogConfigSize     = 160 // TASKDIALOGCONFIG trên x64, khai báo #pragma pack(1)
	taskDialogButtonSize     = 12  // TASKDIALOG_BUTTON: int + PCWSTR, pack(1)
	dialogRefreshEveryMillis = 2000
)

// Offset các field TASKDIALOGCONFIG (x64, pack 1) — đã đối chiếu commctrl.h, có test.
const (
	tdcCbSize           = 0
	tdcHwndParent       = 4
	tdcFlags            = 20
	tdcCommonButtons    = 24
	tdcWindowTitle      = 28
	tdcMainIcon         = 36
	tdcMainInstruction  = 44
	tdcContent          = 52
	tdcButtonCount      = 60
	tdcButtons          = 64
	tdcExpandedInfo     = 100
	tdcExpandedCtrlText = 108
	tdcCollapsedCtrl    = 116
	tdcFooter           = 132
	tdcCallback         = 140
)

// tdStrings giữ các chuỗi UTF-16 mà dialog đang tham chiếu qua con trỏ (GC không thấy con trỏ
// nằm trong []byte). Chuỗi cấu hình ban đầu giữ suốt đời dialog; chuỗi set động (TDM_SET_*)
// giữ bản hiện tại + bản ngay trước của từng phần tử.
type tdStrings struct {
	fixed [][]uint16
	dyn   map[uintptr][2][]uint16
}

func (k *tdStrings) ptr(s string) uintptr {
	u, _ := windows.UTF16FromString(s)
	k.fixed = append(k.fixed, u)
	return uintptr(unsafe.Pointer(&u[0]))
}

func (k *tdStrings) dynamic(element uintptr, s string) uintptr {
	u, _ := windows.UTF16FromString(s)
	if k.dyn == nil {
		k.dyn = map[uintptr][2][]uint16{}
	}
	k.dyn[element] = [2][]uint16{k.dyn[element][1], u}
	return uintptr(unsafe.Pointer(&u[0]))
}

type tdButton struct {
	id    int32
	label string
}

func put32(b []byte, off int, v uint32)   { binary.LittleEndian.PutUint32(b[off:], v) }
func putPtr(b []byte, off int, v uintptr) { binary.LittleEndian.PutUint64(b[off:], uint64(v)) }

// taskDialogConfig dựng TASKDIALOGCONFIG + mảng TASKDIALOG_BUTTON dạng byte (pack 1).
// Không bật TDF_ENABLE_HYPERLINKS: nội dung có lỗi nguyên văn từ lệnh con, không để `<a>` thành link.
func taskDialogConfig(k *tdStrings, c dialogContent, icon windows.Handle, buttons []tdButton, callback uintptr) (cfg, btn []byte) {
	btn = make([]byte, taskDialogButtonSize*len(buttons))
	for i, b := range buttons {
		put32(btn, i*taskDialogButtonSize, uint32(b.id))
		putPtr(btn, i*taskDialogButtonSize+4, k.ptr(b.label))
	}
	cfg = make([]byte, taskDialogConfigSize)
	put32(cfg, tdcCbSize, taskDialogConfigSize)
	putPtr(cfg, tdcHwndParent, 0)
	put32(cfg, tdcFlags, tdfUseHiconMain|tdfAllowDialogCancel|tdfCallbackTimer|tdfSizeToContent)
	put32(cfg, tdcCommonButtons, tdcbfCloseButton)
	putPtr(cfg, tdcWindowTitle, k.ptr("PC Cloud"))
	putPtr(cfg, tdcMainIcon, uintptr(icon))
	putPtr(cfg, tdcMainInstruction, k.ptr(c.Instruction))
	putPtr(cfg, tdcContent, k.ptr(c.Content))
	put32(cfg, tdcButtonCount, uint32(len(buttons)))
	if len(btn) > 0 {
		putPtr(cfg, tdcButtons, uintptr(unsafe.Pointer(&btn[0])))
	}
	if c.Expanded != "" {
		putPtr(cfg, tdcExpandedInfo, k.ptr(c.Expanded))
		putPtr(cfg, tdcExpandedCtrlText, k.ptr("Ẩn thông tin máy"))
		putPtr(cfg, tdcCollapsedCtrl, k.ptr("Thông tin máy"))
	}
	putPtr(cfg, tdcFooter, k.ptr(c.Footer+" ")) // luôn có footer để cập nhật chữ sau này
	putPtr(cfg, tdcCallback, callback)
	return cfg, btn
}

// dialogState: dữ liệu sống trong lúc dialog mở (callback C đọc qua biến toàn cục).
type dialogState struct {
	content     dialogContent
	level       string
	lastRefresh time.Time
	strs        tdStrings
	icons       []windows.Handle // mọi icon đã đưa cho dialog, hủy sau khi dialog đóng
}

var curDialog *dialogState

// showDetails mở cửa sổ "Chi tiết" (modal, tự bơm message nên icon khay vẫn cập nhật).
// Đang mở rồi thì chỉ đưa lên trước.
func (a *trayApp) showDetails() {
	if a.dialogOpen {
		if a.dialogHWND != 0 {
			procSetForegroundWindow.Call(uintptr(a.dialogHWND))
		}
		return
	}
	a.refresh()
	if procTaskDialogIndirect.Find() != nil || runtime.GOARCH != "amd64" {
		// Không có comctl32 v6 (hoặc kiến trúc chưa khai báo layout) → MessageBox đơn giản.
		c := buildDialog(a.state, a.view, time.Now())
		messageBox(a.hwnd, "PC Cloud · "+c.Instruction, c.Content+"\n\n"+c.Expanded, mbOK)
		return
	}
	a.dialogOpen = true
	d := &dialogState{content: buildDialog(a.state, a.view, time.Now()), level: a.view.Level, lastRefresh: time.Now()}
	curDialog = d
	defer func() {
		a.dialogOpen, a.dialogHWND, curDialog = false, 0, nil
		for _, h := range d.icons {
			procDestroyIcon.Call(uintptr(h))
		}
	}()

	buttons := []tdButton{{btnCopy, "Sao chép chẩn đoán"}, {btnFolder, "Mở thư mục agent"}}
	if a.state != nil && traystate.SafeLink(a.state.Manage) {
		buttons = append(buttons, tdButton{btnManage, "Mở quản lý PC"})
	}
	icon := a.bigIcon(d)
	cfg, btn := taskDialogConfig(&d.strs, d.content, icon, buttons, windows.NewCallback(taskDialogCallback))
	procTaskDialogIndirect.Call(uintptr(unsafe.Pointer(&cfg[0])), 0, 0, 0)
	runtime.KeepAlive(cfg)
	runtime.KeepAlive(btn)
	runtime.KeepAlive(d)
}

func (a *trayApp) bigIcon(d *dialogState) windows.Handle {
	size := systemMetric(smCxIcon)
	if size <= 0 {
		size = 32
	}
	h, _ := makeIcon(d.level, size)
	if h != 0 {
		d.icons = append(d.icons, h)
	}
	return h
}

func setElement(hwnd windows.HWND, d *dialogState, element uintptr, text string) {
	procSendMessageW.Call(uintptr(hwnd), tdmSetElementText, element, d.strs.dynamic(element, text))
}

func taskDialogCallback(hwnd windows.HWND, notification uint32, wParam, lParam, refData uintptr) uintptr {
	a, d := app, curDialog
	if a == nil || d == nil {
		return 0
	}
	switch notification {
	case tdnCreated:
		a.dialogHWND = hwnd
		procSetForegroundWindow.Call(uintptr(hwnd))
	case tdnDestroyed:
		a.dialogHWND = 0
	case tdnTimer:
		// Cập nhật nội dung khi trạng thái đổi (timer của TaskDialog chạy ~200ms/lần).
		if time.Since(d.lastRefresh) < dialogRefreshEveryMillis*time.Millisecond {
			return 0
		}
		d.lastRefresh = time.Now()
		c := buildDialog(a.state, a.view, time.Now())
		if c.Content != d.content.Content {
			setElement(hwnd, d, tdeContent, c.Content)
		}
		if c.Instruction != d.content.Instruction {
			setElement(hwnd, d, tdeMainInstruction, c.Instruction)
		}
		if a.view.Level != d.level {
			d.level = a.view.Level
			if icon := a.bigIcon(d); icon != 0 {
				procSendMessageW.Call(uintptr(hwnd), tdmUpdateIcon, tdieIconMain, uintptr(icon))
			}
		}
		setElement(hwnd, d, tdeFooter, c.Footer+" ")
		d.content = c
	case tdnButtonClicked:
		switch wParam {
		case btnCopy:
			msg := "Đã sao chép chẩn đoán (đã ẩn token và mật khẩu) — dán vào tin nhắn gửi hỗ trợ."
			if err := setClipboardText(hwnd, a.diagnostics()); err != nil {
				msg = "Không sao chép được: " + err.Error()
			}
			setElement(hwnd, d, tdeFooter, msg)
			d.lastRefresh = time.Now().Add(3 * time.Second) // giữ thông báo vài giây
			return sFalse
		case btnFolder:
			a.openFolder()
			return sFalse
		case btnManage:
			if a.state != nil && traystate.SafeLink(a.state.Manage) {
				shellOpen(hwnd, a.state.Manage, "")
			}
			return sFalse
		}
	}
	return 0
}
