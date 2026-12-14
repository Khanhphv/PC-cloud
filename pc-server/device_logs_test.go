package main

import (
	"database/sql"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func openDeviceLogTestDB(t *testing.T) {
	t.Helper()
	conn, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	old := db
	db = conn
	t.Cleanup(func() { db = old; conn.Close() })
	if _, err := db.Exec(schema); err != nil {
		t.Fatal(err)
	}
}

// TestInsertDeviceLogsTrimsOldLines: bảo đảm 1 thiết bị log liên tục không làm bảng phình
// vô hạn — chỉ giữ tối đa maxDeviceLogLines dòng gần nhất.
func TestInsertDeviceLogsTrimsOldLines(t *testing.T) {
	openDeviceLogTestDB(t)
	lines := make([]string, maxDeviceLogLines+50)
	for i := range lines {
		lines[i] = "dòng"
	}
	if err := insertDeviceLogs("agent", "a1", lines); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM device_logs WHERE source='agent' AND device_id='a1'`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != maxDeviceLogLines {
		t.Fatalf("còn lại %d dòng, muốn đúng %d", n, maxDeviceLogLines)
	}
}

// TestInsertDeviceLogsSeparatesDevices: trim của 1 thiết bị không đụng vào log thiết bị khác,
// và log 'agent' với 'client' trùng device_id vẫn tách biệt.
func TestInsertDeviceLogsSeparatesDevices(t *testing.T) {
	openDeviceLogTestDB(t)
	if err := insertDeviceLogs("agent", "same-id", []string{"a1", "a2"}); err != nil {
		t.Fatal(err)
	}
	if err := insertDeviceLogs("client", "same-id", []string{"c1"}); err != nil {
		t.Fatal(err)
	}
	agentLines, err := recentDeviceLogs("agent", "same-id", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(agentLines) != 2 {
		t.Fatalf("agent lines = %v", agentLines)
	}
	clientLines, err := recentDeviceLogs("client", "same-id", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(clientLines) != 1 || clientLines[0] != "c1" {
		t.Fatalf("client lines = %v", clientLines)
	}
}

// TestRecentDeviceLogsNewestFirst: dòng mới nhất phải ở đầu kết quả.
func TestRecentDeviceLogsNewestFirst(t *testing.T) {
	openDeviceLogTestDB(t)
	if err := insertDeviceLogs("agent", "a1", []string{"dòng 1", "dòng 2", "dòng 3"}); err != nil {
		t.Fatal(err)
	}
	got, err := recentDeviceLogs("agent", "a1", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 || got[0] != "dòng 3" || got[2] != "dòng 1" {
		t.Fatalf("thứ tự sai: %v", got)
	}
}

// TestInsertDeviceLogsCapsLineLength: 1 dòng log quá dài (vd lỗi lặp vô hạn dồn chữ) không
// được phép phình bảng SQLite quá mức.
func TestInsertDeviceLogsCapsLineLength(t *testing.T) {
	openDeviceLogTestDB(t)
	long := strings.Repeat("x", maxDeviceLogLineLen+500)
	if err := insertDeviceLogs("agent", "a1", []string{long}); err != nil {
		t.Fatal(err)
	}
	got, err := recentDeviceLogs("agent", "a1", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || len(got[0]) != maxDeviceLogLineLen {
		t.Fatalf("độ dài dòng lưu = %d, muốn %d", len(got[0]), maxDeviceLogLineLen)
	}
}

// TestPostClientLogsRequiresAuth: không có token thiết bị hợp lệ thì 401, không ghi gì.
func TestPostClientLogsRequiresAuth(t *testing.T) {
	openDeviceLogTestDB(t)
	r := httptest.NewRequest("POST", "https://server/api/v1/clients/logs", strings.NewReader(`{"lines":["x"]}`))
	w := httptest.NewRecorder()
	postClientLogs(w, r)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, muốn 401", w.Code)
	}
}

// TestPostClientLogsStoresLines: client đã enroll gửi log thì lưu đúng vào device_logs với
// source='client' và device_id = client_id (không tin giá trị nào khác trong body).
func TestPostClientLogsStoresLines(t *testing.T) {
	openDeviceLogTestDB(t)
	if err := migratePairing(db); err != nil {
		t.Fatal(err)
	}
	const clientID = "12345678-1234-4123-8123-123456789012"
	token := strings.Repeat("ab", 32)
	hash, _ := deviceHash(&http.Request{Header: http.Header{"Authorization": []string{"Bearer " + token}}})
	if _, err := db.Exec(`INSERT INTO clients(client_id,name,token_hash,created_at,last_seen) VALUES(?,?,?,unixepoch(),unixepoch())`,
		clientID, "PC", hash); err != nil {
		t.Fatal(err)
	}

	r := httptest.NewRequest("POST", "https://server/api/v1/clients/logs", strings.NewReader(`{"lines":["dòng 1","dòng 2"]}`))
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	postClientLogs(w, r)
	if w.Code != http.StatusNoContent {
		t.Fatalf("status = %d, muốn 204", w.Code)
	}
	got, err := recentDeviceLogs("client", clientID, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("lines = %v", got)
	}
}

// TestPostClientLogsCapsLinesPerRequest: 1 request gửi quá nhiều dòng bị từ chối thẳng (413),
// không lưu dòng nào — tránh client hiểu sai là server đã nhận hết rồi mất dòng không biết.
func TestPostClientLogsCapsLinesPerRequest(t *testing.T) {
	openDeviceLogTestDB(t)
	if err := migratePairing(db); err != nil {
		t.Fatal(err)
	}
	const clientID = "12345678-1234-4123-8123-123456789012"
	token := strings.Repeat("cd", 32)
	hash, _ := deviceHash(&http.Request{Header: http.Header{"Authorization": []string{"Bearer " + token}}})
	if _, err := db.Exec(`INSERT INTO clients(client_id,name,token_hash,created_at,last_seen) VALUES(?,?,?,unixepoch(),unixepoch())`,
		clientID, "PC", hash); err != nil {
		t.Fatal(err)
	}
	var sb strings.Builder
	sb.WriteString(`{"lines":[`)
	for i := 0; i < 1000; i++ {
		if i > 0 {
			sb.WriteString(",")
		}
		sb.WriteString(`"x"`)
	}
	sb.WriteString(`]}`)

	r := httptest.NewRequest("POST", "https://server/api/v1/clients/logs", strings.NewReader(sb.String()))
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	postClientLogs(w, r)
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status = %d, muốn 413", w.Code)
	}
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM device_logs WHERE source='client' AND device_id=?`, clientID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("đã lưu %d dòng, muốn 0 (request bị từ chối hoàn toàn)", n)
	}
}
