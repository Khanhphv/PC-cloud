// Tiện ích nhỏ: log ra file, agent id, chuỗi, làm tròn số.
package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"log"
	"math"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"time"
)

func exeDir() string {
	exe, err := os.Executable()
	if err != nil {
		return "."
	}
	return filepath.Dir(exe)
}

// setupLog cấu hình log.Default() ghi ra console + agent.log + extra (shipper gửi lên server,
// xem logship.go), rồi trả về 1 logger riêng chỉ ghi console + agent.log (không qua extra) —
// dùng cho nội dung không được phép rời máy host (vd mật khẩu quản trị Sunshine, xem
// hostsetup.Config.CredsLog) mà không phải lọc bằng chuỗi ký tự, dễ bỏ sót/lọc nhầm.
//
// console là writer từ setupConsole (io.Discard khi agent chạy nền không có console). Ghi file
// trước console: io.MultiWriter dừng ở writer lỗi đầu tiên.
func setupLog(path string, console, extra io.Writer) *log.Logger {
	console = ignoreErrors{console}
	rotateLog(path, maxLogFileBytes)
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		log.SetOutput(io.MultiWriter(console, extra))
		return log.New(console, "", log.LstdFlags)
	}
	// Agent GUI chạy nền không có stderr: panic/fatal của runtime ghi thêm vào agent.log.
	_ = debug.SetCrashOutput(f, debug.CrashOptions{})
	local := io.MultiWriter(f, console)
	log.SetOutput(io.MultiWriter(local, extra))
	return log.New(local, "", log.LstdFlags)
}

// maxLogFileBytes: agent crash liên tục thì Windows mở lại mỗi phút (install-release.ps1), mỗi lần
// thêm một stack trace — không giới hạn thì agent.log đầy ổ đĩa máy chủ máy.
const maxLogFileBytes = 10 << 20

// rotateLog đổi log đã quá lớn thành <path>.1 (giữ đúng 1 bản cũ), chỉ lúc khởi động. Lỗi thì ghi
// tiếp vào file cũ: tiến trình khác (-pilot-expire) có thể đang mở file.
func rotateLog(path string, maxBytes int64) {
	if info, err := os.Stat(path); err == nil && info.Size() > maxBytes {
		_ = os.Rename(path, path+".1")
	}
}

// ignoreErrors: console có thể hỏng giữa chừng (vd `pc-agent.exe | more` rồi thoát more) —
// io.MultiWriter dừng ở writer lỗi đầu tiên nên lỗi console không được chặn file/log tập trung.
type ignoreErrors struct{ w io.Writer }

func (e ignoreErrors) Write(p []byte) (int, error) {
	_, _ = e.w.Write(p)
	return len(p), nil
}

func loadOrCreateID(path string) (string, error) {
	read := func() (string, error) {
		data, err := os.ReadFile(path)
		if err != nil {
			return "", err
		}
		id := strings.TrimSpace(string(data))
		if id == "" {
			return "", errors.New("tệp định danh PC trống")
		}
		return id, nil
	}
	id, err := read()
	if !errors.Is(err, os.ErrNotExist) {
		return id, err
	}
	var random [8]byte
	rand.Read(random[:])
	host, _ := os.Hostname()
	id = strings.ToLower(sanitize(host)) + "-" + hex.EncodeToString(random[:])
	temp, err := os.CreateTemp(filepath.Dir(path), ".agent-id-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(temp.Name())
	if _, err = temp.WriteString(id); err == nil {
		err = temp.Sync()
	}
	closeErr := temp.Close()
	if err != nil {
		return "", err
	}
	if closeErr != nil {
		return "", closeErr
	}
	// Publish only a complete ID, and never replace another process's ID.
	if err = os.Link(temp.Name(), path); err != nil && !errors.Is(err, os.ErrExist) {
		return "", err
	}
	return read()
}

func sanitize(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r < 128 && (r == '-' || r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z') {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "pc"
	}
	return b.String()
}

func splitCSV(s string) []string {
	var out []string
	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

func r1(f float64) float64 { return math.Round(f*10) / 10 }

// touch ghi mốc "vừa làm" ra file để nhớ qua lần agent khởi động lại; recent hỏi mốc đó còn mới không.
// Mốc ở tương lai (đồng hồ vừa bị chỉnh lùi) coi như không có.
func touch(path string) { _ = os.WriteFile(path, nil, 0o644) }

func recent(path string, within time.Duration, now time.Time) bool {
	info, err := os.Stat(path)
	if err != nil {
		return false
	}
	age := now.Sub(info.ModTime())
	return age > -time.Minute && age < within
}
