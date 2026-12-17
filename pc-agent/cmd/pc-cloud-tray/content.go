package main

import (
	"fmt"
	"strings"
	"time"

	"pc-agent/internal/traystate"
)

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
	for _, c := range st.Checks {
		if lead != "" && lead == c.Hint {
			lead = ""
		}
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
	d.Expanded = strings.Join(e, "\n")

	if st.Updated > 0 {
		ago := now.Sub(time.Unix(st.Updated, 0)).Round(time.Second)
		if ago < 0 {
			ago = 0
		}
		d.Footer = fmt.Sprintf("Agent cập nhật %s trước (%s)", ago, time.Unix(st.Updated, 0).Format("15:04:05"))
	}
	return d
}
