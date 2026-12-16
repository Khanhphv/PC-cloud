package main

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestPilotAdminInviteAndGrant(t *testing.T) {
	old, key := db, apiToken
	var err error
	db, err = sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	apiToken = "admin-test"
	defer func() { db.Close(); db = old; apiToken = key }()
	_, err = db.Exec(schema + pilotSchema + `INSERT INTO agents(agent_id,hostname) VALUES('a','Studio'),('b','Workstation');`)
	if err != nil {
		t.Fatal(err)
	}
	pilotReadyHosts(t, "a", "b")
	mux := http.NewServeMux()
	registerPilotAdmin(mux)
	call := func(form url.Values, admin bool, origin string, want int) string {
		method := "GET"
		if form != nil {
			method = "POST"
		}
		r := httptest.NewRequest(method, "https://server/admin/pilot", strings.NewReader(form.Encode()))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		if admin {
			r.SetBasicAuth("admin", apiToken)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s: %d %s", method, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	const id = "123456789012345678"
	invite := url.Values{"discord": {id}, "action": {"invite"}}
	call(nil, false, "", 401)
	call(invite, false, "", 401)
	call(invite, true, "https://other.test", 403)
	call(invite, true, "", 303)
	call(invite, true, "", 303)
	invite.Set("discord", "not-an-id")
	call(invite, true, "", 400)
	var renter string
	if err := db.QueryRow("SELECT renter FROM pilot_discord_accounts WHERE discord_id=?", id).Scan(&renter); err != nil {
		t.Fatal(err)
	}
	grant := url.Values{"action": {"grant"}, "request": {"1234567890123456"}, "discord": {id}, "agent": {"unknown"}, "minutes": {"10"}}
	call(grant, true, "", 400)
	grant.Set("agent", "a")
	grant.Set("minutes", "0")
	call(grant, true, "", 400)
	grant.Set("minutes", "10")
	call(grant, true, "", 303)
	_, err = db.Exec("INSERT INTO pilot_sessions VALUES(?,'a','active',10,0,unixepoch()*1000+600000)", renter)
	if err != nil {
		t.Fatal(err)
	}
	call(grant, true, "", 303)
	grant.Set("request", "other-123456789012")
	call(grant, true, "", 409)
	grant.Set("agent", "b")
	grant.Set("minutes", "15")
	call(grant, true, "", 303)
	body := call(nil, true, "", 200)
	for _, part := range []string{id, "Studio", "a · 10 phút", "b · 15 phút"} {
		if !strings.Contains(body, part) {
			t.Fatal(part)
		}
	}
	var count int
	if err = db.QueryRow("SELECT count(*) FROM pilot_sessions WHERE attempt='active' AND deadline>unixepoch()*1000").Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
	// An old client recovers A even though the administrator also granted B.
	raw := make([]byte, 32)
	hash := sha256.Sum256(raw)
	if _, err = db.Exec("INSERT INTO pilot_logins VALUES(?,?,?,unixepoch()+60)", hash[:], id, renter); err != nil {
		t.Fatal(err)
	}
	registerPilotRoutes(mux)
	lookup := func(path string, want int, agent string) []byte {
		method := "GET"
		if strings.Contains(path, "/reserve") {
			method = "POST"
		}
		r := httptest.NewRequest(method, "https://server/api/v1/pilot/session"+path, nil)
		r.Header.Set("Authorization", "Bearer "+hex.EncodeToString(raw))
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatal(w.Code, w.Body.String())
		}
		if want == 200 {
			var state pilotState
			if json.Unmarshal(w.Body.Bytes(), &state) != nil || state.Agent != agent {
				t.Fatal(state)
			}
		}
		return w.Body.Bytes()
	}
	lookup("", 200, "a")
	var catalog struct{ Offers []pilotOffer }
	if err = json.Unmarshal(lookup("?catalog=1", 200, "a"), &catalog); err != nil || len(catalog.Offers) != 1 || catalog.Offers[0] != (pilotOffer{Agent: "b", Minutes: 15, Name: "Workstation"}) {
		t.Fatal(catalog, err)
	}
	if _, err = db.Exec("INSERT INTO pilot_sessions VALUES('other','b','busy',10,0,unixepoch()*1000+60000)"); err != nil {
		t.Fatal(err)
	}
	if err = json.Unmarshal(lookup("?catalog=1", 200, "a"), &catalog); err != nil || len(catalog.Offers) != 0 {
		t.Fatal(catalog, err)
	}
	if _, err = db.Exec("DELETE FROM pilot_sessions WHERE attempt='busy'"); err != nil {
		t.Fatal(err)
	}

	lookup("/reserve?agent=b", 409, "")
	if _, err = db.Exec("UPDATE pilot_sessions SET deadline=1 WHERE attempt='active'"); err != nil {
		t.Fatal(err)
	}
	lookup("", 200, "b")
	savedHealth := conns["b"].health.Swap(nil)
	lookup("/reserve?agent=b", 409, "")
	if err = json.Unmarshal(lookup("?catalog=1", 200, "b"), &catalog); err != nil {
		t.Fatal(err)
	}
	for _, offer := range catalog.Offers {
		if offer.Agent == "b" {
			t.Fatal("offline host in catalog")
		}
	}
	conns["b"].health.Store(savedHealth)
	lookup("/reserve?agent=b", 200, "b")
	grant.Set("agent", "a")
	grant.Set("request", "renew-123456789012")
	call(grant, true, "", 303)
	lookup("", 200, "b")

}
func TestPilotGrantMigration(t *testing.T) {
	d, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	_, err = d.Exec(`CREATE TABLE pilot_grants(renter TEXT PRIMARY KEY,agent TEXT,minutes INTEGER);
 CREATE TABLE pilot_sessions(renter TEXT PRIMARY KEY,agent TEXT,attempt TEXT,minutes INTEGER,wait_until INTEGER,deadline INTEGER);
 INSERT INTO pilot_grants VALUES('owner','a',10);INSERT INTO pilot_sessions VALUES('owner','a','old',10,0,123);`)
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err = migratePilotGrants(d); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = d.Exec("INSERT INTO pilot_grants VALUES('owner','b',15)"); err != nil {
		t.Fatal(err)
	}
	var deadline int
	if err = d.QueryRow("SELECT deadline FROM pilot_sessions WHERE attempt='old'").Scan(&deadline); err != nil || deadline != 123 {
		t.Fatal(deadline, err)
	}
}
