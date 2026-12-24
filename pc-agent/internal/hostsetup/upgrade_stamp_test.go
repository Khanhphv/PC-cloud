package hostsetup

import (
	"os"
	"testing"
	"time"
)

func TestUpgradeStampSurvivesRestart(t *testing.T) {
	dir := t.TempDir()
	first := New(Config{Dir: dir})
	if !first.lastUpgrade().IsZero() {
		t.Fatal("chưa cài lần nào thì không có mốc")
	}
	first.markUpgrade()
	again := New(Config{Dir: dir}) // agent chạy lại sau crash
	if age := time.Since(again.lastUpgrade()); age > time.Minute {
		t.Fatalf("mất mốc cài đè sau khi khởi động lại: %v", age)
	}
	future := time.Now().Add(48 * time.Hour)
	if err := os.Chtimes(first.upgradeStamp(), future, future); err != nil {
		t.Fatal(err)
	}
	if !New(Config{Dir: dir}).lastUpgrade().IsZero() {
		t.Fatal("mốc ở tương lai phải bị bỏ qua")
	}
}
