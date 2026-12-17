package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadTokensPicksPerMachineToken(t *testing.T) {
	path := filepath.Join(t.TempDir(), "tokens.json")
	if err := os.WriteFile(path, []byte(`{"sim-tiem1-pc01":"abc"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	tokens, err := loadTokens(path)
	if err != nil {
		t.Fatal(err)
	}
	if got := tokenFor(tokens, "sim-tiem1-pc01", "fallback"); got != "abc" {
		t.Fatalf("token riêng = %q", got)
	}
	if got := tokenFor(tokens, "sim-tiem1-pc02", "fallback"); got != "fallback" {
		t.Fatalf("máy không có trong file phải dùng -token, được %q", got)
	}
}

func TestLoadTokensRejectsInvalidFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "tokens.json")
	if err := os.WriteFile(path, []byte(`[1,2]`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadTokens(path); err == nil {
		t.Fatal("file sai định dạng phải báo lỗi")
	}
	if tokens, err := loadTokens(""); err != nil || len(tokens) != 0 {
		t.Fatalf("không có -tokens: %v %v", tokens, err)
	}
}
