package main

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSyncTrayReplacesOnlyInstalledDifferentTray(t *testing.T) {
	dir := t.TempDir()
	var stops, starts int
	ctl := trayControl{
		stop:  func() error { stops++; return nil },
		start: func() error { starts++; return nil },
		sleep: func(time.Duration) {},
	}
	if changed, err := syncTray(dir, []byte("new tray"), ctl); changed || err != nil {
		t.Fatalf("chưa cài tray thì không tự cài: %v %v", changed, err)
	}
	path := filepath.Join(dir, trayFile)
	if err := os.WriteFile(path, []byte("old tray"), 0o755); err != nil {
		t.Fatal(err)
	}
	if changed, err := syncTray(dir, nil, ctl); changed || err != nil {
		t.Fatalf("bản build không nhúng tray thì bỏ qua: %v %v", changed, err)
	}
	changed, err := syncTray(dir, []byte("new tray"), ctl)
	if !changed || err != nil || stops != 1 || starts != 1 {
		t.Fatalf("phải thay tray: %v %v stop=%d start=%d", changed, err, stops, starts)
	}
	if data, _ := os.ReadFile(path); string(data) != "new tray" {
		t.Fatalf("nội dung tray: %q", data)
	}
	if _, err := os.Stat(path + ".new"); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("không được để lại file tạm")
	}
	if changed, err := syncTray(dir, []byte("new tray"), ctl); changed || err != nil || stops != 1 {
		t.Fatalf("đã đúng bản thì không dừng tray: %v %v", changed, err)
	}
}
