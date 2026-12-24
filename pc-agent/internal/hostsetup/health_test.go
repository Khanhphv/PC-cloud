package hostsetup

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
)

// fakeSunshine thay API quản trị (HTTPS) và /serverinfo (HTTP) bằng Sunshine bản vá đang chạy tốt.
func fakeSunshine(t *testing.T) {
	t.Helper()
	oldAPI, oldInfo := insecureClient, http.DefaultTransport
	t.Cleanup(func() { insecureClient, http.DefaultTransport = oldAPI, oldInfo })
	fake := pairTestTransport(func(r *http.Request) (*http.Response, error) {
		code, body := http.StatusOK, "{}"
		switch r.URL.Path {
		case "/api/config":
			if user, pass, _ := r.BasicAuth(); user != "user" || pass != "password" {
				code = http.StatusUnauthorized
			}
		case "/api/apps":
			body = `{"apps":[{"name":"Desktop"}]}`
		case "/serverinfo":
			body = `<root status_code="200"><uniqueid>pc</uniqueid><PcCloudLeaseGate>1</PcCloudLeaseGate></root>`
		default:
			code = http.StatusNotFound
		}
		return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	insecureClient, http.DefaultTransport = &http.Client{Transport: fake}, fake
}

func assertHealthy(t *testing.T, h Health) {
	t.Helper()
	if h.UUID != "pc" || !h.APIOK || !h.Desktop || !h.PilotLeaseGate || h.Port <= 0 {
		t.Fatalf("Sunshine chạy tốt mà health báo hỏng: %+v", h)
	}
}

// Ensure giữ m.mu hàng chục giây (quét firewall, Tailscale...). Health vẫn phải đo thật: trả struct
// rỗng làm tray báo "Cần xử lý" và applyPilotGuard từ chối lượt thuê dù Sunshine bình thường.
func TestHealthWhileEnsureHoldsLock(t *testing.T) {
	fakeSunshine(t)
	m := &Manager{}
	m.creds.Store(&creds{User: "user", Pass: "password"})
	m.mu.Lock()
	defer m.mu.Unlock()
	assertHealthy(t, m.Health(context.Background()))
}

// Agent vừa khởi động: Ensure đầu tiên chưa nạp tài khoản vào bộ nhớ.
func TestHealthBeforeFirstEnsure(t *testing.T) {
	fakeSunshine(t)
	m := New(Config{Dir: t.TempDir()})
	if err := m.saveCreds(&creds{User: "user", Pass: "password"}); err != nil {
		t.Skipf("cần DPAPI của Windows: %v", err)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	assertHealthy(t, m.Health(context.Background()))
}

func TestHealthWithoutCreds(t *testing.T) {
	fakeSunshine(t)
	if h := New(Config{Dir: t.TempDir()}).Health(context.Background()); h != (Health{}) {
		t.Fatalf("chưa có tài khoản thì không đo được: %+v", h)
	}
}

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
