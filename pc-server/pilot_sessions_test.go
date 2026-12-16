package main

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Supply the same connectivity fields as startup and a fresh host heartbeat.
func pilotReadyHosts(t *testing.T, ids ...string) {
	t.Helper()
	for _, col := range []string{"connect_addr TEXT", "connect_mode TEXT", "host_json TEXT"} {
		if _, err := db.Exec("ALTER TABLE agents ADD COLUMN " + col); err != nil {
			t.Fatal(err)
		}
	}
	for _, id := range ids {
		if _, err := db.Exec("INSERT INTO agents(agent_id,connect_addr,connect_mode) VALUES(?,'10.1.1.1','public') ON CONFLICT(agent_id) DO UPDATE SET connect_addr=excluded.connect_addr,connect_mode=excluded.connect_mode", id); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec("INSERT INTO pilot_pcs(agent,install_hash,claim,owner,enabled) VALUES(?,x'01',?,'owner',1)", id, id); err != nil {
			t.Fatal(err)
		}
		c := &agentConn{secure: true}
		c.health.Store(&hostHealth{UUID: id, Port: 47989, APIOK: true, Desktop: true, PilotLeaseGate: true, received: time.Now()})
		conns[id] = c
		t.Cleanup(func() { delete(conns, id) })
	}
}

func TestPilotSessionRecovery(t *testing.T) {
	file := filepath.Join(t.TempDir(), "pilot.db")
	original := db
	defer func() { db.Close(); db = original }()
	open := func() {
		var err error
		db, err = sql.Open("sqlite", file)
		if err != nil {
			t.Fatal(err)
		}
		db.SetMaxOpenConns(1)
	}
	open()
	if _, err := db.Exec(schema + pilotSchema); err != nil {
		t.Fatal(err)
	}
	pilotReadyHosts(t, "host")
	key := func(owner string) string { return strings.Repeat(owner, 64) }
	for _, o := range []string{"a", "b"} {
		raw, _ := hex.DecodeString(key(o))
		hash := sha256.Sum256(raw)
		if _, err := db.Exec("INSERT INTO pilot_discord_accounts VALUES(?,?)", o, o); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec("INSERT INTO pilot_logins VALUES(?,?,?,unixepoch()+86400)", hash[:], o, o); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec("INSERT INTO pilot_grants VALUES(?,'host',10)", o); err != nil {
			t.Fatal(err)
		}
	}
	mux := http.NewServeMux()
	registerPilotRoutes(mux)
	call := func(owner, action, attempt string, code int) pilotState {
		method, path := "GET", "https://server/api/v1/pilot/session"
		if action != "" {
			method, path = "POST", path+"/"+action
		}
		req := httptest.NewRequest(method, path+"?attempt="+attempt, nil)
		req.Header.Set("Authorization", "Bearer "+key(owner))
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != code {
			t.Fatalf("%s %s got %d %s", owner, action, w.Code, w.Body.String())
		}
		var state pilotState
		if code == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &state); err != nil {
				t.Fatal(err)
			}
		}
		return state
	}
	call("c", "", "", 401)
	s := call("a", "reserve", "", 200)
	if s.Attempt == "" || s.Deadline != 0 || s.Status != "arming" {
		t.Fatal(s)
	}
	call("b", "reserve", "", 409)
	call("b", "resume", s.Attempt, 409)
	call("b", "frame", s.Attempt, 409)
	call("a", "frame", "old", 409)
	if again := call("a", "reserve", "", 200); again != s {
		t.Fatal(again, s)
	}
	call("a", "frame", s.Attempt, 409)
	ack := func(phase string) {
		t.Helper()
		var until int64
		if err := db.QueryRow("SELECT until_ms FROM pilot_leases WHERE attempt=?", s.Attempt).Scan(&until); err != nil {
			t.Fatal(err)
		}
		if err := confirmPilotLease("host", pilotLease{Attempt: s.Attempt, Phase: phase, Until: until}); err != nil {
			t.Fatal(err)
		}
	}
	ack("arming")
	if got := call("a", "frame", s.Attempt, 200); got.Status != "committing" || got.Deadline != 0 {
		t.Fatal(got)
	}
	ack("committing")
	active := call("a", "frame", s.Attempt, 200)
	if active.Status != "active" || active.Deadline <= 0 {
		t.Fatal(active)
	}
	db.Close()
	open()
	for _, action := range []string{"", "frame", "resume"} {
		if got := call("a", action, s.Attempt, 200); got != active {
			t.Fatal(got, active)
		}
	}
	if got := call("b", "", "", 200); got.Attempt != "" || got.Deadline != 0 {
		t.Fatal(got)
	}
	if _, err := db.Exec("UPDATE pilot_sessions SET deadline=1"); err != nil {
		t.Fatal(err)
	}
	call("a", "resume", s.Attempt, 410)
	call("a", "frame", s.Attempt, 410)
	if got := call("a", "", "", 200); got.Status != "expired" {
		t.Fatal(got)
	}
	if _, err := db.Exec("DELETE FROM pilot_grants WHERE renter='a'"); err != nil {
		t.Fatal(err)
	}
	call("a", "resume", s.Attempt, 403)
}
