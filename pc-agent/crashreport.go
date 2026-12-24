// Báo cáo crash: runtime Go ghi stack trace vào agent-crash.txt lúc agent chết. Lần chạy sau chép nó vào
// agent.log rồi gửi lên server (trang Crash của quản trị). Không gửi được thì giữ lại, lần sau gửi tiếp.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"strings"
	"time"

	"pc-agent/internal/traystate"
)

const (
	crashFile    = "agent-crash.txt"         // runtime đang ghi vào
	crashPending = "agent-crash-pending.txt" // chờ gửi
	// Server nhận 16 nghìn ký tự; goroutine gây crash luôn đứng đầu nên cắt phần đuôi.
	maxCrashBytes = 16 * 1024
)

type crashReport struct {
	AgentID string `json:"agent_id"`
	Version string `json:"version"`
	Title   string `json:"title"`
	Detail  string `json:"detail"`
	At      int64  `json:"at"` // Unix giây
}

// captureCrashes giữ lại stack trace của lần chạy trước (nếu có) rồi mở file mới cho lần này. Chỉ gọi ở chế
// độ chạy thường: -pilot-expire, -once chạy song song với agent nên không được đụng file này.
func captureCrashes(dir string, local *log.Logger) {
	keepCrash(dir, local)
	f, err := openCrashFile(dir)
	if err == nil {
		err = debug.SetCrashOutput(f, debug.CrashOptions{}) // nhân bản handle, đóng f được ngay
		f.Close()
	}
	if err != nil {
		log.Printf("không bật được báo cáo crash: %v", err)
	}
}

// openCrashFile: dòng đầu là phiên bản đang chạy, vì tới lúc gửi thì agent có thể đã được cập nhật.
func openCrashFile(dir string) (*os.File, error) {
	f, err := os.OpenFile(filepath.Join(dir, crashFile), os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	if _, err := f.WriteString(agentVersion + "\n"); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

func keepCrash(dir string, local *log.Logger) {
	path := filepath.Join(dir, crashFile)
	version, trace, at, err := readCrash(path)
	if err != nil || trace == "" {
		return
	}
	// Chỉ ghi vào log trên máy: bản đầy đủ sẽ được gửi riêng.
	local.Printf("lần chạy trước (bản %s) bị crash lúc %s:\n%s", version, at.Format("2006-01-02 15:04:05"), trace)
	// Đổi tên giữ nguyên giờ sửa file, cũng là giờ crash. Còn báo cáo cũ chưa gửi được thì thay bằng cái mới.
	if err := os.Rename(path, filepath.Join(dir, crashPending)); err != nil {
		log.Printf("không giữ được báo cáo crash: %v", err)
	}
}

func readCrash(path string) (version, trace string, at time.Time, err error) {
	f, err := os.Open(path)
	if err != nil {
		return "", "", time.Time{}, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return "", "", time.Time{}, err
	}
	data, err := io.ReadAll(io.LimitReader(f, maxCrashBytes))
	version, trace, _ = strings.Cut(strings.ToValidUTF8(string(data), "?"), "\n")
	return version, strings.TrimSpace(trace), info.ModTime(), err
}

var (
	crashNumber = regexp.MustCompile(`0x[0-9a-fA-F]+|\d+`)
	crashFrame  = regexp.MustCompile(`(?m)^((?:main\.|pc-agent[./])\S*)\(.*\)\n\t(?:.*[/\\])?([^/\\\n]+\.go):\d+`)
)

// crashTitle là chuỗi để server gom các lần crash cùng chỗ: thông báo lỗi (bỏ số, vì mỗi lần một khác) và
// hàm đầu tiên thuộc code của agent.
func crashTitle(trace string) string {
	first, _, _ := strings.Cut(trace, "\n")
	title := crashNumber.ReplaceAllString(first, "N")
	if r := []rune(title); len(r) > 120 {
		title = string(r[:120])
	}
	if m := crashFrame.FindStringSubmatch(trace); m != nil {
		title += " · " + m[1] + " (" + m[2] + ")"
	}
	return title
}

// redactCrash: thông báo panic có thể chứa dữ liệu nên lọc như log. Phần stack chỉ có tên hàm và địa chỉ; lọc
// theo từ khóa ở đó sẽ mất luôn khung như enroller.Token.
func redactCrash(trace string) string {
	message, stack := trace, ""
	if i := strings.Index(trace, "\ngoroutine "); i >= 0 {
		message, stack = trace[:i], trace[i:]
	}
	return strings.Join(traystate.RedactLines(strings.Split(message, "\n")), "\n") + traystate.Redact(stack)
}

// sendCrash gửi báo cáo đang chờ. done = không còn gì để gửi (đã gửi, hoặc server nói báo cáo không hợp lệ).
func sendCrash(ctx context.Context, client *http.Client, endpoint, token, agentID, dir string) (done bool, err error) {
	path := filepath.Join(dir, crashPending)
	version, trace, at, err := readCrash(path)
	if os.IsNotExist(err) {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	trace = redactCrash(trace)
	body, err := json.Marshal(crashReport{AgentID: agentID, Version: version, Title: crashTitle(trace), Detail: trace, At: at.Unix()})
	if err != nil {
		return false, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return false, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := client.Do(req)
	if err != nil {
		return false, err
	}
	resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK, http.StatusNoContent, http.StatusBadRequest, http.StatusRequestEntityTooLarge:
		return true, os.Remove(path)
	}
	return false, fmt.Errorf("server trả %d", resp.StatusCode)
}

// reportCrash gửi báo cáo của lần chạy trước. Chờ tối đa vài giây rồi mới cho agent chạy tiếp: agent chết
// ngay khi khởi động thì gửi ở nền sẽ không bao giờ kịp.
func reportCrash(ctx context.Context, dir, agentID string, enroll *enroller, wait time.Duration) {
	if _, err := os.Stat(filepath.Join(dir, crashPending)); err != nil {
		return
	}
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		endpoint := strings.TrimSuffix(enroll.endpoint, "/enroll") + "/crashes"
		for try := 1; ; try++ {
			token, err := enroll.Token(ctx, false)
			if err != nil {
				return // agent đang dừng
			}
			done, err := sendCrash(ctx, enroll.client, endpoint, token, agentID, dir)
			if err != nil {
				log.Printf("gửi báo cáo crash: %v", err)
			}
			if done || try == 5 { // chưa được thì lần khởi động sau gửi tiếp
				return
			}
			if enroll.sleep(ctx, time.Duration(try)*time.Minute) != nil {
				return
			}
		}
	}()
	select {
	case <-finished:
	case <-time.After(wait):
	case <-ctx.Done():
	}
}
