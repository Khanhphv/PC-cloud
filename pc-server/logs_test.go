package main

import (
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRecentLogs(t *testing.T) {
	var l recentLogs
	for i := 0; i < 201; i++ {
		fmt.Fprintln(&l, i)
	}
	entries := l.newestFirst()
	if len(entries) != 200 || entries[0] != "200" || entries[199] != "1" {
		t.Fatal(entries)
	}
	p := []byte(strings.Repeat("x", 5000))
	if n, _ := l.Write(p); n != 5000 || len(l.newestFirst()[0]) != 4096 {
		t.Fatal("entry size")
	}
}

func TestLogDashboard(t *testing.T) {
	old := apiToken
	defer func() { apiToken = old }()
	apiToken = "secret"
	fmt.Fprintln(&serverLogs, "<script>example</script>")
	for _, tc := range []struct {
		url, password string
		status        int
	}{{"http://example/admin/logs", "secret", 403}, {"https://example/admin/logs", "", 401}, {"https://example/admin/logs", "secret", 200}} {
		req := httptest.NewRequest("GET", tc.url, nil)
		req.SetBasicAuth("admin", tc.password)
		w := httptest.NewRecorder()
		requireTLS(logDashboard)(w, req)
		if w.Code != tc.status || strings.Contains(w.Body.String(), "&lt;script&gt;example") != (tc.status == 200) {
			t.Fatal(w.Code, w.Body.String())
		}
	}
}
