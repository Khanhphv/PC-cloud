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
	// Bản vá pilot tự build, phát hành ở Release của repo này (không phải MSI chính hãng).
	const url = "https://github.com/Khanhphv/PC-cloud/releases/download/sunshine-pilot-v2026.1216.54335-pc1/Sunshine-pc-cloud-pilot-Windows-AMD64.msi"
	if cfg.SunshineMSI != url || cfg.SunshineSHA256 != DefaultSunshineSHA256 {
		t.Errorf("unexpected Sunshine installer: %s (SHA-256 %s)", cfg.SunshineMSI, cfg.SunshineSHA256)
	}
}

func TestHasUniqueDesktop(t *testing.T) {
	for _, c := range []struct {
		response string
		want     bool
	}{
		{`{"apps":[{"name":"Desktop"},{"name":"Game"}]}`, true},
		{`{"apps":[{"name":"Desktop"},{"name":"desktop"}]}`, false},
		{`{"apps":[{"name":"Game"}]}`, false},
		{`{}`, false},
	} {
		if got := hasUniqueDesktop([]byte(c.response)); got != c.want {
			t.Errorf("%s: got %t", c.response, got)
		}
	}
}

func TestSunshineLeaseGateAdvertisement(t *testing.T) {
	for _, tt := range []struct {
		xml  string
		want bool
	}{
		{`<root status_code="200"><uniqueid>pc</uniqueid><PcCloudLeaseGate>1</PcCloudLeaseGate></root>`, true},
		{`<root status_code="200"><uniqueid>pc</uniqueid></root>`, false},
		{`<root status_code="500"><uniqueid>pc</uniqueid><PcCloudLeaseGate>1</PcCloudLeaseGate></root>`, false},
		{`<root status_code="200"><PcCloudLeaseGate>1</PcCloudLeaseGate></root>`, false},
	} {
		_, got := sunshineIdentity(strings.NewReader(tt.xml))
		if got != tt.want {
			t.Errorf("%s: got %v", tt.xml, got)
		}
	}
}
