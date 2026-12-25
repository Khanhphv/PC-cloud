package hostsetup

import (
	"fmt"
	"html"
	"regexp"
	"strings"
)

// maxPSError: số ký tự lỗi PowerShell giữ lại trong log.
const maxPSError = 500

var clixmlError = regexp.MustCompile(`(?s)<S S="Error">(.*?)</S>`)

// PSError gắn câu lỗi trong stderr của PowerShell vào err, gọn trên một dòng.
// PowerShell chạy bằng -EncodedCommand ghi stderr dạng CLIXML, phần tiến trình ("Preparing modules
// for first use") đứng trước câu lỗi thật: phải lọc ra rồi mới cắt, không thì log chỉ còn phần vô nghĩa.
func PSError(err error, stderr string) error {
	msg := stderr
	if strings.HasPrefix(strings.TrimSpace(stderr), "#< CLIXML") {
		var b strings.Builder
		for _, m := range clixmlError.FindAllStringSubmatch(stderr, -1) {
			b.WriteString(html.UnescapeString(m[1]))
		}
		msg = strings.NewReplacer("_x000D_", "\r", "_x000A_", "\n").Replace(b.String())
	}
	msg = strings.Join(strings.Fields(msg), " ")
	if msg == "" {
		return err
	}
	if r := []rune(msg); len(r) > maxPSError {
		msg = string(r[:maxPSError]) + "..."
	}
	return fmt.Errorf("%w: %s", err, msg)
}
