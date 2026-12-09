package main

import (
	"database/sql"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDeviceDashboard(t *testing.T) {
	oldDB, oldToken := db, apiToken
	conn, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	db = conn
	defer func() { db, apiToken = oldDB, oldToken }()
	if _, err := db.Exec(schema + "; ALTER TABLE agents ADD host_json TEXT; ALTER TABLE agents ADD connect_mode TEXT; ALTER TABLE agents ADD connect_addr TEXT"); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		configured, password string
		status               int
	}{
		{"", "", 401}, {"secret", "", 401}, {"secret", "wrong", 401}, {"secret", "secret", 200},
	} {
		apiToken = tc.configured
		req := httptest.NewRequest("GET", "/admin/devices", nil)
		req.SetBasicAuth("admin", tc.password)
		w := httptest.NewRecorder()
		deviceDashboard(w, req)
		if w.Code != tc.status || (w.Code == 200 && !strings.Contains(w.Body.String(), "Chưa có host")) {
			t.Fatalf("unexpected response %d", w.Code)
		}
	}
	if _, err := db.Exec("INSERT INTO agents(agent_id,hostname,connect_addr) VALUES('host-1','<b>PC</b>','10.0.0.1')"); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("GET", "/admin/devices", nil)
	req.SetBasicAuth("admin", "secret")
	w := httptest.NewRecorder()
	deviceDashboard(w, req)
	for _, value := range []string{"host-1", "&lt;b&gt;PC&lt;/b&gt;", "Offline", "10.0.0.1"} {
		if !strings.Contains(w.Body.String(), value) {
			t.Fatalf("missing %q", value)
		}
	}
}
