package main

import (
	"fmt"
	"strings"
	"time"

	"pc-agent/internal/traystate"
)

// ID hành động, dùng chung cho menu và nút trong cửa sổ "Chi tiết" (> IDCLOSE của Win32).
const (
	actDetails = 100 + iota
	actLogin
	actClean
	actManage
	actCopy
	actFolder
	actTerms
	actExit
)

// menuItem: 1 dòng menu khay (logic thuần, test được ngoài Windows).
type menuItem struct {
	ID        uintptr
	Text      string
	Disabled  bool
	Separator bool
	Default   bool // in đậm: việc nên làm lúc này
	Sub       []menuItem
}

// trayMenu: việc cần làm lên đầu, mục hỗ trợ gom vào menu con.
func trayMenu(st *traystate.State, v traystate.View) []menuItem {
	items := []menuItem{{Text: v.Title, Disabled: true}, {Text: v.Detail, Disabled: true}, {Separator: true}}
	login := st != nil && traystate.SafeLink(st.Login)
	manage := traystate.ManageLink(st, false) != ""
	todo := true
	switch {
	case login && st.NeedsLogin:
		items = append(items, menuItem{ID: actLogin, Text: "Kích hoạt PC (đăng nhập Discord)", Default: true})
	case manage && v.Level == traystate.ViewCleaning && !v.Passing:
		items = append(items, menuItem{ID: actClean, Text: "Đã dọn máy, xác nhận trên web…", Default: true})
	case manage && v.Level == traystate.LevelReady && st.Enabled != nil && !*st.Enabled:
		items = append(items, menuItem{ID: actManage, Text: "Bật cho thuê trên web…", Default: true})
		manage = false
	default:
		todo = false
	}
	items = append(items, menuItem{ID: actDetails, Text: "Xem chi tiết…", Default: !todo})
	if manage {
		items = append(items, menuItem{ID: actManage, Text: "Mở trang quản lý PC"})
	}
	support := []menuItem{{ID: actCopy, Text: "Sao chép chẩn đoán"}, {ID: actFolder, Text: "Mở thư mục agent"}}
	if st != nil && traystate.SafeLink(st.Terms) {
		support = append(support, menuItem{ID: actTerms, Text: "Điều khoản sử dụng"})
	}
	if login && !st.NeedsLogin {
		label := "Đăng nhập Discord"
		if st.Account != "" {
			label = "Đăng nhập lại Discord"
		}
		support = append(support, menuItem{ID: actLogin, Text: label})
	}
	return append(items, menuItem{Text: "Hỗ trợ", Sub: support}, menuItem{Separator: true},
		menuItem{Text: versionText(st), Disabled: true}, menuItem{ID: actExit, Text: "Thoát tray (agent vẫn chạy)"})
}

// versionText: bản agent đang chạy. Tray là file riêng, lệch bản (cập nhật dở) thì hiện cả hai.
func versionText(st *traystate.State) string {
	switch {
	case st == nil || st.AgentVersion == "":
		return "Phiên bản tray " + version
	case st.AgentVersion == version:
		return "Phiên bản " + version
	}
	return "Phiên bản agent " + st.AgentVersion + " · tray " + version
}

// dialogButton: nút lệnh lớn (command link) trong cửa sổ "Chi tiết": dòng đầu là tên, dòng sau mô tả.
type dialogButton struct {
	id         int32
	label, sub string
}

func dialogButtons(st *traystate.State, v traystate.View) []dialogButton {
	var out []dialogButton
	if traystate.ManageLink(st, false) != "" {
		switch {
		case st.NeedsLogin && traystate.SafeLink(st.Login):
			out = append(out, dialogButton{actLogin, "Kích hoạt PC", "Đăng nhập Discord trên trình duyệt để gắn PC vào tài khoản của bạn"})
		case v.Level == traystate.ViewCleaning && !v.Passing:
			out = append(out, dialogButton{actClean, "Đã dọn máy, xác nhận trên web", "PC quay lại danh sách cho thuê sau khi bạn xác nhận"})
		case v.Level == traystate.LevelAttention:
			out = append(out, dialogButton{actManage, "Mở PC này trên web", "Xem lỗi và bấm Kiểm tra lại Sunshine"})
		default:
			out = append(out, dialogButton{actManage, "Mở PC này trên web", "Đặt giá, bật tắt cho thuê, xem phiên"})
		}
	}
	return append(out,
		dialogButton{actCopy, "Sao chép chẩn đoán", "Đã ẩn token và mật khẩu, dán gửi hỗ trợ"},
		dialogButton{actFolder, "Mở thư mục agent", "Xem agent.log và các file log cài đặt"})
}

// dialogContent: các phần chữ của cửa sổ "Chi tiết".
type dialogContent struct {
	Instruction string // dòng tiêu đề lớn: trạng thái
	Content     string // lời khuyên + danh sách mục kiểm tra
	Expanded    string // thông tin máy (ẩn sau nút "Thông tin máy")
	Footer      string
}

func buildDialog(st *traystate.State, v traystate.View, now time.Time) dialogContent {
	d := dialogContent{Instruction: traystate.StatusText(v.Level)}
	if st == nil {
		d.Content = "Chưa đọc được trạng thái từ PC Cloud Agent.\nNếu vừa bật máy, chờ ít phút. Nếu kéo dài, cài lại PC Cloud Agent."
		d.Footer = "Chưa có dữ liệu từ agent"
		return d
	}
	// Dòng đầu: lời khuyên, bỏ phần trạng thái đã có ở Instruction; bỏ hẳn nếu trùng gợi ý
	// của 1 mục kiểm tra bên dưới.
	lead := strings.TrimPrefix(strings.TrimPrefix(v.Detail, d.Instruction), " · ")
	if v.Level == traystate.ViewCleaning && !v.Passing {
		lead = "Phiên thuê đã kết thúc. Trước khi cho người tiếp theo thuê: đăng xuất tài khoản game, kiểm tra trình duyệt, xoá file lạ trên Desktop và Downloads."
	}
	for _, c := range st.Checks {
		if lead != "" && lead == c.Hint {
			lead = ""
		}
	}
	if r := []rune(lead); len(r) > 0 { // "còn 43 phút" → đầu câu viết hoa
		lead = strings.ToUpper(string(r[0])) + string(r[1:])
	}
	var b strings.Builder
	b.WriteString(lead)
	if len(st.Checks) > 0 {
		if lead != "" {
			b.WriteString("\n\n")
		}
		if st.Updated > 0 && now.Unix()-st.Updated > traystate.StaleAfter {
			b.WriteString("Kết quả kiểm tra lần cuối (đã cũ, agent không còn cập nhật):")
		} else {
			b.WriteString("Kiểm tra:")
		}
		for _, c := range st.Checks {
			fmt.Fprintf(&b, "\n%s  %s: %s", traystate.CheckMark(c.Level), c.Label, c.Detail)
			if c.Hint != "" && (c.Level == traystate.CheckFail || c.Level == traystate.CheckWarn) {
				fmt.Fprintf(&b, "\n      → %s", c.Hint)
			}
		}
	}
	d.Content = b.String()

	var e []string
	add := func(label, val string) {
		if val != "" {
			e = append(e, label+": "+val)
		}
	}
	add("Tên máy", st.Name)
	add("Mã máy", st.AgentID)
	add("Tài khoản chủ máy", st.Account)
	add("Phiên bản agent", st.AgentVersion)
	add("Phiên bản tray", version)
	if len(st.Attempt) > 12 {
		add("Mã lần kết nối", st.Attempt[:12])
	} else {
		add("Mã lần kết nối", st.Attempt)
	}
	d.Expanded = strings.Join(e, "\n")

	if st.Updated > 0 {
		ago := now.Sub(time.Unix(st.Updated, 0)).Round(time.Second)
		if ago < 0 {
			ago = 0
		}
		d.Footer = fmt.Sprintf("%s cập nhật %s trước (%s)", strings.TrimSpace("Agent "+st.AgentVersion), ago, time.Unix(st.Updated, 0).Format("15:04:05"))
	}
	return d
}
