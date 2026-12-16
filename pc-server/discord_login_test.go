package main

import (
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestDiscordRenterLoginAndRecovery(t *testing.T) {
	old := db
	var err error
	db, err = sql.Open("sqlite", filepath.Join(t.TempDir(), "pilot.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { db.Close(); db = old }()
	db.SetMaxOpenConns(1)
	_, err = db.Exec(schema + pilotSchema + `INSERT INTO pilot_discord_accounts VALUES('123','legacy-a'),('456','b');
 INSERT INTO pilot_grants VALUES('legacy-a','pc',10),('b','pc',10);
 INSERT INTO pilot_sessions VALUES('legacy-a','pc','attempt',10,0,unixepoch()*1000+600000);`)
	if err != nil {
		t.Fatal(err)
	}
	pilotReadyHosts(t, "pc")
	var id string
	verifier := strings.Repeat("v", 43)
	transport := headscaleTestTransport(func(r *http.Request) (*http.Response, error) {
		var body string
		switch r.URL.Path {
		case "/api/v10/oauth2/token":
			client, secret, ok := r.BasicAuth()
			if !ok || client != "app" || secret != "secret" || r.FormValue("code_verifier") != verifier || r.FormValue("redirect_uri") != discordRedirect {
				t.Fatal("invalid token request")
			}
			body = `{"access_token":"test-access"}`
			if r.FormValue("code") != "good" {
				body = "{}"
			}
		case "/api/v10/users/@me":
			if r.Header.Get("Authorization") != "Bearer test-access" {
				t.Fatal("invalid identity request")
			}
			body = `{"id":"` + id + `"}`
		default:
			t.Fatal(r.URL.Path)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}}, nil
	})
	mux := http.NewServeMux()
	registerPilotRoutes(mux)
	registerDiscord(mux, discordLogin{"app", "secret", &http.Client{Transport: transport}})
	request := func(method, path, body, token string, status int) map[string]any {
		r := httptest.NewRequest(method, "https://server/api/v1/pilot/"+path, strings.NewReader(body))
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
		}
		var result map[string]any
		if status == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
		}
		return result
	}
	login := func(code string, status int) string {
		result := request("POST", "discord", `{"code":"`+code+`","verifier":"`+verifier+`","renter":"legacy-a"}`, "", status)
		token, _ := result["token"].(string)
		return token
	}
	if request("GET", "discord", "", "", 200)["redirect_uri"] != discordRedirect {
		t.Fatal("config")
	}
	login("bad", 401)
	id = "unknown"
	login("good", 403)
	id = "123"
	first := login("good", 200)
	original := request("GET", "session", "", first, 200)
	second := login("good", 200)
	if second == first || len(second) != 64 {
		t.Fatal("expected fresh login")
	}
	restored := request("POST", "session/resume?attempt=attempt", "", second, 200)
	if restored["attempt"] != "attempt" || restored["deadline"] != original["deadline"] {
		t.Fatal(restored)
	}
	id = "456"
	other := login("good", 200)
	request("POST", "session/resume?attempt=attempt", "", other, 409)
	if request("GET", "session", "", other, 200)["attempt"] != "" {
		t.Fatal("another renter's session exposed")
	}
	if _, err = db.Exec("UPDATE pilot_logins SET expires=unixepoch()"); err != nil {
		t.Fatal(err)
	}
	request("GET", "session", "", second, 401)
}
