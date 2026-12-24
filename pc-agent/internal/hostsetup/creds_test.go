package hostsetup

import (
	"bytes"
	"log"
	"testing"
)

// TestLogCredsUsesConfiguredLogger: mật khẩu quản trị Sunshine phải ghi qua Config.CredsLog
// (cô lập theo đường ghi khỏi log tập trung gửi lên server, xem pc-agent/logship.go), không
// phải log.Default() — nếu agent lỡ gọi sai logger thì mật khẩu sẽ lọt lên server.
func TestLogCredsUsesConfiguredLogger(t *testing.T) {
	var buf bytes.Buffer
	credsLog := log.New(&buf, "", 0)
	m := &Manager{
		cfg: Config{ShowCreds: true, CredsLog: credsLog, Dir: "."},
	}
	m.creds.Store(&creds{User: "pcagent", Pass: "secret123"})
	m.logCreds(47989)
	if !bytes.Contains(buf.Bytes(), []byte("pass=secret123")) {
		t.Fatalf("mật khẩu không được ghi qua CredsLog: %q", buf.String())
	}
}

// TestLogCredsRespectsShowCreds: tắt -show-creds thì không ghi gì, kể cả qua CredsLog.
func TestLogCredsRespectsShowCreds(t *testing.T) {
	var buf bytes.Buffer
	credsLog := log.New(&buf, "", 0)
	m := &Manager{
		cfg: Config{ShowCreds: false, CredsLog: credsLog, Dir: "."},
	}
	m.creds.Store(&creds{User: "pcagent", Pass: "secret123"})
	m.logCreds(47989)
	if buf.Len() != 0 {
		t.Fatalf("không được ghi gì khi ShowCreds=false, được: %q", buf.String())
	}
}

// TestNewDefaultsCredsLog: New() phải tự gắn log.Default() khi Config.CredsLog để trống (vd
// code gọi hostsetup.New cũ chưa biết tới field này) — không được nil, gây panic khi logCreds gọi.
func TestNewDefaultsCredsLog(t *testing.T) {
	m := New(Config{})
	if m.cfg.CredsLog == nil {
		t.Fatal("CredsLog không được nil")
	}
}
