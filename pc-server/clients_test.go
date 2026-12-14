package main

import (
	"context"
	"database/sql"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"pc-server/internal/proto"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestDeviceAccess(t *testing.T) {
	t.Setenv("PC_CLOUD_AUTO_GRANT_HOSTS", "0")
	conn, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	old, oldToken := db, apiToken
	db = conn
	apiToken = "admin-test"
	defer func() { db = old; apiToken = oldToken; conn.Close() }()
	db.SetMaxOpenConns(1)
	if _, err = db.Exec(schema + `;ALTER TABLE agents ADD COLUMN host_json TEXT;ALTER TABLE agents ADD COLUMN connect_mode TEXT;ALTER TABLE agents ADD COLUMN connect_addr TEXT;INSERT INTO agents(agent_id,hostname,connect_addr,connect_mode) VALUES ('a','Host','10.0.0.1','public'),('b','Other','10.0.0.1','public');`); err != nil {
		t.Fatal(err)
	}
	if err = migratePairing(db); err != nil {
		t.Fatal(err)
	}
	const id = "12345678-1234-4123-8123-123456789012"
	token := strings.Repeat("ab", 32)
	enroll := func(scheme, key string) int {
		r := httptest.NewRequest("POST", scheme+"://server/api/v1/clients/enroll", strings.NewReader(`{"client_id":"`+id+`","name":"PC"}`))
		r.RemoteAddr = "10.12.11.10:1000"
		r.Header.Set("Authorization", "Bearer "+key)
		w := httptest.NewRecorder()
		requireTLS(enrollDevice)(w, r)
		return w.Code
	}
	if n := enroll("http", token); n != 403 {
		t.Fatal(n)
	}
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if n := enroll("https", token); n != 204 {
				t.Errorf("retry: %d", n)
			}
		}()
	}
	wg.Wait()
	if n := enroll("https", strings.Repeat("bc", 32)); n != 403 {
		t.Fatal(n)
	}
	var hash []byte
	var count int
	if err := db.QueryRow("SELECT count(*),token_hash FROM clients").Scan(&count, &hash); err != nil || count != 1 || len(hash) != 32 || hex.EncodeToString(hash) == token {
		t.Fatal("invalid enrollment", err)
	}
	request := func(path string, h http.HandlerFunc) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "https://server"+path, nil)
		r.Header.Set("Authorization", "Bearer "+token)
		r.SetPathValue("id", "a")
		w := httptest.NewRecorder()
		h(w, r)
		return w
	}
	grant := func(action, host string) {
		body := url.Values{"client": {id}, "host": {host}, "action": {action}}
		r := httptest.NewRequest("POST", "https://server/admin/clients", strings.NewReader(body.Encode()))
		r.SetBasicAuth("admin", apiToken)
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		w := httptest.NewRecorder()
		clientDashboard(w, r)
		if w.Code != 303 {
			t.Fatal(w.Code)
		}
	}
	if w := request("/api/v1/hosts", listClientHosts); strings.TrimSpace(w.Body.String()) != "[]" {
		t.Fatal(w.Body.String())
	}
	grant("grant", "a")
	grant("grant", "b")
	session := &agentConn{secure: true}
	conns["a"] = session
	defer delete(conns, "a")
	health := hostHealth{UUID: "uuid-a", Port: 47989, APIOK: true, received: time.Now()}
	session.health.Store(&health)
	if w := request("/api/v1/hosts", listClientHosts); !strings.Contains(w.Body.String(), `"ready":true`) {
		t.Fatal(w.Body.String())
	}
	stale := health
	stale.received = time.Now().Add(-time.Minute)
	session.health.Store(&stale)
	if w := request("/api/v1/hosts", listClientHosts); strings.Contains(w.Body.String(), `"ready":true`) {
		t.Fatal("stale health")
	}
	reserve := func(client, attempt string, send bool, status int) {
		t.Helper()
		got, code, err := reserveAttempt(t.Context(), client, "a", attempt)
		if err != nil || got != send || code != status {
			t.Fatalf("reserve %v %d %v", got, code, err)
		}
	}
	reserve(id, "first", true, 200)
	reserve(id, "first", false, 202)
	reserve("second-client", "first", false, 409)
	reserve(id, "second", false, 409)
	if _, err := db.Exec("UPDATE pair_attempts SET status='accepted' WHERE attempt_id='first'"); err != nil {
		t.Fatal(err)
	}
	reserve(id, "first", false, 204)
	r := httptest.NewRequest("POST", "https://server/api/v1/attempts/first/result", strings.NewReader(`{"result":"failed"}`))
	r.Header.Set("Authorization", "Bearer "+token)
	r.SetPathValue("attempt", "first")
	recorder := httptest.NewRecorder()
	moonlightResult(recorder, r)
	if recorder.Code != 204 {
		t.Fatal(recorder.Code)
	}
	var relay, final string
	if err := db.QueryRow("SELECT status,moonlight_result FROM pair_attempts WHERE attempt_id='first'").Scan(&relay, &final); err != nil || relay != "accepted" || final != "failed" {
		t.Fatalf("%s %s %v", relay, final, err)
	}

	t.Run("relay carries the client pairing attempt", func(t *testing.T) {
		session.health.Store(&hostHealth{UUID: "uuid-a", Port: 47989, APIOK: true, received: time.Now()})
		const attempt = "12345678-1234-4123-8123-123456789099"
		r := httptest.NewRequest("POST", "https://server/api/v1/hosts/a/pair", strings.NewReader(
			`{"attempt_id":"`+attempt+`","pin":"0123","name":"Client PC","uuid":"uuid-a","address":"10.0.0.1","port":47989}`))
		r.Header.Set("Authorization", "Bearer "+token)
		r.SetPathValue("id", "a")
		w := httptest.NewRecorder()
		var calls int
		relayGrantedPair(w, r, func(_ context.Context, agentID string, c *agentConn, req proto.PairRequest) (any, int, error) {
			calls++
			if agentID != "a" || c != session || req.AttemptID != attempt || req.PIN != "0123" || req.Name != "Client PC" {
				t.Fatalf("unexpected relay: agent=%q request=%+v", agentID, req)
			}
			return nil, http.StatusOK, nil
		})
		if w.Code != http.StatusNoContent || calls != 1 {
			t.Fatalf("relay returned HTTP %d with %d sends: %s", w.Code, calls, w.Body.String())
		}
	})
	// Keep the availability assertions below independent of the pairing test.
	session.health.Store(&stale)

	if w := request("/api/v1/hosts/resolve?ip=10.0.0.1&port=47989", listClientHosts); strings.Count(w.Body.String(), "agent_id") != 2 {
		t.Fatal(w.Body.String())
	}
	guard := authorizedHost(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) })
	if w := request("/pair", guard); w.Code != 204 {
		t.Fatal(w.Code)
	}
	grant("revoke", "a")
	if w := request("/pair", guard); w.Code != 403 {
		t.Fatal(w.Code)
	}
	if w := request("/api/v1/hosts", listClientHosts); strings.Contains(w.Body.String(), `"agent_id":"a"`) {
		t.Fatal(w.Body.String())
	}
	t.Setenv("PC_CLOUD_AUTO_GRANT_HOSTS", "1")
	if _, err := db.Exec("INSERT INTO agents(agent_id,hostname,connect_addr,connect_mode) VALUES ('new-host','New host','10.0.0.2','public')"); err != nil {
		t.Fatal(err)
	}
	if w := request("/api/v1/hosts", listClientHosts); w.Code != 200 || strings.Count(w.Body.String(), `"agent_id"`) != 3 {
		t.Fatalf("automatic host list: %d %s", w.Code, w.Body.String())
	}
	if w := request("/api/v1/hosts/resolve?ip=10.0.0.2", listClientHosts); w.Code != 200 || !strings.Contains(w.Body.String(), `"agent_id":"new-host"`) {
		t.Fatalf("resolve newly added host: %d %s", w.Code, w.Body.String())
	}
	if w := request("/pair", guard); w.Code != 204 {
		t.Fatalf("automatic authorization: %d", w.Code)
	}

	const newID = "12345678-1234-4123-8123-123456789013"
	newToken := strings.Repeat("cd", 32)
	r = httptest.NewRequest("POST", "https://server/api/v1/clients/enroll", strings.NewReader(`{"client_id":"`+newID+`","name":"New PC"}`))
	r.Header.Set("Authorization", "Bearer "+newToken)
	recorder = httptest.NewRecorder()
	requireTLS(enrollDevice)(recorder, r)
	if recorder.Code != 204 {
		t.Fatalf("enroll new client: %d", recorder.Code)
	}
	for _, check := range []struct {
		name, key, host string
		want            int
	}{
		{"new client and host", newToken, "new-host", 204},
		{"unknown host", newToken, "missing", 403},
		{"unregistered client", strings.Repeat("ef", 32), "new-host", 401},
	} {
		r = httptest.NewRequest("POST", "https://server/pair", nil)
		r.Header.Set("Authorization", "Bearer "+check.key)
		r.SetPathValue("id", check.host)
		recorder = httptest.NewRecorder()
		guard(recorder, r)
		if recorder.Code != check.want {
			t.Errorf("%s: got %d, want %d", check.name, recorder.Code, check.want)
		}
	}
	if send, status, err := reserveAttempt(t.Context(), newID, "new-host", "auto"); !send || status != 200 || err != nil {
		t.Fatalf("reserve without a manual grant: %v %d %v", send, status, err)
	}
	if _, err := db.Exec("UPDATE clients SET revoked_at=1 WHERE client_id=?", newID); err != nil {
		t.Fatal(err)
	}
	if send, status, err := reserveAttempt(t.Context(), newID, "b", "revoked"); send || status != 403 || err != nil {
		t.Fatalf("reserve with revoked client: %v %d %v", send, status, err)
	}
	r = httptest.NewRequest("GET", "https://server/admin/clients", nil)
	r.SetBasicAuth("admin", apiToken)
	recorder = httptest.NewRecorder()
	clientDashboard(recorder, r)
	if recorder.Code != 200 || !strings.Contains(recorder.Body.String(), "Cấp quyền tự động") || strings.Contains(recorder.Body.String(), `name="action"`) {
		t.Fatalf("automatic mode dashboard: %d %s", recorder.Code, recorder.Body.String())
	}
	r = httptest.NewRequest("POST", "https://server/admin/clients", strings.NewReader(url.Values{"client": {id}, "host": {"b"}, "action": {"revoke"}}.Encode()))
	r.SetBasicAuth("admin", apiToken)
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	recorder = httptest.NewRecorder()
	clientDashboard(recorder, r)
	if recorder.Code != http.StatusConflict {
		t.Fatalf("manual edits in automatic mode: %d", recorder.Code)
	}
	t.Setenv("PC_CLOUD_AUTO_GRANT_HOSTS", "0")
	if w := request("/api/v1/hosts", listClientHosts); w.Code != 200 || strings.Count(w.Body.String(), `"agent_id"`) != 1 || !strings.Contains(w.Body.String(), `"agent_id":"b"`) {
		t.Fatalf("back to manual grants: %d %s", w.Code, w.Body.String())
	}
	t.Setenv("PC_CLOUD_AUTO_GRANT_HOSTS", "1")
	if _, err := db.Exec("UPDATE clients SET revoked_at=1"); err != nil {
		t.Fatal(err)
	}
	if n := enroll("https", token); n != 403 {
		t.Fatal(n)
	}
	if w := request("/api/v1/hosts", listClientHosts); w.Code != 401 {
		t.Fatal(w.Code)
	}
}

func TestEnrollmentLimit(t *testing.T) {
	var l enrollmentLimits
	now := time.Unix(600, 0)
	for i := 0; i < 30; i++ {
		if !l.allow("peer", now) {
			t.Fatal(i)
		}
	}
	if l.allow("peer", now) || !l.allow("other", now) || !l.allow("peer", now.Add(time.Minute)) {
		t.Fatal("invalid rate limit")
	}
}

func TestConnectionBoundAck(t *testing.T) {
	c := new(agentConn)
	result := make(chan proto.PairResult, 1)
	pairWaiters["request"] = pairWaiter{c, result}
	defer delete(pairWaiters, "request")
	r := proto.PairResult{ReqID: "request", OK: true}
	acceptPairResult(new(agentConn), r)
	if len(result) != 0 {
		t.Fatal("accepted ACK from another session")
	}
	acceptPairResult(c, r)
	acceptPairResult(c, r)
	if len(result) != 1 {
		t.Fatal("expected one ACK")
	}
	for _, pin := range []string{"123", "12345", "12ab", "-111"} {
		if validPairPIN(pin) {
			t.Fatal(pin)
		}
	}
	if !validPairPIN("0001") {
		t.Fatal("leading zero")
	}
}
