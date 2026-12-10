package main

import (
	"database/sql"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestClientDashboardDisplaysAccessAndPairing(t *testing.T) {
	t.Setenv("PC_CLOUD_AUTO_GRANT_HOSTS", "0")
	conn, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	oldDB, oldToken := db, apiToken
	db, apiToken = conn, "dashboard-test"
	t.Cleanup(func() { db, apiToken = oldDB, oldToken; conn.Close() })
	conn.SetMaxOpenConns(1)
	if _, err := db.Exec(schema); err != nil {
		t.Fatal(err)
	}
	if err := migratePairing(db); err != nil {
		t.Fatal(err)
	}
	assertPage := func(path string, want, absent []string) {
		t.Helper()
		r := httptest.NewRequest(http.MethodGet, "https://server"+path, nil)
		r.SetBasicAuth("admin", apiToken)
		w := httptest.NewRecorder()
		clientDashboard(w, r)
		if w.Code != http.StatusOK {
			t.Fatalf("status %d: %s", w.Code, w.Body.String())
		}
		body := w.Body.String()
		for _, part := range want {
			if !strings.Contains(body, part) {
				t.Errorf("missing %q", part)
			}
		}
		for _, part := range absent {
			if strings.Contains(body, part) {
				t.Errorf("unexpected %q", part)
			}
		}
	}
	assertPage("/admin/clients", []string{"Cấp quyền thủ công", "Chưa có client đăng ký.", "Chưa có lượt ghép nối."}, nil)
	if _, err := db.Exec(`
 INSERT INTO clients VALUES ('client-a','Laptop & Test',X'01',1,1,NULL),('client-b','',X'02',1,1,1);
 INSERT INTO agents(agent_id,hostname) VALUES ('host-a','Máy phòng khách'),('host-b','');
 INSERT INTO client_host_access VALUES ('client-a','host-a',1,NULL);
 INSERT INTO pair_attempts(attempt_id,client_id,agent_id,created_at,updated_at,status,moonlight_result) VALUES
 ('p1','client-a','host-a',1,1,'accepted','failed'),('p2','client-a','host-b',2,2,'relaying',NULL),
 ('p3','client-b','host-a',3,3,'unknown','paired');`); err != nil {
		t.Fatal(err)
	}
	assertPage("/admin/clients", []string{
		`<summary>1 / 2 host được cấp quyền</summary>`, `value="grant"`, `value="revoke"`,
		"Đã thu hồi client", "Đã xác nhận PIN", "Đang chuyển PIN", "Chưa xác nhận được PIN",
		"Ghép nối thất bại", "Chưa có kết quả", "Ghép nối thành công",
		`<strong>Laptop &amp; Test</strong><small>client-a</small>`,
		`<strong>Máy phòng khách</strong><small>host-a</small>`, `<strong>host-b</strong>`,
	}, []string{"Chưa có lượt ghép nối.", "<details open>"})
	r := httptest.NewRequest(http.MethodPost, "https://server/admin/clients", strings.NewReader("client=client-a&host=host-b&action=grant"))
	r.SetBasicAuth("admin", apiToken)
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	w := httptest.NewRecorder()
	clientDashboard(w, r)
	location := w.Header().Get("Location")
	if w.Code != http.StatusSeeOther || location != "/admin/clients?client=client-a#client-client-a" {
		t.Fatalf("grant response: %d %s", w.Code, location)
	}
	path, _, _ := strings.Cut(location, "#")
	assertPage(path, []string{"<details open>", "2 / 2 host được cấp quyền"}, []string{`value="grant"`})
	t.Setenv("PC_CLOUD_AUTO_GRANT_HOSTS", "1")
	assertPage(path, []string{"Cấp quyền tự động", "Được ghép nối với mọi host", "Đã thu hồi client"},
		[]string{`name="action"`, "<details open>"})
}
