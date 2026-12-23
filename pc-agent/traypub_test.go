package main

import (
	"bytes"
	"context"
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"testing"
	"time"

	"pc-agent/internal/proto"
	"pc-agent/internal/traystate"
)

func readState(t *testing.T, dir string) traystate.State {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dir, trayStatusDir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	var st traystate.State
	if err := json.Unmarshal(b, &st); err != nil {
		t.Fatal(err)
	}
	return st
}

func TestTrayPublisherNonPilot(t *testing.T) {
	dir := t.TempDir()
	p, err := newTrayPublisher(dir, "ws://127.0.0.1:8080/ws", "", "pc-1")
	if err != nil {
		t.Fatal(err)
	}
	p.now = func() time.Time { return time.Unix(500, 0) }

	// Agent cũ (install-agent.bat) không có sẵn thư mục pilot-status: tự tạo.
	p.SetConn(traystate.ConnConnected, nil)
	st := readState(t, dir)
	if st.Pilot || st.Login != "" || st.Manage != "" || st.Terms != "" || st.Level != traystate.LevelChecking || st.Updated != 500 || st.AgentID != "pc-1" {
		t.Fatalf("state: %+v", st)
	}

	p.SetHost(proto.HostStatus{Supported: true, Hostname: "DESKTOP-9", Stage: "ready",
		Sunshine: proto.SunshineStatus{Installed: true, Running: true, APIOK: true},
		Firewall: proto.FirewallStatus{Checked: true, Open: true}})
	st = readState(t, dir)
	if st.Level != traystate.LevelReady || st.Status != "Sẵn sàng" || st.Name != "DESKTOP-9" {
		t.Fatalf("sau host status: %+v", st)
	}

	// pilot.status chỉ được áp dụng ở chế độ pilot (installKey != "").
	h := &cmdHandler{tray: p}
	raw, _ := json.Marshal(traystate.ServerStatus{Status: "Cần xử lý", Account: "x"})
	h.handle(t.Context(), proto.Command{Type: "pilot.status", Data: raw})
	if st = readState(t, dir); st.Account != "" {
		t.Fatalf("không phải pilot mà vẫn nhận pilot.status: %+v", st)
	}

	p.SetConn(traystate.ConnDisconnected, os.ErrDeadlineExceeded)
	if st = readState(t, dir); st.Level != traystate.LevelOffline {
		t.Fatalf("mất kết nối: %+v", st)
	}

	// Không còn file tạm sót lại.
	entries, _ := os.ReadDir(filepath.Join(dir, trayStatusDir))
	if len(entries) != 1 {
		t.Fatalf("thư mục còn file lạ: %v", entries)
	}
}

func TestTrayPublisherPilot(t *testing.T) {
	if _, err := newTrayPublisher(t.TempDir(), "ws://server.example/ws", "abcd", "pc-1"); err == nil {
		t.Fatal("pilot phải bắt buộc WSS")
	}
	dir := t.TempDir()
	p, err := newTrayPublisher(dir, "wss://server.example:8443/ws", "abcd", "pc-1")
	if err != nil {
		t.Fatal(err)
	}
	h := &cmdHandler{tray: p, installKey: "k"}
	raw, _ := json.Marshal(traystate.ServerStatus{Status: "Cần xử lý", Advice: "Đăng nhập Discord để liên kết PC.", Name: "PC A"})
	p.SetConn(traystate.ConnConnected, nil)
	h.handle(t.Context(), proto.Command{Type: "pilot.status", Data: raw})
	st := readState(t, dir)
	if !st.Pilot || st.Login != "https://server.example:8443/pilot/connect#abcd" || st.Manage != "https://server.example:8443/owner" ||
		st.Terms != "https://server.example:8443/terms" {
		t.Fatalf("link pilot: %+v", st)
	}
	if st.Level != traystate.LevelAttention || st.Name != "PC A" || !strings.Contains(st.Advice, "Discord") {
		t.Fatalf("trạng thái server: %+v", st)
	}
}

func TestTrayPublisherNilSafe(t *testing.T) {
	var p *trayPublisher
	p.SetConn(traystate.ConnConnected, nil) // không panic
	p.SetHost(proto.HostStatus{})
	p.run(t.Context())
}

func TestTrayPublisherReviewFixes(t *testing.T) {
	// URL không phải wss ở chế độ pilot: vẫn có publisher (agent không được dừng), chỉ thiếu link.
	dir := t.TempDir()
	p, err := newTrayPublisher(dir, "ws://server.example/ws", "abcd", "pc-1")
	if err == nil || p == nil {
		t.Fatalf("muốn publisher + lỗi, được p=%v err=%v", p, err)
	}

	// run ghi ngay lập tức, không đợi nhịp heartbeat đầu.
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	p.run(ctx)
	if st := readState(t, dir); st.Login != "" || st.Manage != "" || st.Level != traystate.LevelChecking {
		t.Fatalf("ghi lúc khởi động: %+v", st)
	}

	// Thử kết nối lại sau khi mất: giữ "mất kết nối" tới khi nối được (icon không nhấp nháy).
	p.SetConn(traystate.ConnDisconnected, nil)
	p.SetConn(traystate.ConnConnecting, nil)
	if st := readState(t, dir); st.Level != traystate.LevelOffline {
		t.Fatalf("đang thử lại phải giữ offline: %+v", st)
	}
	p.SetConn(traystate.ConnConnected, nil)
	if st := readState(t, dir); st.Level == traystate.LevelOffline {
		t.Fatalf("đã nối lại: %+v", st)
	}
}

type failWriter struct{}

func (failWriter) Write([]byte) (int, error) { return 0, os.ErrClosed }

func TestSetupLogConsoleErrorDoesNotBlockShipping(t *testing.T) {
	// Không dùng t.TempDir: setupLog giữ agent.log mở (cả SetCrashOutput) nên Windows không xóa được.
	dir, err := os.MkdirTemp("", "setuplog-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		log.SetOutput(os.Stderr)
		_ = debug.SetCrashOutput(nil, debug.CrashOptions{})
		_ = os.RemoveAll(dir) // có thể thất bại vì file còn mở — chấp nhận
	})
	var ship bytes.Buffer
	path := filepath.Join(dir, "agent.log")
	setupLog(path, failWriter{}, &ship)
	log.Print("xin chào")
	b, _ := os.ReadFile(path)
	if !strings.Contains(string(b), "xin chào") || !strings.Contains(ship.String(), "xin chào") {
		t.Fatalf("file=%q ship=%q", b, ship.String())
	}
}
