package main

import (
	"context"
	"strings"
	"testing"
	"time"

	"pc-agent/internal/hostsetup"
)

// Sunshine hỏng lúc còn phiên chưa dọn: agent phải chạy tiếp để hostLoop cài lại Sunshine, rồi dọn lại.
func TestPilotRecoveryRetriesAfterHostSetup(t *testing.T) {
	dir := t.TempDir()
	stuck := pilotGuard{Attempt: strings.Repeat("a", 32), Phase: "committing", Until: 1000, Committed: 1000}
	if err := saveGuard(dir, stuck); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	mgr := hostsetup.New(hostsetup.Config{Mode: "off", Dir: dir})
	ob := newOutbox(10)

	tries := 0
	recoverHost := func() error {
		// Lần dọn thật luôn lỗi ở đây vì không có Sunshine: guard phải còn nguyên để chặn phiên khác.
		if err := expirePilotGuard(ctx, dir, mgr); err == nil {
			t.Error("recovered without Sunshine")
		}
		if left, err := readGuard(dir); err != nil || left != stuck {
			t.Errorf("guard = %+v, %v", left, err)
		}
		// Phải chạy sau lần kiểm tra của chính lượt này, để dọn được ngay khi Sunshine vừa được sửa.
		if tries++; len(ob.q) != tries {
			t.Errorf("attempt %d ran after %d host checks", tries, len(ob.q))
		}
		if tries == 2 {
			cancel()
		}
		return context.DeadlineExceeded
	}
	refresh := make(chan struct{}, 1)
	refresh <- struct{}{}
	hostLoop(ctx, "host-1", ob, mgr, time.Hour, refresh, nil, recoverHost)
	if tries != 2 {
		t.Fatalf("recovery tried %d times, want one after each host check", tries)
	}
}
