package main

import (
	"errors"
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	user32   = windows.NewLazySystemDLL("user32.dll")
	shell32  = windows.NewLazySystemDLL("shell32.dll")
	kernel32 = windows.NewLazySystemDLL("kernel32.dll")
	gdi32    = windows.NewLazySystemDLL("gdi32.dll")
	// comctl32 phải nạp SAU khi kích hoạt activation context (activateCommonControlsV6) để
	// lấy bản v6 (có TaskDialogIndirect + giao diện hiện đại), không phải bản v5 mặc định.
	comctl32 = windows.NewLazySystemDLL("comctl32.dll")

	procRegisterClassExW       = user32.NewProc("RegisterClassExW")
	procCreateWindowExW        = user32.NewProc("CreateWindowExW")
	procDefWindowProcW         = user32.NewProc("DefWindowProcW")
	procDestroyWindow          = user32.NewProc("DestroyWindow")
	procGetMessageW            = user32.NewProc("GetMessageW")
	procTranslateMessage       = user32.NewProc("TranslateMessage")
	procDispatchMessageW       = user32.NewProc("DispatchMessageW")
	procPostQuitMessage        = user32.NewProc("PostQuitMessage")
	procPostMessageW           = user32.NewProc("PostMessageW")
	procSendMessageW           = user32.NewProc("SendMessageW")
	procSetTimer               = user32.NewProc("SetTimer")
	procRegisterWindowMessageW = user32.NewProc("RegisterWindowMessageW")
	procCreatePopupMenu        = user32.NewProc("CreatePopupMenu")
	procAppendMenuW            = user32.NewProc("AppendMenuW")
	procSetMenuDefaultItem     = user32.NewProc("SetMenuDefaultItem")
	procTrackPopupMenuEx       = user32.NewProc("TrackPopupMenuEx")
	procDestroyMenu            = user32.NewProc("DestroyMenu")
	procSetForegroundWindow    = user32.NewProc("SetForegroundWindow")
	procGetCursorPos           = user32.NewProc("GetCursorPos")
	procGetSystemMetrics       = user32.NewProc("GetSystemMetrics")
	procCreateIconIndirect     = user32.NewProc("CreateIconIndirect")
	procDestroyIcon            = user32.NewProc("DestroyIcon")
	procOpenClipboard          = user32.NewProc("OpenClipboard")
	procEmptyClipboard         = user32.NewProc("EmptyClipboard")
	procSetClipboardData       = user32.NewProc("SetClipboardData")
	procCloseClipboard         = user32.NewProc("CloseClipboard")
	procMessageBoxW            = user32.NewProc("MessageBoxW")
	procSetProcessDpiAwareCtx  = user32.NewProc("SetProcessDpiAwarenessContext")
	procLoadCursorW            = user32.NewProc("LoadCursorW")

	procShellNotifyIconW = shell32.NewProc("Shell_NotifyIconW")

	procGetModuleHandleW = kernel32.NewProc("GetModuleHandleW")
	procGlobalAlloc      = kernel32.NewProc("GlobalAlloc")
	procGlobalLock       = kernel32.NewProc("GlobalLock")
	procRtlMoveMemory    = kernel32.NewProc("RtlMoveMemory")
	procGlobalUnlock     = kernel32.NewProc("GlobalUnlock")
	procGlobalFree       = kernel32.NewProc("GlobalFree")
	procCreateActCtxW    = kernel32.NewProc("CreateActCtxW")
	procActivateActCtx   = kernel32.NewProc("ActivateActCtx")

	procCreateDIBSection = gdi32.NewProc("CreateDIBSection")
	procCreateBitmap     = gdi32.NewProc("CreateBitmap")
	procDeleteObject     = gdi32.NewProc("DeleteObject")

	procTaskDialogIndirect = comctl32.NewProc("TaskDialogIndirect")
)

const (
	wmDestroy     = 0x0002
	wmClose       = 0x0010
	wmNull        = 0x0000
	wmCommand     = 0x0111
	wmTimer       = 0x0113
	wmContextMenu = 0x007B
	wmUser        = 0x0400
	wmApp         = 0x8000
	wmTrayIcon    = wmApp + 1

	ninSelect           = wmUser + 0
	ninKeySelect        = wmUser + 1
	ninBalloonUserClick = wmUser + 5

	nimAdd        = 0
	nimModify     = 1
	nimDelete     = 2
	nimSetVersion = 4

	nifMessage  = 0x01
	nifIcon     = 0x02
	nifTip      = 0x04
	nifInfo     = 0x10
	nifShowTip  = 0x80
	niifInfo    = 0x01
	niifWarning = 0x02
	niifQuiet   = 0x80 // NIIF_RESPECT_QUIET_TIME

	notifyIconVersion4 = 4

	mfString    = 0x0000
	mfGrayed    = 0x0001
	mfSeparator = 0x0800
	mfPopup     = 0x0010

	tpmReturnCmd   = 0x0100
	tpmRightButton = 0x0002
	tpmBottomAlign = 0x0020

	smCxSmIcon = 49
	smCxIcon   = 11

	cfUnicodeText = 13
	gmemMoveable  = 0x0002

	mbOK          = 0x00000000
	mbIconWarning = 0x00000030
)

type wndClassEx struct {
	size       uint32
	style      uint32
	wndProc    uintptr
	clsExtra   int32
	wndExtra   int32
	instance   windows.Handle
	icon       windows.Handle
	cursor     windows.Handle
	background windows.Handle
	menuName   *uint16
	className  *uint16
	iconSm     windows.Handle
}

type msg struct {
	hwnd    windows.HWND
	message uint32
	wParam  uintptr
	lParam  uintptr
	time    uint32
	pt      struct{ x, y int32 }
	private uint32
}

type notifyIconData struct {
	cbSize           uint32
	hWnd             windows.HWND
	uID              uint32
	uFlags           uint32
	uCallbackMessage uint32
	hIcon            windows.Handle
	szTip            [128]uint16
	dwState          uint32
	dwStateMask      uint32
	szInfo           [256]uint16
	uVersion         uint32
	szInfoTitle      [64]uint16
	dwInfoFlags      uint32
	guidItem         windows.GUID
	hBalloonIcon     windows.Handle
}

// copyUTF16 chép s vào mảng cố định, cắt bớt nếu dài, luôn kết thúc bằng 0.
func copyUTF16(dst []uint16, s string) {
	u, _ := windows.UTF16FromString(s)
	if len(u) > len(dst) {
		u = u[:len(dst)]
		u[len(u)-1] = 0
	}
	copy(dst, u)
	for i := len(u); i < len(dst); i++ {
		dst[i] = 0
	}
}

func utf16Ptr(s string) *uint16 {
	p, _ := windows.UTF16PtrFromString(s)
	return p
}

type bitmapInfoHeader struct {
	size          uint32
	width         int32
	height        int32
	planes        uint16
	bitCount      uint16
	compression   uint32
	sizeImage     uint32
	xPelsPerMeter int32
	yPelsPerMeter int32
	clrUsed       uint32
	clrImportant  uint32
}

type iconInfo struct {
	fIcon    int32
	xHotspot uint32
	yHotspot uint32
	hbmMask  windows.Handle
	hbmColor windows.Handle
}

// makeIcon tạo HICON size×size từ iconPixels (32bpp có alpha).
func makeIcon(level string, size int) (windows.Handle, error) {
	px := iconPixels(level, size)
	bi := bitmapInfoHeader{size: uint32(unsafe.Sizeof(bitmapInfoHeader{})), width: int32(size), height: -int32(size), planes: 1, bitCount: 32}
	var bits unsafe.Pointer
	color, _, err := procCreateDIBSection.Call(0, uintptr(unsafe.Pointer(&bi)), 0, uintptr(unsafe.Pointer(&bits)), 0, 0)
	if color == 0 {
		return 0, err
	}
	defer procDeleteObject.Call(color)
	copy(unsafe.Slice((*byte)(bits), len(px)), px)
	// Mask 1bpp toàn 0 (alpha của bitmap màu quyết định độ trong suốt); mỗi dòng căn 2 byte.
	maskBits := make([]byte, ((size+15)/16)*2*size)
	mask, _, err := procCreateBitmap.Call(uintptr(size), uintptr(size), 1, 1, uintptr(unsafe.Pointer(&maskBits[0])))
	if mask == 0 {
		return 0, err
	}
	defer procDeleteObject.Call(mask)
	ii := iconInfo{fIcon: 1, hbmMask: windows.Handle(mask), hbmColor: windows.Handle(color)}
	h, _, err := procCreateIconIndirect.Call(uintptr(unsafe.Pointer(&ii)))
	if h == 0 {
		return 0, err
	}
	return windows.Handle(h), nil
}

func systemMetric(i int) int {
	v, _, _ := procGetSystemMetrics.Call(uintptr(i))
	return int(v)
}

// setClipboardText ghi s vào clipboard dạng CF_UNICODETEXT.
func setClipboardText(hwnd windows.HWND, s string) error {
	u, err := windows.UTF16FromString(s)
	if err != nil {
		return err
	}
	if r, _, err := procOpenClipboard.Call(uintptr(hwnd)); r == 0 {
		return err
	}
	defer procCloseClipboard.Call()
	procEmptyClipboard.Call()
	size := uintptr(len(u) * 2)
	mem, _, err := procGlobalAlloc.Call(gmemMoveable, size)
	if mem == 0 {
		return err
	}
	p, _, err := procGlobalLock.Call(mem)
	if p == 0 {
		procGlobalFree.Call(mem)
		return err
	}
	procRtlMoveMemory.Call(p, uintptr(unsafe.Pointer(&u[0])), size)
	procGlobalUnlock.Call(mem)
	if r, _, err := procSetClipboardData.Call(cfUnicodeText, mem); r == 0 {
		procGlobalFree.Call(mem) // chỉ giải phóng khi clipboard không nhận
		return err
	}
	return nil
}

func messageBox(hwnd windows.HWND, title, text string, flags uintptr) {
	procMessageBoxW.Call(uintptr(hwnd), uintptr(unsafe.Pointer(utf16Ptr(text))), uintptr(unsafe.Pointer(utf16Ptr(title))), flags)
}

func shellOpen(hwnd windows.HWND, file, args string) {
	var a *uint16
	if args != "" {
		a = utf16Ptr(args)
	}
	_ = windows.ShellExecute(windows.Handle(hwnd), utf16Ptr("open"), utf16Ptr(file), a, nil, windows.SW_SHOWNORMAL)
}

// commonControlsManifest: yêu cầu comctl32 v6. Go không nhúng manifest vào exe nên tạo
// activation context lúc chạy từ file manifest tạm.
const commonControlsManifest = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency><dependentAssembly>
    <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>
  </dependentAssembly></dependency>
</assembly>`

type actCtx struct {
	cbSize                 uint32
	dwFlags                uint32
	lpSource               *uint16
	wProcessorArchitecture uint16
	wLangID                uint16
	lpAssemblyDirectory    *uint16
	lpResourceName         *uint16
	lpApplicationName      *uint16
	hModule                windows.Handle
}

// activateCommonControlsV6: gọi trên thread UI trước khi nạp comctl32. Lỗi thì vẫn chạy
// được (TaskDialog không có → dùng MessageBox thay).
func activateCommonControlsV6() error {
	f, err := os.CreateTemp("", "pc-cloud-tray-*.manifest")
	if err != nil {
		return err
	}
	name := f.Name()
	defer os.Remove(name)
	_, err = f.WriteString(commonControlsManifest)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	ctx := actCtx{lpSource: utf16Ptr(name)}
	ctx.cbSize = uint32(unsafe.Sizeof(ctx))
	h, _, err := procCreateActCtxW.Call(uintptr(unsafe.Pointer(&ctx)))
	if windows.Handle(h) == windows.InvalidHandle {
		return err
	}
	var cookie uintptr
	if r, _, err := procActivateActCtx.Call(h, uintptr(unsafe.Pointer(&cookie))); r == 0 {
		return err
	}
	return nil
}

// enableDPIAwareness: per-monitor v2 để icon/chữ không bị mờ trên màn hình scale >100%.
func enableDPIAwareness() {
	if procSetProcessDpiAwareCtx.Find() == nil {
		const perMonitorV2 = ^uintptr(3) // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
		procSetProcessDpiAwareCtx.Call(perMonitorV2)
	}
}

var errAlreadyRunning = errors.New("tray đã chạy")

// singleInstance: mỗi phiên đăng nhập chỉ 1 tray.
func singleInstance() error {
	_, err := windows.CreateMutex(nil, false, utf16Ptr(`Local\PCCloudTray`))
	if err == windows.ERROR_ALREADY_EXISTS {
		return errAlreadyRunning
	}
	return nil
}
