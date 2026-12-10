package main

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"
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
