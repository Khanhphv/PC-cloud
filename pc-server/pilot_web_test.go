package main

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestPilotOwnerControls(t *testing.T) {
	old := db
	var err error
	db, err = sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { db.Close(); db = old }()
	db.SetMaxOpenConns(1)
	if _, err = db.Exec(schema + pilotSchema + `INSERT INTO agents(agent_id,hostname) VALUES('pc','Original');
 INSERT INTO pilot_owners VALUES('owner'),('other');`); err != nil {
		t.Fatal(err)
	}
	if ok, err := registerPilotPC("pc", strings.Repeat("11", 32), strings.Repeat("22", 32)); !ok || err != nil {
		t.Fatal(ok, err)
	}
	if ok, err := registerPilotPC("pc", strings.Repeat("aa", 32), strings.Repeat("bb", 32)); ok || err != nil {
		t.Fatal(ok, err)
	}
	if _, err = db.Exec("UPDATE pilot_pcs SET owner='owner' WHERE agent='pc'"); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"owner", "other"} {
		hash := sha256.Sum256([]byte(id))
		if _, err = db.Exec("INSERT INTO pilot_web_sessions VALUES(?,?,unixepoch()+60)", hash[:], id); err != nil {
			t.Fatal(err)
		}
	}
	claim := bytes.Repeat([]byte{0x22}, 32)
	if err := saveTrayLoginResult(claim, "cancelled"); err != nil {
		t.Fatal(err)
	}
	if err := saveTrayLoginResult(claim, "denied"); err != nil {
		t.Fatal(err)
	}
	var status string
	if err := db.QueryRow("SELECT status FROM pilot_tray_login WHERE claim=?", claim).Scan(&status); err != nil || status != "denied" {
		t.Fatal(status, err)
	}
	mux := http.NewServeMux()
	registerPilotWeb(mux, discordLogin{})
	post := func(id string, form url.Values, want int) {
		t.Helper()
		r := httptest.NewRequest("POST", "https://cloud.test/owner", strings.NewReader(form.Encode()))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		r.AddCookie(&http.Cookie{Name: "__Host-pc-web", Value: id})
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	form := url.Values{"action": {"save"}, "agent": {"pc"}, "name": {"Studio"}, "minutes": {"14"}, "price": {"1200"}, "enabled": {"on"}}
	post("other", form, 403)
	post("owner", form, 303)
	form.Set("price", "NaN")
	post("owner", form, 400)
	var name string
	var enabled bool
	var minutes int
	var price float64
	if err = db.QueryRow("SELECT name,enabled,minutes,price FROM pilot_pcs WHERE agent='pc'").Scan(&name, &enabled, &minutes, &price); err != nil || name != "Studio" || !enabled || minutes != 14 || price != 1200 {
		t.Fatal(name, enabled, minutes, price, err)
	}
	if _, err = db.Exec("INSERT INTO pilot_leases VALUES('pc','attempt','dirty',123)"); err != nil {
		t.Fatal(err)
	}
	clean := url.Values{"action": {"clean"}, "agent": {"pc"}, "attempt": {"attempt"}}
	post("other", clean, 403)
	post("owner", clean, 303)
	post("owner", clean, 403)
}
