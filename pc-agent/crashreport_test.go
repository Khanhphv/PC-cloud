package main

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime/debug"
	"strings"
	"testing"
	"time"
)

// Chạy lại chính file test làm agent giả để có crash thật của runtime Go.
func TestCrashIsCapturedTitledAndSent(t *testing.T) {
	if dir := os.Getenv("PC_AGENT_CRASH_DIR"); dir != "" {
		captureCrashes(dir, log.New(io.Discard, "", 0))
		var list []int
		_ = list[len(dir)]
	}
	dir := t.TempDir()
	// Nhả agent-crash.txt trước khi TempDir dọn, nếu không Windows không xóa được.
	t.Cleanup(func() { _ = debug.SetCrashOutput(nil, debug.CrashOptions{}) })
	cmd := exec.Command(os.Args[0], "-test.run=TestCrashIsCapturedTitledAndSent")
	cmd.Env = append(os.Environ(), "PC_AGENT_CRASH_DIR="+dir)
	if out, err := cmd.CombinedOutput(); err == nil {
		t.Fatalf("tiến trình con phải crash:\n%s", out)
	}

	var local strings.Builder
	captureCrashes(dir, log.New(&local, "", 0))
	if !strings.Contains(local.String(), "index out of range") {
		t.Fatalf("agent.log phải có stack trace của lần chạy trước: %q", local.String())
	}

	var got crashReport
	var auth string
	status := http.StatusServiceUnavailable
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth = r.Header.Get("Authorization")
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.WriteHeader(status)
	}))
	defer server.Close()
	send := func() (bool, error) {
		return sendCrash(context.Background(), server.Client(), server.URL, "token", "pc-1", dir)
	}
	if done, err := send(); done || err == nil {
		t.Fatal("server lỗi thì phải giữ báo cáo để gửi lại")
	}
	status = http.StatusOK
	if done, err := send(); !done || err != nil {
		t.Fatalf("gửi báo cáo: %v %v", done, err)
	}
	if auth != "Bearer token" || got.AgentID != "pc-1" || got.Version != agentVersion || time.Since(time.Unix(got.At, 0)) > time.Minute {
		t.Fatalf("báo cáo sai: %q %+v", auth, got)
	}
	if !strings.Contains(got.Title, "index out of range [N]") || !strings.Contains(got.Title, "TestCrashIsCapturedTitledAndSent (crashreport_test.go)") {
		t.Fatalf("tên nhóm crash: %q", got.Title)
	}
	if done, err := send(); !done || err != nil {
		t.Fatalf("gửi xong thì không còn gì để gửi: %v %v", done, err)
	}
}

func TestNormalExitIsNotACrash(t *testing.T) {
	dir := t.TempDir()
	discard := log.New(io.Discard, "", 0)
	for range 2 { // mở, đóng, mở lại mà không crash
		keepCrash(dir, discard)
		f, err := openCrashFile(dir)
		if err != nil {
			t.Fatal(err)
		}
		f.Close()
	}
	if _, err := os.Stat(filepath.Join(dir, crashPending)); !os.IsNotExist(err) {
		t.Fatalf("thoát bình thường không được tạo báo cáo: %v", err)
	}
}

func TestCrashTitleGroupsSameLocation(t *testing.T) {
	trace := func(address, line string) string {
		return "panic: bad pointer " + address + "\n\ngoroutine 7 [running]:\nruntime.x()\n\t/go/src/runtime/a.go:1\n" +
			"pc-agent/internal/hostsetup.(*Manager).Ensure(0xc000)\n\tD:/a/pc-agent/internal/hostsetup/hostsetup.go:" + line + " +0x1\nmain.main()\n\t/x/main.go:9"
	}
	want := "panic: bad pointer N · pc-agent/internal/hostsetup.(*Manager).Ensure (hostsetup.go)"
	if a, b := crashTitle(trace("0xdead1", "10")), crashTitle(trace("0xbeef2", "20")); a != want || b != want {
		t.Fatalf("%q / %q", a, b)
	}
	if got := crashTitle("fatal error: all goroutines are asleep"); got != "fatal error: all goroutines are asleep" {
		t.Fatal(got)
	}
}

func TestRedactCrashKeepsStack(t *testing.T) {
	stack := "\ngoroutine 1 [running]:\nmain.(*enroller).Token(0xc000)\n\t/x/enroll.go:1"
	if got := redactCrash("panic: token=abcdef" + stack); strings.Contains(got, "abcdef") || !strings.HasSuffix(got, stack) {
		t.Fatalf("phải ẩn thông báo có token và giữ stack: %q", got)
	}
	if got := redactCrash("fatal error: x"); got != "fatal error: x" {
		t.Fatal(got)
	}
}
