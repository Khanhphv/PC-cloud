package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestRotateLog(t *testing.T) {
	path := filepath.Join(t.TempDir(), "agent.log")
	write := func(name, text string) {
		t.Helper()
		if err := os.WriteFile(name, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	rotateLog(path, 4) // chưa có file: không lỗi, không tạo gì
	if _, err := os.Stat(path + ".1"); !os.IsNotExist(err) {
		t.Fatalf("tạo bản cũ khi chưa có log: %v", err)
	}

	write(path, "1234")
	rotateLog(path, 4)
	if b, _ := os.ReadFile(path); string(b) != "1234" {
		t.Fatalf("log chưa quá ngưỡng phải giữ nguyên, có %q", b)
	}

	write(path+".1", "rất cũ")
	write(path, "12345")
	rotateLog(path, 4)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("log quá ngưỡng phải được đổi tên: %v", err)
	}
	if b, _ := os.ReadFile(path + ".1"); string(b) != "12345" {
		t.Fatalf("bản cũ phải là log vừa đổi tên, có %q", b)
	}
}

func TestRecentStampSurvivesRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "stamp")
	now := time.Now()
	if recent(path, time.Hour, now) {
		t.Fatal("chưa có mốc thì không phải vừa làm")
	}
	touch(path)
	if !recent(path, time.Hour, now) || recent(path, time.Hour, now.Add(2*time.Hour)) {
		t.Fatal("mốc phải còn hiệu lực trong đúng khoảng đã cho")
	}
	if recent(path, time.Hour, now.Add(-time.Hour)) {
		t.Fatal("mốc ở tương lai phải bị bỏ qua")
	}
}
