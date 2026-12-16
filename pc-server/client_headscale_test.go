package main

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type headscaleTestTransport func(*http.Request) (*http.Response, error)

func (f headscaleTestTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestClientHeadscaleJoin(t *testing.T) {
	t.Setenv("PC_CLOUD_AUTO_GRANT_HOSTS", "0")
	conn, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	old := db
	db = conn
	t.Cleanup(func() { db = old })
	if _, err := db.Exec(schema + updateSchema + ";ALTER TABLE agents ADD COLUMN connect_mode TEXT;"); err != nil {
		t.Fatal(err)
	}
	if err := migratePairing(db); err != nil {
		t.Fatal(err)
	}
	token := strings.Repeat("ab", 32)
	raw, _ := hex.DecodeString(token)
	hash := sha256.Sum256(raw)
	if _, err := db.Exec(`
INSERT INTO clients(client_id,name,token_hash,created_at,last_seen) VALUES('player','PC',?,0,0);
INSERT INTO agents(agent_id,connect_mode) VALUES('host','tailscale'),('direct','public'),('ungranted','tailscale');
INSERT INTO client_host_access(client_id,agent_id,granted_at) VALUES('player','host',0),('player','direct',0);
`, hash[:]); err != nil {
		t.Fatal(err)
	}
	calls := 0
	upstreamStatus := http.StatusOK
	upstreamBody := `{"preAuthKey":{"key":"hskey-auth-once","reusable":false}}`
	issuer := headscaleClientEnrollment{
		server: "https://headscale.test:8443", apiKey: "admin-key", userID: 42,
		httpClient: &http.Client{Transport: headscaleTestTransport(func(r *http.Request) (*http.Response, error) {
			calls++
			if r.Method != "POST" || r.URL.String() != "https://headscale.test:8443/api/v1/preauthkey" ||
				r.Header.Get("Authorization") != "Bearer admin-key" || r.Header.Get("Content-Type") != "application/json" {
				t.Fatal("wrong Headscale request")
			}
			var body struct {
				User       string
				Reusable   *bool
				Expiration time.Time
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.User != "42" ||
				body.Reusable == nil || *body.Reusable || time.Until(body.Expiration) < 4*time.Minute ||
				time.Until(body.Expiration) > 5*time.Minute {
				t.Fatalf("wrong key parameters: %+v (%v)", body, err)
			}
			return &http.Response{StatusCode: upstreamStatus, Body: io.NopCloser(strings.NewReader(upstreamBody))}, nil
		})},
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/v1/hosts/{id}/headscale-key", issuer.handler())
	request := func(scheme, host, bearer string, status int) string {
		t.Helper()
		r := httptest.NewRequest("POST", scheme+"://pc.test/api/v1/hosts/"+host+"/headscale-key", nil)
		r.Header.Set("Authorization", "Bearer "+bearer)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != status || w.Header().Get("Cache-Control") != "no-store" || strings.Contains(w.Body.String(), "admin-key") {
			t.Fatalf("unexpected response: %d %s", w.Code, w.Body)
		}
		return w.Body.String()
	}
	request("http", "host", token, 403)
	request("https", "host", "", 401)
	request("https", "host", strings.Repeat("cd", 32), 401)
	request("https", "ungranted", token, 403)
	request("https", "direct", token, 409)
	if calls != 0 {
		t.Fatal("Headscale called for rejected request")
	}
	issuer.apiKey = ""
	request("https", "host", token, 503)
	issuer.apiKey = "admin-key"
	body := request("https", "host", token, 200)
	if !strings.Contains(body, `"auth_key":"hskey-auth-once"`) ||
		!strings.Contains(body, `"login_server":"https://headscale.test:8443"`) || calls != 1 {
		t.Fatalf("unexpected key response or request count: %s", body)
	}
	upstreamStatus = 403
	upstreamBody = "failure containing admin-key"
	request("https", "host", token, 502)
	upstreamStatus = 200
	upstreamBody = `{"preAuthKey":{"key":"hskey-auth-reusable","reusable":true}}`
	request("https", "host", token, 502)
	if _, err := db.Exec("UPDATE clients SET revoked_at=unixepoch()"); err != nil {
		t.Fatal(err)
	}
	request("https", "host", token, 401)
	if calls != 3 {
		t.Fatalf("got %d requests", calls)
	}
}

func TestPilotHeadscaleRequiresMatchingLiveLease(t *testing.T) {
	old := db
	conn, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	db = conn
	defer func() { db = old; conn.Close() }()
	conn.SetMaxOpenConns(1)
	token := strings.Repeat("ab", 32)
	raw, _ := hex.DecodeString(token)
	hash := sha256.Sum256(raw)
	// Cùng bộ bảng như main.go: route pilot đi qua versionGate, cần bảng chính sách cập nhật.
	_, err = db.Exec(schema+updateSchema+pilotSchema+`
ALTER TABLE agents ADD COLUMN connect_mode TEXT;
INSERT INTO agents(agent_id,connect_mode) VALUES('host','tailscale'),('other','tailscale');
INSERT INTO pilot_discord_accounts VALUES('discord','renter');
INSERT INTO pilot_logins VALUES(?,'discord','renter',unixepoch()+60);
INSERT INTO pilot_grants VALUES('renter','host',10);
INSERT INTO pilot_sessions VALUES('renter','host','lease',10,0,0);
INSERT INTO pilot_leases VALUES('host','lease','arming',unixepoch()*1000+60000);
`, hash[:])
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	issuer := headscaleClientEnrollment{server: "https://headscale.test", apiKey: "test", userID: 42,
		httpClient: &http.Client{Transport: headscaleTestTransport(func(*http.Request) (*http.Response, error) {
			calls++
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"preAuthKey":{"key":"test-key","reusable":false}}`))}, nil
		})}}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/v1/pilot/hosts/{id}/headscale-key", issuer.pilotHandler())
	request := func(host, attempt string, status int) {
		t.Helper()
		r := httptest.NewRequest("POST", "https://pc.test/api/v1/pilot/hosts/"+host+"/headscale-key?attempt="+attempt, nil)
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("got %d want %d: %s", w.Code, status, w.Body)
		}
	}
	request("host", "lease", 403)
	if _, err := db.Exec("UPDATE pilot_leases SET phase='armed'"); err != nil {
		t.Fatal(err)
	}
	request("other", "lease", 403)
	request("host", "stale", 403)
	request("host", "lease", 200)
	if _, err := db.Exec("UPDATE pilot_leases SET until_ms=1"); err != nil {
		t.Fatal(err)
	}
	request("host", "lease", 403)
	if calls != 1 {
		t.Fatalf("expected one upstream request, got %d", calls)
	}
}
