package main

import (
	"encoding/binary"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Kích thước struct Win32 trên x64 (đối chiếu SDK). Sai là Shell_NotifyIcon/CreateWindow... từ chối
// hoặc đọc lệch field.
func TestWin32StructSizes(t *testing.T) {
	if unsafe.Sizeof(uintptr(0)) != 8 {
		t.Skip("chỉ kiểm tra layout x64")
	}
	for name, got := range map[string]uintptr{
		"NOTIFYICONDATAW":  unsafe.Sizeof(notifyIconData{}),
		"WNDCLASSEXW":      unsafe.Sizeof(wndClassEx{}),
		"MSG":              unsafe.Sizeof(msg{}),
		"ACTCTXW":          unsafe.Sizeof(actCtx{}),
		"ICONINFO":         unsafe.Sizeof(iconInfo{}),
		"BITMAPINFOHEADER": unsafe.Sizeof(bitmapInfoHeader{}),
	} {
		want := map[string]uintptr{"NOTIFYICONDATAW": 976, "WNDCLASSEXW": 80, "MSG": 48, "ACTCTXW": 56, "ICONINFO": 32, "BITMAPINFOHEADER": 40}[name]
		if got != want {
			t.Errorf("%s: %d byte, muốn %d", name, got, want)
		}
	}
}

func ptrAt(b []byte, off int) uintptr { return uintptr(binary.LittleEndian.Uint64(b[off:])) }

func TestTaskDialogConfigLayout(t *testing.T) {
	if unsafe.Sizeof(uintptr(0)) != 8 {
		t.Skip("chỉ kiểm tra layout x64")
	}
	var k tdStrings
	c := dialogContent{Instruction: "Sẵn sàng", Content: "nội dung", Expanded: "máy", Footer: "chân"}
	cfg, btn := taskDialogConfig(&k, c, windows.Handle(0x1234), []dialogButton{{actCopy, "A", "mô tả"}, {actFolder, "B", ""}}, 0x5678)
	if len(cfg) != 160 || len(btn) != 24 {
		t.Fatalf("len cfg=%d btn=%d", len(cfg), len(btn))
	}
	if binary.LittleEndian.Uint32(cfg[0:]) != 160 {
		t.Error("cbSize")
	}
	if f := binary.LittleEndian.Uint32(cfg[tdcFlags:]); f&0x1 != 0 || f&tdfUseHiconMain == 0 || f&tdfUseCommandLinks == 0 {
		t.Errorf("flags %#x: phải có USE_HICON_MAIN + USE_COMMAND_LINKS, không có ENABLE_HYPERLINKS", f)
	}
	if binary.LittleEndian.Uint32(cfg[tdcDefaultButton:]) != idClose {
		t.Error("nút mặc định phải là Đóng")
	}
	if ptrAt(cfg, tdcMainIcon) != 0x1234 || ptrAt(cfg, tdcCallback) != 0x5678 {
		t.Error("icon/callback sai offset")
	}
	if binary.LittleEndian.Uint32(cfg[tdcButtonCount:]) != 2 || ptrAt(cfg, tdcButtons) != uintptr(unsafe.Pointer(&btn[0])) {
		t.Error("buttons sai offset")
	}
	if binary.LittleEndian.Uint32(btn[12:]) != actFolder {
		t.Error("TASKDIALOG_BUTTON thứ 2 phải ở byte 12")
	}
	// Mọi con trỏ chuỗi phải trỏ vào chuỗi được tdStrings giữ (không bị GC thu hồi).
	held := map[uintptr]string{}
	for _, u := range k.fixed {
		held[uintptr(unsafe.Pointer(&u[0]))] = windows.UTF16ToString(u)
	}
	for off, want := range map[int]string{tdcWindowTitle: "PC Cloud", tdcMainInstruction: "Sẵn sàng", tdcContent: "nội dung",
		tdcExpandedInfo: "máy", tdcExpandedCtrlText: "Ẩn thông tin máy", tdcCollapsedCtrl: "Thông tin máy", tdcFooter: "chân "} {
		if got, ok := held[ptrAt(cfg, off)]; !ok || got != want {
			t.Errorf("offset %d: %q (giữ=%v), muốn %q", off, got, ok, want)
		}
	}
	if got := held[ptrAt(btn, 4)]; got != "A\nmô tả" {
		t.Errorf("nhãn nút 1: %q", got)
	}

	// Chuỗi động giữ bản hiện tại + bản trước, không xóa chuỗi cấu hình.
	n := len(k.fixed)
	for i := 0; i < 100; i++ {
		k.dynamic(tdeFooter, "x")
	}
	if len(k.fixed) != n || len(k.dyn) != 1 {
		t.Errorf("chuỗi động không được làm mất chuỗi cấu hình: fixed=%d dyn=%d", len(k.fixed), len(k.dyn))
	}
}

func TestMenuText(t *testing.T) {
	if menuText("A&B · C") != "A&&B · C" {
		t.Error(menuText("A&B · C"))
	}
}
