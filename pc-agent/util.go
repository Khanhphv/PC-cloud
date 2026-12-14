// Tiện ích nhỏ: log ra file, agent id, chuỗi, làm tròn số.
package main

import (
	"crypto/rand"
	"encoding/hex"
	"io"
	"log"
	"math"
	"os"
	"path/filepath"
	"strings"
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
func setupLog(path string, extra io.Writer) *log.Logger {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return log.Default()
	}
	local := io.MultiWriter(os.Stdout, f)
	log.SetOutput(io.MultiWriter(local, extra))
	return log.New(local, "", log.LstdFlags)
}

func loadOrCreateID(path string) string {
	if b, err := os.ReadFile(path); err == nil {
		if id := strings.TrimSpace(string(b)); id != "" {
			return id
		}
	}
	buf := make([]byte, 8)
	_, _ = rand.Read(buf)
	host, _ := os.Hostname()
	id := strings.ToLower(sanitize(host)) + "-" + hex.EncodeToString(buf)
	_ = os.WriteFile(path, []byte(id), 0o644)
	return id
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
