package hostsetup

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestSunshineInstallerOffline(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "Sunshine-Windows-AMD64-installer.msi")
	data := []byte("offline MSI fixture")
	if err := os.WriteFile(path, data, 0600); err != nil {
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
