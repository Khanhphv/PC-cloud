package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestInstallationIdentity(t *testing.T) {
	path := filepath.Join(t.TempDir(), "agent_id.txt")
	first, err := loadOrCreateID(path)
	if err != nil || first == "" {
		t.Fatal(err)
	}
	second, err := loadOrCreateID(path)
	if err != nil || first != second {
		t.Fatal("identity changed", err)
	}
	if err = os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = loadOrCreateID(path); err == nil {
		t.Fatal("accepted damaged identity")
	}
	if _, err = loadOrCreateID(filepath.Join(path, "child")); err == nil {
		t.Fatal("accepted unsaved identity")
	}
}
