package hostsetup

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSunshineInstallerOffline(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, SunshineMSIName)
	data := []byte("offline MSI fixture")
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	// MSI chính hãng cũ còn sót trong thư mục agent không được dùng thay bản vá.
	if err := os.WriteFile(filepath.Join(dir, "Sunshine-Windows-AMD64-installer.msi"), []byte("stock"), 0600); err != nil {
		t.Fatal(err)
	}
	m := New(Config{Dir: dir, SunshineSHA256: fmt.Sprintf("%x", sha256.Sum256(data))})
	got, err := m.sunshineInstaller(context.Background())
	if err != nil || got != path {
		t.Fatalf("got (%q, %v), want local MSI", got, err)
	}
	if err := os.WriteFile(path, []byte("corrupt"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := m.sunshineInstaller(context.Background()); err == nil {
		t.Fatal("accepted corrupt local MSI")
	}
}

func TestSunshineInstallerNeedsPinnedDigest(t *testing.T) {
	for _, digest := range []string{"", "abc", strings.Repeat("z", 64)} {
		m := New(Config{Dir: t.TempDir()})
		m.cfg.SunshineSHA256 = digest
		if _, err := m.sunshineInstaller(context.Background()); err == nil || !strings.Contains(err.Error(), "SHA256") {
			t.Errorf("digest %q: got %v, want refusal before download", digest, err)
		}
	}
}

func TestPilotUpgradeAction(t *testing.T) {
	now := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	recent, old := now.Add(-59*time.Minute), now.Add(-time.Hour)
	for _, tt := range []struct {
		name                        string
		apiOK, gate, linked, digest bool
		tries                       int
		last                        time.Time
		want                        pilotAction
	}{
		{"stock Sunshine on linked pilot PC", true, false, true, true, 0, time.Time{}, pilotInstall},
		{"stock Sunshine, PC not linked: owner keeps own Moonlight", true, false, false, true, 0, time.Time{}, pilotNone},
		{"patched Sunshine", true, true, true, true, 0, time.Time{}, pilotNone},
		{"API down: cannot tell", false, false, true, true, 0, time.Time{}, pilotNone},
		{"SHA256 not pinned yet", true, false, true, false, 0, time.Time{}, pilotNoDigest},
		{"upgradeIfOld just installed", true, false, true, true, 0, recent, pilotNone},
		{"failed 59 minutes ago", true, false, true, true, 1, recent, pilotWait},
		{"failed an hour ago", true, false, true, true, 2, old, pilotInstall},
		{"out of tries", true, false, true, true, maxPilotTries, old, pilotGiveUp},
	} {
		if got := pilotUpgradeAction(tt.apiOK, tt.gate, tt.linked, tt.digest, tt.tries, tt.last, now); got != tt.want {
			t.Errorf("%s: got %v want %v", tt.name, got, tt.want)
		}
	}
}

func TestSetPilotLinked(t *testing.T) {
	m := New(Config{})
	if m.pilotLinked.Load() {
		t.Fatal("new manager must not be linked")
	}
	m.SetPilotLinked(true)
	if !m.pilotLinked.Load() {
		t.Fatal("SetPilotLinked(true) ignored")
	}
}
