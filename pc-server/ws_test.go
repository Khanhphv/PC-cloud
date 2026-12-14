package main

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"pc-server/internal/proto"
)

// TestRecordHealthUpdatesLastSeen: host.health không qua store() nên trước đợt sửa này
// không cập nhật last_seen — khiến dashboard có thể hiện "Online" (conn còn mở, health mới)
// trong khi "Lần cuối liên lạc" đứng im vì agent đã ngừng gửi metrics/hello/host-status từ lâu.
func TestRecordHealthUpdatesLastSeen(t *testing.T) {
	conn, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	old := db
	db = conn
	defer func() { db = old }()

	const agentID = "agent-1"
	const staleSeen = int64(1000) // thời điểm cũ, giả lập agent đã ngừng báo cáo từ lâu
	if _, err := db.Exec(schema+`INSERT INTO agents(agent_id,last_seen) VALUES (?,?)`, agentID, staleSeen); err != nil {
		t.Fatal(err)
	}

	c := &agentConn{}
	data, _ := json.Marshal(hostHealth{UUID: "u", Port: 47989, APIOK: true})

	before := time.Now().Unix()
	recordHealth(agentID, data, c)

	var lastSeen int64
	if err := db.QueryRow(`SELECT last_seen FROM agents WHERE agent_id=?`, agentID).Scan(&lastSeen); err != nil {
		t.Fatal(err)
	}
	if lastSeen < before {
		t.Fatalf("last_seen không được cập nhật: còn %d (trước khi gọi: %d, cũ: %d)", lastSeen, before, staleSeen)
	}

	live := c.health.Load()
	if live == nil || live.UUID != "u" || !live.APIOK {
		t.Fatalf("health trong bộ nhớ không đúng: %+v", live)
	}
}

// TestRecordHealthInvalidJSON: dữ liệu hỏng thì bỏ qua, không panic, không đụng last_seen.
func TestRecordHealthInvalidJSON(t *testing.T) {
	conn, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	old := db
	db = conn
	defer func() { db = old }()

	const agentID = "agent-1"
	if _, err := db.Exec(schema+`INSERT INTO agents(agent_id,last_seen) VALUES (?,1000)`, agentID); err != nil {
		t.Fatal(err)
	}

	c := &agentConn{}
	recordHealth(agentID, []byte(`not json`), c)

	if c.health.Load() != nil {
		t.Fatal("không được lưu health khi JSON hỏng")
	}
	var lastSeen int64
	if err := db.QueryRow(`SELECT last_seen FROM agents WHERE agent_id=?`, agentID).Scan(&lastSeen); err != nil {
		t.Fatal(err)
	}
	if lastSeen != 1000 {
		t.Fatalf("last_seen bị đổi dù JSON hỏng: %d", lastSeen)
	}
}

// TestHandleAgentLogStores: dispatch trong handleWS gọi đúng insertDeviceLogs với source="agent".
func TestHandleAgentLogStores(t *testing.T) {
	conn, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	old := db
	db = conn
	defer func() { db = old }()
	if _, err := db.Exec(schema); err != nil {
		t.Fatal(err)
	}

	data, _ := json.Marshal(proto.AgentLog{Lines: []string{"dòng 1", "dòng 2"}})
	if err := handleAgentLog("agent-1", data); err != nil {
		t.Fatal(err)
	}
	got, err := recentDeviceLogs("agent", "agent-1", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("lines = %v", got)
	}
}

// TestHandleAgentLogTooManyLines: vượt maxLinesPerDeviceLogRequest bị từ chối, không lưu dòng
// nào — nhất quán với postClientLogs (bỏ cả lô thay vì cắt rồi coi như đã lưu hết).
func TestHandleAgentLogTooManyLines(t *testing.T) {
	conn, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	old := db
	db = conn
	defer func() { db = old }()
	if _, err := db.Exec(schema); err != nil {
		t.Fatal(err)
	}

	lines := make([]string, maxLinesPerDeviceLogRequest+1)
	for i := range lines {
		lines[i] = "x"
	}
	data, _ := json.Marshal(proto.AgentLog{Lines: lines})
	if err := handleAgentLog("agent-1", data); err == nil {
		t.Fatal("muốn có lỗi khi vượt giới hạn số dòng")
	}
	got, err := recentDeviceLogs("agent", "agent-1", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 0 {
		t.Fatalf("đã lưu %d dòng, muốn 0 (request bị từ chối hoàn toàn)", len(got))
	}
}

// TestHandleAgentLogInvalidJSON: dữ liệu hỏng trả lỗi, không panic.
func TestHandleAgentLogInvalidJSON(t *testing.T) {
	conn, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	old := db
	db = conn
	defer func() { db = old }()
	if _, err := db.Exec(schema); err != nil {
		t.Fatal(err)
	}

	if err := handleAgentLog("agent-1", []byte(`not json`)); err == nil {
		t.Fatal("muốn có lỗi khi JSON hỏng")
	}
}
