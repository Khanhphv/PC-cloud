package hostsetup

import (
	"strings"
	"testing"
)

func TestSunshineUUID(t *testing.T) {
	for data, want := range map[string]string{`<root status_code="200"><uniqueid>host-a</uniqueid></root>`: "host-a", `<root status_code="503"><uniqueid>a</uniqueid></root>`: "", "<root>": "", "": ""} {
		if got := sunshineUUID(strings.NewReader(data)); got != want {
			t.Errorf("got %q want %q", got, want)
		}
	}
}

func TestDefaultSunshineInstaller(t *testing.T) {
	cfg := New(Config{}).cfg
	const url = "https://github.com/SunshineStream/Sunshine/releases/download/v2026.1210.14002/Sunshine-Windows-AMD64-installer.msi"
	const digest = "1181d3dd96c885dbeb29e93fde6a33686767c159ae8bcebdaf8073bb36a9caca"
	if cfg.SunshineMSI != url || cfg.SunshineSHA256 != digest {
		t.Errorf("unexpected Sunshine installer: %s (SHA-256 %s)", cfg.SunshineMSI, cfg.SunshineSHA256)
	}
}
