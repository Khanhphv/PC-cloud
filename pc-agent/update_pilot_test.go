package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Khách vừa giữ máy hoặc tạm thoát stream thì Sunshine vẫn báo rảnh, nhưng cập nhật lúc đó sẽ làm agent khởi động
// lại giữa lúc ghép nối hoặc giữa phiên.
func TestAgentUpdateWaitsForTheRental(t *testing.T) {
	free := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`<root status_code="200"><state>SUNSHINE_SERVER_FREE</state></root>`))
	}))
	defer free.Close()
	target, _ := url.Parse(free.URL)
	port, _ := strconv.Atoi(target.Port())
	u := &agentUpdater{dir: t.TempDir(), port: port}

	soon, past := time.Now().Add(time.Minute).UnixMilli(), time.Now().Add(-time.Minute).UnixMilli()
	for _, c := range []struct {
		phase string
		until int64
		idle  bool
	}{
		{"", 0, true}, {"arming", soon, false}, {"committing", soon, false},
		{"cleaned", soon, true}, {"cleanup", soon, false},
		{"committing", past, true}, // dọn mãi không xong thì bản cập nhật có thể chính là thứ sửa được nó
	} {
		if c.phase != "" {
			if err := saveGuard(u.dir, pilotGuard{Attempt: strings.Repeat("a", 32), Phase: c.phase, Until: c.until}); err != nil {
				t.Fatal(err)
			}
		}
		if got := u.sunshineIdle(context.Background()); got != c.idle {
			t.Errorf("%s: idle = %v", c.phase, got)
		}
	}
}
