package traystate

import (
	"fmt"
	"regexp"
	"strings"
	"time"
)

// sensitiveWords: dòng log chứa 1 trong các từ này bị bỏ hẳn khỏi chẩn đoán (không cố cắt
// phần nhạy cảm — dễ sót). So khớp không phân biệt hoa thường.
var sensitiveWords = []string{
	"pass=", "password", "mật khẩu", "token", "authorization", "bearer",
	"auth_key", "authkey", "tskey-", "x-pc-claim", "x-pc-install", "secret", "creds",
}

var (
	longHex      = regexp.MustCompile(`[0-9a-fA-F]{24,}`)
	urlFragment  = regexp.MustCompile(`([a-zA-Z][a-zA-Z0-9+.-]*://[^\s#]+)#\S+`)
	urlQueryPart = regexp.MustCompile(`([a-zA-Z][a-zA-Z0-9+.-]*://[^\s?#]+)\?\S+`)
	// logLineStart: dòng log chuẩn của Go log (LstdFlags). Dòng không khớp là phần nối của
	// 1 lệnh log nhiều dòng (vd output lệnh con) → cùng số phận với dòng trước.
	logLineStart = regexp.MustCompile(`^\d{4}/\d{2}/\d{2} \d{2}:\d{2}:\d{2} `)
)

// SensitiveLine: dòng có thể chứa thông tin đăng nhập/token, không được đưa vào chẩn đoán.
func SensitiveLine(line string) bool {
	l := strings.ToLower(line)
	for _, w := range sensitiveWords {
		if strings.Contains(l, w) {
			return true
		}
	}
	return false
}

// Redact che phần có thể là định danh bí mật trong 1 dòng không bị SensitiveLine loại:
// chuỗi hex dài (proof/khóa), fragment và query của URL.
func Redact(line string) string {
	line = urlFragment.ReplaceAllString(line, "$1#[ẩn]")
	line = urlQueryPart.ReplaceAllString(line, "$1?[ẩn]")
	return longHex.ReplaceAllString(line, "[ẩn]")
}

// RedactLines lọc 1 loạt dòng log: bỏ dòng nhạy cảm (ghi số dòng đã bỏ), che phần còn lại.
// Dòng nối (không bắt đầu bằng timestamp) của 1 bản ghi đã bị bỏ cũng bị bỏ theo.
func RedactLines(lines []string) []string {
	out := make([]string, 0, len(lines))
	hidden := 0
	prevHidden := false
	for _, l := range lines {
		if strings.TrimSpace(l) == "" {
			continue
		}
		if SensitiveLine(l) || (prevHidden && !logLineStart.MatchString(l)) {
			hidden++
			prevHidden = true
			continue
		}
		prevHidden = false
		out = append(out, Redact(l))
	}
	if hidden > 0 {
		out = append(out, fmt.Sprintf("(đã ẩn %d dòng có thể chứa thông tin đăng nhập)", hidden))
	}
	return out
}

// safeText: chữ không phải log (chi tiết mục kiểm tra, lời khuyên) — có thể chứa nguyên văn
// lỗi từ lệnh con, nên cũng lọc như log.
func safeText(s string) string {
	if SensitiveLine(s) {
		return "(đã ẩn vì có thể chứa thông tin đăng nhập)"
	}
	return Redact(s)
}

// shortAttempt: 12 ký tự đầu, đúng dạng web và app hiện cho người dùng.
func shortAttempt(id string) string {
	if len(id) > 12 {
		return id[:12]
	}
	return id
}

// CheckMark: ký hiệu hiển thị cho mức của 1 mục kiểm tra.
func CheckMark(level string) string {
	switch level {
	case CheckOK:
		return "✔"
	case CheckWarn:
		return "⚠"
	case CheckFail:
		return "✖"
	case CheckSkip:
		return "–"
	default:
		return "…"
	}
}

// Diagnostics: văn bản người dùng sao chép gửi hỗ trợ. KHÔNG chứa Login/Manage URL (Login
// mang proof liên kết PC). logTail là các dòng cuối của agent.log, sẽ được lọc qua RedactLines.
func Diagnostics(st State, view View, logTail []string, now time.Time) string {
	var b strings.Builder
	fmt.Fprintf(&b, "PC Cloud — chẩn đoán lúc %s\n", now.Format("2006-01-02 15:04:05"))
	fmt.Fprintf(&b, "Máy: %s\n", Redact(st.Name))
	if st.AgentID != "" {
		fmt.Fprintf(&b, "Mã máy: %s\n", Redact(st.AgentID))
	}
	if st.AgentVersion != "" {
		fmt.Fprintf(&b, "Agent: %s\n", st.AgentVersion)
	}
	if st.Account != "" {
		fmt.Fprintf(&b, "Tài khoản: %s\n", st.Account)
	}
	fmt.Fprintf(&b, "Trạng thái: %s\n", safeText(view.Detail))
	if st.Attempt != "" {
		fmt.Fprintf(&b, "Mã lần kết nối: %s\n", shortAttempt(st.Attempt))
	}
	if st.Updated > 0 {
		fmt.Fprintf(&b, "Agent cập nhật lần cuối: %s\n", time.Unix(st.Updated, 0).Format("2006-01-02 15:04:05"))
	}
	if len(st.Checks) > 0 {
		b.WriteString("\nKiểm tra:\n")
		for _, c := range st.Checks {
			fmt.Fprintf(&b, "  %s %s: %s\n", CheckMark(c.Level), c.Label, safeText(c.Detail))
		}
	}
	if lines := RedactLines(logTail); len(lines) > 0 {
		b.WriteString("\nLog gần nhất (đã lọc):\n")
		for _, l := range lines {
			b.WriteString("  " + l + "\n")
		}
	}
	return b.String()
}

// TailLines lấy tối đa n dòng cuối của data (nội dung cuối file log). Dòng đầu tiên có thể bị
// cắt dở nếu data được đọc từ giữa file nên bị bỏ khi partial=true.
func TailLines(data string, n int, partial bool) []string {
	lines := strings.Split(strings.ReplaceAll(data, "\r\n", "\n"), "\n")
	if partial && len(lines) > 0 {
		lines = lines[1:]
	}
	for len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return lines
}
